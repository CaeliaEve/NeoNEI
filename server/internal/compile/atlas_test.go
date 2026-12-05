package compile

import (
	"archive/tar"
	"bytes"
	"fmt"
	"image"
	"image/png"
	"os"
	"path/filepath"
	"testing"

	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
)

func TestPackAtlasesKeepsAnimationOnOneSheet(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "icons.tar")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	var tile bytes.Buffer
	if err := png.Encode(&tile, image.NewNRGBA(image.Rect(0, 0, 1, 1))); err != nil {
		t.Fatal(err)
	}
	tw := tar.NewWriter(f)
	write := func(key string) {
		t.Helper()
		if err := tw.WriteHeader(&tar.Header{Name: key + ".png", Mode: 0644, Size: int64(tile.Len())}); err != nil {
			t.Fatal(err)
		}
		if _, err := tw.Write(tile.Bytes()); err != nil {
			t.Fatal(err)
		}
	}
	write("z_anim_f01")
	write("a_anim_f02")
	for i := range cellsPerSheet - 1 {
		write(fmt.Sprintf("static_%04d", i))
	}
	for _, key := range []string{"a_anim_f01", "z_anim", "a_anim", "a_anim_f01"} {
		write(key)
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	positions, count, err := packAtlases([]string{path}, filepath.Join(dir, "atlases"), map[string]dump.SpriteAnimation{
		"a_anim": {Frames: []string{"a_anim", "a_anim_f01", "a_anim_f01", "a_anim_f02"}, FrameTimesMs: []int{20, 40, 60, 80}},
		"z_anim": {Frames: []string{"z_anim", "z_anim_f01"}, FrameTimesMs: []int{50, 70}},
	})
	if err != nil {
		t.Fatal(err)
	}
	if count != 2 || len(positions) != cellsPerSheet+4 {
		t.Fatalf("got %d positions on %d sheets", len(positions), count)
	}
	last := fmt.Sprintf("static_%04d", cellsPerSheet-2)
	if got := positions[last]; got != (position{0, atlasSide - 2*iconSize, atlasSide - iconSize}) {
		t.Errorf("last static tile: %+v", got)
	}
	// The first animation cannot fit in sheet zero's single free cell.
	for i, key := range []string{"a_anim", "a_anim_f01", "a_anim_f02", "z_anim", "z_anim_f01"} {
		if got := positions[key]; got != (position{1, i * iconSize, 0}) {
			t.Errorf("frame %s: %+v, want sheet 1 cell %d", key, got, i)
		}
	}
}
