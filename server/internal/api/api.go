// Package api serves a read-only NeoNEI catalog over HTTP.
package api

import (
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"path"
	"regexp"
	"strconv"
	"strings"

	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

type catalogAPI struct {
	store *store.Store
	etag  string
}

// NewHandler serves the open catalog snapshot. The caller owns the store.
func NewHandler(st *store.Store) http.Handler {
	h := &catalogAPI{store: st, etag: `"` + st.CatalogID() + `"`}
	mux := http.NewServeMux()
	get := func(pattern string, serve func(http.ResponseWriter, *http.Request, url.Values)) {
		mux.HandleFunc(pattern, func(w http.ResponseWriter, r *http.Request) {
			if r.Method != http.MethodGet {
				w.Header().Set("Allow", "GET, OPTIONS")
				h.writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "Only GET and OPTIONS are supported.")
				return
			}
			query, err := url.ParseQuery(r.URL.RawQuery)
			if err != nil {
				h.invalid(w, "Malformed query string.")
				return
			}
			serve(w, r, query)
		})
	}
	get("/api/v1/health", h.health)
	get("/api/v1/meta", h.meta)
	get("/api/v1/items", h.items)
	get("/api/v1/items/{id}", h.item)
	get("/api/v1/items/{id}/recipes", h.itemRecipes)
	get("/api/v1/recipes/{id}", h.recipe)
	get("/api/v1/categories", h.categories)
	get("/api/v1/categories/{id}/recipes", h.categoryRecipes)
	get("/api/v1/domains", h.domains)
	get("/api/v1/domains/{domain}", h.domain)
	get("/api/v1/domains/{domain}/{id}", h.domainRecord)
	get("/api/v1/search", h.search)
	get("/api/v1/ores", h.ores)
	get("/api/v1/ores/{ore}", h.ore)
	get("/api/v1/groups", h.groups)
	get("/api/v1/groups/{groupKey}", h.group)
	get("/api/v1/flow/presets", h.flowPresets)
	mux.HandleFunc("/api/v1/flow/expand", h.flowExpand)
	mux.HandleFunc("/api/v1/flow/solve", h.flowSolve)
	get("/assets/atlases/{file}", h.atlas)
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) { h.notFound(w) })

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Access-Control-Allow-Origin", "*")
		w.Header().Set("Access-Control-Allow-Methods", "GET, POST, OPTIONS")
		w.Header().Set("Access-Control-Allow-Headers", "Content-Type, If-None-Match")
		if r.Method == http.MethodOptions {
			allow := "GET, OPTIONS"
			if r.URL.Path == "/api/v1/flow/expand" || r.URL.Path == "/api/v1/flow/solve" {
				allow = "POST, OPTIONS"
			}
			w.Header().Set("Allow", allow)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		// ServeMux would redirect paths with dot segments or repeated slashes.
		if p := r.URL.EscapedPath(); p != path.Clean(p) {
			h.notFound(w)
			return
		}
		mux.ServeHTTP(w, r)
	})
}

func (h *catalogAPI) health(w http.ResponseWriter, r *http.Request, _ url.Values) {
	h.writeJSON(w, r, map[string]string{"status": "ok", "catalogId": h.store.CatalogID()}, nil)
}

func (h *catalogAPI) meta(w http.ResponseWriter, r *http.Request, _ url.Values) {
	data, err := h.store.Meta()
	h.writeJSON(w, r, data, err)
}

func (h *catalogAPI) item(w http.ResponseWriter, r *http.Request, q url.Values) {
	data, err := h.store.GetItem(r.PathValue("id"), q.Get("lang"))
	h.writeJSON(w, r, data, err)
}

func (h *catalogAPI) recipe(w http.ResponseWriter, r *http.Request, q url.Values) {
	data, err := h.store.GetRecipe(r.PathValue("id"), q.Get("lang"))
	h.writeJSON(w, r, data, err)
}

func (h *catalogAPI) categories(w http.ResponseWriter, r *http.Request, q url.Values) {
	data, err := h.store.ListCategories(q.Get("lang"))
	h.writeJSON(w, r, struct {
		Categories []store.CategorySummary `json:"categories"`
	}{data}, err)
}

