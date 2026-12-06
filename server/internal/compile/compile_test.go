package compile_test

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/CaeliaEve/NeoNEI/server/internal/compile"
	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

const (
	steelKey     = "gregtech:gt.metaitem.01@11035#0123456789abcdef"
	plateKey     = "gregtech:gt.metaitem.01@17035"
	machineKey   = "Example Mod:machine:assembler@32767"
	containerKey = "minecraft:bucket@0"
	fluidKey     = "fluid:molten.steel"
	missing      = "missing:component@0"
	assembler    = "gt.recipe.assembler"
)

func TestCompileCatalog(t *testing.T) {
	opts := fixture(t)
	res := must(compile.Compile(opts))(t)
	c := must(store.OpenCatalog(opts.OutDir))(t)
	t.Cleanup(func() { check(t, c.Close()) })
	steel, plate := entityID("i_", steelKey), entityID("i_", plateKey)
	machine, container, fluid := entityID("i_", machineKey), entityID("i_", containerKey), entityID("f_", fluidKey)

	t.Run("metadata and search", func(t *testing.T) {
		m := must(c.Meta())(t)
		if c.CatalogID() != res.CatalogID || m.CatalogID != res.CatalogID || m.Environment.MCVersion != "1.7.10" ||
			m.DefaultLocale != "en_US" || !slices.Equal(m.Locales, []string{"en_US", "zh_CN"}) || !slices.Equal(res.Locales, m.Locales) ||
			m.Counts != res.Counts || m.Counts != (dump.Counts{Items: 4, Fluids: 1, OreGroups: 2, Groups: 1, Categories: 3, Recipes: 3, Domains: 2, Locales: 8, Icons: 2, Diagnostics: 1}) ||
			m.DiagnosticCount != 1 || len(m.Mods) != 3 || m.Mods[1] != (store.ModSummary{ModID: "gregtech", Items: 2, Fluids: 1}) {
			t.Fatalf("metadata: %+v; compile: %+v", m, res)
		}
		for _, tt := range []struct{ q, lang string }{
			{"钢锭", "zh_CN"}, {"锭", "zh_CN"}, {"gangding", "zh_CN"}, {"gd", "zh_CN"},
			{"steel", "missing"}, {"gregtech:gt.metaitem", "zh_CN"}, {"ingotSteel", "en_US"},
		} {
			p := must(c.SearchItems(store.ItemQuery{Q: tt.q, Lang: tt.lang, Kind: "item", Mod: "gregtech", Ore: "ingotSteel", Group: "gt.ingot"}))(t)
			if p.Total != 1 || len(p.Items) != 1 || p.Items[0].ID != steel {
				t.Errorf("search %q: %+v", tt.q, p)
			}
		}
		for _, q := range []store.ItemQuery{
			{Q: "锭钢", Lang: "zh_CN"}, {Q: "gangding", Lang: "en_US"}, {Q: "ingotSteel", Mod: "minecraft"},
			{Q: "ingotSteel", Group: "missing"}, {Q: "ingotSteel", Ore: "missing"}, {Q: "ingotSteel", Kind: "fluid"}, {Q: `"*:(`},
		} {
			if p := must(c.SearchItems(q))(t); p.Total != 0 {
				t.Errorf("unwanted match for %+v: %+v", q, p)
			}
		}
		p := must(c.SearchItems(store.ItemQuery{Q: "钢锭", Lang: "zh_CN"}))(t)
		if p.Total != 1 || len(p.Items) != 1 || p.Items[0].ID != steel {
			t.Fatalf("Chinese substring crossed a word boundary: %+v", p)
		}
		p = must(c.SearchItems(store.ItemQuery{Q: "gregtech:gt.metaitem", Kind: "all", Sort: "nei", Page: 2, Limit: 1}))(t)
		if p.Total != 2 || len(p.Items) != 1 || p.Items[0].ID != plate {
			t.Fatalf("registry pagination: %+v", p)
		}
		p = must(c.SearchItems(store.ItemQuery{Q: "minecraft:bucket"}))(t)
		if p.Total != 1 || p.Items[0].ID != container {
			t.Fatalf("untranslated search: %+v", p)
		}
		p = must(c.SearchItems(store.ItemQuery{Q: "molten.steel", Kind: "fluid"}))(t)
		if p.Total != 1 || p.Items[0].ID != fluid {
			t.Fatalf("fluid search: %+v", p)
		}
	})

	t.Run("item and fluid details", func(t *testing.T) {
		v := must(c.GetItem(steel, "zh_CN"))(t)
		if v.Meta != 11035 || v.Durability != -5 || v.Name != "§a钢锭" || v.PlainName != "钢锭" || v.Locale != "zh_CN" ||
			!strings.Contains(string(v.NBT), `"value":9223372036854775807`) || !slices.Equal(v.Tooltip, []string{"Fe", "§7熔点"}) ||
			!slices.Equal(v.Ores, []string{"ingotSteel", "metalSteel"}) || len(v.Domains) != 2 {
			t.Fatalf("steel: %+v, NBT: %s", v, v.NBT)
		}
		v = must(c.GetItem(machine, "zh_CN"))(t)
		if v.Meta != 32767 || v.Name != "Assembler" || v.Locale != "en_US" || v.Registry != "Example Mod:machine:assembler" {
			t.Fatalf("machine: %+v", v)
		}
		v = must(c.GetItem(fluid, "en_US"))(t)
		if v.Kind != "fluid" || v.Viscosity != -3000 || v.Density != -200 || !v.IsGas || v.Name != "熔融钢" || v.Locale != "zh_CN" {
			t.Fatalf("fluid: %+v", v)
		}
		v = must(c.GetItem(container, "zh_CN"))(t)
		if v.Name != "minecraft:bucket" || v.Locale != "" {
			t.Fatalf("registry fallback: %+v", v)
		}
		if _, err := c.GetItem("missing", "en_US"); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("missing item: %v", err)
		}
	})

	t.Run("recipes and categories", func(t *testing.T) {
		cats := must(c.ListCategories("zh_CN"))(t)
		if len(cats) != 3 || cats[0].ID != assembler || cats[0].Name != "组装机" || cats[0].RecipeCount != 1 ||
			!slices.Equal(cats[0].Catalysts, []string{machine}) || cats[1].Name != cats[1].ID || cats[2].Adapter != "generic" {
			t.Fatalf("categories: %+v", cats)
		}
		p := must(c.ItemRecipes(steel, "use", assembler, "zh_CN", 1, 1, store.RecipeFilters{}))(t)
		if p.Total != 1 || len(p.Recipes) != 1 || len(p.Categories) != 2 || p.Categories[0].RecipeCount != 1 || p.Categories[1].RecipeCount != 1 {
			t.Fatalf("used by category: %+v", p)
		}
		r := p.Recipes[0]
		if len(r.ID) != 18 || !strings.HasPrefix(r.ID, "r_") || r.Order != 7 || r.Adapter != "gt5u" || r.EUPerTick == nil || *r.EUPerTick != 30 ||
			r.Inputs[0].Choices[0].Returns[0].Key != container || r.Inputs[1].Choices[0].Key != fluid || r.Inputs[2].Choices[0].Key != missing || r.Outputs[0].Key != plate {
			t.Fatalf("GT recipe: %+v", r)
		}
		for _, id := range []string{steel, plate, fluid, machine, container, missing} {
			if p.Entities[id].ID != id {
				t.Errorf("recipe entity %q not hydrated: %+v", id, p.Entities)
			}
		}
		detail := must(c.GetRecipe(r.ID, "zh_CN"))(t)
		if detail.Category.ID != assembler || detail.Entities[steel].PlainName != "钢锭" || detail.Entities[machine].Name != "Assembler" {
			t.Fatalf("recipe detail: %+v", detail)
		}
		p = must(c.ItemRecipes(steel, "produce", "", "en_US", 1, 10, store.RecipeFilters{}))(t)
		if p.Total != 1 || p.Recipes[0].Adapter != "generic" || p.Entities[fluid].ID != fluid {
			t.Fatalf("produces steel: %+v", p)
		}
		p = must(c.ItemRecipes(plate, "produce", "", "en_US", 2, 1, store.RecipeFilters{}))(t)
		if p.Total != 2 || len(p.Recipes) != 1 || p.Recipes[0].Adapter != "vanilla" || p.Recipes[0].Grid.Cells[1] != nil {
			t.Fatalf("produces plate: %+v", p)
		}
		p = must(c.ItemRecipes(container, "produce", "", "en_US", 1, 10, store.RecipeFilters{}))(t)
		if p.Total != 1 || p.Recipes[0].ID != r.ID {
			t.Fatalf("returns container: %+v", p)
		}
		if _, err := c.GetRecipe("missing", "en_US"); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("missing recipe: %v", err)
		}
	})

	t.Run("domains and atlas", func(t *testing.T) {
		for _, tt := range []struct{ domain, q, id string }{{"gt_materials", "钢", "Steel"}, {"gt_circuits", "lv", "Basic"}} {
			p := must(c.ListDomain(tt.domain, tt.q, steel, "zh_CN", 1, 10))(t)
			if p.Total != 1 || len(p.Records) != 1 || p.Records[0].ID != tt.id {
				t.Fatalf("domain page: %+v", p)
			}
			d := must(c.GetDomainRecord(tt.domain, tt.id, "zh_CN"))(t)
			if !slices.Equal(d.LinkedItems, []string{steel}) || d.Entities[steel].PlainName != "钢锭" || string(d.Data) != `{"tier":1}` {
				t.Fatalf("domain detail: %+v", d)
			}
		}
		if _, err := c.GetDomainRecord("gt_materials", "missing", "zh_CN"); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("missing domain record: %v", err)
		}
		v := must(c.GetItem(steel, "en_US"))(t)
		cats := must(c.ListCategories("en_US"))(t)
		if res.AtlasCount != 1 || v.IconAtlas == nil || *v.IconAtlas != 0 || v.IconX == nil || v.IconY == nil ||
			cats[0].IconX == nil || *cats[0].IconX != 64 || cats[0].IconY == nil {
			t.Fatalf("atlas positions: %+v; %+v", v.Icon, cats[0].Icon)
		}
		f := must(os.Open(filepath.Join(c.AtlasDir(), "atlas-000.png")))(t)
		defer f.Close()
		img := must(png.Decode(f))(t)
		if img.Bounds() != image.Rect(0, 0, 2048, 2048) {
			t.Fatalf("atlas bounds: %v", img.Bounds())
		}
		for _, pixel := range []struct {
			x, y int
			want color.NRGBA
		}{
			{*v.IconX, *v.IconY, color.NRGBA{R: 120, G: 75, B: 30, A: 128}},
			{*cats[0].IconX, *cats[0].IconY, color.NRGBA{R: 255, A: 255}},
			{*cats[0].IconX + 63, *cats[0].IconY + 63, color.NRGBA{B: 255, A: 255}},
		} {
			if got := color.NRGBAModel.Convert(img.At(pixel.x, pixel.y)); got != pixel.want {
				t.Errorf("pixel (%d,%d): %v, want %v", pixel.x, pixel.y, got, pixel.want)
			}
		}
	})

	t.Run("atomic failure and replacement", func(t *testing.T) {
		pointer := filepath.Join(opts.OutDir, "current.json")
		before := must(os.ReadFile(pointer))(t)
		recipes := filepath.Join(opts.DumpDir, "recipes.jsonl.gz")
		original := must(os.ReadFile(recipes))(t)
		writeGzip(t, recipes, []byte("{bad json}\n"))
		if _, err := compile.Compile(opts); err == nil || !strings.Contains(err.Error(), "recipes.jsonl.gz:1") {
			t.Fatalf("corrupt compile: %v", err)
		}
		if after := must(os.ReadFile(pointer))(t); !bytes.Equal(before, after) {
			t.Fatal("failed compile modified current.json")
		}
		if entries := must(os.ReadDir(filepath.Join(opts.OutDir, "snapshots")))(t); len(entries) != 1 || entries[0].Name() != res.CatalogID {
			t.Fatalf("staging directory leaked: %v", entries)
		}
		if _, err := os.Stat(pointer + ".tmp"); !errors.Is(err, os.ErrNotExist) {
			t.Fatalf("temporary pointer: %v", err)
		}
		check(t, os.WriteFile(recipes, original, 0644))
		// A crashed publish may leave its pointer temp behind.
		for _, path := range []string{pointer + ".tmp", filepath.Join(opts.OutDir, "current-crashed.json.tmp")} {
			check(t, os.WriteFile(path, []byte("stale"), 0644))
		}
		next := must(compile.Compile(opts))(t)
		newer := must(store.OpenCatalog(opts.OutDir))(t)
		defer newer.Close()
		if next.CatalogID == res.CatalogID || newer.CatalogID() != next.CatalogID || next.Counts != res.Counts {
			t.Fatalf("replacement: %+v", next)
		}
		if v := must(c.GetItem(steel, "zh_CN"))(t); v.PlainName != "钢锭" {
			t.Fatalf("previous open snapshot: %+v", v)
		}
		p := must(newer.ItemRecipes(steel, "use", assembler, "en_US", 1, 1, store.RecipeFilters{}))(t)
		old := must(c.ItemRecipes(steel, "use", assembler, "en_US", 1, 1, store.RecipeFilters{}))(t)
		if p.Recipes[0].ID != old.Recipes[0].ID {
			t.Fatal("recipe ID changed across snapshots")
		}
	})
}

