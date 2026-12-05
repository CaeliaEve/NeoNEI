package store

import (
	"database/sql"
	"encoding/json"
	"errors"
	"math"
	"strings"

	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
)

type MetaSummary struct {
	CatalogID       string           `json:"catalogId"`
	Environment     dump.Environment `json:"environment"`
	DefaultLocale   string           `json:"defaultLocale"`
	Locales         []string         `json:"locales"`
	Mods            []ModSummary     `json:"mods"`
	Counts          dump.Counts      `json:"counts"`
	DiagnosticCount int              `json:"diagnosticCount"`
}
type ModSummary struct {
	ModID  string `json:"modId"`
	Items  int    `json:"items"`
	Fluids int    `json:"fluids"`
}

type Icon struct {
	IconAtlas *int `json:"iconAtlas"`
	IconX     *int `json:"iconX"`
	IconY     *int `json:"iconY"`
}
type ItemSummary struct {
	ID        string  `json:"id"`
	Kind      string  `json:"kind"`
	Key       string  `json:"key"`
	Registry  string  `json:"registry"`
	ModID     string  `json:"modId"`
	Name      string  `json:"name"`
	PlainName string  `json:"plainName"`
	Locale    string  `json:"locale"`
	GroupKey  *string `json:"groupKey"`
	Icon
}
type ItemQuery struct {
	Q, Lang, Kind, Mod, Ore, Group, Sort string
	Exclude                              []string
	Page, Limit                          int
}
type ItemPage struct {
	Items []ItemSummary `json:"items"`
	Total int           `json:"total"`
}
type ItemDetail struct {
	ItemSummary
	RecipeSummary ItemRecipeSummary `json:"recipeSummary"`
	Meta          int32             `json:"meta"`
	NBT           json.RawMessage   `json:"nbt"`
	NEIOrder      int               `json:"neiOrder"`
	StackLimit    int32             `json:"stackLimit"`
	Durability    int32             `json:"durability"`
	Temperature   int32             `json:"temperature"`
	IsGas         bool              `json:"isGas"`
	Viscosity     int32             `json:"viscosity"`
	Luminosity    int32             `json:"luminosity"`
	Density       int32             `json:"density"`
	Tooltip       []string          `json:"tooltip"`
	Ores          []string          `json:"ores"`
	Domains       []DomainSummary   `json:"domains"`
}

type ItemRecipeSummary struct {
	ProduceCount int `json:"produceCount"`
	UseCount     int `json:"useCount"`
}

func (s *Store) Meta() (*MetaSummary, error) {
	m := &MetaSummary{CatalogID: s.id, DefaultLocale: s.defaultLocale}
	var env, counts, locales []byte
	if err := s.db.QueryRow(`SELECT
  (SELECT value FROM meta WHERE key='environment'),
  (SELECT value FROM meta WHERE key='counts'),
  (SELECT value FROM meta WHERE key='locales')`).Scan(&env, &counts, &locales); err != nil {
		return nil, err
	}
	for _, v := range []struct {
		raw []byte
		dst any
	}{{env, &m.Environment}, {counts, &m.Counts}, {locales, &m.Locales}} {
		if err := json.Unmarshal(v.raw, v.dst); err != nil {
			return nil, err
		}
	}
	m.DiagnosticCount = m.Counts.Diagnostics
	var err error
	m.Mods, err = collect(s.db, `SELECT mod_id, sum(items), sum(fluids) FROM (
  SELECT mod_id, count(*) AS items, 0 AS fluids FROM items GROUP BY mod_id
  UNION ALL SELECT mod_id, 0, count(*) FROM fluids GROUP BY mod_id
 ) GROUP BY mod_id ORDER BY mod_id`, func(row scanner) (m ModSummary, err error) {
		err = row.Scan(&m.ModID, &m.Items, &m.Fluids)
		return
	})
	return m, err
}