func (h *catalogAPI) domainRecord(w http.ResponseWriter, r *http.Request, q url.Values) {
	data, err := h.store.GetDomainRecord(r.PathValue("domain"), r.PathValue("id"), q.Get("lang"))
	h.writeJSON(w, r, data, err)
}

func (h *catalogAPI) domains(w http.ResponseWriter, r *http.Request, _ url.Values) {
	data, err := h.store.ListDomains()
	h.writeJSON(w, r, struct {
		Domains []store.DomainCount `json:"domains"`
	}{data}, err)
}

var atlasName = regexp.MustCompile(`^atlas-\d{3,}\.png$`)

func (h *catalogAPI) atlas(w http.ResponseWriter, r *http.Request, _ url.Values) {
	name := r.PathValue("file")
	if !atlasName.MatchString(name) {
		h.invalid(w, "Invalid atlas filename.")
		return
	}
	f, err := os.OpenInRoot(h.store.AtlasDir(), name)
	if err != nil {
		h.storeError(w, err)
		return
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil {
		h.storeError(w, err)
		return
	}
	if !info.Mode().IsRegular() {
		h.notFound(w)
		return
	}
	w.Header().Set("Content-Type", "image/png")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
	w.Header().Set("ETag", h.etag)
	if matchesETag(r, h.etag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	w.Header().Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	if _, err := io.Copy(w, f); err != nil {
		log.Printf("serve atlas %q: %v", name, err)
	}
}

func (h *catalogAPI) jsonHeaders(w http.ResponseWriter) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	if w.Header().Get("Cache-Control") != "no-store" {
		w.Header().Set("Cache-Control", "public, max-age=60")
		w.Header().Set("ETag", h.etag)
	}
}

func (h *catalogAPI) writeJSON(w http.ResponseWriter, r *http.Request, data any, err error) {
	if err != nil {
		h.storeError(w, err)
		return
	}
	if r.Method == http.MethodGet && matchesETag(r, h.etag) {
		h.jsonHeaders(w)
		w.WriteHeader(http.StatusNotModified)
		return
	}
	body, err := json.Marshal(data)
	if err != nil {
		h.storeError(w, err)
		return
	}
	h.jsonHeaders(w)
	_, _ = w.Write(body)
}

type errorDetail struct {
	Code    string `json:"code"`
	Message string `json:"message"`
}

func (h *catalogAPI) writeError(w http.ResponseWriter, status int, code, message string) {
	h.jsonHeaders(w)
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(struct {
		Error errorDetail `json:"error"`
	}{errorDetail{code, message}})
}

func (h *catalogAPI) invalid(w http.ResponseWriter, message string) {
	h.writeError(w, http.StatusBadRequest, "invalid_query", message)
}

func (h *catalogAPI) notFound(w http.ResponseWriter) {
	h.writeError(w, http.StatusNotFound, "not_found", "Resource not found.")
}

func (h *catalogAPI) storeError(w http.ResponseWriter, err error) {
	if errors.Is(err, store.ErrNotFound) || errors.Is(err, os.ErrNotExist) {
		h.notFound(w)
		return
	}
	log.Printf("read catalog %q: %v", h.store.CatalogID(), err)
	h.writeError(w, http.StatusInternalServerError, "internal_error", "Could not read the catalog.")
}

func matchesETag(r *http.Request, etag string) bool {
	for _, value := range r.Header.Values("If-None-Match") {
		value = strings.TrimSpace(value)
		if value == "*" {
			return true
		}
		for value != "" {
			tag, _ := strings.CutPrefix(strings.TrimLeft(value, ", \t"), "W/")
			if !strings.HasPrefix(tag, `"`) {
				break
			}
			// Commas inside the quoted catalog ID are part of the tag.
			opaque, rest, ok := strings.Cut(tag[1:], `"`)
			rest = strings.TrimLeft(rest, " \t")
			if !ok || (rest != "" && rest[0] != ',') {
				break
			}
			if tag[:len(opaque)+2] == etag {
				return true
			}
			value = rest
		}
	}
	return false
}
