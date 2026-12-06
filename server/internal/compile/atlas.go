package compile

import (
	"bytes"
	"cmp"
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"

	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
)

const iconSize, atlasSide = 64, 2048
const cellsPerSide = atlasSide / iconSize
const cellsPerSheet = cellsPerSide * cellsPerSide
const maxAnimUniqueFrames = 128

type position struct{ atlas, x, y int }

// Keep the alpha channel even when every cell on a sheet is opaque.
type alphaSheet struct{ *image.NRGBA }

func (alphaSheet) Opaque() bool { return false }

func packAtlases(inputs []string, dir string, animations map[string]dump.SpriteAnimation, keyOrder map[string]int) (map[string]position, int, error) {
	if err := os.Mkdir(dir, 0755); err != nil {
		return nil, 0, err
	}
	positions := make(map[string]position)
	var sheet *image.NRGBA
	count, cell := 0, 0
	flush := func() error {
		if sheet == nil {
			return nil
		}
		f, err := os.Create(filepath.Join(dir, fmt.Sprintf("atlas-%03d.png", count)))
		if err != nil {
			return err
		}
		var output image.Image = sheet
		if sheet.Opaque() {
			output = alphaSheet{sheet}
		}
		if err := errors.Join(png.Encode(f, output), f.Close()); err != nil {
			return err
		}
		sheet = nil
		cell = 0
		count++
		return nil
	}
	addIcon := func(key string, r io.Reader) error {
		if _, exists := positions[key]; exists {
			return nil
		}
		icon, err := png.Decode(r)
		if err != nil {
			return err
		}
		if cell == cellsPerSheet {
			if err := flush(); err != nil {
				return err
			}
		}
		if sheet == nil {
			sheet = image.NewNRGBA(image.Rect(0, 0, atlasSide, atlasSide))
		}
		p := position{count, (cell % cellsPerSide) * iconSize, (cell / cellsPerSide) * iconSize}
		bounds := icon.Bounds()
		for y := range iconSize {
			for x := range iconSize {
				sheet.Set(p.x+x, p.y+y, icon.At(bounds.Min.X+(2*x+1)*bounds.Dx()/(2*iconSize), bounds.Min.Y+(2*y+1)*bounds.Dy()/(2*iconSize)))
			}
		}
		positions[key] = p
		cell++
		return nil
	}

	// Static icons stream straight into the atlas. Defer only frames so each
	// animation can reserve consecutive cells on one sheet.
	frameToBase := make(map[string]string)
	groupKeys := make(map[string][]string)
	for _, base := range slices.Sorted(maps.Keys(animations)) {
		anim := animations[base]
		if len(anim.Frames) < 2 || len(anim.Frames) != len(anim.FrameTimesMs) {
			continue
		}
		seen := make(map[string]bool)
		keys := make([]string, 0, min(maxAnimUniqueFrames, len(anim.Frames)))
		for _, key := range anim.Frames {
			if !seen[key] {
				seen[key] = true
				keys = append(keys, key)
			}
		}
		if !seen[base] {
			keys = append(keys, base)
		}
		if len(keys) > min(maxAnimUniqueFrames, cellsPerSheet) || slices.ContainsFunc(keys, func(key string) bool {
			_, claimed := frameToBase[key]
			return claimed
		}) {
			continue
		}
		groupKeys[base] = keys
		for _, key := range keys {
			frameToBase[key] = base
		}
	}
	pending := make(map[string]map[string][]byte)
	visit := func(key string, r io.Reader) error {
		base, animated := frameToBase[key]
		if !animated {
			return addIcon(key, r)
		}
		group := pending[base]
		if group == nil {
			group = make(map[string][]byte)
			pending[base] = group
		}
		if _, exists := group[key]; exists {
			return nil
		}
		raw, err := io.ReadAll(r)
		if err != nil {
			return err
		}
		group[key] = raw
		return nil
	}
	for _, input := range inputs {
		if err := dump.ReadIconsTar(input, visit); err != nil {
			return positions, count, err
		}
	}
	pendingBases := slices.Collect(maps.Keys(pending))
	slices.SortFunc(pendingBases, func(a, b string) int {
		oa, oka := keyOrder[a]
		ob, okb := keyOrder[b]
		if oka != okb {
			if oka {
				return -1
			}
			return 1
		}
		if oa != ob {
			return cmp.Compare(oa, ob)
		}
		return strings.Compare(a, b)
	})
	for _, base := range pendingBases {
		group := pending[base]
		if sheet != nil && cell+len(group) > cellsPerSheet {
			if err := flush(); err != nil {
				return positions, count, err
			}
		}
		for _, key := range groupKeys[base] {
			if raw, exists := group[key]; exists {
				if err := addIcon(key, bytes.NewReader(raw)); err != nil {
					return positions, count, fmt.Errorf("%s.png: %w", key, err)
				}
			}
		}
		delete(pending, base)
	}
	err := flush()
	return positions, count, err
}
