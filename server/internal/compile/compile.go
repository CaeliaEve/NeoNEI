// Package compile builds and publishes immutable NeoNEI catalogs.
package compile

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strconv"

	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

type Options struct {
	DumpDir      string
	LocaleInputs []string
	IconsInput   string
	OutDir       string
}
type Result struct {
	CatalogID   string
	SnapshotDir string
	Counts      dump.Counts
	Locales     []string
	AtlasCount  int
}

func Compile(opts Options) (*Result, error) {
	for _, path := range append([]string{opts.DumpDir, opts.OutDir}, opts.LocaleInputs...) {
		if err := dump.CheckPath(path); err != nil {
			return nil, err
		}
	}
	icons := opts.IconsInput
	if icons == "" {
		icons = filepath.Join(opts.DumpDir, "icons.tar")
	}
	if err := dump.CheckPath(icons); err != nil {
		return nil, err
	}
	m, err := dump.ReadManifest(opts.DumpDir)
	if err != nil {
		return nil, err
	}
	animations, err := readAnimations(opts)
	if err != nil {
		return nil, err
	}
	inputs := []string{icons}
	blockTextures := filepath.Join(opts.DumpDir, "block_textures.tar")
	if info, err := os.Stat(blockTextures); err == nil {
		if info.Mode().IsRegular() {
			inputs = append(inputs, blockTextures)
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, err
	}
	base := m.DumpID
	if base == "" {
		base = "catalog"
	}
	root := filepath.Join(opts.OutDir, "snapshots")
	if err := os.MkdirAll(root, 0755); err != nil {
		return nil, err
	}
	id, staging, err := reserveSnapshot(root, base)
	if err != nil {
		return nil, err
	}
	res := &Result{CatalogID: id, SnapshotDir: filepath.Join(root, id), Locales: []string{}}
	cleanup := staging
	defer func() {
		if cleanup != "" {
			_ = os.RemoveAll(cleanup)
		}
	}()

	iconOrder, err := readIconPackingOrder(opts.DumpDir)
	if err != nil {
		return nil, fmt.Errorf("read icon order: %w", err)
	}
	positions, atlasCount, err := packAtlases(inputs, filepath.Join(staging, "atlases"), animations, iconOrder)
	if err != nil {
		return nil, fmt.Errorf("pack icons: %w", err)
	}
	res.AtlasCount, res.Counts.Icons = atlasCount, len(positions)
	if err := buildDB(filepath.Join(staging, "catalog.db"), opts, m, res, positions, animations); err != nil {
		return nil, fmt.Errorf("build catalog: %w", err)
	}
	if err := os.Rename(staging, res.SnapshotDir); err != nil {
		return nil, err
	}
	cleanup = res.SnapshotDir
	if err := publish(opts.OutDir, id); err != nil {
		return nil, err
	}
	cleanup = ""
	return res, nil
}

func readAnimations(opts Options) (map[string]dump.SpriteAnimation, error) {
	animations, err := dump.ReadAnimations(opts.DumpDir)
	if err != nil || opts.IconsInput == "" {
		return animations, err
	}
	dir := opts.IconsInput
	iconDir, err := os.Stat(dir)
	if errors.Is(err, os.ErrNotExist) {
		return animations, nil
	}
	if err != nil {
		return nil, err
	}
	if !iconDir.IsDir() {
		dir = filepath.Dir(dir)
		iconDir, err = os.Stat(dir)
		if err != nil {
			return nil, err
		}
	}
	dumpDir, err := os.Stat(opts.DumpDir)
	if err != nil {
		return nil, err
	}
	if os.SameFile(dumpDir, iconDir) {
		return animations, nil
	}
	extra, err := dump.ReadAnimations(dir)
	if err != nil {
		return nil, err
	}
	for key, anim := range extra {
		if _, exists := animations[key]; !exists {
			animations[key] = anim
		}
	}
	return animations, nil
}

// readIconPackingOrder maps icon keys to their NEI browsing order so animated
// frames for consecutive items pack onto the same atlas sheets instead of
// scattering randomly by SHA-256 hash.
func readIconPackingOrder(dumpDir string) (map[string]int, error) {
	order := make(map[string]int)
	set := func(key string, rank int) {
		if key == "" {
			return
		}
		if prev, exists := order[key]; !exists || rank < prev {
			order[key] = rank
		}
	}
	if err := dump.StreamItems(dumpDir, func(it dump.Item) error {
		set(it.IconKey, it.NEIOrder)
		return nil
	}); err != nil {
		return nil, err
	}
	fluidRank := 1_000_000_000
	if err := dump.StreamFluids(dumpDir, func(fl dump.Fluid) error {
		set(fl.IconKey, fluidRank)
		fluidRank++
		return nil
	}); err != nil {
		return nil, err
	}
	if err := dump.StreamCategories(dumpDir, func(cat dump.Category) error {
		set(cat.IconKey, 1_500_000_000+cat.Order)
		return nil
	}); err != nil {
		return nil, err
	}
	return order, nil
}

func reserveSnapshot(root, base string) (id, temp string, err error) {
	for n := 1; ; n++ {
		id = base
		if n > 1 {
			id += "-" + strconv.Itoa(n)
		}
		final := filepath.Join(root, id)
		temp = final + ".tmp"
		if err := os.Mkdir(temp, 0755); errors.Is(err, os.ErrExist) {
			continue
		} else if err != nil {
			return "", "", err
		}
		if _, err := os.Lstat(final); errors.Is(err, os.ErrNotExist) {
			return id, temp, nil
		} else {
			if removeErr := os.Remove(temp); removeErr != nil {
				return "", "", removeErr
			}
			if err != nil {
				return "", "", err
			}
		}
	}
}

func publish(root, id string) (err error) {
	current := filepath.Join(root, "current.json")
	f, err := os.CreateTemp(root, "current-*.json.tmp")
	if err != nil {
		return err
	}
	temp := f.Name()
	defer func() {
		if err != nil {
			_ = os.Remove(temp)
		}
	}()
	err = json.NewEncoder(f).Encode(struct {
		CatalogID string `json:"catalogId"`
	}{id})
	if err == nil {
		err = f.Sync()
	}
	if err = errors.Join(err, f.Close()); err != nil {
		return err
	}
	return os.Rename(temp, current)
}

func buildDB(path string, opts Options, m *dump.Manifest, res *Result, icons map[string]position, animations map[string]dump.SpriteAnimation) (err error) {
	db, err := store.CreateDB(path)
	if err != nil {
		return err
	}
	defer func() { err = errors.Join(err, db.Close()) }()
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	c := loader{tx: tx, stmts: map[string]*sql.Stmt{}, keys: map[string]map[string]string{
		"item": {}, "fluid": {}, "category": {}, "domain": {},
	}, icons: icons, animations: animations}
	if err := c.load(opts, res); err != nil {
		return err
	}
	if err := c.metadata(m, res); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	if _, err := db.Exec(`ANALYZE`); err != nil {
		return err
	}
	_, err = db.Exec(`VACUUM`)
	return err
}
