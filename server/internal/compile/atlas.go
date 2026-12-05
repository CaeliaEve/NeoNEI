package compile

import (
	"errors"
	"fmt"
	"image"
	"image/png"
	"io"
	"os"
	"path/filepath"

	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
)

const iconSize, atlasSide = 64, 2048
const cellsPerSide = atlasSide / iconSize

type position struct{ atlas, x, y int }

// Keep the alpha channel even when every cell on a sheet is opaque.
type alphaSheet struct{ *image.NRGBA }

func (alphaSheet) Opaque() bool { return false }

func packAtlases(inputs []string, dir string) (map[string]position, int, error) {
	if err := os.Mkdir(dir, 0755); err != nil {
		return nil, 0, err
	}
	positions := make(map[string]position)
	var sheet *image.NRGBA
	count := 0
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
		cell := len(positions) % (cellsPerSide * cellsPerSide)
		if cell == 0 {
			if err := flush(); err != nil {
				return err
			}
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
		return nil
	}
	for _, input := range inputs {
		if err := dump.ReadIconsTar(input, addIcon); err != nil {
			return positions, count, err
		}
	}
	err := flush()
	return positions, count, err
}