func TestP1CatalogQueries(t *testing.T) {
	opts := fixture(t)
	writeLines(t, opts.DumpDir, "domains/genetics_species.jsonl.gz",
		dump.DomainRecord{Domain: "genetics_species", ID: "bee:steel", Name: "§a钢锭蜂", LinkedItems: []string{steelKey, steelKey}},
		dump.DomainRecord{Domain: "genetics_species", ID: "bee:steel", Name: "Duplicate ignored"},
		dump.DomainRecord{Domain: "genetics_species", ID: "bee:flower", Name: "Flower", SearchText: "温暖 潮湿", LinkedItems: []string{plateKey}})
	must(compile.Compile(opts))(t)
	c := must(store.OpenCatalog(opts.OutDir))(t)
	defer c.Close()
	steel, plate := entityID("i_", steelKey), entityID("i_", plateKey)
	t.Run("domain counts deduplicate and sort", func(t *testing.T) {
		got := must(c.ListDomains())(t)
		want := []struct {
			domain string
			count  int
		}{{"genetics_species", 2}, {"gt_circuits", 1}, {"gt_materials", 1}}
		if len(got) != len(want) {
			t.Fatalf("counts: %+v", got)
		}
		for i, w := range want {
			if got[i].Domain != w.domain || got[i].Count != w.count {
				t.Fatalf("counts[%d]: %+v, want %+v", i, got[i], w)
			}
		}
		if got[2].IconAtlas == nil {
			t.Fatalf("gt_materials missing representative icon: %+v", got[2])
		}
	})
	t.Run("domain pinyin from name and search text", func(t *testing.T) {
		for _, tc := range []struct{ q, id string }{
			{"gangdingfeng", "bee:steel"}, {"GDF", "bee:steel"}, {"钢锭", "bee:steel"}, {"BEE:STEEL", "bee:steel"},
			{"WENNUAN", "bee:flower"}, {"wncs", "bee:flower"}, {"fLoWeR", "bee:flower"},
		} {
			got := must(c.ListDomain("genetics_species", tc.q, "", "zh_CN", 1, 10))(t)
			if got.Total != 1 || len(got.Records) != 1 || got.Records[0].ID != tc.id {
				t.Errorf("%s: %+v", tc.q, got)
			}
		}
		for _, q := range []string{"%", "_", "' OR 1=1 --"} {
			got := must(c.ListDomain("genetics_species", q, "", "", 1, 10))(t)
			if got.Total != 0 {
				t.Errorf("literal %s: %+v", q, got)
			}
		}
		got := must(c.ListDomain("genetics_species", "gdf", plate, "", 1, 10))(t)
		if got.Total != 0 {
			t.Fatalf("combined item filter: %+v", got)
		}
		got = must(c.ListDomain("genetics_species", "gdf", steel, "", 2, 1))(t)
		if got.Total != 1 || got.Records == nil || len(got.Records) != 0 {
			t.Fatalf("pagination: %+v", got)
		}
	})
	t.Run("summary counts duplicate choices and returned containers once", func(t *testing.T) {
		for _, tc := range []struct {
			key, prefix  string
			produce, use int
		}{
			{steelKey, "i_", 1, 2}, {plateKey, "i_", 2, 0}, {machineKey, "i_", 0, 0},
			{containerKey, "i_", 1, 0}, {fluidKey, "f_", 0, 2},
		} {
			got := must(c.GetItem(entityID(tc.prefix, tc.key), "zh_CN"))(t)
			if got.RecipeSummary != (store.ItemRecipeSummary{ProduceCount: tc.produce, UseCount: tc.use}) {
				t.Errorf("%s: %+v", tc.key, got.RecipeSummary)
			}
		}
	})
	t.Run("item filters and facets", func(t *testing.T) {
		for _, tc := range []struct {
			filter        store.RecipeFilters
			total, facets int
		}{
			{store.RecipeFilters{}, 3, 3}, {store.RecipeFilters{Adapter: "gt5u"}, 1, 1},
			{store.RecipeFilters{VoltageTier: "LV"}, 1, 1}, {store.RecipeFilters{Adapter: "gt5u", VoltageTier: "LV"}, 1, 1},
			{store.RecipeFilters{Adapter: "generic", VoltageTier: "LV"}, 0, 0},
			{store.RecipeFilters{Adapter: "absent"}, 0, 0}, {store.RecipeFilters{VoltageTier: "HV"}, 0, 0},
		} {
			got := must(c.ItemRecipes(steel, "", "", "zh_CN", 1, 10, tc.filter))(t)
			if got.Total != tc.total || len(got.Recipes) != tc.total || len(got.Categories) != tc.facets || got.Recipes == nil || got.Entities == nil {
				t.Errorf("%+v: %+v", tc.filter, got)
			}
		}
		got := must(c.ItemRecipes(steel, "use", "crafting", "", 1, 10, store.RecipeFilters{Adapter: "gt5u"}))(t)
		if got.Total != 0 || len(got.Categories) != 1 || got.Categories[0].RecipeCount != 1 {
			t.Fatalf("facet filters: %+v", got)
		}
		got = must(c.ItemRecipes(steel, "use", assembler, "", 2, 1, store.RecipeFilters{VoltageTier: "LV"}))(t)
		if got.Total != 1 || len(got.Recipes) != 0 {
			t.Fatalf("filtered pagination: %+v", got)
		}
	})
	t.Run("category recipes hydrate and localize", func(t *testing.T) {
		got := must(c.CategoryRecipes(assembler, "zh_CN", store.RecipeFilters{VoltageTier: "LV"}, 1, 10))(t)
		if got.Total != 1 || len(got.Recipes) != 1 || got.Category.Name != "组装机" || got.Category.RecipeCount != 1 ||
			got.Entities[steel].PlainName != "钢锭" || got.Entities[entityID("i_", machineKey)].Name != "Assembler" ||
			got.Entities[entityID("i_", containerKey)].ID == "" || got.Entities[missing].ID == "" {
			t.Fatalf("category recipes: %+v", got)
		}
		for _, filters := range []store.RecipeFilters{{VoltageTier: "HV"}, {Adapter: "generic"}} {
			empty := must(c.CategoryRecipes(assembler, "zh_CN", filters, 1, 10))(t)
			if empty.Total != 0 || empty.Recipes == nil || len(empty.Recipes) != 0 || empty.Category.RecipeCount != 1 {
				t.Fatalf("empty: %+v", empty)
			}
		}
		if _, err := c.CategoryRecipes("absent", "", store.RecipeFilters{}, 1, 10); !errors.Is(err, store.ErrNotFound) {
			t.Fatalf("missing category: %v", err)
		}
	})
}

