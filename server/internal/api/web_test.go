package api_test

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	"github.com/CaeliaEve/NeoNEI/server/internal/api"
)

const webIndexHTML = "<!doctype html><title>NeoNEI</title>"

func TestWebHandlerCatalogPassthrough(t *testing.T) {
	f := newFixture(t)
	catalog := f.server.Config.Handler
	wrapped := api.NewWebHandler(catalog, newWebTestRoot(t, t.TempDir(), map[string]string{
		"api/v1/health":                "frontend shadow of health",
		"api/v1/shadow":                "frontend shadow of an unknown API route",
		"assets/atlases/atlas-000.png": "frontend shadow of an atlas",
	}))

	for _, tc := range []struct {
		method, target, body string
		status               int
	}{
		{http.MethodGet, "/api/v1/health", "", http.StatusOK},
		{http.MethodGet, itemsPath + "?q=steel&lang=en_US", "", http.StatusOK},
		{http.MethodGet, atlasPath + "?catalog=" + f.id, "", http.StatusOK},
		{http.MethodGet, "/api/v1/flow/presets?lang=zh_CN", "", http.StatusOK},
		{http.MethodPost, "/api/v1/flow/expand", `{"target":"` + f.plate + `"}`, http.StatusOK},
		{http.MethodOptions, "/api/v1/flow/expand", "", http.StatusNoContent},
		{http.MethodPost, "/api/v1/flow/solve", `{"targets":[{"entityId":"` + f.plate + `","amount":1}]}`, http.StatusOK},
		{http.MethodOptions, "/api/v1/flow/solve", "", http.StatusNoContent},
		{http.MethodGet, "/api/v1/missing", "", http.StatusNotFound},
		{http.MethodGet, "/api/v1/shadow", "", http.StatusNotFound},
		{http.MethodGet, "/api/v1", "", http.StatusNotFound},
		{http.MethodGet, "/api/v1/../v1/health", "", http.StatusNotFound},
		{http.MethodGet, "/assets/atlases/atlas-999.png", "", http.StatusNotFound},
	} {
		t.Run(tc.method+" "+tc.target, func(t *testing.T) {
			serve := func(h http.Handler) *httptest.ResponseRecorder {
				r := httptest.NewRequest(tc.method, tc.target, strings.NewReader(tc.body))
				w := httptest.NewRecorder()
				h.ServeHTTP(w, r)
				return w
			}
			got, want := serve(wrapped), serve(catalog)
			if got.Code != tc.status || !reflect.DeepEqual(got.Header(), want.Header()) || got.Body.String() != want.Body.String() {
				t.Fatalf("wrapped: %d %v %q; catalog: %d %v %q", got.Code, got.Header(), got.Body, want.Code, want.Header(), want.Body)
			}
			if tc.status == http.StatusNotFound {
				var data struct{ Error struct{ Code string } }
				if got.Header().Get("Content-Type") != "application/json; charset=utf-8" ||
					json.Unmarshal(got.Body.Bytes(), &data) != nil || data.Error.Code != "not_found" {
					t.Fatalf("expected a catalog JSON 404, got %v %q", got.Header(), got.Body)
				}
			}
		})
	}
}

