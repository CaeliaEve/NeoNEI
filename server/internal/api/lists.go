package api

import (
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strconv"

	"github.com/CaeliaEve/NeoNEI/server/internal/store"
)

type paging struct {
	Page  int `json:"page"`
	Limit int `json:"limit"`
}

func parsePaging(q url.Values, defaultLimit, maxLimit int) (paging, error) {
	p := paging{Page: 1, Limit: defaultLimit}
	if q.Has("page") {
		page, err := strconv.Atoi(q.Get("page"))
		if err != nil || page < 1 {
			return p, errors.New("page must be a positive integer")
		}
		p.Page = page
	}
	if q.Has("limit") {
		limit, err := strconv.Atoi(q.Get("limit"))
		if err != nil || limit < 1 || limit > maxLimit {
			return p, fmt.Errorf("limit must be an integer between 1 and %d", maxLimit)
		}
		p.Limit = limit
	}
	return p, nil
}

func (h *catalogAPI) items(w http.ResponseWriter, r *http.Request, q url.Values) {
	p, err := parsePaging(q, 60, 200)
	if err != nil {
		h.invalid(w, err.Error())
		return
	}
	kind := "all"
	if q.Has("kind") {
		kind = q.Get("kind")
	}
	switch kind {
	case "all", "item", "fluid":
	default:
		h.invalid(w, "kind must be all, item, or fluid.")
		return
	}
	sort := q.Get("sort")
	switch sort {
	case "", "relevance", "nei":
	default:
		h.invalid(w, "sort must be relevance, nei, or empty.")
		return
	}
	data, err := h.store.SearchItems(store.ItemQuery{
		Q: q.Get("q"), Lang: q.Get("lang"), Kind: kind, Mod: q.Get("mod"),
		Ore: q.Get("ore"), Group: q.Get("group"), Sort: sort, Page: p.Page, Limit: p.Limit,
	})
	h.writeJSON(w, r, struct {
		paging
		*store.ItemPage
	}{p, data}, err)
}

func (h *catalogAPI) itemRecipes(w http.ResponseWriter, r *http.Request, q url.Values) {
	p, err := parsePaging(q, 20, 100)
	if err != nil {
		h.invalid(w, err.Error())
		return
	}
	direction := q.Get("direction")
	switch direction {
	case "", "produce", "use":
	default:
		h.invalid(w, "direction must be produce, use, or empty.")
		return
	}
	id, lang := r.PathValue("id"), q.Get("lang")
	data, err := h.store.ItemRecipes(id, direction, q.Get("category"), lang, p.Page, p.Limit)
	if err == nil && data.Total == 0 && len(data.Categories) == 0 {
		// An empty page can represent either an existing entity or an unknown ID.
		_, err = h.store.GetItem(id, lang)
	}
	h.writeJSON(w, r, struct {
		paging
		*store.ItemRecipesPage
	}{p, data}, err)
}

func (h *catalogAPI) domain(w http.ResponseWriter, r *http.Request, q url.Values) {
	p, err := parsePaging(q, 40, 100)
	if err != nil {
		h.invalid(w, err.Error())
		return
	}
	domain := r.PathValue("domain")
	data, err := h.store.ListDomain(domain, q.Get("q"), q.Get("item"), q.Get("lang"), p.Page, p.Limit)
	h.writeJSON(w, r, struct {
		Domain string `json:"domain"`
		paging
		*store.DomainPage
	}{domain, p, data}, err)
}
