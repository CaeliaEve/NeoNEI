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
	"strings"
	"testing"

	"github.com/CaeliaEve/NeoNEI/server/internal/api"
	"github.com/CaeliaEve/NeoNEI/server/internal/compile"
	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
	"github.com/CaeliaEve/NeoNEI/server/internal/plan"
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
		want := []struct {
			domain string
			count  int
		}{{"genetics_species", 2}, {"gt_materials", 2}}
		if len(got.Domains) != len(want) {
			t.Fatalf("domains: %+v", got.Domains)
		}
		for i, w := range want {
			if got.Domains[i].Domain != w.domain || got.Domains[i].Count != w.count {
				t.Fatalf("domains[%d]: %+v, want %+v", i, got.Domains[i], w)
			}
		}
		if got.Domains[1].IconAtlas == nil {
			t.Fatalf("gt_materials missing representative icon: %+v", got.Domains[1])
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
	return f.requestBody(t, method, path, nil, tags...)
}

func (f fixture) requestBody(t *testing.T, method, path string, input io.Reader, tags ...string) (*http.Response, []byte) {
	t.Helper()
	req := must(http.NewRequest(method, f.server.URL+path, input))(t)
	if input != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	for _, tag := range tags {
		req.Header.Add("If-None-Match", tag)
	}
	res := must(f.server.Client().Do(req))(t)
	defer res.Body.Close()
	body := must(io.ReadAll(res.Body))(t)
	for header, want := range map[string]string{
		"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET, POST, OPTIONS", "Access-Control-Allow-Headers": "Content-Type, If-None-Match",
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
	cache, tag := "public, max-age=60", f.etag
	if res.Request.URL.Path == "/api/v1/flow/expand" || res.Request.URL.Path == "/api/v1/flow/solve" {
		cache, tag = "no-store", ""
	}
	if res.StatusCode != status || res.Header.Get("Content-Type") != "application/json; charset=utf-8" ||
		res.Header.Get("Cache-Control") != cache || res.Header.Get("ETag") != tag {
		t.Fatalf("%s %s: %s %v %s", res.Request.Method, res.Request.URL.Path, res.Status, res.Header, body)
	}
}

func TestBatch1SearchAndBrowse(t *testing.T) {
	f := newFixture(t, func(dir string) {
		writeLines(t, dir, "locales/zh_CN.jsonl.gz",
			dump.LocaleEntry{Kind: "item", Key: steelKey, Name: "§a钢锭"},
			dump.LocaleEntry{Kind: "item", Key: plateKey, Name: "钢锭板"},
			dump.LocaleEntry{Kind: "fluid", Key: fluidKey, Name: "钢锭熔液"},
			dump.LocaleEntry{Kind: "category", Key: assembler, Name: "钢锭组装机"},
			dump.LocaleEntry{Kind: "domain", Key: "gt_materials:Steel", Name: "钢锭材料"},
			dump.LocaleEntry{Kind: "domain", Key: "structures:1000", Name: "钢锭高炉", Tooltip: []string{"线圈"}})
		writeLines(t, dir, "domains/structures.jsonl.gz",
			dump.DomainRecord{Domain: "structures", ID: "1000", Name: "Steel Furnace", LinkedItems: []string{steelKey}})
		writeLines(t, dir, "ore_dict.jsonl.gz",
			dump.OreGroup{Ore: "plateSteel", Members: []string{plateKey}},
			dump.OreGroup{Ore: "ingotSteel", Members: []string{plateKey, steelKey}})
		writeLines(t, dir, "groups.jsonl.gz",
			dump.ItemGroup{Key: "gt.ingot", Order: 1, Representative: steelKey, Members: []string{plateKey, steelKey}},
			dump.ItemGroup{Key: "zz.empty", Order: 0, Representative: "missing:key"},
			dump.ItemGroup{Key: "aa.empty", Order: 0})
	})
	type searchResult struct {
		Query         string
		Limit         int
		Items, Fluids store.ItemPage
		Categories    store.CategorySearchPage
		Domains       store.DomainPage
	}
	for _, q := range []string{"钢锭", "gangding", "gd"} {
		got := getJSON[searchResult](t, f, "/api/v1/search?lang=zh_CN&limit=1&q="+url.QueryEscape(" "+q+" "))
		if got.Query != q || got.Limit != 1 || got.Items.Total != 2 || got.Fluids.Total != 1 ||
			got.Categories.Total != 1 || got.Domains.Total != 2 || len(got.Items.Items) != 1 ||
			len(got.Domains.Records) != 1 || got.Items.Items[0].ID != f.steel || got.Fluids.Items[0].ID != f.fluid ||
			got.Categories.Categories[0].ID != assembler || got.Domains.Records[0].Locale != "zh_CN" {
			t.Fatalf("search %q: %+v", q, got)
		}
	}
	got := getJSON[searchResult](t, f, "/api/v1/search?lang=zh_CN&q=1000")
	if got.Limit != 8 || got.Domains.Total != 1 || got.Domains.Records[0].Domain != "structures" ||
		got.Items.Items == nil || got.Fluids.Items == nil || got.Categories.Categories == nil {
		t.Fatalf("search by ID: %+v", got)
	}
	got = getJSON[searchResult](t, f, "/api/v1/search?q="+assembler)
	if got.Categories.Total != 1 || got.Categories.Categories[0].ID != assembler {
		t.Fatalf("category search by ID: %+v", got)
	}
	for _, q := range []string{"", "?q=+", "?q=steel&limit=0", "?q=steel&limit=26", "?q=steel&limit=abc"} {
		f.expectError(t, http.MethodGet, "/api/v1/search"+q, http.StatusBadRequest, "invalid_query")
	}

	type oresPage struct {
		paging
		store.OrePage
	}
	ores := getJSON[oresPage](t, f, "/api/v1/ores?q=STEEL&page=2&limit=1")
	if ores.Page != 2 || ores.Limit != 1 || ores.Total != 2 || !slices.Equal(ores.Ores, []store.OreSummary{{Ore: "plateSteel", Count: 1}}) {
		t.Fatalf("ores page: %+v", ores)
	}
	ores = getJSON[oresPage](t, f, "/api/v1/ores?q=INGOT")
	if ores.Page != 1 || ores.Limit != 60 || ores.Total != 1 || !slices.Equal(ores.Ores, []store.OreSummary{{Ore: "ingotSteel", Count: 2}}) {
		t.Fatalf("filtered ores: %+v", ores)
	}
	type oreDetail struct {
		Ore string
		itemPage
	}
	const orePath = "/api/v1/ores/ingotSteel"
	first := getJSON[oreDetail](t, f, orePath+"?limit=1&lang=zh_CN")
	second := getJSON[oreDetail](t, f, orePath+"?page=2&limit=1&lang=zh_CN")
	empty := getJSON[oreDetail](t, f, orePath+"?page=3&limit=1")
	if first.Ore != "ingotSteel" || first.Total != 2 || first.Items[0].ID != f.steel || first.Items[0].PlainName != "钢锭" ||
		second.Page != 2 || second.Items[0].ID != f.plate || empty.Items == nil || len(empty.Items) != 0 {
		t.Fatalf("ore members: %+v %+v %+v", first, second, empty)
	}

	type groupsPage struct {
		paging
		store.GroupPage
	}
	for _, q := range []string{"GT.INGOT", "钢锭", "GANGDING", "gd"} {
		groups := getJSON[groupsPage](t, f, "/api/v1/groups?lang=zh_CN&q="+url.QueryEscape(q))
		if groups.Page != 1 || groups.Limit != 60 || groups.Total != 1 || len(groups.Groups) != 1 {
			t.Fatalf("groups search %q: %+v", q, groups)
		}
		group := groups.Groups[0]
		if group.Key != "gt.ingot" || group.Order != 1 || group.MemberCount != 2 ||
			group.Representative == nil || group.Representative.PlainName != "钢锭" {
			t.Fatalf("group search %q: %+v", q, group)
		}
	}
	groups := getJSON[groupsPage](t, f, "/api/v1/groups?page=2&limit=1")
	if groups.Total != 3 || len(groups.Groups) != 1 || groups.Groups[0].Key != "zz.empty" || groups.Groups[0].Representative != nil {
		t.Fatalf("group paging and missing representative: %+v", groups)
	}
	type groupDetail struct {
		paging
		store.GroupDetail
	}
	group := getJSON[groupDetail](t, f, "/api/v1/groups/gt.ingot?lang=zh_CN&page=2&limit=1")
	if group.Group.Representative == nil || group.Group.Representative.ID != f.steel || group.Page != 2 ||
		group.Total != 2 || group.Items[0].ID != f.plate || group.Items[0].PlainName != "钢锭板" {
		t.Fatalf("group members: %+v", group)
	}
	emptyGroup := getJSON[groupDetail](t, f, "/api/v1/groups/aa.empty")
	if emptyGroup.Total != 0 || emptyGroup.Items == nil || emptyGroup.Group.Representative != nil {
		t.Fatalf("empty group: %+v", emptyGroup)
	}
	for _, path := range []string{"/api/v1/ores/missing", "/api/v1/groups/missing"} {
		f.expectError(t, http.MethodGet, path, http.StatusNotFound, "not_found")
	}
	for _, path := range []string{"/api/v1/ores?limit=201", orePath + "?page=0", "/api/v1/groups?limit=201", "/api/v1/groups/gt.ingot?page=0"} {
		f.expectError(t, http.MethodGet, path, http.StatusBadRequest, "invalid_query")
	}
}

func TestAdvancedItemFilters(t *testing.T) {
	const (
		tinyKey    = "test:small_ingot@0"
		dustKey    = "test:powder@0"
		crushedKey = "test:crushed9grade@0"
		antiKey    = "test:anti-matter@0"
		shirtKey   = "test:t-shirt@0"
	)
	f := newFixture(t, func(dir string) {
		writeLines(t, dir, "items.jsonl.gz",
			dump.Item{Key: tinyKey, Registry: "test:small_ingot", ModID: "test", NEIOrder: 1, Ores: []string{"ingotTinySteel", `prefix%_steel`}},
			dump.Item{Key: steelKey, Registry: "gregtech:steel_ingot", ModID: "gregtech", NEIOrder: 2, Ores: []string{`prefix%_\steel`}},
			dump.Item{Key: plateKey, Registry: "example:steel_plate", ModID: "example", NEIOrder: 3, Ores: []string{"plateSteel", `prefixX_\steel`}},
			dump.Item{Key: dustKey, Registry: "test:powder", ModID: "test", NEIOrder: 4, Ores: []string{"dustSteel", `prefix%Z\steel`}},
			dump.Item{Key: crushedKey, Registry: "test:crushed9grade", ModID: "test", NEIOrder: 5},
			dump.Item{Key: antiKey, Registry: "test:anti-matter", ModID: "test", NEIOrder: 6},
			dump.Item{Key: shirtKey, Registry: "test:t-shirt", ModID: "test", NEIOrder: 7})
		writeLines(t, dir, "locales/en_US.jsonl.gz",
			dump.LocaleEntry{Kind: "item", Key: steelKey, Name: "Steel Ingot"},
			dump.LocaleEntry{Kind: "item", Key: tinyKey, Name: "Tiny Steel Ingot"},
			dump.LocaleEntry{Kind: "item", Key: plateKey, Name: "Steel Plate"},
			dump.LocaleEntry{Kind: "item", Key: dustKey, Name: "Steel Dust"},
			dump.LocaleEntry{Kind: "item", Key: crushedKey, Name: "Refined Mineral"},
			dump.LocaleEntry{Kind: "item", Key: antiKey, Name: "Anti-Matter"},
			dump.LocaleEntry{Kind: "item", Key: shirtKey, Name: "T-Shirt"},
			dump.LocaleEntry{Kind: "fluid", Key: fluidKey, Name: "Épaisse Steel Solution"})
		writeLines(t, dir, "locales/zh_CN.jsonl.gz",
			dump.LocaleEntry{Kind: "item", Key: steelKey, Name: "钢锭"},
			dump.LocaleEntry{Kind: "item", Key: tinyKey, Name: "微型钢锭"},
			dump.LocaleEntry{Kind: "fluid", Key: fluidKey, Name: "熔融钢"})
	})
	tiny, dust := entityID("i_", tinyKey), entityID("i_", dustKey)
	crushed, anti, shirt := entityID("i_", crushedKey), entityID("i_", antiKey), entityID("i_", shirtKey)
	for _, tc := range []struct {
		name, params string
		want         []string
	}{
		{"exact", "ore=ingotSteel", []string{f.steel}},
		{"exact case sensitive", "ore=INGOTSTEEL", nil},
		{"exact literal punctuation", "ore=" + url.QueryEscape(`prefix%_\steel`), []string{f.steel}},
		{"ore prefix", "ore=InGoT*", []string{tiny, f.steel}},
		{"ore substring", "ore=*STEEL*&sort=nei", []string{tiny, f.steel, f.plate, dust}},
		{"ore wildcard escapes", "ore=" + url.QueryEscape(`PREFIX%_\*`), []string{f.steel}},
		{"all oredicted items", "ore=*", []string{tiny, f.steel, f.plate, dust}},
		{"no oredicted fluids", "ore=*&kind=fluid", nil},
		{"exclude with ore only", "ore=ingot*&exclude=TiNy", []string{f.steel}},
		{"ranked FTS with ore", "q=steel&ore=ingot*&sort=relevance", []string{f.steel, tiny}},
		{"NEI FTS with ore", "q=steel&ore=ingot*&sort=nei", []string{tiny, f.steel}},
		{"inline excludes with relevance", "q=steel+-tiny+-dust&sort=relevance", []string{f.steel, f.plate, f.fluid}},
		{"inline registry exclusion without FTS", "q=-crushed", []string{tiny, f.steel, f.plate, dust, anti, shirt, f.fluid}},
		{"digit after hyphen", "q=-9grade&kind=item", []string{tiny, f.steel, f.plate, dust, anti, shirt}},
		{"hyphenated query", "q=anti-matter+-dust", []string{anti}},
		{"second hyphenated query", "q=t-shirt", []string{shirt}},
		{"hyphen before a symbol is positive", "q=steel+-%2Atiny", []string{tiny}},
		{"CJK inline", "q=" + url.QueryEscape("steel -微型"), []string{dust, f.steel, f.plate, f.fluid}},
		{"pinyin in another locale", "q=steel&lang=en_US&sort=nei&exclude=WEIXING", []string{f.steel, f.plate, dust, f.fluid}},
		{"pinyin initials in another locale", "q=steel&lang=en_US&sort=nei&exclude=WXGD", []string{f.steel, f.plate, dust, f.fluid}},
		{"unicode case in fluid translation", "q=steel&kind=fluid&lang=en_US&exclude=" + url.QueryEscape("épaisse"), nil},
		{"fluid registry", "q=steel&exclude=MOLTEN.&kind=fluid", nil},
		{"repeatable mixed separators", "q=steel+-TINY&exclude=tiny,dust&exclude=" + url.QueryEscape("MOLTEN.　plate"), []string{f.steel}},
		{"literal exclusion punctuation", "q=steel&ore=ingot*&exclude=%25", []string{f.steel, tiny}},
		{"eight unique terms, including 64 runes", "q=anti-matter+-x6+-x7+-x8+-X2&exclude=x2,x3,x4,x5," + url.QueryEscape(strings.Repeat("钢", 64)), []string{anti}},
		{"empty exclusion values", "q=Refined&exclude=&exclude=,+,", []string{crushed}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			got := getJSON[itemPage](t, f, itemsPath+"?"+tc.params)
			var ids []string
			for _, item := range got.Items {
				ids = append(ids, item.ID)
			}
			if got.Total != len(tc.want) || got.Items == nil || !slices.Equal(ids, tc.want) {
				t.Fatalf("total %d, IDs %v; want %v", got.Total, ids, tc.want)
			}
		})
	}
	// Tiny is first in NEI order. It must be removed before LIMIT/OFFSET, even without FTS.
	for _, params := range []string{"ore=*", "q=steel"} {
		got := getJSON[itemPage](t, f, itemsPath+"?"+params+"&exclude=tiny&sort=nei&page=2&limit=1&kind=item")
		if got.Total != 3 || got.Page != 2 || got.Limit != 1 || len(got.Items) != 1 || got.Items[0].ID != f.plate {
			t.Fatalf("%s: filtered page %+v", params, got)
		}
	}
	for _, params := range []string{
		"exclude=a,b,c,d,e,f,g,h,i",
		"exclude=a,b,c,d&exclude=e,f,g,h&q=-i",
		"exclude=" + url.QueryEscape(strings.Repeat("钢", 65)),
		"q=" + url.QueryEscape("steel -"+strings.Repeat("钢", 65)),
	} {
		f.expectError(t, http.MethodGet, itemsPath+"?"+params, http.StatusBadRequest, "invalid_query")
	}
}