func TestSearchRelevance(t *testing.T) {
	opts := fixture(t)
	writeLines(t, opts.DumpDir, "items.jsonl.gz",
		dump.Item{Key: steelKey, Registry: "gregtech:steel", NEIOrder: 99},
		dump.Item{Key: plateKey, Registry: "botania:steel", NEIOrder: 1},
		dump.Item{Key: machineKey, Registry: "example:steel", NEIOrder: 2})
	writeLines(t, opts.LocaleInputs[1], "locales/zh_CN.jsonl.gz",
		dump.LocaleEntry{Kind: "item", Key: steelKey, Name: "§a钢锭"},
		dump.LocaleEntry{Kind: "item", Key: plateKey, Name: "魔力钢锭"},
		dump.LocaleEntry{Kind: "item", Key: machineKey, Name: "钢锭模具"})
	must(compile.Compile(opts))(t)
	c := must(store.OpenCatalog(opts.OutDir))(t)
	defer c.Close()
	for _, query := range []string{"钢锭", "gangding", "gd"} {
		for _, sort := range []string{"", "relevance", "nei"} {
			t.Run(query+"/"+sort, func(t *testing.T) {
				p := must(c.SearchItems(store.ItemQuery{Q: query, Lang: "zh_CN", Sort: sort}))(t)
				want := entityID("i_", steelKey)
				if sort == "nei" {
					want = entityID("i_", machineKey)
					if query == "钢锭" {
						want = entityID("i_", plateKey)
					}
				}
				if p.Total < 2 || len(p.Items) < 2 || p.Items[0].ID != want {
					t.Fatalf("ranking: %+v, want first %s", p, want)
				}
			})
		}
	}
	for _, kind := range []string{"item", "fluid", "all"} {
		p := must(c.SearchItems(store.ItemQuery{Kind: kind, Sort: "relevance"}))(t)
		want := map[string]int{"item": 3, "fluid": 1, "all": 4}[kind]
		if p.Total != want || len(p.Items) != want {
			t.Fatalf("browse %s: %+v", kind, p)
		}
	}
}

