package api

import (
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"strings"
	"unicode"
	"unicode/utf8"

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
	limit, err := parseLimit(q, defaultLimit, maxLimit)
	p.Limit = limit
	return p, err
}

func parseLimit(q url.Values, defaultLimit, maxLimit int) (int, error) {
	if !q.Has("limit") {
		return defaultLimit, nil
	}
	limit, err := strconv.Atoi(q.Get("limit"))
	if err != nil || limit < 1 || limit > maxLimit {
		return 0, fmt.Errorf("limit must be an integer between 1 and %d", maxLimit)
	}
	return limit, nil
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
	positive, exclude, err := parseItemTerms(q)
	if err != nil {
		h.invalid(w, err.Error())
		return
	}
	data, err := h.store.SearchItems(store.ItemQuery{
		Q: positive, Exclude: exclude, Lang: q.Get("lang"), Kind: kind, Mod: q.Get("mod"),
		Ore: q.Get("ore"), Group: q.Get("group"), Sort: sort, Page: p.Page, Limit: p.Limit,
	})
	h.writeJSON(w, r, struct {
		paging
		*store.ItemPage
	}{p, data}, err)
}

func parseItemTerms(q url.Values) (string, []string, error) {
	const maxTerms, maxRunes = 8, 64
	var exclude []string
	add := func(term string) error {
		if utf8.RuneCountInString(term) > maxRunes {
			return fmt.Errorf("exclude terms must be at most %d runes each", maxRunes)
		}
		term = strings.ToLower(term)
		if !slices.Contains(exclude, term) {
			if len(exclude) == maxTerms {
				return fmt.Errorf("at most %d exclude terms are allowed", maxTerms)
			}
			exclude = append(exclude, term)
		}
		return nil
	}
	for _, value := range q["exclude"] {
		for _, term := range strings.FieldsFunc(value, func(r rune) bool { return r == ',' || unicode.IsSpace(r) }) {
			if err := add(term); err != nil {
				return "", nil, err
			}
		}
	}
	positive := q.Get("q")
	if strings.Contains(positive, "-") {
		tokens := strings.Fields(positive)
		kept := tokens[:0]
		for _, token := range tokens {
			if token[0] == '-' {
				r, _ := utf8.DecodeRuneInString(token[1:])
				if unicode.IsLetter(r) || unicode.IsDigit(r) || unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Hangul) {
					if err := add(token[1:]); err != nil {
						return "", nil, err
					}
					continue
				}
			}
			kept = append(kept, token)
		}
		if len(kept) != len(tokens) {
			positive = strings.Join(kept, " ")
		}
	}
	return positive, exclude, nil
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
	filters, err := parseRecipeFilters(q)
	if err != nil {
		h.invalid(w, err.Error())
		return
	}
	id, lang := r.PathValue("id"), q.Get("lang")
	data, err := h.store.ItemRecipes(id, direction, q.Get("category"), lang, p.Page, p.Limit, filters)
	if err == nil && data.Total == 0 && len(data.Categories) == 0 {
		// An empty page can represent either an existing entity or an unknown ID.
		_, err = h.store.GetItem(id, lang)
	}
	h.writeJSON(w, r, struct {
		paging
		*store.ItemRecipesPage
	}{p, data}, err)
}

func parseRecipeFilters(q url.Values) (store.RecipeFilters, error) {
	f := store.RecipeFilters{
		Adapter: q.Get("adapter"), VoltageTier: q.Get("voltageTier"),
		MinVoltageTier: q.Get("minVoltageTier"), MaxVoltageTier: q.Get("maxVoltageTier"),
		Special: q.Get("special"),
	}
	if q.Has("circuit") {
		circuit, err := strconv.Atoi(q.Get("circuit"))
		if err != nil {
			return f, errors.New("circuit must be an integer between 0 and 255")
		}
		f.Circuit = &circuit
	}
	return f, f.Validate()
}

func (h *catalogAPI) categoryRecipes(w http.ResponseWriter, r *http.Request, q url.Values) {
	p, err := parsePaging(q, 20, 100)
	if err != nil {
		h.invalid(w, err.Error())
		return
	}
	filters, err := parseRecipeFilters(q)
	if err != nil {
		h.invalid(w, err.Error())
		return
	}
	data, err := h.store.CategoryRecipes(r.PathValue("id"), q.Get("lang"), filters, p.Page, p.Limit)
	h.writeJSON(w, r, struct {
		paging
		*store.CategoryRecipesPage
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