func TestAdvancedRecipeFilters(t *testing.T) {
	f := newFixture(t, func(dir string) {
		var recipes []dump.Recipe
		for _, row := range []struct {
			order                      int
			category, tier, properties string
		}{
			{1, assembler, "ULV", `{"circuit":0,"cleanroom":true}`},
			{2, assembler, "LV", `{"circuit":7,"specialValue":-200,"fake":true}`},
			{3, assembler, "MV", `{"circuit":7,"low_gravity":true,"coil_heat":1800,"fake":false}`},
			{4, assembler, "HV", `{"circuit":255,"specialValue":-100,"fusion_threshold":160000000}`},
			{5, assembler, "LuV", `{"circuit":"255","cleanroom":false,"low_gravity":false,"coil_heat":0,"fusion_threshold":-1}`},
			{6, assembler, "MAX", ""},
			{7, assembler, "", `{"circuit":7}`},
			{11, "crafting", "LV", `{"circuit":7,"cleanroom":true,"coil_heat":200}`},
			{12, "crafting", "HV", `{"circuit":7,"cleanroom":true,"fake":1}`},
			{13, "crafting", "", ""},
		} {
			recipe := dump.Recipe{Category: row.category, Order: row.order, Adapter: "gt5u",
				Inputs:  []dump.RecipeInput{{Kind: "item", Choices: []dump.RecipeChoice{{Key: steelKey}}}},
				Outputs: []dump.RecipeOutput{{Kind: "item", Key: plateKey}}}
			if row.properties != "" {
				recipe.Properties = json.RawMessage(row.properties)
			}
			if row.tier != "" {
				recipe.VoltageTier = &row.tier
			} else {
				recipe.Adapter = "vanilla_crafting"
			}
			if row.order == 1 || row.order == 6 {
				recipe.Outputs = append(recipe.Outputs, dump.RecipeOutput{Kind: "item", Key: steelKey})
			}
			if row.order == 6 {
				recipe.Inputs = nil
			}
			recipes = append(recipes, recipe)
		}
		writeLines(t, dir, "recipes.jsonl.gz", recipes...)
	})
	itemPath := itemsPath + "/" + f.steel + "/recipes"
	categoryPath := "/api/v1/categories/" + assembler + "/recipes"
	orders := func(recipes []store.RecipeSummary) []int {
		var out []int
		for _, recipe := range recipes {
			out = append(out, recipe.Order)
		}
		return out
	}
	type categoryPage struct {
		paging
		store.CategoryRecipesPage
	}
	for _, tc := range []struct {
		params string
		want   []int
	}{
		{"minVoltageTier=&maxVoltageTier=&special=", []int{1, 2, 3, 4, 5, 6, 7, 11, 12, 13}},
		{"minVoltageTier=MV", []int{3, 4, 5, 6, 12}},
		{"maxVoltageTier=LV", []int{1, 2, 11}},
		{"minVoltageTier=ULV&maxVoltageTier=MAX", []int{1, 2, 3, 4, 5, 6, 11, 12}},
		{"minVoltageTier=IV&maxVoltageTier=LuV", []int{5}},
		{"minVoltageTier=LV&maxVoltageTier=HV", []int{2, 3, 4, 11, 12}},
		{"minVoltageTier=LV&maxVoltageTier=LV", []int{2, 11}},
		{"minVoltageTier=LV&maxVoltageTier=HV&voltageTier=HV", []int{4, 12}},
		{"minVoltageTier=LV&maxVoltageTier=HV&voltageTier=LuV", nil},
		{"circuit=0", []int{1}},
		{"circuit=7", []int{2, 3, 7, 11, 12}},
		{"circuit=255", []int{4}},
		{"special=cleanroom", []int{1, 2, 11, 12}},
		{"special=low_gravity", []int{3, 4}},
		{"special=coil", []int{3, 11}},
		{"special=fusion", []int{4}},
		{"special=fake", []int{2, 12}},
		{"special=real", []int{1, 3, 4, 5, 6, 7, 11, 13}},
		{"adapter=gt5u&minVoltageTier=LV&maxVoltageTier=HV&circuit=7&special=cleanroom", []int{2, 11, 12}},
	} {
		t.Run(tc.params, func(t *testing.T) {
			got := getJSON[recipesPage](t, f, itemPath+"?"+tc.params)
			if got.Total != len(tc.want) || got.Recipes == nil || !slices.Equal(orders(got.Recipes), tc.want) {
				t.Fatalf("item recipes: total %d, orders %v; want %v", got.Total, orders(got.Recipes), tc.want)
			}
			var assemblerOrders []int
			for _, order := range tc.want {
				if order < 10 {
					assemblerOrders = append(assemblerOrders, order)
				}
			}
			wantFacets := map[string]int{}
			if n := len(assemblerOrders); n > 0 {
				wantFacets[assembler] = n
			}
			if n := len(tc.want) - len(assemblerOrders); n > 0 {
				wantFacets["crafting"] = n
			}
			if len(got.Categories) != len(wantFacets) {
				t.Fatalf("item facets: %+v; want %v", got.Categories, wantFacets)
			}
			for _, category := range got.Categories {
				if wantFacets[category.ID] != category.RecipeCount || category.RecipeCount == 0 {
					t.Fatalf("item facets: %+v; want %v", got.Categories, wantFacets)
				}
				delete(wantFacets, category.ID)
			}
			cat := getJSON[categoryPage](t, f, categoryPath+"?"+tc.params)
			if cat.Total != len(assemblerOrders) || cat.Recipes == nil || !slices.Equal(orders(cat.Recipes), assemblerOrders) || cat.Category.RecipeCount != 7 {
				t.Fatalf("category recipes: total %d, orders %v, category count %d; want orders %v and category count 7", cat.Total, orders(cat.Recipes), cat.Category.RecipeCount, assemblerOrders)
			}
		})
	}
	got := getJSON[recipesPage](t, f, itemPath+"?direction=use&category=crafting&adapter=gt5u&minVoltageTier=ULV&maxVoltageTier=HV&circuit=7&special=cleanroom&page=2&limit=1")
	if got.Total != 2 || got.Page != 2 || got.Limit != 1 || !slices.Equal(orders(got.Recipes), []int{12}) ||
		len(got.Categories) != 2 || got.Categories[0].ID != assembler || got.Categories[0].RecipeCount != 1 ||
		got.Categories[1].ID != "crafting" || got.Categories[1].RecipeCount != 2 {
		t.Fatalf("item filtered page and cross-category facets: %+v", got)
	}
	cat := getJSON[categoryPage](t, f, categoryPath+"?circuit=7&page=2&limit=1")
	if cat.Total != 3 || cat.Page != 2 || cat.Limit != 1 || !slices.Equal(orders(cat.Recipes), []int{3}) {
		t.Fatalf("category filtered page: %+v", cat)
	}
	for _, path := range []string{itemPath, categoryPath} {
		for _, params := range []string{
			"minVoltageTier=lv", "maxVoltageTier=LUV", "minVoltageTier=ULV&maxVoltageTier=unknown", "minVoltageTier=LuV&maxVoltageTier=IV",
			"circuit=", "circuit=-1", "circuit=256", "circuit=1.5", "circuit=NaN", "circuit=99999999999999999999",
			"special=cleanroom,coil", "special=LOW_GRAVITY", "special=unknown",
		} {
			f.expectError(t, http.MethodGet, path+"?"+params, http.StatusBadRequest, "invalid_query")
		}
	}
}