func TestDomainLocales(t *testing.T) {
	opts := fixture(t)
	writeLines(t, opts.DumpDir, "domains/structures.jsonl.gz",
		dump.DomainRecord{Domain: "structures", ID: "1000", Name: "Electric Blast Furnace", LinkedItems: []string{steelKey}},
		dump.DomainRecord{Domain: "structures", ID: "1001", Name: "Old Machine"})
	translations := filepath.Join(t.TempDir(), "zh_CN.jsonl.gz")
	writeLines(t, filepath.Dir(translations), filepath.Base(translations),
		dump.LocaleEntry{Kind: "domain", Key: "structures:1000", Name: "§a电力高炉", Tooltip: []string{"需要线圈"}},
		dump.LocaleEntry{Kind: "domain", Key: "structures:missing", Name: "orphan"})
	writeLines(t, opts.DumpDir, "locales/en_US.jsonl.gz",
		dump.LocaleEntry{Kind: "domain", Key: "structures:1000", Name: "Electric Blast Furnace", Tooltip: []string{"Requires coils"}})
	opts.LocaleInputs = append(opts.LocaleInputs, translations)
	must(compile.Compile(opts))(t)
	s := must(store.OpenCatalog(opts.OutDir))(t)
	t.Cleanup(func() { check(t, s.Close()) })

	for _, q := range []string{"电力高炉", "DIANLIGAOLU", "dlgl", "electric blast furnace", "1000", "需要线圈", "requires COILS"} {
		page := must(s.ListDomain("structures", q, entityID("i_", steelKey), "zh_CN", 1, 10))(t)
		if page.Total != 1 || len(page.Records) != 1 || page.Records[0].PlainName != "电力高炉" ||
			page.Records[0].Name != "§a电力高炉" || page.Records[0].Locale != "zh_CN" ||
			!slices.Equal(page.Records[0].Tooltip, []string{"需要线圈"}) {
			t.Errorf("%q: %+v", q, page)
		}
	}
	english := must(s.ListDomain("structures", "dlgl", "", "en_US", 1, 10))(t)
	if english.Total != 1 || english.Records[0].Name != "Electric Blast Furnace" || english.Records[0].Locale != "en_US" {
		t.Fatalf("match another locale without changing display: %+v", english)
	}
	if page := must(s.ListDomain("", "orphan", "", "zh_CN", 1, 10))(t); page.Total != 0 {
		t.Fatalf("orphan translation: %+v", page)
	}
	d := must(s.GetDomainRecord("structures", "1000", "zh_CN"))(t)
	if d.PlainName != "电力高炉" || d.Locale != "zh_CN" || d.Entities[entityID("i_", steelKey)].PlainName != "钢锭" {
		t.Fatalf("detail: %+v", d)
	}
	i := must(s.GetItem(entityID("i_", steelKey), "zh_CN"))(t)
	if !slices.ContainsFunc(i.Domains, func(d store.DomainSummary) bool {
		return d.Domain == "structures" && d.ID == "1000" && d.Locale == "zh_CN" && d.PlainName == "电力高炉"
	}) {
		t.Fatalf("linked domains: %+v", i.Domains)
	}
	old := must(s.GetDomainRecord("structures", "1001", "zh_CN"))(t)
	if old.Name != "Old Machine" || old.PlainName != old.Name || old.Locale != "" || old.Tooltip == nil || len(old.Tooltip) != 0 {
		t.Fatalf("old dump fallback: %+v", old)
	}
}

