package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"strings"

	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
)

type CategorySummary struct {
	ID          string   `json:"id"`
	Name        string   `json:"name"`
	PlainName   string   `json:"plainName"`
	Locale      string   `json:"locale"`
	Order       int      `json:"order"`
	Handler     string   `json:"handler"`
	Adapter     string   `json:"adapter"`
	Catalysts   []string `json:"catalysts"`
	RecipeCount int      `json:"recipeCount"`
	Icon
}
type RecipeSummary struct {
	ID string `json:"id"`
	dump.Recipe
}
type RecipeDetail struct {
	RecipeSummary
	Category CategorySummary        `json:"category"`
	Entities map[string]ItemSummary `json:"entities"`
}
type ItemRecipesPage struct {
	Categories []CategorySummary      `json:"categories"`
	Recipes    []RecipeSummary        `json:"recipes"`
	Total      int                    `json:"total"`
	Entities   map[string]ItemSummary `json:"entities"`
}

const categoryColumns = `c.id, coalesce(l.name,c.id), coalesce(l.plain_name,c.id), coalesce(l.locale,''),
 c.order_idx, c.handler, c.adapter, c.icon_atlas, c.icon_x, c.icon_y, c.catalysts_json, `

func scanCategory(row scanner) (c CategorySummary, err error) {
	var catalysts []byte
	err = row.Scan(&c.ID, &c.Name, &c.PlainName, &c.Locale, &c.Order, &c.Handler, &c.Adapter,
		&c.IconAtlas, &c.IconX, &c.IconY, &catalysts, &c.RecipeCount)
	if err == nil {
		err = json.Unmarshal(catalysts, &c.Catalysts)
	}
	return
}
func scanRecipe(row scanner) (r RecipeSummary, err error) {
	var payload []byte
	err = row.Scan(&r.ID, &payload)
	if err == nil {
		err = json.Unmarshal(payload, &r.Recipe)
	}
	return
}

func (s *Store) ListCategories(lang string) ([]CategorySummary, error) {
	return collect(s.db, `SELECT `+categoryColumns+`c.recipe_count FROM categories c`+localeJoin(`'category'`, `c.id`)+
		` ORDER BY c.order_idx, c.id`, scanCategory, s.localeArgs(lang)...)
}

func (s *Store) GetRecipe(id, lang string) (*RecipeDetail, error) {
	r, err := scanRecipe(s.db.QueryRow(`SELECT id, payload_json FROM recipes WHERE id=?`, id))
	if err != nil {
		return nil, notFound(err)
	}
	args := append(s.localeArgs(lang), sql.Named("id", r.Category))
	c, err := scanCategory(s.db.QueryRow(`SELECT `+categoryColumns+`c.recipe_count FROM categories c`+
		localeJoin(`'category'`, `c.id`)+` WHERE c.id=:id`, args...))
	if errors.Is(err, sql.ErrNoRows) {
		c = CategorySummary{ID: r.Category, Name: r.Category, PlainName: r.Category}
	} else if err != nil {
		return nil, err
	}
	refs := make(map[string]string)
	recipeRefs(refs, r)
	catalystRefs(refs, c)
	entities, err := s.hydrate(refs, lang)
	return &RecipeDetail{RecipeSummary: r, Category: c, Entities: entities}, err
}

type RecipeFilters struct {
	Adapter, VoltageTier string
}

func (f RecipeFilters) sql(alias string) (string, []any) {
	var where string
	var args []any
	if f.Adapter != "" {
		where += ` AND ` + alias + `.adapter=:adapter`
		args = append(args, sql.Named("adapter", f.Adapter))
	}
	if f.VoltageTier != "" {
		where += ` AND ` + alias + `.voltage_tier=:tier`
		args = append(args, sql.Named("tier", f.VoltageTier))
	}
	return where, args
}

