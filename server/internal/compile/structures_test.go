package compile_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"github.com/CaeliaEve/NeoNEI/server/internal/compile"
	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

func TestCompileStructureModels(t *testing.T) {
	const (
		casingKey  = "b_0123456789abcdef"
		hatchKey   = "b_fedcba9876543210"
		missingKey = "b_0000000000000000"
		vertices   = `[0,0,0,0.123456789012345678901,0,1,0,0,1,0,1,1,0,1,1,0,1,0,0,1]`
		structure  = `{
			"dimensions":[2,2,1],"controllerPos":[0,0,0],
			"palette":["fixture:casing@0","fixture:controller@0","fixture:hatch@0","fixture:empty@0"],
			"voxels":[0,1,0,0,0,0,0,1,1,0,0,2],"voxelsTruncated":false,
			"extra":{"long":9223372036854775807,"t":"untouched"},
			"models":[[
				{"p":0,"q":` + vertices + `,"c":4294967295%s},
				{"p":0,"q":` + vertices + `,"extra":{"weight":1e-400}%s}
			],null,[{"p":1,"q":` + vertices + `,"vc":[1,2,3,4]%s}],[]]
		}`
		legacy = `{"voxels":[0,0,0,0],"palette":["fixture:casing@0"],"extra":9223372036854775807}`
	)
	data := json.RawMessage(fmt.Sprintf(structure,
		`,"t":"`+casingKey+`"`, `,"t":"`+missingKey+`"`, `,"t":"`+hatchKey+`"`))
	var compactData bytes.Buffer
	check(t, json.Compact(&compactData, data))
	decode := func(t *testing.T, raw []byte) any {
		t.Helper()
		decoder := json.NewDecoder(bytes.NewReader(raw))
		decoder.UseNumber()
		var value any
		check(t, decoder.Decode(&value))
		return value
	}

	for _, name := range []string{"archive present", "archive absent", "archive path is a directory"} {
		t.Run(name, func(t *testing.T) {
			opts := fixture(t)
			archive := filepath.Join(opts.DumpDir, "block_textures.tar")
			green := color.NRGBA{G: 127, A: 255}
			pink := color.NRGBA{R: 200, B: 75, A: 128}
			casing := image.NewNRGBA(image.Rect(0, 0, 2, 1))
			casing.SetNRGBA(0, 0, green)
			casing.SetNRGBA(1, 0, pink)
			hatch := image.NewNRGBA(image.Rect(0, 0, 1, 1))
			hatch.SetNRGBA(0, 0, color.NRGBA{R: 255, G: 255, A: 255})
			if name == "archive path is a directory" {
				check(t, os.Mkdir(archive, 0755))
				archive = filepath.Join(archive, "icons.tar")
			}
			if name != "archive absent" {
				writeIconTar(t, archive, tarIcon{"i_steel", hatch}, tarIcon{casingKey, casing}, tarIcon{hatchKey, hatch}, tarIcon{casingKey, hatch})
			}
			writeLines(t, opts.DumpDir, "domains/structures.jsonl.gz",
				dump.DomainRecord{Domain: "structures", ID: "modern", Data: data},
				dump.DomainRecord{Domain: "structures", ID: "legacy", Data: json.RawMessage(legacy)})
			writeLines(t, opts.DumpDir, "domains/other.jsonl.gz",
				dump.DomainRecord{Domain: "other", ID: "record", Data: data})

			res := must(compile.Compile(opts))(t)
			catalog := must(store.OpenCatalog(opts.OutDir))(t)
			defer catalog.Close()
			wantIcons, casingRef, hatchRef := 2, "", ""
			if name == "archive present" {
				wantIcons = 4
				casingRef, hatchRef = `,"a":[0,128,0]`, `,"a":[0,192,0]`
			}
			meta := must(catalog.Meta())(t)
			if res.Counts.Icons != wantIcons || meta.Counts.Icons != wantIcons || res.AtlasCount != 1 {
				t.Fatalf("expected %d unique sprites on one sheet; got %d sprites, %d in metadata, and %d sheets",
					wantIcons, res.Counts.Icons, meta.Counts.Icons, res.AtlasCount)
			}
			modern := must(catalog.GetDomainRecord("structures", "modern", ""))(t)
			want := fmt.Sprintf(structure, casingRef, "", hatchRef)
			if !reflect.DeepEqual(decode(t, modern.Data), decode(t, []byte(want))) {
				t.Fatalf("structure data:\n got %s\nwant %s", modern.Data, want)
			}
			old := must(catalog.GetDomainRecord("structures", "legacy", ""))(t)
			if string(old.Data) != legacy {
				t.Errorf("structure without models changed: %s", old.Data)
			}
			other := must(catalog.GetDomainRecord("other", "record", ""))(t)
			if !bytes.Equal(other.Data, compactData.Bytes()) {
				t.Errorf("non-structure domain changed: %s", other.Data)
			}

			if name == "archive present" {
				atlasFile := filepath.Join(res.SnapshotDir, "atlases", "atlas-000.png")
				atlas := must(os.ReadFile(atlasFile))(t)
				img := must(png.Decode(bytes.NewReader(atlas)))(t)
				if img.Bounds() != image.Rect(0, 0, 2048, 2048) {
					t.Fatalf("atlas bounds: %v", img.Bounds())
				}
				for _, pixel := range []struct {
					x, y int
					want color.NRGBA
				}{
					{0, 0, color.NRGBA{R: 120, G: 75, B: 30, A: 128}}, // The primary icon wins a duplicate key.
					{128, 0, green}, {159, 63, green}, {160, 0, pink}, {191, 63, pink},
					{192, 63, hatch.NRGBAAt(0, 0)},
				} {
					if got := color.NRGBAModel.Convert(img.At(pixel.x, pixel.y)); got != pixel.want {
						t.Errorf("atlas pixel (%d,%d): got %v, want %v", pixel.x, pixel.y, got, pixel.want)
					}
				}
			}
		})
	}
}