func TestWebHandlerFiles(t *testing.T) {
	const (
		asset    = "console.log('NeoNEI');"
		css      = "body { margin: 0; }"
		txt      = "NeoNEI frontend"
		allow    = "GET, HEAD, OPTIONS"
		maxCache = "public, max-age=31536000, immutable"
	)
	root := newWebTestRoot(t, t.TempDir(), map[string]string{
		"assets/app-123.js":        asset,
		"assets/theme/app-xyz.css": css,
		"about this build.txt":     txt,
		"license":                  txt,
	})
	wrapped := api.NewWebHandler(nil, root)
	for _, tc := range []struct {
		method, target     string
		status             int
		body, cache, allow string
	}{
		{http.MethodGet, "/", http.StatusOK, webIndexHTML, "no-cache", ""},
		{http.MethodGet, "/index.html", http.StatusOK, webIndexHTML, "no-cache", ""},
		{http.MethodGet, "/assets/app-123.js?v=1", http.StatusOK, asset, maxCache, ""},
		{http.MethodGet, "/assets/theme/app-xyz.css", http.StatusOK, css, maxCache, ""},
		{http.MethodGet, "/about%20this%20build.txt", http.StatusOK, txt, "", ""},
		{http.MethodGet, "/license", http.StatusOK, txt, "", ""},
		{http.MethodGet, "/item/i_123?lang=en_US", http.StatusOK, webIndexHTML, "no-cache", ""},
		{http.MethodGet, "/domains/structures/sl%3AWayofTime.alchemicalWizardry.common.tileEntity.TEAltar", http.StatusOK, webIndexHTML, "no-cache", ""},
		{http.MethodGet, "/domains/structures/1000", http.StatusOK, webIndexHTML, "no-cache", ""},
		{http.MethodGet, "/domains/gt_oreveins/ore.mix.gtpp1", http.StatusOK, webIndexHTML, "no-cache", ""},
		{http.MethodGet, "/domains/mobs_drops/Thaumcraft.EldritchGolem", http.StatusOK, webIndexHTML, "no-cache", ""},
		{http.MethodGet, "/category/gt.recipe.assembler", http.StatusOK, webIndexHTML, "no-cache", ""},
		{http.MethodGet, "/groups/gt.ingot", http.StatusOK, webIndexHTML, "no-cache", ""},
		{http.MethodGet, "/version.1/plan", http.StatusOK, webIndexHTML, "no-cache", ""},
		{http.MethodHead, "/plan", http.StatusOK, "", "no-cache", ""},
		{http.MethodHead, "/assets/app-123.js", http.StatusOK, "", maxCache, ""},
		{http.MethodGet, "/missing.js", http.StatusNotFound, "404 page not found\n", "", ""},
		{http.MethodGet, "/assets/missing.js", http.StatusNotFound, "404 page not found\n", "", ""},
		{http.MethodGet, "/assets", http.StatusNotFound, "404 page not found\n", "", ""},
		{http.MethodOptions, "/plan", http.StatusNoContent, "", "", allow},
		{http.MethodPost, "/plan", http.StatusMethodNotAllowed, "Method not allowed.\n", "", allow},
	} {
		t.Run(tc.method+" "+tc.target, func(t *testing.T) {
			got := webRequest(wrapped, tc.method, tc.target)
			if got.Code != tc.status || got.Body.String() != tc.body ||
				got.Header().Get("Cache-Control") != tc.cache || got.Header().Get("Allow") != tc.allow {
				t.Fatalf("got %d %v %q; want status %d, cache %q, allow %q, body %q", got.Code, got.Header(), got.Body, tc.status, tc.cache, tc.allow, tc.body)
			}
			if tc.cache == "no-cache" && !strings.HasPrefix(got.Header().Get("Content-Type"), "text/html") {
				t.Fatalf("index must be served as HTML, got %v", got.Header())
			}
		})
	}
}

func TestWebHandlerRejectsUncleanPaths(t *testing.T) {
	parent := t.TempDir()
	check(t, os.WriteFile(filepath.Join(parent, "secret.txt"), []byte("outside the frontend"), 0644))
	root := newWebTestRoot(t, filepath.Join(parent, "dist"), map[string]string{"assets/app.js": "static asset"})
	wrapped := api.NewWebHandler(nil, root)
	for _, target := range []string{
		"/../secret.txt", "/%2e%2e/secret.txt", "/%2e%2e%2fsecret.txt", "/..%5csecret.txt",
		"/assets/../plan", "/assets/./app.js", "/assets//app.js", "/item/%2e%2e", "/%00plan",
	} {
		t.Run(target, func(t *testing.T) {
			got := webRequest(wrapped, http.MethodGet, target)
			if got.Code != http.StatusNotFound || got.Body.String() != "404 page not found\n" {
				t.Fatalf("unclean path served or redirected: %d %v %q", got.Code, got.Header(), got.Body)
			}
		})
	}
}

func TestWebHandlerRejectsSymlinkEscape(t *testing.T) {
	parent := t.TempDir()
	check(t, os.WriteFile(filepath.Join(parent, "secret"), []byte("outside the frontend"), 0644))
	dist := filepath.Join(parent, "dist")
	root := newWebTestRoot(t, dist, nil)
	if err := os.Symlink(filepath.Join("..", "secret"), filepath.Join(dist, "escape")); err != nil {
		t.Skipf("cannot create a symlink: %v", err)
	}
	got := webRequest(api.NewWebHandler(nil, root), http.MethodGet, "/escape")
	if got.Code != http.StatusNotFound || got.Body.String() != "404 page not found\n" {
		t.Fatalf("symlink escape served or fell back to index: %d %q", got.Code, got.Body)
	}
}

func TestWebHandlerDisabled(t *testing.T) {
	catalog := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusTeapot) })
	if got := webRequest(api.NewWebHandler(catalog, nil), http.MethodGet, "/plan"); got.Code != http.StatusTeapot {
		t.Fatalf("catalog did not handle the request: %d %q", got.Code, got.Body)
	}
}

func newWebTestRoot(t *testing.T, dir string, files map[string]string) *os.Root {
	t.Helper()
	check(t, os.MkdirAll(dir, 0755))
	check(t, os.WriteFile(filepath.Join(dir, "index.html"), []byte(webIndexHTML), 0644))
	for name, contents := range files {
		file := filepath.Join(dir, filepath.FromSlash(name))
		check(t, os.MkdirAll(filepath.Dir(file), 0755))
		check(t, os.WriteFile(file, []byte(contents), 0644))
	}
	root := must(os.OpenRoot(dir))(t)
	t.Cleanup(func() { check(t, root.Close()) })
	return root
}

func webRequest(h http.Handler, method, target string) *httptest.ResponseRecorder {
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(method, target, nil))
	return w
}