func (s *Store) ItemRecipes(id, direction, category, lang string, page, limit int, filters RecipeFilters) (*ItemRecipesPage, error) {
	args := []any{sql.Named("id", id)}
	match := ` FROM recipe_edges WHERE entity_id=:id`
	if direction != "" {
		match += ` AND direction=:direction`
		args = append(args, sql.Named("direction", direction))
	}
	if where, filterArgs := filters.sql("r"); where != "" {
		match += ` AND EXISTS (SELECT 1 FROM recipes r WHERE r.id=recipe_edges.recipe_id` + where + `)`
		args = append(args, filterArgs...)
	}
	p := new(ItemRecipesPage)
	// Facets include direction/adapter/tier, before selecting one category.
	var err error
	p.Categories, err = collect(s.db, `WITH hits AS (SELECT category_id, count(DISTINCT recipe_id) AS n `+match+` GROUP BY category_id)
  SELECT `+categoryColumns+`hits.n FROM hits JOIN categories c ON c.id=hits.category_id`+
		localeJoin(`'category'`, `c.id`)+` ORDER BY c.order_idx, c.id`, scanCategory, append(s.localeArgs(lang), args...)...)
	if err != nil {
		return nil, err
	}
	if category != "" {
		match += ` AND category_id=:category`
		args = append(args, sql.Named("category", category))
	}
	if err := s.db.QueryRow(`SELECT count(DISTINCT recipe_id)`+match, args...).Scan(&p.Total); err != nil {
		return nil, err
	}
	p.Recipes, err = collect(s.db, `WITH hits AS (SELECT DISTINCT recipe_id `+match+`)
  SELECT r.id, r.payload_json FROM hits JOIN recipes r ON r.id=hits.recipe_id LEFT JOIN categories c ON c.id=r.category_id
  ORDER BY c.order_idx, r.category_id, r.order_idx, r.id LIMIT :limit OFFSET :offset`, scanRecipe, append(args, pagination(page, limit)...)...)
	if err != nil {
		return nil, err
	}
	refs := make(map[string]string)
	for _, r := range p.Recipes {
		recipeRefs(refs, r)
	}
	for _, c := range p.Categories {
		catalystRefs(refs, c)
	}
	p.Entities, err = s.hydrate(refs, lang)
	return p, err
}

type CategoryRecipesPage struct {
	Category CategorySummary        `json:"category"`
	Recipes  []RecipeSummary        `json:"recipes"`
	Total    int                    `json:"total"`
	Entities map[string]ItemSummary `json:"entities"`
}

func (s *Store) CategoryRecipes(id, lang string, filters RecipeFilters, page, limit int) (*CategoryRecipesPage, error) {
	p := new(CategoryRecipesPage)
	var err error
	p.Category, err = scanCategory(s.db.QueryRow(`SELECT `+categoryColumns+`c.recipe_count FROM categories c`+
		localeJoin(`'category'`, `c.id`)+` WHERE c.id=:id`, append(s.localeArgs(lang), sql.Named("id", id))...))
	if err != nil {
		return nil, notFound(err)
	}
	where, args := filters.sql("r")
	from := ` FROM recipes r WHERE r.category_id=:id` + where
	args = append(args, sql.Named("id", id))
	if err = s.db.QueryRow(`SELECT count(*)`+from, args...).Scan(&p.Total); err != nil {
		return nil, err
	}
	p.Recipes, err = collect(s.db, `SELECT r.id,r.payload_json`+from+
		` ORDER BY r.order_idx,r.id LIMIT :limit OFFSET :offset`, scanRecipe, append(args, pagination(page, limit)...)...)
	if err != nil {
		return nil, err
	}
	refs := make(map[string]string)
	catalystRefs(refs, p.Category)
	for _, recipe := range p.Recipes {
		recipeRefs(refs, recipe)
	}
	p.Entities, err = s.hydrate(refs, lang)
	return p, err
}

type DomainCount struct {
	Domain string `json:"domain"`
	Count  int    `json:"count"`
}

