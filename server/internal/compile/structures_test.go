package compile_test

import (
	"bytes"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"testing"

	"github.com/CaeliaEve/NeoNEI/server/internal/api"
	"github.com/CaeliaEve/NeoNEI/server/internal/compile"
	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

func TestCompileStructureModels(t *testing.T) {
	const (
		structureID = "sl:some.mod.TileClass"
		casingKey   = "b_0123456789abcdef"
		hatchKey    = "b_fedcba9876543210"
		missingKey  = "b_0000000000000000"
		vertices    = `[0,0,0,0.123456789012345678901,0,1,0,0,1,0,1,1,0,1,1,0,1,0,0,1]`
		structure   = `{
			"dimensions":[2,2,1],"controllerPos":[0,0,0],"totalBlocks":3,
			"controllerFacing":2,"maxTier":3,
			"channels":[{"name":"coil","min":1,"max":3},{"name":"glass","min":0,"max":2}],
			"variants":[{
				"tier":1,"dimensions":[1,2,1],"totalBlocks":2,"controllerPos":[0,0,0],
				"blockCounts":[{"item":"fixture:hatch@0","count":1},{"item":"fixture:controller@0","count":1}],
				"voxels":[0,0,0,1,0,1,0,2]
			},{
				"tier":3,"dimensions":[2,2,1],"totalBlocks":3,"controllerPos":[0,0,0],
				"blockCounts":[{"item":"fixture:casing@0","count":1},{"item":"fixture:hatch@0","count":1},{"item":"fixture:controller@0","count":1}],
				"voxels":[1,0,0,0,0,0,0,1,1,1,0,2]
			}],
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
				dump.DomainRecord{Domain: "structures", ID: structureID, Name: "StructureLib machine", Data: data, LinkedItems: []string{machineKey}},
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
			machine := entityID("i_", machineKey)
			page := must(catalog.ListDomain("structures", "SL:SOME.MOD.TILECLASS", machine, "", 1, 10))(t)
			if page.Total != 1 || len(page.Records) != 1 || page.Records[0].ID != structureID {
				t.Fatalf("structure search: %+v", page)
			}
			modern := must(catalog.GetDomainRecord("structures", structureID, ""))(t)
			if !slices.Equal(modern.LinkedItems, []string{machine}) || modern.Entities[machine].ID != machine {
				t.Fatalf("structure links: %+v", modern)
			}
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

func TestCompileMilestoneDDomains(t *testing.T) {
	opts := fixture(t)
	rows := []struct {
		domain, id, en, zh, pinyin, initials string
		data                                 json.RawMessage
	}{
		{"gt_small_ores", "Cassiterite", "Small Cassiterite Ore", "小型锡石矿", "xiaoxingxishikuang", "xxxsk", json.RawMessage(`{"levels":[5,55]}`)},
		{"tconstruct_materials", "steel", "Steel Tool Material", "钢制工具材料", "gangzhigongjucailiao", "gzgjcl", json.RawMessage(`{"durability":750}`)},
	}
	var english, chinese []dump.LocaleEntry
	for _, row := range rows {
		writeLines(t, opts.DumpDir, "domains/"+row.domain+".jsonl.gz", dump.DomainRecord{
			Domain: row.domain, ID: row.id, Name: row.en, Data: row.data, LinkedItems: []string{steelKey},
		})
		key := row.domain + ":" + row.id
		english = append(english, dump.LocaleEntry{Kind: "domain", Key: key, Name: row.en})
		chinese = append(chinese, dump.LocaleEntry{Kind: "domain", Key: key, Name: "§a" + row.zh, Tooltip: []string{"本地说明"}})
	}
	writeLines(t, opts.DumpDir, "locales/en_US.jsonl.gz", english...)
	writeLines(t, opts.DumpDir, "locales/zh_CN.jsonl.gz", chinese...)
	must(compile.Compile(opts))(t)
	catalog := must(store.OpenCatalog(opts.OutDir))(t)
	defer catalog.Close()
	handler := api.NewHandler(catalog)
	get := func(t *testing.T, path string, dst any) {
		t.Helper()
		res := httptest.NewRecorder()
		handler.ServeHTTP(res, httptest.NewRequest(http.MethodGet, path, nil))
		if res.Code != http.StatusOK {
			t.Fatalf("%s: status %d, %s", path, res.Code, res.Body.String())
		}
		check(t, json.Unmarshal(res.Body.Bytes(), dst))
	}
	steel := entityID("i_", steelKey)
	for _, row := range rows {
		t.Run(row.domain, func(t *testing.T) {
			detail := must(catalog.GetDomainRecord(row.domain, row.id, "zh_CN"))(t)
			if detail.Name != "§a"+row.zh || detail.PlainName != row.zh || detail.Locale != "zh_CN" ||
				!slices.Equal(detail.Tooltip, []string{"本地说明"}) || !bytes.Equal(detail.Data, row.data) ||
				!slices.Equal(detail.LinkedItems, []string{steel}) || detail.Entities[steel].PlainName != "钢锭" {
				t.Fatalf("compiled domain detail: %+v", detail)
			}
			for _, query := range []struct{ term, lang, name string }{
				{row.pinyin, "en_US", row.en}, {row.initials, "zh_CN", row.zh},
				{row.zh, "zh_CN", row.zh}, {row.en, "en_US", row.en},
			} {
				var result struct{ Domains store.DomainPage }
				get(t, "/api/v1/search?q="+url.QueryEscape(query.term)+"&lang="+query.lang, &result)
				if result.Domains.Total != 1 || len(result.Domains.Records) != 1 {
					t.Fatalf("search %q: %+v", query.term, result.Domains)
				}
				match := result.Domains.Records[0]
				if match.Domain != row.domain || match.ID != row.id || match.Locale != query.lang || match.PlainName != query.name {
					t.Fatalf("search %q: %+v", query.term, match)
				}
			}
		})
	}
	for _, lang := range []string{"zh_CN", "en_US"} {
		var item store.ItemDetail
		get(t, "/api/v1/items/"+steel+"?lang="+lang, &item)
		for _, row := range rows {
			wantName := row.en
			if lang == "zh_CN" {
				wantName = row.zh
			}
			if !slices.ContainsFunc(item.Domains, func(d store.DomainSummary) bool {
				return d.Domain == row.domain && d.ID == row.id && d.Locale == lang && d.PlainName == wantName
			}) {
				t.Errorf("missing %s %s reverse link: %+v", lang, row.domain, item.Domains)
			}
		}
	}
}

func TestCompileAspectIcons(t *testing.T) {
	opts := fixture(t)
	const aspectKey = "b_abcdef0123456789"
	iconImg := image.NewNRGBA(image.Rect(0, 0, 2, 2))
	iconImg.SetNRGBA(0, 0, color.NRGBA{R: 60, G: 212, B: 252, A: 255})
	writeIconTar(t, filepath.Join(opts.DumpDir, "block_textures.tar"), tarIcon{aspectKey, iconImg})
	writeLines(t, opts.DumpDir, "domains/tc4_aspects.jsonl.gz",
		dump.DomainRecord{Domain: "tc4_aspects", ID: "aqua", Name: "Aqua", Data: json.RawMessage(`{"tag":"aqua","color":"#3CD4FC","iconKey":"` + aspectKey + `"}`)},
		dump.DomainRecord{Domain: "tc4_aspects", ID: "ignis", Name: "Ignis", Data: json.RawMessage(`{"tag":"ignis","color":"#FF5A01"}`)},
	)
	must(compile.Compile(opts))(t)
	c := must(store.OpenCatalog(opts.OutDir))(t)
	defer c.Close()

	page := must(c.ListDomain("tc4_aspects", "", "", "en_US", 1, 10))(t)
	if len(page.Records) != 2 {
		t.Fatalf("got %d aspect records", len(page.Records))
	}
	if page.Records[0].ID != "aqua" || page.Records[0].IconAtlas == nil {
		t.Errorf("aqua missing compiled aspect icon: %+v", page.Records[0])
	}
	if page.Records[1].ID != "ignis" || page.Records[1].IconAtlas != nil || page.Records[1].Color != "#FF5A01" {
		t.Errorf("ignis should retain color fallback: %+v", page.Records[1])
	}
	detail := must(c.GetDomainRecord("tc4_aspects", "aqua", "en_US"))(t)
	if detail.IconAtlas == nil || detail.Color != "#3CD4FC" {
		t.Errorf("aqua detail missing compiled aspect icon: %+v", detail)
	}
}