const itemEntities = `SELECT id, 'item' AS kind, item_key AS key, registry, mod_id, group_key,
 icon_atlas, icon_x, icon_y, meta, nbt_json, nei_order, stack_limit, durability,
 0 AS temperature, 0 AS is_gas, 0 AS viscosity, 0 AS luminosity, 0 AS density FROM items`

const fluidEntities = `SELECT id, 'fluid' AS kind, fluid_key AS key, registry, mod_id, NULL AS group_key,
 icon_atlas, icon_x, icon_y, 0 AS meta, nbt_json, 0 AS nei_order, 0 AS stack_limit, 0 AS durability,
 temperature, is_gas, viscosity, luminosity, density FROM fluids`

const entities = `(` + itemEntities + ` UNION ALL ` + fluidEntities + `) e`

const entityColumns = `e.id, e.kind, e.key, e.registry, e.mod_id, coalesce(l.name,e.registry),
 coalesce(l.plain_name,e.registry), coalesce(l.locale,''), e.group_key, e.icon_atlas, e.icon_x, e.icon_y`

func localeJoin(kind, id string) string {
	return ` LEFT JOIN i18n l ON l.entity_kind=` + kind + ` AND l.entity_id=` + id + `
  AND l.locale=(SELECT t.locale FROM i18n t WHERE t.entity_kind=` + kind + ` AND t.entity_id=` + id + `
   ORDER BY CASE t.locale WHEN :lang THEN 0 WHEN :fallback THEN 1 ELSE 2 END, t.locale LIMIT 1)`
}

func (s *Store) localeArgs(lang string) []any {
	return []any{sql.Named("lang", lang), sql.Named("fallback", s.defaultLocale)}
}