func TestNeoFlowHTTP(t *testing.T) {
	const (
		presetsPath = "/api/v1/flow/presets"
		expandPath  = "/api/v1/flow/expand"
		solvePath   = "/api/v1/flow/solve"
		circuit     = "gregtech:gt.integrated_circuit@1"
	)
	f := newFixture(t, func(dir string) {
		eu := int64(30)
		ticks := int64(20)
		lv := "LV"
		hv := "HV"
		real := dump.Recipe{
			Category: assembler, Adapter: "gt5u", Order: 1, EUPerTick: &eu, DurationTicks: &ticks, VoltageTier: &lv,
			Inputs: []dump.RecipeInput{
				{Slot: 0, Kind: "item", Choices: []dump.RecipeChoice{{Key: steelKey, Amount: 2, Consume: "consume", Chance: 10000}}},
				{Slot: 1, Kind: "item", Choices: []dump.RecipeChoice{{Key: circuit, Amount: 0, Consume: "keep"}}},
			},
			Outputs: []dump.RecipeOutput{{Slot: 0, Key: plateKey, Kind: "item", Amount: 2, Chance: 10000, Role: "result"}},
		}
		fake := real
		fake.Order, fake.Inputs, fake.Properties = 0, nil, json.RawMessage(`{"fake":true}`)
		overTier := real
		overTier.VoltageTier = &hv
		excluded := real
		excluded.Category = "crafting"
		excluded.Order = 0
		recipes := []dump.Recipe{overTier, excluded, fake, real, {
			Category: "smelting", Adapter: "gt5u", EUPerTick: &eu, DurationTicks: &ticks, VoltageTier: &lv,
			Inputs: []dump.RecipeInput{
				{Slot: 0, Kind: "fluid", Choices: []dump.RecipeChoice{{Key: fluidKey, Amount: 144, Consume: "consume", Chance: 10000}}},
			},
			Outputs: []dump.RecipeOutput{{Slot: 0, Key: steelKey, Kind: "item", Amount: 1, Chance: 10000, Role: "result"}},
		}}
		writeLines(t, dir, "recipes.jsonl.gz", recipes...)
	})

	// 1. GET /api/v1/flow/presets + ETag 304 caching
	presets := getJSON[plan.PresetsResponse](t, f, presetsPath+"?lang=zh_CN")
	if len(presets.VoltageTiers) != len(plan.VoltageTiers) || len(presets.Coils) != len(plan.HeatingCoils) ||
		len(presets.Machines) != len(plan.BuiltinPresets) || len(presets.BaseBuses) == 0 {
		t.Fatalf("unexpected presets: %+v", presets)
	}
	notMod, _ := f.request(t, http.MethodGet, presetsPath, f.etag)
	if notMod.StatusCode != http.StatusNotModified {
		t.Fatalf("presets ETag: got %d, want 304", notMod.StatusCode)
	}

	// 2. POST /api/v1/flow/expand (rate mode with MV overclocking)
	expandBody := fmt.Sprintf(`{"target":%q,"amount":2,"mode":"rate","timeUnit":"s","lang":"zh_CN","maxVoltageTier":"MV","excludeCategories":["crafting"]}`, f.plate)
	res, body := f.requestBody(t, http.MethodPost, expandPath, strings.NewReader(expandBody), f.etag, "*")
	f.checkJSON(t, res, body, http.StatusOK)
	if res.Header.Get("Cache-Control") != "no-store" || res.Header.Get("ETag") != "" {
		t.Fatalf("expand cache headers: %v", res.Header)
	}
	var expanded plan.ExpandResult
	check(t, json.Unmarshal(body, &expanded))
	if expanded.Solution == nil || expanded.Solution.Status != "optimal" || len(expanded.Graph.Nodes) != 2 ||
		len(expanded.Solution.RawInputs) != 1 || expanded.Solution.RawInputs[0].EntityID != f.fluid ||
		expanded.Solution.RawInputs[0].Amount != 288 ||
		len(expanded.Solution.Catalysts) != 1 || expanded.Solution.Catalysts[0].EntityID != circuit ||
		expanded.Solution.Entities[f.steel].PlainName != "钢锭" || expanded.Solution.Nodes[0].Overclock.VoltageTier != "MV" {
		t.Fatalf("expand rate result: %s", body)
	}

	// 3. POST /api/v1/flow/expand candidatesOnly preview
	candBody := fmt.Sprintf(`{"expandEntityId":%q,"candidatesOnly":true,"maxVoltageTier":"MV","excludeCategories":["crafting"],"lang":"zh_CN"}`, f.plate)
	res, body = f.requestBody(t, http.MethodPost, expandPath, strings.NewReader(candBody))
	f.checkJSON(t, res, body, http.StatusOK)
	var preview plan.ExpandResult
	check(t, json.Unmarshal(body, &preview))
	if preview.Solution != nil || len(preview.Candidates) < 1 || preview.Candidates[0].Fake ||
		preview.Candidates[0].Overclock.VoltageTier != "MV" || preview.Entities[f.steel].PlainName != "钢锭" {
		t.Fatalf("candidatesOnly preview: %s", body)
	}

	// 4. POST /api/v1/flow/solve on the returned graph in batch mode
	graph := expanded.Graph
	graph.Mode = "batch"
	solveBytes, err := json.Marshal(graph)
	check(t, err)
	res, body = f.requestBody(t, http.MethodPost, solvePath, strings.NewReader(string(solveBytes)))
	f.checkJSON(t, res, body, http.StatusOK)
	var solved plan.FlowResult
	check(t, json.Unmarshal(body, &solved))
	if solved.Status != "optimal" || solved.Mode != "batch" || solved.Energy.TotalEU <= 0 || len(solved.Edges) != 1 {
		t.Fatalf("batch solve result: %s", body)
	}

	// 5. Validation, 404, 405, CORS OPTIONS, and removed legacy /api/v1/plan
	for _, tc := range []struct {
		label, path, input, code string
		status                   int
	}{
		{"expand empty", expandPath, "", "invalid_query", 400},
		{"expand null", expandPath, "null", "invalid_query", 400},
		{"expand malformed", expandPath, `{"target":`, "invalid_query", 400},
		{"expand unknown field", expandPath, fmt.Sprintf(`{"target":%q,"extra":true}`, f.plate), "invalid_query", 400},
		{"expand trailing", expandPath, fmt.Sprintf(`{"target":%q} {}`, f.plate), "invalid_query", 400},
		{"expand bad tier", expandPath, fmt.Sprintf(`{"target":%q,"maxVoltageTier":"lv"}`, f.plate), "invalid_query", 400},
		{"expand bad mode", expandPath, fmt.Sprintf(`{"target":%q,"mode":"turbo"}`, f.plate), "invalid_query", 400},
		{"expand bad override", expandPath, fmt.Sprintf(`{"target":%q,"overrides":{%q:"missing"}}`, f.plate, f.plate), "invalid_query", 400},
		{"expand unknown target", expandPath, `{"target":"missing"}`, "not_found", 404},
		{"expand oversized", expandPath, fmt.Sprintf(`{"target":%q}`, f.plate) + strings.Repeat(" ", 256<<10), "invalid_query", 400},
		{"solve missing targets", solvePath, `{"nodes":[]}`, "invalid_query", 400},
		{"solve unknown target", solvePath, `{"targets":[{"entityId":"missing","amount":1}]}`, "not_found", 404},
		{"solve bad coil", solvePath, fmt.Sprintf(`{"targets":[{"entityId":%q,"amount":1}],"nodes":[{"id":"n1","recipeId":"r1","machine":{"coilTier":"lava"}}]}`, f.plate), "invalid_query", 400},
		{"solve oversized", solvePath, fmt.Sprintf(`{"targets":[{"entityId":%q,"amount":1}]}`, f.plate) + strings.Repeat(" ", 256<<10), "invalid_query", 400},
	} {
		t.Run(tc.label, func(t *testing.T) {
			res, body := f.requestBody(t, http.MethodPost, tc.path, strings.NewReader(tc.input), f.etag)
			f.checkJSON(t, res, body, tc.status)
			var got struct{ Error struct{ Code string } }
			check(t, json.Unmarshal(body, &got))
			if got.Error.Code != tc.code {
				t.Fatalf("want %s: %s", tc.code, body)
			}
		})
	}
	for _, postPath := range []string{expandPath, solvePath} {
		method := f.expectError(t, http.MethodGet, postPath, http.StatusMethodNotAllowed, "method_not_allowed")
		preflight, _ := f.request(t, http.MethodOptions, postPath)
		if preflight.StatusCode != http.StatusNoContent || preflight.Header.Get("Allow") != "POST, OPTIONS" ||
			method.Header.Get("Allow") != "POST, OPTIONS" {
			t.Fatalf("%s methods: %v %v", postPath, method.Header, preflight.Header)
		}
	}
	f.expectError(t, http.MethodPost, "/api/v1/plan", http.StatusNotFound, "not_found")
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
