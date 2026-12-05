package dump

import (
	"archive/tar"
	"bufio"
	"bytes"
	"compress/gzip"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"regexp"
	"strings"
)

const maxLine = 16 << 20

// CheckPath rejects parent components before filepath.Join can clean them away.
func CheckPath(path string) error {
	if path == "" {
		return errors.New("empty path")
	}
	components := path
	if len(path) >= 2 && path[1] == ':' {
		components = path[2:]
	}
	for _, part := range strings.FieldsFunc(components, func(r rune) bool { return r == '/' || r == '\\' }) {
		if strings.TrimRight(part, " ") == ".." {
			return fmt.Errorf("parent traversal in path %q", path)
		}
	}
	return nil
}

// CheckName checks a single component used as a filename.
func CheckName(name string) error {
	if name == "" || strings.ContainsAny(name, `/\:*?"<>|`) || strings.TrimRight(name, " .") != name || !filepath.IsLocal(name) {
		return fmt.Errorf("invalid path name %q", name)
	}
	return nil
}

func ReadManifest(dir string) (*Manifest, error) {
	if err := CheckPath(dir); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "manifest.json")
	data, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var m Manifest
	if err := json.Unmarshal(data, &m); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if m.Format != "neonei.dump" || m.Version != 1 {
		return nil, fmt.Errorf("%s: unsupported dump format %q version %d", path, m.Format, m.Version)
	}
	if m.DumpID != "" {
		if err := CheckName(m.DumpID); err != nil {
			return nil, fmt.Errorf("%s: dumpId: %w", path, err)
		}
	}
	return &m, nil
}

func ReadAnimations(dir string) (map[string]SpriteAnimation, error) {
	if err := CheckPath(dir); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "animations.json")
	animations := make(map[string]SpriteAnimation)
	data, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return animations, nil
	}
	if err != nil {
		return nil, err
	}
	var entries map[string]json.RawMessage
	if err := json.Unmarshal(data, &entries); err != nil {
		return nil, fmt.Errorf("%s: %w", path, err)
	}
	if entries == nil {
		return nil, fmt.Errorf("%s: expected a JSON object", path)
	}
entriesLoop:
	for key, raw := range entries {
		var anim SpriteAnimation
		if !iconName.MatchString(key + ".png") {
			continue
		}
		if err := json.Unmarshal(raw, &anim); err != nil || len(anim.Frames) < 2 || len(anim.Frames) != len(anim.FrameTimesMs) {
			continue
		}
		for i, frame := range anim.Frames {
			if anim.FrameTimesMs[i] <= 0 || !iconName.MatchString(frame+".png") {
				continue entriesLoop
			}
		}
		animations[key] = anim
	}
	return animations, nil
}

func StreamItems(dir string, visit func(Item) error) error {
	return streamAt(dir, "items.jsonl.gz", false, visit)
}
func StreamFluids(dir string, visit func(Fluid) error) error {
	return streamAt(dir, "fluids.jsonl.gz", false, visit)
}
func StreamOreDict(dir string, visit func(OreGroup) error) error {
	return streamAt(dir, "ore_dict.jsonl.gz", false, visit)
}
func StreamGroups(dir string, visit func(ItemGroup) error) error {
	return streamAt(dir, "groups.jsonl.gz", true, visit)
}
func StreamCategories(dir string, visit func(Category) error) error {
	return streamAt(dir, "categories.jsonl.gz", false, visit)
}
func StreamRecipes(dir string, visit func(Recipe) error) error {
	return streamAt(dir, "recipes.jsonl.gz", false, visit)
}
func StreamDiagnostics(dir string, visit func(Diagnostic) error) error {
	return streamAt(dir, "diagnostics.jsonl", true, visit)
}