func TestSupplementalDiagnostics(t *testing.T) {
	for _, shared := range []bool{false, true} {
		t.Run(fmt.Sprint("shared=", shared), func(t *testing.T) {
			opts := fixture(t)
			locale := opts.LocaleInputs[1]
			writeJSON(t, filepath.Join(locale, "manifest.json"), dump.Manifest{Format: "neonei.dump", Version: 1, Counts: dump.Counts{Diagnostics: 2}})
			opts.LocaleInputs = append(opts.LocaleInputs, locale, opts.DumpDir)
			want := 6 // one main diagnostic, two locale, three icons
			if shared {
				opts.IconsInput = locale
				want = 3
			} else {
				opts.IconsInput = filepath.Join(t.TempDir(), "icons")
				check(t, os.MkdirAll(opts.IconsInput, 0755))
				writeJSON(t, filepath.Join(opts.IconsInput, "manifest.json"), dump.Manifest{Format: "neonei.dump", Version: 1, Counts: dump.Counts{Diagnostics: 3}})
			}
			writeIcons(t, filepath.Join(opts.IconsInput, "icons.tar"))
			res := must(compile.Compile(opts))(t)
			c := must(store.OpenCatalog(opts.OutDir))(t)
			defer c.Close()
			m := must(c.Meta())(t)
			if res.Counts.Diagnostics != want || m.Counts.Diagnostics != want || m.DiagnosticCount != want {
				t.Fatalf("diagnostics: compile=%d meta=%d diagnosticCount=%d want=%d", res.Counts.Diagnostics, m.Counts.Diagnostics, m.DiagnosticCount, want)
			}
		})
	}
}

func TestReadAnimations(t *testing.T) {
	dir := t.TempDir()
	if got := must(dump.ReadAnimations(dir))(t); got == nil || len(got) != 0 {
		t.Fatalf("missing animations: %v", got)
	}
	path := filepath.Join(dir, "animations.json")
	check(t, os.WriteFile(path, []byte(`{
		"i_test":{"frames":["i_test","i_test_f01"],"frameTimesMs":[25,150]},
		"single":{"frames":["single"],"frameTimesMs":[50]},
		"short":{"frames":["short","short_f01"],"frameTimesMs":[50]},
		"zero":{"frames":["zero","zero_f01"],"frameTimesMs":[30,0]},
		"wrong":{"frames":["wrong",123],"frameTimesMs":[30,40]},
		"missing_key":{"frames":["missing_key",null],"frameTimesMs":[30,40]},
		"null":null
	}`), 0644))
	want := map[string]dump.SpriteAnimation{"i_test": {Frames: []string{"i_test", "i_test_f01"}, FrameTimesMs: []int{25, 150}}}
	if got := must(dump.ReadAnimations(dir))(t); !reflect.DeepEqual(got, want) {
		t.Fatalf("animations: got %v, want %v", got, want)
	}
	for _, bad := range []string{`{"x":`, `[]`, `null`} {
		check(t, os.WriteFile(path, []byte(bad), 0644))
		if _, err := dump.ReadAnimations(dir); err == nil || !strings.Contains(err.Error(), "animations.json") {
			t.Errorf("invalid document %q: %v", bad, err)
		}
	}
	if _, err := dump.ReadAnimations(dir + string(os.PathSeparator) + ".."); err == nil {
		t.Error("accepted a parent path")
	}

	archive := filepath.Join(dir, "icons.tar")
	writeIconTar(t, archive, tarIcon{"i_test_f01", image.NewNRGBA(image.Rect(0, 0, 1, 1))})
	var keys []string
	check(t, dump.ReadIconsTar(archive, func(key string, r io.Reader) error {
		keys = append(keys, key)
		_, err := png.Decode(r)
		return err
	}))
	if !slices.Equal(keys, []string{"i_test_f01"}) {
		t.Fatalf("archived frame keys: %v", keys)
	}
}