func (s *Store) SearchItems(q ItemQuery) (*ItemPage, error) {
	q.Q = strings.TrimSpace(q.Q)
	var args []any
	var cte string
	itemSQL, fluidSQL := itemEntities, fluidEntities
	var predicates []string
	if q.Q != "" {
		match := searchExpression(q.Q)
		if match == "" {
			return &ItemPage{Items: []ItemSummary{}}, nil
		}
		// Resolve locale only for FTS hits, then fetch entities by primary key.
		cte = `WITH hits AS MATERIALIZED (
 SELECT f.entity_id, f.entity_kind FROM search_fts f
 WHERE search_fts MATCH :match AND (:kind='' OR f.entity_kind=:kind) AND f.locale=coalesce((
  SELECT t.locale FROM i18n t WHERE t.entity_kind=f.entity_kind AND t.entity_id=f.entity_id
  ORDER BY CASE t.locale WHEN :lang THEN 0 WHEN :fallback THEN 1 ELSE 2 END, t.locale LIMIT 1),'')) `
		kind := ""
		if q.Kind == "item" || q.Kind == "fluid" {
			kind = q.Kind
		}
		args = append(s.localeArgs(q.Lang), sql.Named("match", match), sql.Named("kind", kind))
		itemSQL += ` WHERE id IN (SELECT entity_id FROM hits WHERE entity_kind='item')`
		fluidSQL += ` WHERE id IN (SELECT entity_id FROM hits WHERE entity_kind='fluid')`
	}
	entitySQL := itemSQL + ` UNION ALL ` + fluidSQL
	if q.Kind == "item" {
		entitySQL = itemSQL
	} else if q.Kind == "fluid" {
		entitySQL = fluidSQL
	}
	from := ` FROM (` + entitySQL + `) e`
	for _, filter := range []struct{ value, clause, name string }{
		{q.Mod, `e.mod_id=:mod`, "mod"},
		{q.Group, `e.group_key=:group_key`, "group_key"},
	} {
		if filter.value == "" {
			continue
		}
		predicates = append(predicates, filter.clause)
		args = append(args, sql.Named(filter.name, filter.value))
	}
	if strings.Contains(q.Ore, "*") {
		predicates = append(predicates, `e.kind='item' AND EXISTS (
 SELECT 1 FROM ore_dict o WHERE o.item_id=e.id AND lower(o.ore_name) LIKE :ore_like ESCAPE '\')`)
		args = append(args, sql.Named("ore_like", oreLike(q.Ore)))
	} else if q.Ore != "" {
		predicates = append(predicates, `EXISTS (SELECT 1 FROM ore_dict o WHERE o.item_id=e.id AND o.ore_name=:ore)`)
		args = append(args, sql.Named("ore", q.Ore))
	}
	if clause, excludeArgs := itemExclusion(q.Exclude); clause != "" {
		predicates = append(predicates, clause)
		args = append(args, excludeArgs...)
	}
	where := ""
	if len(predicates) > 0 {
		where = " WHERE " + strings.Join(predicates, " AND ")
	}
	p := &ItemPage{}
	if err := s.db.QueryRow(cte+`SELECT count(*)`+from+where, args...).Scan(&p.Total); err != nil {
		return nil, err
	}
	if q.Q == "" {
		args = append(args, s.localeArgs(q.Lang)...)
	}
	order := `e.kind DESC, e.nei_order ASC, e.id ASC`
	if q.Kind == "item" {
		order = `e.nei_order ASC, e.id ASC`
	} else if q.Kind == "fluid" {
		order = `e.id ASC`
	}
	if q.Q != "" && q.Sort != "nei" {
		order = `CASE
 WHEN lower(coalesce(l.plain_name,e.registry))=:q_lower THEN 0
 WHEN lower(coalesce(l.pinyin_full,''))=:q_lower OR lower(coalesce(l.pinyin_abbr,''))=:q_lower THEN 1
 WHEN lower(coalesce(l.plain_name,e.registry)) LIKE :q_prefix ESCAPE '\'
  OR lower(coalesce(l.pinyin_full,'')) LIKE :q_prefix ESCAPE '\'
  OR lower(coalesce(l.pinyin_abbr,'')) LIKE :q_prefix ESCAPE '\' THEN 2
 ELSE 3 END, length(coalesce(l.plain_name,e.registry)) ASC, ` + order
		lower := strings.ToLower(q.Q)
		args = append(args, sql.Named("q_lower", lower), sql.Named("q_prefix", searchPrefix(lower)))
	}
	tail := ` ORDER BY ` + order + ` LIMIT :limit OFFSET :offset`
	if q.Q == "" {
		// Browse pages need translations only for the entities on that page.
		from = ` FROM (SELECT e.*` + from + where + tail + `) e`
		where = ""
		tail = ` ORDER BY ` + order
	}
	var err error
	p.Items, err = collect(s.db, cte+`SELECT `+entityColumns+from+localeJoin(`e.kind`, `e.id`)+where+tail, scanItem,
		append(args, pagination(q.Page, q.Limit)...)...)
	return p, err
}

func itemFields(v *ItemSummary) []any {
	return []any{&v.ID, &v.Kind, &v.Key, &v.Registry, &v.ModID, &v.Name, &v.PlainName, &v.Locale,
		&v.GroupKey, &v.IconAtlas, &v.IconX, &v.IconY}
}
func scanItem(row scanner) (v ItemSummary, err error) { err = row.Scan(itemFields(&v)...); return }

