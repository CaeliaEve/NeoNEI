package api_test

import (
	"archive/tar"
	"bytes"
	"compress/gzip"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/CaeliaEve/NeoNEI/server/internal/api"
	"github.com/CaeliaEve/NeoNEI/server/internal/compile"
	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

const (
	itemsPath    = "/api/v1/items"
	domainPath   = "/api/v1/domains/gt_materials"
	atlasPath    = "/assets/atlases/atlas-000.png"
	steelKey     = "gregtech:steel_ingot@0"
	plateKey     = "example:steel_plate@0"
	fluidKey     = "fluid:molten.steel"
	assembler    = "gt.recipe.assembler"
	missingFluid = "f_unindexed"
)

type fixture struct {
	server              *httptest.Server
	st                  *store.Store
	id, etag            string
	steel, plate, fluid string
}

type paging struct {
	Page  int `json:"page"`
	Limit int `json:"limit"`
}

type itemPage struct {
	paging
	store.ItemPage
}

type recipesPage struct {
	paging
	store.ItemRecipesPage
}

type domainPage struct {
	Domain string `json:"domain"`
	paging
	store.DomainPage
}

func TestP1HTTP(t *testing.T) {
	f := newFixture(t, func(dir string) {
		writeLines(t, dir, "categories.jsonl.gz",
			dump.Category{ID: assembler, Order: 1, Adapter: "gt5u", Catalysts: []string{fluidKey}},
			dump.Category{ID: "crafting", Order: 2}, dump.Category{ID: "smelting", Order: 3}, dump.Category{ID: "empty", Order: 4})
		lv, hv := "LV", "HV"
		input := []dump.RecipeInput{{Kind: "item", Choices: []dump.RecipeChoice{{Key: steelKey}, {Key: steelKey}}}}
		output := []dump.RecipeOutput{{Kind: "item", Key: plateKey}}
		low := dump.Recipe{Category: assembler, Order: 20, Adapter: "gt5u", VoltageTier: &lv, Inputs: input,
			Outputs: []dump.RecipeOutput{{Kind: "item", Key: plateKey}, {Kind: "item", Key: steelKey}, {Kind: "item", Key: steelKey}}}
		writeLines(t, dir, "recipes.jsonl.gz", low, low,
			dump.Recipe{Category: assembler, Order: 10, Adapter: "gt5u", VoltageTier: &hv, Inputs: input, Outputs: output},
			dump.Recipe{Category: "crafting", Adapter: "vanilla_crafting", Inputs: input, Outputs: output},
			dump.Recipe{Category: "smelting", Adapter: "generic_nei", Inputs: []dump.RecipeInput{{Kind: "fluid", Choices: []dump.RecipeChoice{{Key: fluidKey}}}},
				Outputs: []dump.RecipeOutput{{Kind: "item", Key: steelKey}}})
		writeLines(t, dir, "domains/genetics_species.jsonl.gz",
			dump.DomainRecord{Domain: "genetics_species", ID: "bee:steel", Name: "§a钢锭蜂", LinkedItems: []string{steelKey}},
			dump.DomainRecord{Domain: "genetics_species", ID: "bee:flower", Name: "Flower", SearchText: "温暖 潮湿", LinkedItems: []string{plateKey}})
	})
	itemRecipes := itemsPath + "/" + f.steel + "/recipes"
	categoryRecipes := "/api/v1/categories/" + assembler + "/recipes"

	t.Run("domain inventory sorted with counts", func(t *testing.T) {
		got := getJSON[struct {
			Domains []store.DomainCount `json:"domains"`
		}](t, f, "/api/v1/domains")
		want := []store.DomainCount{{Domain: "genetics_species", Count: 2}, {Domain: "gt_materials", Count: 2}}
		if !slices.Equal(got.Domains, want) {
			t.Fatalf("domains: %+v, want %+v", got.Domains, want)
		}
	})
	t.Run("recipe summary distinct in each direction", func(t *testing.T) {
		for _, tc := range []struct {
			id           string
			produce, use int
		}{{f.steel, 2, 3}, {f.plate, 3, 0}, {f.fluid, 0, 1}} {
			got := getJSON[store.ItemDetail](t, f, itemsPath+"/"+tc.id+"?lang=zh_CN")
			if got.RecipeSummary != (store.ItemRecipeSummary{ProduceCount: tc.produce, UseCount: tc.use}) {
				t.Fatalf("%s: %+v", tc.id, got.RecipeSummary)
			}
			wire := getJSON[map[string]json.RawMessage](t, f, itemsPath+"/"+tc.id)
			if len(wire["recipeSummary"]) == 0 {
				t.Fatal("missing recipeSummary field")
			}
		}
	})
	t.Run("item recipe filters and facets", func(t *testing.T) {
		for _, tc := range []struct {
			query         string
			total, facets int
		}{
			{"", 4, 3}, {"adapter=gt5u", 2, 1}, {"voltageTier=LV", 1, 1}, {"voltageTier=HV", 1, 1},
			{"adapter=gt5u&voltageTier=LV&direction=use", 1, 1},
			{"adapter=gt5u&voltageTier=LV&direction=produce", 1, 1},
			{"direction=use&category=" + assembler, 2, 2},
			{"adapter=gt5u&category=crafting", 0, 1}, {"adapter=unknown", 0, 0},
			{"adapter=GT5U", 0, 0}, {"adapter=vanilla_crafting&voltageTier=LV", 0, 0},
			{"adapter=&voltageTier=", 4, 3},
		} {
			t.Run(tc.query, func(t *testing.T) {
				got := getJSON[recipesPage](t, f, itemRecipes+"?"+tc.query)
				if got.Total != tc.total || len(got.Recipes) != tc.total || len(got.Categories) != tc.facets || got.Recipes == nil || got.Entities == nil {
					t.Fatalf("filters: %+v", got)
				}
				if tc.query == "adapter=gt5u" && got.Categories[0].RecipeCount != 2 {
					t.Fatalf("filtered facet count: %+v", got.Categories)
				}
			})
		}
		got := getJSON[recipesPage](t, f, itemRecipes+"?adapter=gt5u&page=2&limit=1&lang=zh_CN")
		if got.Total != 2 || got.Page != 2 || got.Limit != 1 || len(got.Recipes) != 1 || got.Recipes[0].Order != 20 ||
			got.Categories[0].Name != "组装机" || got.Entities[f.steel].PlainName != "钢锭" {
			t.Fatalf("filtered pagination and locale: %+v", got)
		}
	})
	t.Run("category recipes pagination locale and filters", func(t *testing.T) {
		type categoryPage struct {
			paging
			store.CategoryRecipesPage
		}
		for _, tc := range []struct {
			query         string
			total, length int
		}{
			{"", 2, 2}, {"voltageTier=LV", 1, 1}, {"voltageTier=MV", 0, 0},
			{"adapter=gt5u&voltageTier=HV", 1, 1}, {"adapter=generic_nei", 0, 0},
			{"page=2&limit=1", 2, 1}, {"page=3&limit=1", 2, 0},
		} {
			got := getJSON[categoryPage](t, f, categoryRecipes+"?lang=zh_CN&"+tc.query)
			if got.Total != tc.total || len(got.Recipes) != tc.length || got.Recipes == nil || got.Entities == nil ||
				got.Category.Name != "组装机" || got.Category.RecipeCount != 2 || got.Entities[f.fluid].ID != f.fluid {
				t.Fatalf("%s: %+v", tc.query, got)
			}
			if tc.length > 0 && got.Entities[f.steel].PlainName != "钢锭" {
				t.Fatalf("localized entities: %+v", got.Entities)
			}
		}
		got := getJSON[categoryPage](t, f, categoryRecipes)
		if got.Page != 1 || got.Limit != 20 || got.Recipes[0].Order != 10 || got.Recipes[1].Order != 20 {
			t.Fatalf("defaults/order: %+v", got)
		}
		empty := getJSON[categoryPage](t, f, "/api/v1/categories/empty/recipes")
		if empty.Total != 0 || empty.Recipes == nil || empty.Entities == nil || empty.Category.ID != "empty" {
			t.Fatalf("empty category: %+v", empty)
		}
	})
	t.Run("domain pinyin initials and literal substring", func(t *testing.T) {
		path := "/api/v1/domains/genetics_species"
		for _, tc := range []struct{ query, id string }{
			{"钢锭", "bee:steel"}, {"GANGDINGFENG", "bee:steel"}, {"gdf", "bee:steel"}, {"BEE:STEEL", "bee:steel"},
			{"WENNUAN", "bee:flower"}, {"wncs", "bee:flower"}, {"fLoWeR", "bee:flower"},
		} {
			got := getJSON[domainPage](t, f, path+"?q="+url.QueryEscape(tc.query))
			if got.Total != 1 || len(got.Records) != 1 || got.Records[0].ID != tc.id {
				t.Errorf("%s: %+v", tc.query, got)
			}
		}
		for _, query := range []string{"q=GDF&item=" + f.plate, "q=%25", "q=_", "q=notfound"} {
			got := getJSON[domainPage](t, f, path+"?"+query)
			if got.Total != 0 || got.Records == nil || len(got.Records) != 0 {
				t.Fatalf("%s: %+v", query, got)
			}
		}
		got := getJSON[domainPage](t, f, path+"?q=GDF&item="+f.steel+"&page=2&limit=1")
		if got.Total != 1 || got.Page != 2 || got.Limit != 1 || len(got.Records) != 0 {
			t.Fatalf("pagination: %+v", got)
		}
	})
	t.Run("validation and unknown categories", func(t *testing.T) {
		for _, path := range []string{itemRecipes, categoryRecipes} {
			for _, query := range []string{"voltageTier=lv", "voltageTier=invalid", "adapter=gt%205u", "adapter=%09gt5u", "adapter=gt%E3%80%805u", "page=0", "limit=101"} {
				f.expectError(t, http.MethodGet, path+"?"+query, http.StatusBadRequest, "invalid_query")
			}
			for _, tier := range []string{"ULV", "LV", "MV", "HV", "EV", "IV", "LuV", "ZPM", "UV", "UHV", "UEV", "UIV", "UMV", "UXV", "MAX"} {
				getJSON[map[string]any](t, f, path+"?voltageTier="+tier)
			}
		}
		f.expectError(t, http.MethodGet, "/api/v1/categories/missing/recipes?voltageTier=LV", http.StatusNotFound, "not_found")
		f.expectError(t, http.MethodGet, itemsPath+"/missing/recipes?adapter=gt5u", http.StatusNotFound, "not_found")
	})
}

func TestEmptyDomainInventory(t *testing.T) {
	f := newFixture(t, func(dir string) {
		check(t, os.Remove(filepath.Join(dir, "domains", "gt_materials.jsonl.gz")))
	})
	got := getJSON[struct {
		Domains []store.DomainCount `json:"domains"`
	}](t, f, "/api/v1/domains")
	if got.Domains == nil || len(got.Domains) != 0 {
		t.Fatalf("empty domains: %+v", got)
	}
}

func TestCatalogHTTP(t *testing.T) {
	f := newFixture(t)
	item := itemsPath + "/" + f.steel
	recipes := item + "/recipes"

	t.Run("health and metadata", func(t *testing.T) {
		health := getJSON[map[string]string](t, f, "/api/v1/health")
		if health["status"] != "ok" || health["catalogId"] != f.id {
			t.Fatalf("health: %v", health)
		}
		meta := getJSON[store.MetaSummary](t, f, "/api/v1/meta")
		if meta.CatalogID != f.id || meta.DefaultLocale != "en_US" || meta.Counts.Items != 2 || meta.Counts.Fluids != 1 || meta.Counts.Recipes != 3 {
			t.Fatalf("metadata: %+v", meta)
		}
	})

	t.Run("item search", func(t *testing.T) {
		for _, tc := range []struct {
			query, want string
		}{
			{"q=" + url.QueryEscape("钢锭") + "&lang=zh_CN", f.steel},
			{"q=gangding&lang=zh_CN", f.steel},
			{"q=gd&lang=zh_CN", f.steel},
			{"q=gd&lang=zh_CN&sort=nei", f.steel},
			{"q=gd&lang=zh_CN&sort=relevance", f.steel},
			{"q=gd&lang=zh_CN&sort=", f.steel},
			{"ore=ingotSteel", f.steel},
			{"group=gt.ingot", f.steel},
			{"mod=example&kind=item", f.plate},
			{"kind=fluid", f.fluid},
		} {
			p := getJSON[itemPage](t, f, itemsPath+"?"+tc.query)
			if p.Page != 1 || p.Limit != 60 || p.Total != 1 || len(p.Items) != 1 || p.Items[0].ID != tc.want {
				t.Errorf("%s: %+v", tc.query, p)
			}
		}
		p := getJSON[itemPage](t, f, itemsPath+"?kind=all&page=2&limit=1")
		if p.Page != 2 || p.Limit != 1 || p.Total != 3 || len(p.Items) != 1 || p.Items[0].ID != f.plate {
			t.Fatalf("pagination: %+v", p)
		}
		p = getJSON[itemPage](t, f, itemsPath+"?ore=ingotSteel&mod=example")
		if p.Total != 0 || p.Items == nil || len(p.Items) != 0 {
			t.Fatalf("combined filters: %+v", p)
		}
	})

	t.Run("item detail", func(t *testing.T) {
		v := getJSON[store.ItemDetail](t, f, item+"?lang=zh_CN")
		if v.ID != f.steel || v.Kind != "item" || v.Name != "§a钢锭" || v.PlainName != "钢锭" || v.Locale != "zh_CN" ||
			len(v.Ores) != 1 || v.Ores[0] != "ingotSteel" || len(v.Domains) != 1 || v.Domains[0].ID != "Steel" || v.IconAtlas == nil || *v.IconAtlas != 0 {
			t.Fatalf("detail: %+v", v)
		}
	})

	t.Run("recipe lists and detail", func(t *testing.T) {
		all := getJSON[recipesPage](t, f, recipes)
		if all.Page != 1 || all.Limit != 20 || all.Total != 3 || len(all.Recipes) != 3 || len(all.Categories) != 3 {
			t.Fatalf("all recipes: %+v", all)
		}
		used := getJSON[recipesPage](t, f, recipes+"?direction=use&category="+assembler+"&lang=zh_CN&page=1&limit=1")
		if used.Page != 1 || used.Limit != 1 || used.Total != 1 || len(used.Recipes) != 1 || used.Recipes[0].Category != assembler ||
			len(used.Categories) != 2 || used.Categories[0].Name != "组装机" || used.Categories[0].RecipeCount != 1 || used.Categories[1].ID != "crafting" {
			t.Fatalf("used recipes: %+v", used)
		}
		if used.Entities[f.steel].PlainName != "钢锭" || used.Entities[f.plate].ID != f.plate || used.Entities[f.fluid].Kind != "fluid" ||
			used.Entities[missingFluid].Kind != "fluid" || used.Entities["fluid:missing"].Kind != "fluid" {
			t.Fatalf("hydrated recipe entities: %+v", used.Entities)
		}
		produced := getJSON[recipesPage](t, f, recipes+"?direction=produce")
		if produced.Total != 1 || len(produced.Recipes) != 1 || produced.Recipes[0].Category != "smelting" || produced.Entities[f.fluid].ID != f.fluid {
			t.Fatalf("producing recipes: %+v", produced)
		}
		id := used.Recipes[0].ID
		detail := getJSON[store.RecipeDetail](t, f, "/api/v1/recipes/"+id+"?lang=zh_CN")
		if detail.ID != id || detail.Category.ID != assembler || detail.Category.Name != "组装机" ||
			detail.Entities[f.steel].PlainName != "钢锭" || len(detail.Outputs) != 1 || detail.Outputs[0].Key != f.plate {
			t.Fatalf("recipe detail: %+v", detail)
		}
		empty := getJSON[recipesPage](t, f, itemsPath+"/"+f.plate+"/recipes?direction=use")
		if empty.Total != 0 || empty.Recipes == nil || empty.Categories == nil || empty.Entities == nil {
			t.Fatalf("valid item with no usages: %+v", empty)
		}
	})

	t.Run("categories", func(t *testing.T) {
		data := getJSON[struct {
			Categories []store.CategorySummary `json:"categories"`
		}](t, f, "/api/v1/categories?lang=zh_CN")
		if len(data.Categories) != 3 || data.Categories[0].ID != assembler || data.Categories[0].Name != "组装机" || data.Categories[0].RecipeCount != 1 {
			t.Fatalf("categories: %+v", data)
		}
	})

	t.Run("domain list and detail", func(t *testing.T) {
		p := getJSON[domainPage](t, f, domainPath+"?q="+url.QueryEscape("钢")+"&item="+f.steel+"&lang=zh_CN")
		if p.Domain != "gt_materials" || p.Page != 1 || p.Limit != 40 || p.Total != 1 || len(p.Records) != 1 || p.Records[0].ID != "Steel" {
			t.Fatalf("domain list: %+v", p)
		}
		p = getJSON[domainPage](t, f, domainPath+"?item="+f.plate+"&page=2&limit=1")
		if p.Total != 1 || p.Page != 2 || p.Limit != 1 || p.Records == nil || len(p.Records) != 0 {
			t.Fatalf("domain pagination: %+v", p)
		}
		d := getJSON[store.DomainDetail](t, f, domainPath+"/Steel?lang=zh_CN")
		if d.Domain != "gt_materials" || d.ID != "Steel" || string(d.Data) != `{"tier":1}` ||
			len(d.LinkedItems) != 1 || d.LinkedItems[0] != f.steel || d.Entities[f.steel].PlainName != "钢锭" {
			t.Fatalf("domain detail: %+v", d)
		}
	})

	t.Run("atlas", func(t *testing.T) {
		res, body := f.request(t, http.MethodGet, atlasPath)
		if res.StatusCode != http.StatusOK || res.Header.Get("Content-Type") != "image/png" || res.Header.Get("X-Content-Type-Options") != "nosniff" ||
			res.Header.Get("ETag") != f.etag || res.Header.Get("Cache-Control") != "public, max-age=31536000, immutable" {
			t.Fatalf("atlas: %s %v", res.Status, res.Header)
		}
		img := must(png.DecodeConfig(bytes.NewReader(body)))(t)
		if img.Width != 2048 || img.Height != 2048 {
			t.Fatalf("atlas PNG dimensions: %dx%d", img.Width, img.Height)
		}
	})

	t.Run("HTTP caching and preflight", func(t *testing.T) {
		for _, tc := range []struct {
			path, cache string
			tags        []string
		}{
			{"/api/v1/meta", "public, max-age=60", []string{f.etag}},
			{"/api/v1/meta", "public, max-age=60", []string{`"other,tag", W/` + f.etag + `, "old"`}},
			{"/api/v1/meta", "public, max-age=60", []string{`"other"`, `W/` + f.etag}},
			{atlasPath, "public, max-age=31536000, immutable", []string{`W/"old", ` + f.etag}},
			{atlasPath, "public, max-age=31536000, immutable", []string{"*"}},
		} {
			res, body := f.request(t, http.MethodGet, tc.path, tc.tags...)
			if res.StatusCode != http.StatusNotModified || len(body) != 0 || res.Header.Get("ETag") != f.etag || res.Header.Get("Cache-Control") != tc.cache {
				t.Errorf("%s with %v: %s %v %q", tc.path, tc.tags, res.Status, res.Header, body)
			}
		}
		if res, _ := f.request(t, http.MethodGet, atlasPath, `"old"`); res.StatusCode != http.StatusOK {
			t.Fatalf("nonmatching ETag: %s", res.Status)
		}
		if res, body := f.request(t, http.MethodOptions, recipes); res.StatusCode != http.StatusNoContent || len(body) != 0 {
			t.Fatalf("preflight: %s %q", res.Status, body)
		}
	})

	t.Run("invalid requests", func(t *testing.T) {
		for _, p := range []string{
			itemsPath + "?sort=bogus", itemsPath + "?q=steel&sort=bogus",
			itemsPath + "?kind=block", itemsPath + "?kind=", itemsPath + "?page=0", itemsPath + "?page=",
			itemsPath + "?limit=201", itemsPath + "?limit=1.5", itemsPath + "?limit=999999999999999999999",
			itemsPath + "?q=%zz", recipes + "?direction=output", recipes + "?page=-1", recipes + "?limit=101",
			domainPath + "?page=two", domainPath + "?limit=0", domainPath + "?limit=101",
			"/assets/atlases/atlas-00.png", "/assets/atlases/%2e%2e", "/assets/atlases/%2e%2e%5catlas-000.png",
		} {
			t.Run(p, func(t *testing.T) { f.expectError(t, http.MethodGet, p, http.StatusBadRequest, "invalid_query") })
		}
		for _, p := range []string{
			itemsPath + "/missing", itemsPath + "/missing/recipes", "/api/v1/recipes/missing", domainPath + "/missing",
			"/api/v1/unknown", "/assets/atlases/atlas-999.png", "/assets/atlases/..", "/assets/atlases/../atlases/atlas-000.png",
		} {
			t.Run(p, func(t *testing.T) { f.expectError(t, http.MethodGet, p, http.StatusNotFound, "not_found") })
		}
		res := f.expectError(t, http.MethodPost, itemsPath, http.StatusMethodNotAllowed, "method_not_allowed")
		if res.Header.Get("Allow") != "GET, OPTIONS" {
			t.Fatalf("Allow: %v", res.Header)
		}
	})

	t.Run("store failure", func(t *testing.T) {
		check(t, f.st.Close())
		f.expectError(t, http.MethodGet, "/api/v1/meta", http.StatusInternalServerError, "internal_error")
	})
}

func (f fixture) request(t *testing.T, method, path string, tags ...string) (*http.Response, []byte) {
	t.Helper()
	req := must(http.NewRequest(method, f.server.URL+path, nil))(t)
	for _, tag := range tags {
		req.Header.Add("If-None-Match", tag)
	}
	res := must(f.server.Client().Do(req))(t)
	defer res.Body.Close()
	body := must(io.ReadAll(res.Body))(t)
	for header, want := range map[string]string{
		"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
	} {
		if got := res.Header.Get(header); got != want {
			t.Errorf("%s %s: %s = %q, want %q", method, path, header, got, want)
		}
	}
	return res, body
}

func getJSON[T any](t *testing.T, f fixture, path string) T {
	t.Helper()
	res, body := f.request(t, http.MethodGet, path)
	f.checkJSON(t, res, body, http.StatusOK)
	var decoded T
	check(t, json.Unmarshal(body, &decoded))
	return decoded
}

func (f fixture) expectError(t *testing.T, method, path string, status int, code string) *http.Response {
	t.Helper()
	// A matching ETag must not make an invalid or missing resource appear cached.
	res, body := f.request(t, method, path, f.etag)
	f.checkJSON(t, res, body, status)
	var data struct {
		Error struct {
			Code, Message string
		}
	}
	check(t, json.Unmarshal(body, &data))
	if data.Error.Code != code || data.Error.Message == "" {
		t.Fatalf("error envelope: %s", body)
	}
	return res
}

func (f fixture) checkJSON(t *testing.T, res *http.Response, body []byte, status int) {
	t.Helper()
	if res.StatusCode != status || res.Header.Get("Content-Type") != "application/json; charset=utf-8" ||
		res.Header.Get("Cache-Control") != "public, max-age=60" || res.Header.Get("ETag") != f.etag {
		t.Fatalf("%s %s: %s %v %s", res.Request.Method, res.Request.URL.Path, res.Status, res.Header, body)
	}
}

func newFixture(t *testing.T, customize ...func(string)) fixture {
	t.Helper()
	root := t.TempDir()
	dir := filepath.Join(root, "dump")
	check(t, os.MkdirAll(filepath.Join(dir, "locales"), 0755))
	check(t, os.MkdirAll(filepath.Join(dir, "domains"), 0755))
	manifest := dump.Manifest{Format: "neonei.dump", Version: 1, DumpID: "api,fixture", Mode: "all", Locale: "en_US"}
	check(t, os.WriteFile(filepath.Join(dir, "manifest.json"), must(json.Marshal(manifest))(t), 0644))
	group := "gt.ingot"
	writeLines(t, dir, "items.jsonl.gz",
		dump.Item{Key: steelKey, Registry: "gregtech:steel_ingot", ModID: "gregtech", NEIOrder: 1, GroupKey: &group, IconKey: "i_steel"},
		dump.Item{Key: plateKey, Registry: "example:steel_plate", ModID: "example", NEIOrder: 2})
	writeLines(t, dir, "fluids.jsonl.gz", dump.Fluid{Key: fluidKey, Registry: "molten.steel", ModID: "gregtech"})
	writeLines(t, dir, "ore_dict.jsonl.gz", dump.OreGroup{Ore: "ingotSteel", Members: []string{steelKey}})
	writeLines(t, dir, "categories.jsonl.gz", dump.Category{
		ID: assembler, Order: 1, Catalysts: []string{fluidKey, missingFluid, "fluid:missing"},
	}, dump.Category{ID: "crafting", Order: 2}, dump.Category{ID: "smelting", Order: 3})

	in := []dump.RecipeInput{{Kind: "item", Choices: []dump.RecipeChoice{{Key: steelKey, Amount: 1}}}}
	out := []dump.RecipeOutput{{Kind: "item", Key: plateKey, Amount: 1}}
	writeLines(t, dir, "recipes.jsonl.gz", dump.Recipe{Category: assembler, Inputs: in, Outputs: out},
		dump.Recipe{Category: "crafting", Inputs: in, Outputs: out},
		dump.Recipe{Category: "smelting", Inputs: []dump.RecipeInput{{Kind: "fluid", Choices: []dump.RecipeChoice{{Key: fluidKey, Amount: 144}}}},
			Outputs: []dump.RecipeOutput{{Kind: "item", Key: steelKey, Amount: 1}}})
	writeLines(t, dir, "locales/en_US.jsonl.gz", dump.LocaleEntry{Kind: "item", Key: steelKey, Name: "Steel Ingot"})
	writeLines(t, dir, "locales/zh_CN.jsonl.gz", dump.LocaleEntry{Kind: "item", Key: steelKey, Name: "§a钢锭"},
		dump.LocaleEntry{Kind: "category", Key: assembler, Name: "组装机"})
	writeLines(t, dir, "domains/gt_materials.jsonl.gz",
		dump.DomainRecord{Domain: "gt_materials", ID: "Steel", Name: "Steel", SearchText: "钢 Fe", LinkedItems: []string{steelKey}, Data: json.RawMessage(`{"tier":1}`)},
		dump.DomainRecord{Domain: "gt_materials", ID: "Plate", Name: "Plate", LinkedItems: []string{plateKey}})
	writeIcon(t, filepath.Join(dir, "icons.tar"))
	for _, change := range customize {
		change(dir)
	}

	catalog := filepath.Join(root, "catalog")
	result := must(compile.Compile(compile.Options{DumpDir: dir, OutDir: catalog}))(t)
	st := must(store.OpenCatalog(catalog))(t)
	t.Cleanup(func() { _ = st.Close() })
	srv := httptest.NewServer(api.NewHandler(st))
	t.Cleanup(srv.Close)
	srv.Client().CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return fixture{server: srv, st: st, id: result.CatalogID, etag: `"` + result.CatalogID + `"`,
		steel: entityID("i_", steelKey), plate: entityID("i_", plateKey), fluid: entityID("f_", fluidKey)}
}

func writeLines[T any](t *testing.T, dir, name string, rows ...T) {
	t.Helper()
	f := must(os.Create(filepath.Join(dir, name)))(t)
	defer f.Close()
	gz := gzip.NewWriter(f)
	enc := json.NewEncoder(gz)
	for _, row := range rows {
		check(t, enc.Encode(row))
	}
	check(t, gz.Close())
}

func writeIcon(t *testing.T, path string) {
	t.Helper()
	var body bytes.Buffer
	check(t, png.Encode(&body, image.NewNRGBA(image.Rect(0, 0, 64, 64))))
	f := must(os.Create(path))(t)
	defer f.Close()
	tw := tar.NewWriter(f)
	check(t, tw.WriteHeader(&tar.Header{Name: "i_steel.png", Mode: 0644, Size: int64(body.Len())}))
	_, err := tw.Write(body.Bytes())
	check(t, err)
	check(t, tw.Close())
}

func entityID(prefix, key string) string {
	sum := sha256.Sum256([]byte(key))
	return fmt.Sprintf("%s%x", prefix, sum[:8])
}

func must[T any](value T, err error) func(*testing.T) T {
	return func(t *testing.T) T {
		t.Helper()
		check(t, err)
		return value
	}
}

func check(t *testing.T, err error) {
	t.Helper()
	if err != nil {
		t.Fatal(err)
	}
}