func TestCompileAnimatedCatalog(t *testing.T) {
	const visible, hidden, ghost = "fixture:visible@0", "fixture:hidden@0", "ghost:only@0"
	opts := fixture(t)
	opts.LocaleInputs = nil
	writeLines(t, opts.DumpDir, "items.jsonl.gz",
		dump.Item{Key: visible, Registry: "fixture:visible", ModID: "fixture", IconKey: "i_visible", Ores: []string{"ingotTest"}},
		dump.Item{Key: hidden, Registry: "fixture:hidden", ModID: "fixture", IconKey: "i_hidden", Hidden: true, HasEffect: true, Ores: []string{"ingotTest", "hiddenInline"}},
		dump.Item{Key: ghost, Registry: "ghost:only", ModID: "ghost", Hidden: true})
	writeLines(t, opts.DumpDir, "ore_dict.jsonl.gz",
		dump.OreGroup{Ore: "ingotTest", Members: []string{hidden, visible}}, dump.OreGroup{Ore: "hiddenGroup", Members: []string{ghost}})
	writeLines(t, opts.DumpDir, "locales/zh_CN.jsonl.gz",
		dump.LocaleEntry{Kind: "item", Key: hidden, Name: "§b隐藏物品", Tooltip: []string{"Hidden tooltip"}},
		dump.LocaleEntry{Kind: "item", Key: visible, Name: "Visible sample"})
	writeLines(t, opts.DumpDir, "recipes.jsonl.gz", dump.Recipe{Category: assembler, Adapter: "gt5u",
		Inputs:  []dump.RecipeInput{{Kind: "item", Choices: []dump.RecipeChoice{{Key: hidden}}}},
		Outputs: []dump.RecipeOutput{{Kind: "item", Key: visible}}})

	anim := func(key string, ms int) dump.SpriteAnimation {
		return dump.SpriteAnimation{Frames: []string{key, key + "_f01"}, FrameTimesMs: []int{ms, ms * 2}}
	}
	extra := filepath.Join(opts.DumpDir, "icon-dump")
	check(t, os.Mkdir(extra, 0755))
	opts.IconsInput = filepath.Join(extra, "icons.tar")
	tile := image.NewNRGBA(image.Rect(0, 0, 1, 1))
	writeIconTar(t, opts.IconsInput, tarIcon{"i_hidden_f01", tile}, tarIcon{"i_hidden", tile},
		tarIcon{"i_visible", tile}, tarIcon{"f_molten_f01", tile}, tarIcon{"f_molten", tile})
	writeIconTar(t, filepath.Join(opts.DumpDir, "block_textures.tar"), tarIcon{"b_casing_f01", tile}, tarIcon{"b_casing", tile})
	writeJSON(t, filepath.Join(opts.DumpDir, "animations.json"), map[string]dump.SpriteAnimation{
		"i_hidden": anim("i_hidden", 25), "i_visible": anim("i_visible", 35), "b_casing": anim("b_casing", 45),
	})
	writeJSON(t, filepath.Join(extra, "animations.json"), map[string]dump.SpriteAnimation{
		"i_hidden": anim("i_hidden", 100), "f_molten": anim("f_molten", 60),
	})
	writeLines(t, opts.DumpDir, "domains/structures.jsonl.gz", dump.DomainRecord{Domain: "structures", ID: "animated", Data: json.RawMessage(
		`{"models":[[{"t":"b_casing"},{"t":"i_visible"},{"t":"b_missing"}]]}`)})

	res := must(compile.Compile(opts))(t)
	catalog := must(store.OpenCatalog(opts.OutDir))(t)
	t.Cleanup(func() { check(t, catalog.Close()) })
	visibleID, hiddenID, ghostID := entityID("i_", visible), entityID("i_", hidden), entityID("i_", ghost)
	m := must(catalog.Meta())(t)
	mods := []store.ModSummary{{ModID: "fixture", Items: 1}, {ModID: "gregtech", Fluids: 1}}
	if res.Counts.Items != 1 || m.Counts.Items != 1 || !slices.Equal(m.Mods, mods) || m.Counts.OreGroups != 1 {
		t.Fatalf("visible counts: %+v; compile: %+v", m, res)
	}
	for _, q := range []string{"", "visible", "隐藏物品"} {
		page := must(catalog.SearchItems(store.ItemQuery{Q: q, Kind: "item", Lang: "zh_CN"}))(t)
		if q == "隐藏物品" {
			if page.Total != 0 {
				t.Errorf("hidden search hit: %+v", page)
			}
		} else if page.Total != 1 || len(page.Items) != 1 || page.Items[0].ID != visibleID || page.Items[0].IconAnim != nil || page.Items[0].HasEffect {
			t.Errorf("visible search %q: %+v", q, page)
		}
	}
	ore := must(catalog.OreItems("ingotTest", "zh_CN", 1, 10))(t)
	if ore.Total != 1 || ore.Items[0].ID != visibleID {
		t.Errorf("visible ore members: %+v", ore)
	}
	db := must(sql.Open("sqlite", filepath.Join(res.SnapshotDir, "catalog.db")))(t)
	defer db.Close()
	var indexed int
	check(t, db.QueryRow(`SELECT count(*) FROM search_fts WHERE entity_id IN (?,?)`, hiddenID, ghostID).Scan(&indexed))
	if indexed != 0 {
		t.Errorf("%d hidden rows in the FTS index", indexed)
	}

	checkAnim := func(icon store.Icon, times []int, effect bool) {
		t.Helper()
		if icon.IconAtlas == nil || icon.IconX == nil || icon.IconY == nil || icon.HasEffect != effect || icon.IconAnim == nil ||
			!slices.Equal(icon.IconAnim.FrameTimesMs, times) || len(icon.IconAnim.Frames) != 2 ||
			icon.IconAnim.Frames[0] != [2]int{*icon.IconX, *icon.IconY} || icon.IconAnim.Frames[0] == icon.IconAnim.Frames[1] {
			t.Fatalf("animated icon: %+v, frames: %+v", icon, icon.IconAnim)
		}
	}
	item := must(catalog.GetItem(hiddenID, "zh_CN"))(t)
	if item.ID != hiddenID || item.PlainName != "隐藏物品" || item.Locale != "zh_CN" || len(item.Ores) != 0 || !slices.Equal(item.Tooltip, []string{"Hidden tooltip"}) {
		t.Fatalf("hidden details: %+v", item)
	}
	checkAnim(item.Icon, []int{25, 50}, true)
	kinds := must(catalog.EntityKinds([]string{hiddenID}))(t)
	if kinds[hiddenID] != "item" {
		t.Errorf("hidden entity kind: %v", kinds)
	}
	page := must(catalog.CategoryRecipes(assembler, "zh_CN", store.RecipeFilters{}, 1, 10))(t)
	if page.Total != 1 || page.Recipes[0].Inputs[0].Choices[0].Key != hiddenID || !reflect.DeepEqual(page.Entities[hiddenID], item.ItemSummary) {
		t.Fatalf("hidden recipe entity: %+v", page)
	}
	checkAnim(page.Category.Icon, []int{60, 120}, false)
	fluid := must(catalog.GetItem(entityID("f_", fluidKey), "zh_CN"))(t)
	checkAnim(fluid.Icon, []int{60, 120}, false)
	for _, v := range []any{item, page.Entities[hiddenID], fluid, page.Category} {
		raw := must(json.Marshal(v))(t)
		if !bytes.Contains(raw, []byte(`"iconAnim":{"frames":[`)) || bytes.Contains(raw, []byte(`"hasEffect":false`)) {
			t.Errorf("icon JSON: %s", raw)
		}
	}
	if raw := must(json.Marshal(item))(t); !bytes.Contains(raw, []byte(`"hasEffect":true`)) {
		t.Errorf("glint JSON: %s", raw)
	}

	record := must(catalog.GetDomainRecord("structures", "animated", "zh_CN"))(t)
	var model struct {
		Models [][]struct {
			A  []int    `json:"a"`
			AF [][2]int `json:"af"`
			AT []int    `json:"at"`
		}
	}
	check(t, json.Unmarshal(record.Data, &model))
	quads := model.Models[0]
	first := quads[0]
	if bytes.Contains(record.Data, []byte(`"t":`)) || len(first.A) != 3 || len(first.AF) != 2 ||
		first.AF[0] != [2]int{first.A[1], first.A[2]} || first.AF[0] == first.AF[1] || !slices.Equal(first.AT, []int{45, 90}) ||
		len(quads[1].A) != 3 || quads[1].AF != nil || quads[1].AT != nil || quads[2].A != nil {
		t.Fatalf("structure atlas data: %s", record.Data)
	}
}