func StreamDomains(dir string, visit func(DomainRecord) error) error {
	return streamDir(dir, "domains", true, func(name string, record DomainRecord) error {
		if record.Domain != name {
			return fmt.Errorf("domain %q does not match filename %q", record.Domain, name)
		}
		return visit(record)
	})
}
func StreamLocales(dir string, visit func(string, LocaleEntry) error) error {
	return streamDir(dir, "locales", false, visit)
}
func StreamLocaleFile(path string, visit func(string, LocaleEntry) error) error {
	if err := CheckPath(path); err != nil {
		return err
	}
	locale, ok := strings.CutSuffix(filepath.Base(path), ".jsonl.gz")
	if !ok {
		return fmt.Errorf("expected locale .jsonl.gz file: %s", path)
	}
	if err := CheckName(locale); err != nil {
		return err
	}
	return stream(path, false, func(entry LocaleEntry) error { return visit(locale, entry) })
}

func streamDir[T any](dir, subdir string, optional bool, visit func(string, T) error) error {
	if err := CheckPath(dir); err != nil {
		return err
	}
	dir = filepath.Join(dir, subdir)
	entries, err := os.ReadDir(dir)
	if optional && errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	for _, entry := range entries {
		name, ok := strings.CutSuffix(entry.Name(), ".jsonl.gz")
		if !ok || entry.IsDir() {
			continue
		}
		if err := CheckName(name); err != nil {
			return err
		}
		if err := stream(filepath.Join(dir, entry.Name()), false, func(record T) error { return visit(name, record) }); err != nil {
			return err
		}
	}
	return nil
}

func streamAt[T any](dir, name string, optional bool, visit func(T) error) error {
	if err := CheckPath(dir); err != nil {
		return err
	}
	return stream(filepath.Join(dir, name), optional, visit)
}

func stream[T any](path string, optional bool, visit func(T) error) error {
	f, err := os.Open(path)
	if optional && errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer f.Close()
	var r io.Reader = f
	if strings.HasSuffix(path, ".gz") {
		gz, err := gzip.NewReader(f)
		if err != nil {
			return fmt.Errorf("%s: %w", path, err)
		}
		defer gz.Close()
		r = gz
	}
	s := bufio.NewScanner(r)
	s.Buffer(make([]byte, 64<<10), maxLine+2)
	for line := 1; s.Scan(); line++ {
		data := s.Bytes()
		if len(data) > maxLine {
			return fmt.Errorf("%s:%d: line exceeds 16 MiB", path, line)
		}
		data = bytes.TrimSpace(data)
		if len(data) == 0 {
			continue
		}
		if data[0] != '{' {
			return fmt.Errorf("%s:%d: expected a JSON object", path, line)
		}
		var record T
		if err := json.Unmarshal(data, &record); err != nil {
			return fmt.Errorf("%s:%d: %w", path, line, err)
		}
		if err := visit(record); err != nil {
			return fmt.Errorf("%s:%d: %w", path, line, err)
		}
	}
	if err := s.Err(); err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	return nil
}

var iconName = regexp.MustCompile(`^([a-z0-9_-]+)\.png$`)

// ReadIconsTar streams a tar file (or icons.tar in a dump directory). The entry
// reader is valid only during visit; a missing archive is allowed.
func ReadIconsTar(path string, visit func(key string, r io.Reader) error) error {
	if err := CheckPath(path); err != nil {
		return err
	}
	info, err := os.Stat(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if info.IsDir() {
		path = filepath.Join(path, "icons.tar")
	}
	f, err := os.Open(path)
	if errors.Is(err, os.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer f.Close()
	r := tar.NewReader(f)
	for {
		h, err := r.Next()
		if err == io.EOF {
			return nil
		}
		if err != nil {
			return fmt.Errorf("%s: %w", path, err)
		}
		match := iconName.FindStringSubmatch(h.Name)
		if (h.Typeflag != tar.TypeReg && h.Typeflag != tar.TypeRegA) || match == nil {
			return fmt.Errorf("%s: invalid icon entry %q", path, h.Name)
		}
		if err := visit(match[1], r); err != nil {
			return fmt.Errorf("%s:%s: %w", path, h.Name, err)
		}
	}
}
