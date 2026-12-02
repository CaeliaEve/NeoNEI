package api

import (
	"net/http"
	"net/url"
	"strings"

	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

func (h *catalogAPI) search(w http.ResponseWriter, r *http.Request, q url.Values) {
	query := strings.TrimSpace(q.Get("q"))
	if query == "" {
		h.invalid(w, "q must not be blank.")
		return
	}
	limit, err := parseLimit(q, 8, 25)
	if err != nil {
		h.invalid(w, err.Error())
		return
	}
	lang := q.Get("lang")
	itemQuery := store.ItemQuery{Q: query, Lang: lang, Kind: "item", Page: 1, Limit: limit}
	items, err := h.store.SearchItems(itemQuery)
	if err != nil {
		h.storeError(w, err)
		return
	}
	itemQuery.Kind = "fluid"
	fluids, err := h.store.SearchItems(itemQuery)
	if err != nil {
		h.storeError(w, err)
		return
	}
	cats, err := h.store.SearchCategories(query, lang, limit)
	if err != nil {
		h.storeError(w, err)
		return
	}
	domains, err := h.store.ListDomain("", query, "", lang, 1, limit)
	h.writeJSON(w, r, struct {
		Query      string                    `json:"query"`
		Limit      int                       `json:"limit"`
		Items      *store.ItemPage           `json:"items"`
		Fluids     *store.ItemPage           `json:"fluids"`
		Categories *store.CategorySearchPage `json:"categories"`
		Domains    *store.DomainPage         `json:"domains"`
	}{query, limit, items, fluids, cats, domains}, err)
}

func (h *catalogAPI) ores(w http.ResponseWriter, r *http.Request, q url.Values) {
	p, err := parsePaging(q, 60, 200)
	if err != nil {
		h.invalid(w, err.Error())
		return
	}
	data, err := h.store.ListOres(q.Get("q"), p.Page, p.Limit)
	h.writeJSON(w, r, struct {
		paging
		*store.OrePage
	}{p, data}, err)
}

func (h *catalogAPI) ore(w http.ResponseWriter, r *http.Request, q url.Values) {
	p, err := parsePaging(q, 60, 200)
	if err != nil {
		h.invalid(w, err.Error())
		return
	}
	ore := r.PathValue("ore")
	data, err := h.store.OreItems(ore, q.Get("lang"), p.Page, p.Limit)
	h.writeJSON(w, r, struct {
		Ore string `json:"ore"`
		paging
		*store.ItemPage
	}{ore, p, data}, err)
}

func (h *catalogAPI) groups(w http.ResponseWriter, r *http.Request, q url.Values) {
	p, err := parsePaging(q, 60, 200)
	if err != nil {
		h.invalid(w, err.Error())
		return
	}
	data, err := h.store.ListGroups(q.Get("q"), q.Get("lang"), p.Page, p.Limit)
	h.writeJSON(w, r, struct {
		paging
		*store.GroupPage
	}{p, data}, err)
}

func (h *catalogAPI) group(w http.ResponseWriter, r *http.Request, q url.Values) {
	p, err := parsePaging(q, 60, 200)
	if err != nil {
		h.invalid(w, err.Error())
		return
	}
	data, err := h.store.GetGroup(r.PathValue("groupKey"), q.Get("lang"), p.Page, p.Limit)
	h.writeJSON(w, r, struct {
		paging
		*store.GroupDetail
	}{p, data}, err)
}