func TestCompileFluidDisplays(t *testing.T) {
	const (
		registry   = "NotEnoughItems:neiFluidDisplay"
		unused     = registry + "@0#0000000000000001"
		input      = registry + "@0#0000000000000002"
		output     = registry + "@0#0000000000000003"
		returned   = registry + "@0#0000000000000004"
		hidden     = registry + "@0#0000000000000005"
		unusedMix  = registry + "@0#0000000000000006"
		name       = "熔融钢"
		ore        = "displayInline"
		ghostGroup = "nei.fluid.displays"
		mixedGroup = "nei.fluid.mixed"
	)
	opts := fixture(t)
	opts.LocaleInputs = nil
	items := []dump.Item{{Key: containerKey, Registry: "minecraft:bucket", ModID: "minecraft"}}
	for _, key := range []string{unused, input, output, returned, hidden, unusedMix} {
		items = append(items, dump.Item{Key: key, Registry: registry, ModID: "NotEnoughItems", Ores: []string{ore}, Hidden: key == hidden})
	}
	writeLines(t, opts.DumpDir, "items.jsonl.gz", items...)
	writeLines(t, opts.DumpDir, "ore_dict.jsonl.gz", dump.OreGroup{Ore: "displayGroup", Members: []string{unused}})
	writeLines(t, opts.DumpDir, "groups.jsonl.gz",
		dump.ItemGroup{Key: ghostGroup, Order: 1, Representative: unused, Members: []string{unused}},
		dump.ItemGroup{Key: mixedGroup, Order: 2, Representative: unusedMix, Members: []string{unusedMix, containerKey}})
	writeLines(t, opts.DumpDir, "locales/zh_CN.jsonl.gz",
		dump.LocaleEntry{Kind: "item", Key: unused, Name: name},
		dump.LocaleEntry{Kind: "fluid", Key: fluidKey, Name: name})
	choice := dump.RecipeChoice{Key: input, Returns: []dump.ReturnStack{{Kind: "item", Key: returned}}}
	writeLines(t, opts.DumpDir, "recipes.jsonl.gz", dump.Recipe{Category: assembler,
		Inputs:  []dump.RecipeInput{{Kind: "item", Choices: []dump.RecipeChoice{choice}}},
		Outputs: []dump.RecipeOutput{{Kind: "item", Key: output}, {Kind: "item", Key: hidden}}})

	res := must(compile.Compile(opts))(t)
	c := must(store.OpenCatalog(opts.OutDir))(t)
	t.Cleanup(func() { check(t, c.Close()) })
	if res.Counts.Items != 4 || res.Counts.Fluids != 1 || res.Counts.OreGroups != 1 || res.Counts.Groups != 1 {
		t.Errorf("catalog counts: %+v", res.Counts)
	}
	groups := must(c.ListGroups("", "zh_CN", 1, 10))(t)
	if groups.Total != 1 || len(groups.Groups) != 1 || groups.Groups[0].Key != mixedGroup ||
		groups.Groups[0].MemberCount != 1 || groups.Groups[0].Representative == nil ||
		groups.Groups[0].Representative.ID != entityID("i_", containerKey) {
		t.Errorf("expected ghost fluid group removed and mixed group updated: %+v", groups)
	}
	page := must(c.SearchItems(store.ItemQuery{Q: name, Lang: "zh_CN"}))(t)
	if page.Total != 1 || len(page.Items) != 1 || page.Items[0].ID != entityID("f_", fluidKey) {
		t.Errorf("expected only the fluid for its shared name: %+v", page)
	}
	page = must(c.SearchItems(store.ItemQuery{Kind: "item"}))(t)
	if page.Total != 4 || len(page.Items) != 4 {
		t.Errorf("item browse: %+v", page)
	}
	for _, key := range []string{containerKey, input, output, returned} {
		id := entityID("i_", key)
		if !slices.ContainsFunc(page.Items, func(item store.ItemSummary) bool { return item.ID == id }) {
			t.Errorf("item %s missing from browse", key)
		}
	}
	proxy := must(c.GetItem(entityID("i_", unused), "zh_CN"))(t)
	if proxy.Name != name || len(proxy.Ores) != 0 {
		t.Errorf("unused proxy details: %+v", proxy)
	}
	orePage := must(c.OreItems(ore, "zh_CN", 1, 10))(t)
	if orePage.Total != 3 {
		t.Errorf("ore members: %+v", orePage)
	}
}