func (s *Store) GetItem(id, lang string) (*ItemDetail, error) {
	v := new(ItemDetail)
	var nbt, tooltip []byte
	args := append(s.localeArgs(lang), sql.Named("id", id))
	err := s.db.QueryRow(`SELECT `+entityColumns+`, e.meta, e.nbt_json, e.nei_order, e.stack_limit,
  e.durability, e.temperature, e.is_gas, e.viscosity, e.luminosity, e.density, coalesce(l.tooltip_json,'[]')
  FROM `+entities+localeJoin(`e.kind`, `e.id`)+` WHERE e.id=:id`, args...).Scan(append(itemFields(&v.ItemSummary),
		&v.Meta, &nbt, &v.NEIOrder, &v.StackLimit, &v.Durability, &v.Temperature,
		&v.IsGas, &v.Viscosity, &v.Luminosity, &v.Density, &tooltip)...)
	if err != nil {
		return nil, notFound(err)
	}
	v.NBT = nbt
	if err := json.Unmarshal(tooltip, &v.Tooltip); err != nil {
		return nil, err
	}
	v.Ores, err = collect(s.db, `SELECT ore_name FROM ore_dict WHERE item_id=? ORDER BY ore_name`, scanString, id)
	if err != nil {
		return nil, err
	}
	v.Domains, err = collect(s.db, `SELECT `+domainColumns+` FROM domain_item_links dl JOIN domain_records d
  ON d.domain=dl.domain AND d.id=dl.record_id`+localeJoin(`'domain'`, domainID)+
		` WHERE dl.item_id=:id ORDER BY d.domain, d.name, d.id`, scanDomain, args...)
	if err != nil {
		return nil, err
	}
	err = s.db.QueryRow(`SELECT
 (SELECT count(*) FROM recipe_edges WHERE entity_id=? AND direction='produce'),
 (SELECT count(*) FROM recipe_edges WHERE entity_id=? AND direction='use')`, id, id).
		Scan(&v.RecipeSummary.ProduceCount, &v.RecipeSummary.UseCount)
	return v, err
}

// Hydrate uses one query for all references and leaves a displayable entry for
// raw keys that were not indexed in the dump.
func (s *Store) Hydrate(refs map[string]string, lang string) (map[string]ItemSummary, error) {
	result := make(map[string]ItemSummary, len(refs))
	ids := make([]string, 0, len(refs))
	for id, kind := range refs {
		ids = append(ids, id)
		result[id] = ItemSummary{ID: id, Key: id, Registry: id, Name: id, PlainName: id, Kind: kind}
	}
	found, err := s.hydrateFound(ids, lang)
	if err != nil {
		return nil, err
	}
	for _, v := range found {
		result[v.ID] = v
	}
	return result, nil
}

func (s *Store) hydrateFound(ids []string, lang string) ([]ItemSummary, error) {
	if len(ids) == 0 {
		return nil, nil
	}
	raw, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	return collect(s.db, `SELECT `+entityColumns+` FROM `+entities+localeJoin(`e.kind`, `e.id`)+
		` WHERE e.id IN (SELECT value FROM json_each(:ids))`, scanItem, append(s.localeArgs(lang), sql.Named("ids", string(raw)))...)
}

// EntityKinds looks up catalog membership by ID without fetching translations or item details.
func (s *Store) EntityKinds(ids []string) (map[string]string, error) {
	raw, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rows, err := s.db.Query(`WITH ids AS (SELECT value AS id FROM json_each(?))
 SELECT i.id,'item' FROM ids JOIN items i ON i.id=ids.id
 UNION ALL SELECT f.id,'fluid' FROM ids JOIN fluids f ON f.id=ids.id`, string(raw))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make(map[string]string, len(ids))
	for rows.Next() {
		var id, kind string
		if err := rows.Scan(&id, &kind); err != nil {
			return nil, err
		}
		result[id] = kind
	}
	return result, rows.Err()
}

type scanner interface{ Scan(...any) error }

func collect[T any](db *sql.DB, query string, scan func(scanner) (T, error), args ...any) ([]T, error) {
	rows, err := db.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := []T{}
	for rows.Next() {
		v, err := scan(rows)
		if err != nil {
			return nil, err
		}
		result = append(result, v)
	}
	return result, rows.Err()
}
func scanString(row scanner) (v string, err error) { err = row.Scan(&v); return }
func notFound(err error) error {
	if errors.Is(err, sql.ErrNoRows) {
		return ErrNotFound
	}
	return err
}
func pagination(page, limit int) []any {
	if page < 1 {
		page = 1
	}
	if limit < 1 {
		limit = 50
	}
	offset := int64(math.MaxInt64)
	if int64(page-1) <= offset/int64(limit) {
		offset = int64(page-1) * int64(limit)
	}
	return []any{sql.Named("limit", limit), sql.Named("offset", offset)}
}