func (s *Store) ListDomains() ([]DomainCount, error) {
	return collect(s.db, `SELECT domain,count(*) FROM domain_records GROUP BY domain ORDER BY domain`,
		func(row scanner) (v DomainCount, err error) {
			err = row.Scan(&v.Domain, &v.Count)
			return
		})
}

func recipeRefs(refs map[string]string, r RecipeSummary) {
	for _, input := range r.Inputs {
		for _, choice := range input.Choices {
			refs[choice.Key] = input.Kind
			for _, ret := range choice.Returns {
				refs[ret.Key] = ret.Kind
			}
		}
	}
	for _, out := range r.Outputs {
		refs[out.Key] = out.Kind
	}
}
func catalystRefs(refs map[string]string, c CategorySummary) {
	for _, id := range c.Catalysts {
		if _, exists := refs[id]; exists {
			continue
		}
		kind := "item"
		if strings.HasPrefix(id, "f_") || strings.HasPrefix(id, "fluid:") {
			kind = "fluid"
		}
		refs[id] = kind
	}
}

type DomainSummary struct {
	Domain     string `json:"domain"`
	ID         string `json:"id"`
	Name       string `json:"name"`
	SearchText string `json:"searchText"`
}
type DomainPage struct {
	Records []DomainSummary `json:"records"`
	Total   int             `json:"total"`
}
type DomainDetail struct {
	DomainSummary
	Data        json.RawMessage        `json:"data"`
	LinkedItems []string               `json:"linkedItems"`
	Entities    map[string]ItemSummary `json:"entities"`
}

const domainColumns = `d.domain, d.id, d.name, d.search_text`

func scanDomain(row scanner) (d DomainSummary, err error) {
	err = row.Scan(&d.Domain, &d.ID, &d.Name, &d.SearchText)
	return
}

func (s *Store) ListDomain(domain, q, itemID, _ string, page, limit int) (*DomainPage, error) {
	from := ` FROM domain_records d WHERE d.domain=:domain`
	args := []any{sql.Named("domain", domain)}
	if q != "" {
		from += ` AND (instr(lower(d.search_text),lower(:q))>0 OR instr(lower(d.name),lower(:q))>0 OR instr(lower(d.id),lower(:q))>0)`
		args = append(args, sql.Named("q", q))
	}
	if itemID != "" {
		from += ` AND EXISTS (SELECT 1 FROM domain_item_links l WHERE l.domain=d.domain AND l.record_id=d.id AND l.item_id=:item)`
		args = append(args, sql.Named("item", itemID))
	}
	p := new(DomainPage)
	if err := s.db.QueryRow(`SELECT count(*)`+from, args...).Scan(&p.Total); err != nil {
		return nil, err
	}
	var err error
	p.Records, err = collect(s.db, `SELECT `+domainColumns+from+` ORDER BY d.name, d.id LIMIT :limit OFFSET :offset`, scanDomain,
		append(args, pagination(page, limit)...)...)
	return p, err
}

func (s *Store) GetDomainRecord(domain, id, lang string) (*DomainDetail, error) {
	v := new(DomainDetail)
	var data []byte
	err := s.db.QueryRow(`SELECT `+domainColumns+`, d.payload_json FROM domain_records d WHERE d.domain=? AND d.id=?`, domain, id).
		Scan(&v.Domain, &v.ID, &v.Name, &v.SearchText, &data)
	if err != nil {
		return nil, notFound(err)
	}
	v.Data = data
	v.LinkedItems, err = collect(s.db, `SELECT item_id FROM domain_item_links WHERE domain=? AND record_id=? ORDER BY item_id`, scanString, domain, id)
	if err != nil {
		return nil, err
	}
	refs := make(map[string]string, len(v.LinkedItems))
	for _, id := range v.LinkedItems {
		refs[id] = "item"
	}
	v.Entities, err = s.hydrate(refs, lang)
	return v, err
}