func fixture(t *testing.T) compile.Options {
	t.Helper()
	root := t.TempDir()
	dir, localeDir := filepath.Join(root, "dump"), filepath.Join(root, "extra")
	check(t, os.MkdirAll(filepath.Join(dir, "domains"), 0755))
	check(t, os.MkdirAll(filepath.Join(dir, "locales"), 0755))
	check(t, os.MkdirAll(filepath.Join(localeDir, "locales"), 0755))
	writeJSON(t, filepath.Join(dir, "manifest.json"), dump.Manifest{Format: "neonei.dump", Version: 1, Mode: "all", DumpID: "fixture #1", Locale: "en_US", Environment: dump.Environment{MCVersion: "1.7.10"}})
	group, ticks, eut, tier, cell := "gt.ingot", int64(200), int64(30), "LV", 0
	steel := dump.Item{Key: steelKey, Registry: "gregtech:gt.metaitem.01", Meta: 11035, ModID: "gregtech", NEIOrder: 1, GroupKey: &group, StackLimit: 64, Durability: -5, Ores: []string{"ingotSteel"}, IconKey: "i_steel", NBT: json.RawMessage(`{"type":"long","value":9223372036854775807}`)}
	writeLines(t, dir, "items.jsonl.gz", steel, steel,
		dump.Item{Key: plateKey, Registry: steel.Registry, Meta: 17035, ModID: "gregtech", NEIOrder: 2},
		dump.Item{Key: machineKey, Registry: "Example Mod:machine:assembler", Meta: 32767, ModID: "example"},
		dump.Item{Key: containerKey, Registry: "minecraft:bucket", ModID: "minecraft"})
	fluid := dump.Fluid{Key: fluidKey, Registry: "molten.steel", ModID: "gregtech", IsGas: true, Viscosity: -3000, Density: -200, IconKey: "f_molten"}
	writeLines(t, dir, "fluids.jsonl.gz", fluid, fluid)
	writeLines(t, dir, "ore_dict.jsonl.gz", dump.OreGroup{Ore: "ingotSteel", Members: []string{steelKey, steelKey}}, dump.OreGroup{Ore: "metalSteel", Members: []string{steelKey}})
	writeLines(t, dir, "groups.jsonl.gz", dump.ItemGroup{Key: group, Representative: steelKey, Members: []string{steelKey, steelKey}})
	writeLines(t, dir, "categories.jsonl.gz", dump.Category{ID: assembler, Order: 1, Adapter: "gt5u", Catalysts: []string{machineKey}, IconKey: "f_molten"},
		dump.Category{ID: "crafting", Order: 2, Adapter: "vanilla"}, dump.Category{ID: "smelting", Order: 3, Adapter: "generic"})
	item := dump.RecipeChoice{Key: steelKey, Amount: 2, Consume: "consume", Chance: 10000, Match: "exact"}
	withReturn := item
	withReturn.Returns = []dump.ReturnStack{{Kind: "item", Key: containerKey, Amount: 1}}
	out := dump.RecipeOutput{Kind: "item", Key: plateKey, Amount: 1, Min: 1, Max: 1, Chance: 10000, Role: "result"}
	fluidIn := dump.RecipeInput{Slot: 1, Kind: "fluid", Choices: []dump.RecipeChoice{{Key: fluidKey, Amount: 144, Match: "fluid"}}}
	gt := dump.Recipe{Category: assembler, Order: 42, Adapter: "gt5u", Inputs: []dump.RecipeInput{
		{Kind: "item", Choices: []dump.RecipeChoice{withReturn, withReturn}}, fluidIn, {Slot: 2, Kind: "item", Choices: []dump.RecipeChoice{{Key: missing, Amount: 1}}}},
		Outputs: []dump.RecipeOutput{out}, DurationTicks: &ticks, EUPerTick: &eut, VoltageTier: &tier, Properties: json.RawMessage(`{"z":{"b":1,"a":2},"cleanroom":true}`)}
	duplicate := gt
	duplicate.Order, duplicate.Properties = 7, json.RawMessage(`{"cleanroom":true,"z":{"a":2,"b":1}}`)
	writeLines(t, dir, "recipes.jsonl.gz", gt, duplicate, dump.Recipe{Category: "crafting", Adapter: "vanilla", Inputs: []dump.RecipeInput{{Kind: "item", Choices: []dump.RecipeChoice{item}}}, Outputs: []dump.RecipeOutput{out}, Grid: &dump.RecipeGrid{Width: 2, Height: 1, Shaped: true, Cells: []*int{&cell, nil}}},
		dump.Recipe{Category: "smelting", Adapter: "generic", Inputs: []dump.RecipeInput{fluidIn}, Outputs: []dump.RecipeOutput{{Kind: "item", Key: steelKey, Amount: 1}}})
	for _, d := range []dump.DomainRecord{
		{Domain: "gt_materials", ID: "Steel", Name: "Steel", SearchText: "Steel 钢 Fe"}, {Domain: "gt_circuits", ID: "Basic", Name: "Basic Circuit", SearchText: "LV circuit"},
	} {
		d.Data = json.RawMessage(`{"tier":1}`)
		d.LinkedItems = []string{steelKey, steelKey}
		writeLines(t, dir, "domains/"+d.Domain+".jsonl.gz", d)
	}
	writeLines(t, dir, "locales/en_US.jsonl.gz", dump.LocaleEntry{Kind: "item", Key: steelKey, Name: "§kSteel Ingot"},
		dump.LocaleEntry{Kind: "item", Key: machineKey, Name: "Assembler"}, dump.LocaleEntry{Kind: "item", Key: plateKey, Name: "Plate"},
		dump.LocaleEntry{Kind: "category", Key: assembler, Name: "Assembler recipes"})
	direct := filepath.Join(root, "zh_CN.jsonl.gz")
	writeLines(t, root, "zh_CN.jsonl.gz", dump.LocaleEntry{Kind: "item", Key: steelKey, Name: "旧名"}, dump.LocaleEntry{Kind: "fluid", Key: fluidKey, Name: "熔融钢"})
	writeLines(t, localeDir, "locales/zh_CN.jsonl.gz", dump.LocaleEntry{Kind: "item", Key: steelKey, Name: "§a钢锭", Tooltip: []string{"Fe", "§7熔点"}}, dump.LocaleEntry{Kind: "category", Key: assembler, Name: "组装机"}, dump.LocaleEntry{Kind: "item", Key: plateKey, Name: "钢 plate 锭"})
	writeJSON(t, filepath.Join(dir, "diagnostics.jsonl"), dump.Diagnostic{Stage: "recipes", Severity: "warn", Code: "skipped"})
	writeIcons(t, filepath.Join(dir, "icons.tar"))
	return compile.Options{DumpDir: dir, LocaleInputs: []string{direct, localeDir}, OutDir: filepath.Join(root, "catalog #test")}
}

func writeIcons(t *testing.T, path string) {
	t.Helper()
	square, small := image.NewNRGBA(image.Rect(0, 0, 64, 64)), image.NewNRGBA(image.Rect(0, 0, 2, 1))
	square.SetNRGBA(0, 0, color.NRGBA{R: 120, G: 75, B: 30, A: 128})
	small.SetNRGBA(0, 0, color.NRGBA{R: 255, A: 255})
	small.SetNRGBA(1, 0, color.NRGBA{B: 255, A: 255})
	writeIconTar(t, path, tarIcon{"i_steel", square}, tarIcon{"f_molten", small})
}

type tarIcon struct {
	key string
	img image.Image
}

func writeIconTar(t *testing.T, path string, icons ...tarIcon) {
	t.Helper()
	f := must(os.Create(path))(t)
	tw := tar.NewWriter(f)
	for _, icon := range icons {
		var raw bytes.Buffer
		check(t, png.Encode(&raw, icon.img))
		check(t, tw.WriteHeader(&tar.Header{Name: icon.key + ".png", Mode: 0644, Size: int64(raw.Len()), Format: tar.FormatUSTAR}))
		_, err := tw.Write(raw.Bytes())
		check(t, err)
	}
	check(t, tw.Close())
	check(t, f.Close())
}
func writeJSON(t *testing.T, path string, v any) {
	t.Helper()
	f := must(os.Create(path))(t)
	check(t, json.NewEncoder(f).Encode(v))
	check(t, f.Close())
}
func writeLines[T any](t *testing.T, dir, name string, rows ...T) {
	t.Helper()
	var raw bytes.Buffer
	for _, row := range rows {
		check(t, json.NewEncoder(&raw).Encode(row))
	}
	writeGzip(t, filepath.Join(dir, name), raw.Bytes())
}
func writeGzip(t *testing.T, path string, raw []byte) {
	t.Helper()
	f := must(os.Create(path))(t)
	z := gzip.NewWriter(f)
	_, err := z.Write(raw)
	check(t, err)
	check(t, z.Close())
	check(t, f.Close())
}
func entityID(prefix, key string) string {
	sum := sha256.Sum256([]byte(key))
	return fmt.Sprintf("%s%x", prefix, sum[:8])
}
func must[T any](v T, err error) func(*testing.T) T {
	return func(t *testing.T) T { t.Helper(); check(t, err); return v }
}
func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
