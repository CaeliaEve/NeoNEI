package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"sync"
	"unicode"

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
 c.order_idx, c.handler, c.adapter, c.icon_atlas, c.icon_x, c.icon_y, c.icon_anim_json, 0, c.catalysts_json, `

func scanCategory(row scanner) (c CategorySummary, err error) {
	var anim, catalysts []byte
	err = row.Scan(&c.ID, &c.Name, &c.PlainName, &c.Locale, &c.Order, &c.Handler, &c.Adapter,
		&c.IconAtlas, &c.IconX, &c.IconY, &anim, &c.HasEffect, &catalysts, &c.RecipeCount)
	if err == nil {
		err = json.Unmarshal(catalysts, &c.Catalysts)
	}
	if err == nil {
		err = c.decodeAnim(anim)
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
	r, err := s.GetRecipeSummary(id)
	if err != nil {
		return nil, err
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
	entities, err := s.Hydrate(refs, lang)
	return &RecipeDetail{RecipeSummary: r, Category: c, Entities: entities}, err
}

func (s *Store) GetRecipeSummary(id string) (RecipeSummary, error) {
	r, err := scanRecipe(s.db.QueryRow(`SELECT id, payload_json FROM recipes WHERE id=?`, id))
	return r, notFound(err)
}

type RecipeMetadata struct {
	ID, Category, Adapter string
	VoltageTier           *string
	Order                 int
}

type recipeMetadataKey struct {
	entity, aboveTiers string
}

// Cache only high-fanout, category-unfiltered lookups. The catalog is immutable,
// so results can be shared across requests and bounded by their total row count.
type recipeMetadataCache struct {
	mu      sync.RWMutex
	entries map[recipeMetadataKey][]RecipeMetadata
	fifo    []recipeMetadataKey
	rows    int
}

func (c *recipeMetadataCache) get(key recipeMetadataKey) []RecipeMetadata {
	c.mu.RLock()
	defer c.mu.RUnlock()
	return c.entries[key]
}

func (c *recipeMetadataCache) put(key recipeMetadataKey, rows []RecipeMetadata) {
	const maxRows = 32 * 1024
	if len(rows) < 128 || len(rows) > maxRows {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if _, exists := c.entries[key]; exists {
		return
	}
	if c.entries == nil {
		c.entries = make(map[recipeMetadataKey][]RecipeMetadata)
	}
	for c.rows+len(rows) > maxRows {
		old := c.fifo[0]
		c.rows -= len(c.entries[old])
		delete(c.entries, old)
		c.fifo[0] = recipeMetadataKey{}
		c.fifo = c.fifo[1:]
	}
	c.entries[key] = rows
	c.fifo = append(c.fifo, key)
	c.rows += len(rows)
}

// ProducingRecipeMetadata returns read-only metadata; callers rank a separate slice.
func (s *Store) ProducingRecipeMetadata(entityID string, excludedCategories, aboveVoltageTiers []string) ([]RecipeMetadata, error) {
	cacheable := len(excludedCategories) == 0
	key := recipeMetadataKey{entityID, strings.Join(aboveVoltageTiers, ",")}
	if cacheable {
		if cached := s.producers.get(key); cached != nil {
			return cached, nil
		}
	}
	query := `SELECT r.id,r.category_id,r.order_idx,r.adapter,r.voltage_tier FROM recipe_edges e
 JOIN recipes r ON r.id=e.recipe_id WHERE e.entity_id=? AND e.direction='produce'`
	args := []any{entityID}
	if len(excludedCategories) > 0 {
		raw, err := json.Marshal(excludedCategories)
		if err != nil {
			return nil, err
		}
		query += ` AND e.category_id NOT IN (SELECT value FROM json_each(?))`
		args = append(args, string(raw))
	}
	if len(aboveVoltageTiers) > 0 {
		query += ` AND (r.voltage_tier IS NULL OR r.voltage_tier NOT IN (?` + strings.Repeat(",?", len(aboveVoltageTiers)-1) + `))`
		for _, tier := range aboveVoltageTiers {
			args = append(args, tier)
		}
	}
	rows, err := collect(s.db, query, func(row scanner) (r RecipeMetadata, err error) {
		err = row.Scan(&r.ID, &r.Category, &r.Order, &r.Adapter, &r.VoltageTier)
		return
	}, args...)
	if err == nil && cacheable {
		s.producers.put(key, rows)
	}
	return rows, err
}

// RecipeSummaries loads a batch in the caller's ranking order.
func (s *Store) RecipeSummaries(ids []string) ([]RecipeSummary, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	args := make([]any, len(ids))
	for i, id := range ids {
		args[i] = id
	}
	rows, err := collect(s.db, `SELECT id,payload_json FROM recipes WHERE id IN (?`+
		strings.Repeat(",?", len(ids)-1)+`)`, scanRecipe, args...)
	if err != nil {
		return nil, err
	}
	byID := make(map[string]RecipeSummary, len(rows))
	for _, r := range rows {
		byID[r.ID] = r
	}
	for i, id := range ids {
		r, ok := byID[id]
		if !ok {
			return nil, ErrNotFound
		}
		rows[i] = r
	}
	return rows, nil
}

type RecipeFilters struct {
	Adapter, VoltageTier           string
	MinVoltageTier, MaxVoltageTier string
	Circuit                        *int
	Special                        string
}

var voltageTiers = []string{"ULV", "LV", "MV", "HV", "EV", "IV", "LuV", "ZPM", "UV", "UHV", "UEV", "UIV", "UMV", "UXV", "MAX"}

var recipeSpecialPredicates = map[string]string{
	"cleanroom":   `(json_extract(r.payload_json, '$.properties.cleanroom') = 1 OR json_extract(r.payload_json, '$.properties.specialValue') = -200)`,
	"low_gravity": `(json_extract(r.payload_json, '$.properties.low_gravity') = 1 OR json_extract(r.payload_json, '$.properties.specialValue') = -100)`,
	"coil":        `coalesce(json_extract(r.payload_json, '$.properties.coil_heat'), 0) > 0`,
	"fusion":      `coalesce(json_extract(r.payload_json, '$.properties.fusion_threshold'), 0) > 0`,
	"fake":        `json_extract(r.payload_json, '$.properties.fake') = 1`,
	"real":        `coalesce(json_extract(r.payload_json, '$.properties.fake'), 0) = 0`,
}

func (f RecipeFilters) Validate() error {
	// Empty filters mean all. Adapter IDs are extensible, but whitespace is not an ID.
	if strings.IndexFunc(f.Adapter, unicode.IsSpace) >= 0 {
		return errors.New("adapter must be an ID without whitespace, or empty")
	}
	for _, tier := range []struct{ name, value string }{
		{"voltageTier", f.VoltageTier}, {"minVoltageTier", f.MinVoltageTier}, {"maxVoltageTier", f.MaxVoltageTier},
	} {
		if tier.value != "" && !slices.Contains(voltageTiers, tier.value) {
			return fmt.Errorf("%s must be a GregTech tier (ULV through MAX), or empty", tier.name)
		}
	}
	if lo, hi := f.voltageBounds(); lo > hi {
		return errors.New("minVoltageTier must not exceed maxVoltageTier")
	}
	if f.Circuit != nil && (*f.Circuit < 0 || *f.Circuit > 255) {
		return errors.New("circuit must be an integer between 0 and 255")
	}
	if _, ok := recipeSpecialPredicates[f.Special]; f.Special != "" && !ok {
		return errors.New("special must be cleanroom, low_gravity, coil, fusion, fake, real, or empty")
	}
	return nil
}

func (f RecipeFilters) voltageBounds() (lo, hi int) {
	hi = len(voltageTiers) - 1
	if f.MinVoltageTier != "" {
		lo = slices.Index(voltageTiers, f.MinVoltageTier)
	}
	if f.MaxVoltageTier != "" {
		hi = slices.Index(voltageTiers, f.MaxVoltageTier)
	}
	return lo, hi
}

func (f RecipeFilters) sql() (string, []any) {
	var where string
	var args []any
	if f.Adapter != "" {
		where += ` AND r.adapter=:adapter`
		args = append(args, sql.Named("adapter", f.Adapter))
	}
	if f.MinVoltageTier != "" || f.MaxVoltageTier != "" {
		lo, hi := f.voltageBounds()
		var params []string
		if lo >= 0 && hi >= lo {
			for i, tier := range voltageTiers[lo : hi+1] {
				if f.VoltageTier != "" && f.VoltageTier != tier {
					continue
				}
				name := "tier" + strconv.Itoa(i)
				params = append(params, ":"+name)
				args = append(args, sql.Named(name, tier))
			}
		}
		if len(params) == 0 {
			where += ` AND 0`
		} else {
			where += ` AND r.voltage_tier IN (` + strings.Join(params, ",") + `)`
		}
	} else if f.VoltageTier != "" {
		where += ` AND r.voltage_tier=:tier`
		args = append(args, sql.Named("tier", f.VoltageTier))
	}
	if f.Circuit != nil {
		where += ` AND json_extract(r.payload_json, '$.properties.circuit') = :circuit`
		args = append(args, sql.Named("circuit", *f.Circuit))
	}
	if special := recipeSpecialPredicates[f.Special]; special != "" {
		where += ` AND ` + special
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
	if where, filterArgs := filters.sql(); where != "" {
		match += ` AND EXISTS (SELECT 1 FROM recipes r WHERE r.id=recipe_edges.recipe_id` + where + `)`
		args = append(args, filterArgs...)
	}
	p := new(ItemRecipesPage)
	// Facets include all filters except the selected category.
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
	p.Entities, err = s.Hydrate(refs, lang)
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
	where, args := filters.sql()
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
	p.Entities, err = s.Hydrate(refs, lang)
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
	Domain     string   `json:"domain"`
	ID         string   `json:"id"`
	Name       string   `json:"name"`
	PlainName  string   `json:"plainName"`
	Locale     string   `json:"locale"`
	Tooltip    []string `json:"tooltip"`
	SearchText string   `json:"searchText"`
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

const domainID = `d.domain || ':' || d.id`
const domainColumns = `d.domain, d.id, coalesce(l.name,d.name), coalesce(l.plain_name,d.name),
 coalesce(l.locale,''), coalesce(l.tooltip_json,'[]'), d.search_text`

func (d *DomainSummary) scan(row scanner, more ...any) error {
	var tooltip []byte
	if err := row.Scan(append([]any{&d.Domain, &d.ID, &d.Name, &d.PlainName, &d.Locale, &tooltip, &d.SearchText}, more...)...); err != nil {
		return err
	}
	return json.Unmarshal(tooltip, &d.Tooltip)
}

func scanDomain(row scanner) (DomainSummary, error) {
	var d DomainSummary
	err := d.scan(row)
	return d, err
}

func (s *Store) ListDomain(domain, q, itemID, lang string, page, limit int) (*DomainPage, error) {
	where := ` WHERE 1=1`
	var args []any
	if domain != "" {
		where += ` AND d.domain=:domain`
		args = append(args, sql.Named("domain", domain))
	}
	if q != "" {
		where += ` AND (instr(lower(d.search_text),:q)>0 OR instr(lower(d.name),:q)>0
 OR instr(lower(d.id),:q)>0 OR ` + localizedMatch(`'domain'`, domainID, true) + `)`
		args = append(args, sql.Named("q", strings.ToLower(q)))
	}
	if itemID != "" {
		where += ` AND EXISTS (SELECT 1 FROM domain_item_links dl WHERE dl.domain=d.domain AND dl.record_id=d.id AND dl.item_id=:item)`
		args = append(args, sql.Named("item", itemID))
	}
	const from = ` FROM domain_records d`
	p := new(DomainPage)
	if err := s.db.QueryRow(`SELECT count(*)`+from+where, args...).Scan(&p.Total); err != nil {
		return nil, err
	}
	const order = ` ORDER BY d.name, d.domain, d.id`
	var err error
	p.Records, err = collect(s.db, `SELECT `+domainColumns+` FROM (SELECT d.*`+from+where+order+
		` LIMIT :limit OFFSET :offset) d`+localeJoin(`'domain'`, domainID)+order, scanDomain,
		append(append(args, pagination(page, limit)...), s.localeArgs(lang)...)...)
	return p, err
}

func (s *Store) GetDomainRecord(domain, id, lang string) (*DomainDetail, error) {
	v := new(DomainDetail)
	var data []byte
	args := append(s.localeArgs(lang), sql.Named("domain", domain), sql.Named("id", id))
	err := v.scan(s.db.QueryRow(`SELECT `+domainColumns+`, d.payload_json FROM domain_records d`+
		localeJoin(`'domain'`, domainID)+` WHERE d.domain=:domain AND d.id=:id`, args...), &data)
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
	v.Entities, err = s.Hydrate(refs, lang)
	return v, err
}
