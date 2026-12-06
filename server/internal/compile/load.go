package compile

import (
	"bytes"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"regexp"
	"strings"

	"github.com/CaeliaEve/NeoNEI/server/internal/dump"
	"github.com/CaeliaEve/NeoNEI/server/internal/store"
	"github.com/mozillazg/go-pinyin"
)

type loader struct {
	tx         *sql.Tx
	stmts      map[string]*sql.Stmt
	keys       map[string]map[string]string
	icons      map[string]position
	animations map[string]dump.SpriteAnimation
}

func (c *loader) exec(query string, args ...any) error {
	stmt := c.stmts[query]
	if stmt == nil {
		var err error
		stmt, err = c.tx.Prepare(query)
		if err != nil {
			return err
		}
		c.stmts[query] = stmt
	}
	_, err := stmt.Exec(args...)
	return err
}

func (c *loader) load(opts Options, res *Result) error {
	dir := opts.DumpDir
	for _, read := range []func() error{
		func() error { return dump.StreamItems(dir, c.item) },
		func() error { return dump.StreamFluids(dir, c.fluid) },
		func() error { return dump.StreamOreDict(dir, c.oreGroup) },
		func() error { return dump.StreamGroups(dir, c.group) },
		func() error { return dump.StreamCategories(dir, c.category) },
		func() error { return dump.StreamRecipes(dir, c.recipe) },
		func() error { return dump.StreamDomains(dir, c.domain) },
		func() error { return dump.StreamLocales(dir, c.locale) },
		func() error {
			return dump.StreamDiagnostics(dir, func(dump.Diagnostic) error { res.Counts.Diagnostics++; return nil })
		},
	} {
		if err := read(); err != nil {
			return err
		}
	}
	for _, path := range opts.LocaleInputs {
		info, err := os.Stat(path)
		if err != nil {
			return err
		}
		if info.IsDir() {
			err = dump.StreamLocales(path, c.locale)
		} else {
			err = dump.StreamLocaleFile(path, c.locale)
		}
		if err != nil {
			return err
		}
	}
	if err := inputDiagnostics(opts, res); err != nil {
		return err
	}
	if _, err := c.tx.Exec(recipeIndexes); err != nil {
		return err
	}
	if err := c.hideUnusedFluidDisplays(); err != nil {
		return err
	}
	return c.indexSearch()
}

// Count each supplemental dump once, even when used for both locales and icons.
// Standalone locale files and icon archives have no manifest to aggregate.
func inputDiagnostics(opts Options, res *Result) error {
	main, err := os.Stat(opts.DumpDir)
	if err != nil {
		return err
	}
	seen := []os.FileInfo{main}
	inputs := append([]string{}, opts.LocaleInputs...)
	if opts.IconsInput != "" {
		inputs = append(inputs, opts.IconsInput)
	}
	for _, path := range inputs {
		info, err := os.Stat(path)
		if err != nil {
			return err
		}
		if !info.IsDir() {
			continue
		}
		duplicate := false
		for _, previous := range seen {
			if os.SameFile(previous, info) {
				duplicate = true
				break
			}
		}
		if duplicate {
			continue
		}
		seen = append(seen, info)
		manifest, err := dump.ReadManifest(path)
		if errors.Is(err, os.ErrNotExist) {
			continue
		}
		if err != nil {
			return err
		}
		res.Counts.Diagnostics += manifest.Counts.Diagnostics
	}
	return nil
}

func stableID(prefix, key string) string {
	sum := sha256.Sum256([]byte(key))
	return prefix + hex.EncodeToString(sum[:8])
}
func textJSON(raw json.RawMessage) any {
	if len(raw) == 0 || bytes.Equal(raw, []byte("null")) {
		return nil
	}
	return string(raw)
}
func (c *loader) resolve(kind, key string) string {
	if id := c.keys[kind][key]; id != "" {
		return id
	}
	return key
}
func (c *loader) resolveAny(key string) string {
	if id := c.keys["item"][key]; id != "" {
		return id
	}
	return c.resolve("fluid", key)
}
func (c *loader) icon(key string) (any, any, any) {
	if p, ok := c.icons[key]; ok {
		return p.atlas, p.x, p.y
	}
	return nil, nil, nil
}

func (c *loader) iconAnim(iconKey string) *store.IconAnim {
	anim, ok := c.animations[iconKey]
	base, hasBase := c.icons[iconKey]
	if !ok || !hasBase || len(anim.Frames) < 2 || len(anim.Frames) != len(anim.FrameTimesMs) {
		return nil
	}
	frames := make([][2]int, len(anim.Frames))
	for i, key := range anim.Frames {
		p, ok := c.icons[key]
		if !ok || p.atlas != base.atlas {
			return nil
		}
		frames[i] = [2]int{p.x, p.y}
	}
	return &store.IconAnim{Frames: frames, FrameTimesMs: anim.FrameTimesMs}
}

func (c *loader) iconAnimJSON(iconKey string) any {
	if anim := c.iconAnim(iconKey); anim != nil {
		raw, _ := json.Marshal(anim) // Only integer arrays.
		return string(raw)
	}
	return nil
}

func (c *loader) item(v dump.Item) error {
	if v.Key == "" {
		return errors.New("missing item key")
	}
	id := stableID("i_", v.Key)
	c.keys["item"][v.Key] = id
	a, x, y := c.icon(v.IconKey)
	if err := c.exec(`INSERT OR IGNORE INTO items VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, v.Key, v.Registry, v.Meta,
		textJSON(v.NBT), v.ModID, v.NEIOrder, v.GroupKey, v.StackLimit, v.Durability, a, x, y, v.Hidden, v.HasEffect, c.iconAnimJSON(v.IconKey)); err != nil {
		return err
	}
	if v.Hidden {
		return nil
	}
	for _, ore := range v.Ores {
		if err := c.addOre(ore, id); err != nil {
			return err
		}
	}
	return nil
}
func (c *loader) fluid(v dump.Fluid) error {
	if v.Key == "" {
		return errors.New("missing fluid key")
	}
	id := stableID("f_", v.Key)
	c.keys["fluid"][v.Key] = id
	a, x, y := c.icon(v.IconKey)
	return c.exec(`INSERT OR IGNORE INTO fluids VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, id, v.Key, v.Registry,
		textJSON(v.NBT), v.ModID, v.Temperature, v.IsGas, v.Viscosity, v.Luminosity, v.Density, a, x, y, c.iconAnimJSON(v.IconKey))
}
func (c *loader) addOre(ore, id string) error {
	return c.exec(`INSERT OR IGNORE INTO ore_dict SELECT ?,id FROM items WHERE id=? AND hidden=0`, ore, id)
}
func (c *loader) oreGroup(v dump.OreGroup) error {
	for _, key := range v.Members {
		if id := c.keys["item"][key]; id != "" {
			if err := c.addOre(v.Ore, id); err != nil {
				return err
			}
		}
	}
	return nil
}
func (c *loader) group(v dump.ItemGroup) error {
	members := make(map[string]struct{}, len(v.Members))
	for _, key := range v.Members {
		if _, seen := members[key]; seen {
			continue
		}
		members[key] = struct{}{}
		if id := c.keys["item"][key]; id != "" {
			if err := c.exec(`UPDATE items SET group_key=? WHERE id=? AND coalesce(group_key,'')=''`, v.Key, id); err != nil {
				return err
			}
		}
	}
	var representative any
	if v.Representative != "" {
		representative = c.resolve("item", v.Representative)
	}
	return c.exec(`INSERT OR IGNORE INTO groups VALUES (?,?,?,?)`, v.Key, v.Order, representative, len(members))
}
func (c *loader) category(v dump.Category) error {
	if v.ID == "" {
		return errors.New("missing category ID")
	}
	c.keys["category"][v.ID] = v.ID
	catalysts := make([]string, len(v.Catalysts))
	for i, key := range v.Catalysts {
		catalysts[i] = c.resolveAny(key)
	}
	data, err := json.Marshal(catalysts)
	if err != nil {
		return err
	}
	a, x, y := c.icon(v.IconKey)
	return c.exec(`INSERT OR IGNORE INTO categories VALUES (?,?,?,?,?,?,?,?,0,?)`, v.ID, v.Order, v.Handler, v.Adapter, a, x, y, string(data), c.iconAnimJSON(v.IconKey))
}

func (c *loader) recipe(v dump.Recipe) error {
	if v.Category == "" {
		return errors.New("missing recipe category")
	}
	if len(v.Properties) > 0 {
		// Normalize nested object keys without rounding large JSON numbers.
		decoder := json.NewDecoder(bytes.NewReader(v.Properties))
		decoder.UseNumber()
		var props any
		if err := decoder.Decode(&props); err != nil {
			return err
		}
		canonical, err := json.Marshal(props)
		if err != nil {
			return err
		}
		v.Properties = canonical
	}
	signature := v
	// Order describes where a recipe was exported, not which recipe it is.
	signature.Order = 0
	if len(signature.Notes) == 0 {
		signature.Notes = nil
	}
	raw, err := json.Marshal(signature)
	if err != nil {
		return err
	}
	id := stableID("r_", string(raw))
	for i := range v.Inputs {
		input := &v.Inputs[i]
		for j := range input.Choices {
			choice := &input.Choices[j]
			choice.Key = c.resolve(input.Kind, choice.Key)
			for k := range choice.Returns {
				ret := &choice.Returns[k]
				ret.Key = c.resolve(ret.Kind, ret.Key)
			}
		}
	}
	for i := range v.Outputs {
		v.Outputs[i].Key = c.resolve(v.Outputs[i].Kind, v.Outputs[i].Key)
	}
	payload, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return c.exec(`INSERT INTO recipes VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
  order_idx=excluded.order_idx, payload_json=excluded.payload_json WHERE excluded.order_idx < recipes.order_idx`,
		id, v.Category, v.Order, v.Adapter, v.DurationTicks, v.EUPerTick, v.VoltageTier, string(payload))
}

const recipeIndexes = `
INSERT OR IGNORE INTO recipe_edges
 SELECT ch.value->>'key','use',r.category_id,r.order_idx,r.id
 FROM recipes r, json_each(r.payload_json,'$.inputs') input, json_each(input.value,'$.choices') ch
 WHERE ch.value->>'key' <> '';
INSERT OR IGNORE INTO recipe_edges
 SELECT out.value->>'key','produce',r.category_id,r.order_idx,r.id
 FROM recipes r, json_each(r.payload_json,'$.outputs') out WHERE out.value->>'key' <> '';
INSERT OR IGNORE INTO recipe_edges
 SELECT ret.value->>'key','produce',r.category_id,r.order_idx,r.id
 FROM recipes r, json_each(r.payload_json,'$.inputs') input, json_each(input.value,'$.choices') ch,
 json_each(ch.value,'$.returns') ret WHERE ret.value->>'key' <> '';
UPDATE categories SET recipe_count=(SELECT count(*) FROM recipes WHERE category_id=categories.id);
`

// Older dumps can include NEI display stacks alongside the real fluids. Keep
// stacks with recipe edges visible unless the dump already marked them hidden.
func (c *loader) hideUnusedFluidDisplays() error {
	const registry = "NotEnoughItems:neiFluidDisplay"
	if err := c.exec(`UPDATE items SET hidden=1 WHERE registry=? AND hidden=0
  AND NOT EXISTS (SELECT 1 FROM recipe_edges WHERE entity_id=items.id)`, registry); err != nil {
		return err
	}
	if err := c.exec(`DELETE FROM ore_dict WHERE item_id IN (SELECT id FROM items WHERE registry=? AND hidden=1)`, registry); err != nil {
		return err
	}
	if err := c.exec(`DELETE FROM groups WHERE group_key IN (
  SELECT DISTINCT group_key FROM items WHERE registry=? AND hidden=1 AND group_key IS NOT NULL
 ) AND NOT EXISTS (
  SELECT 1 FROM items i WHERE i.group_key=groups.group_key AND i.hidden=0
 )`, registry); err != nil {
		return err
	}
	if err := c.exec(`UPDATE groups SET
  member_count=(SELECT count(*) FROM items i WHERE i.group_key=groups.group_key AND i.hidden=0),
  representative_id=CASE
   WHEN representative_id IN (SELECT id FROM items WHERE registry=? AND hidden=1)
   THEN (SELECT i.id FROM items i WHERE i.group_key=groups.group_key AND i.hidden=0 ORDER BY i.nei_order, i.id LIMIT 1)
   ELSE representative_id END
  WHERE group_key IN (
   SELECT DISTINCT group_key FROM items WHERE registry=? AND hidden=1 AND group_key IS NOT NULL
  )`, registry, registry); err != nil {
		return err
	}
	return c.exec(`UPDATE items SET group_key=NULL WHERE registry=? AND hidden=1`, registry)
}

func (c *loader) domain(v dump.DomainRecord) error {
	if v.ID == "" {
		return errors.New("missing domain record ID")
	}
	key := v.Domain + ":" + v.ID
	c.keys["domain"][key] = key
	data := v.Data
	if len(data) == 0 {
		data = json.RawMessage("null")
	}
	if v.Domain == "structures" {
		var err error
		data, err = c.resolveStructureModels(data)
		if err != nil {
			return fmt.Errorf("structure %q models: %w", v.ID, err)
		}
	} else if v.Domain == "tc4_aspects" {
		var err error
		data, err = c.resolveDomainIcon(data)
		if err != nil {
			return fmt.Errorf("domain %s/%q icon: %w", v.Domain, v.ID, err)
		}
	}
	search := v.SearchText
	for _, text := range []string{v.Name, v.SearchText} {
		if store.CJKChars(text) == "" {
			continue
		}
		full, abbr := searchPinyin(formattingCode.ReplaceAllString(text, ""))
		search += " " + full + " " + abbr
	}
	if err := c.exec(`INSERT OR IGNORE INTO domain_records VALUES (?,?,?,?,?)`, v.Domain, v.ID, v.Name, search, string(data)); err != nil {
		return err
	}
	for _, key := range v.LinkedItems {
		if err := c.exec(`INSERT OR IGNORE INTO domain_item_links VALUES (?,?,?)`, v.Domain, v.ID, c.resolveAny(key)); err != nil {
			return err
		}
	}
	return nil
}

func (c *loader) resolveStructureModels(data json.RawMessage) (json.RawMessage, error) {
	if raw := bytes.TrimSpace(data); len(raw) == 0 || raw[0] != '{' {
		return data, nil
	}
	// Tier variants share the top-level palette and models. Rewrite only those models,
	// keeping other fields and quad values as raw JSON so numbers retain their precision.
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, err
	}
	raw := bytes.TrimSpace(fields["models"])
	if len(raw) == 0 || raw[0] != '[' {
		return data, nil
	}
	var models [][]map[string]json.RawMessage
	if err := json.Unmarshal(raw, &models); err != nil {
		return nil, err
	}
	changed := false
	for _, model := range models {
		for _, quad := range model {
			texture, ok := quad["t"]
			if !ok {
				continue
			}
			var key string
			if err := json.Unmarshal(texture, &key); err != nil {
				return nil, err
			}
			delete(quad, "t")
			delete(quad, "af")
			delete(quad, "at")
			if p, ok := c.icons[key]; ok {
				quad["a"] = fmt.Appendf(nil, "[%d,%d,%d]", p.atlas, p.x, p.y)
				if anim := c.iconAnim(key); anim != nil {
					quad["af"], _ = json.Marshal(anim.Frames)
					quad["at"], _ = json.Marshal(anim.FrameTimesMs)
				}
			} else {
				delete(quad, "a")
			}
			changed = true
		}
	}
	if !changed {
		return data, nil
	}
	raw, err := json.Marshal(models)
	if err != nil {
		return nil, err
	}
	fields["models"] = raw
	return json.Marshal(fields)
}

func (c *loader) resolveDomainIcon(data json.RawMessage) (json.RawMessage, error) {
	if raw := bytes.TrimSpace(data); len(raw) == 0 || raw[0] != '{' {
		return data, nil
	}
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(data, &fields); err != nil {
		return nil, err
	}
	rawKey, ok := fields["iconKey"]
	if !ok {
		return data, nil
	}
	var key string
	if err := json.Unmarshal(rawKey, &key); err != nil {
		return nil, err
	}
	delete(fields, "iconKey")
	if p, ok := c.icons[key]; ok {
		fields["iconAtlas"] = fmt.Appendf(nil, "%d", p.atlas)
		fields["iconX"] = fmt.Appendf(nil, "%d", p.x)
		fields["iconY"] = fmt.Appendf(nil, "%d", p.y)
		if anim := c.iconAnim(key); anim != nil {
			fields["iconAnim"], _ = json.Marshal(anim)
		}
	}
	return json.Marshal(fields)
}

var formattingCode = regexp.MustCompile(`§[0-9a-fk-orA-FK-OR]`)

func searchPinyin(text string) (string, string) {
	syllables := pinyin.LazyPinyin(text, pinyin.NewArgs())
	var initials strings.Builder
	for _, s := range syllables {
		if s != "" {
			initials.WriteByte(s[0])
		}
	}
	return strings.ToLower(strings.Join(syllables, "")), strings.ToLower(initials.String())
}

func (c *loader) locale(locale string, v dump.LocaleEntry) error {
	ids, ok := c.keys[v.Kind]
	if !ok {
		return fmt.Errorf("unknown locale entity kind %q", v.Kind)
	}
	id := ids[v.Key]
	if id == "" {
		return nil
	}
	plain := formattingCode.ReplaceAllString(v.Name, "")
	full, abbr := searchPinyin(plain)
	tooltip := v.Tooltip
	if tooltip == nil {
		tooltip = []string{}
	}
	raw, err := json.Marshal(tooltip)
	if err != nil {
		return err
	}
	return c.exec(`INSERT INTO i18n VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(entity_kind,entity_id,locale) DO UPDATE SET
  name=excluded.name, plain_name=excluded.plain_name, tooltip_json=excluded.tooltip_json,
  pinyin_full=excluded.pinyin_full, pinyin_abbr=excluded.pinyin_abbr`,
		v.Kind, id, locale, v.Name, plain, string(raw), full, abbr)
}

func (c *loader) indexSearch() error {
	rows, err := c.tx.Query(`WITH entities AS (
  SELECT id, 'item' AS kind, mod_id, registry FROM items WHERE hidden=0
  UNION ALL SELECT id, 'fluid', mod_id, registry FROM fluids
 ), ores AS (SELECT item_id, group_concat(ore_name,' ') AS names FROM ore_dict GROUP BY item_id)
 SELECT e.id, e.kind, coalesce(l.locale,''), e.mod_id, coalesce(l.plain_name,e.registry),
  coalesce(l.pinyin_full,''), coalesce(l.pinyin_abbr,''), e.registry, coalesce(o.names,'')
 FROM entities e LEFT JOIN i18n l ON l.entity_kind=e.kind AND l.entity_id=e.id
 LEFT JOIN ores o ON o.item_id=e.id`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, kind, locale, mod, name, full, abbr, registry, ores string
		if err := rows.Scan(&id, &kind, &locale, &mod, &name, &full, &abbr, &registry, &ores); err != nil {
			return err
		}
		if err := c.exec(`INSERT INTO search_fts VALUES (?,?,?,?,?,?,?,?,?,?)`, id, kind, locale, mod, name, store.CJKChars(name), full, abbr, registry, ores); err != nil {
			return err
		}
	}
	return rows.Err()
}

func (c *loader) metadata(m *dump.Manifest, res *Result) error {
	counts := &res.Counts
	if err := c.tx.QueryRow(`SELECT (SELECT count(*) FROM items WHERE hidden=0), (SELECT count(*) FROM fluids),
  (SELECT count(DISTINCT ore_name) FROM ore_dict), (SELECT count(*) FROM groups),
  (SELECT count(*) FROM categories), (SELECT count(*) FROM recipes), (SELECT count(*) FROM domain_records),
  (SELECT count(*) FROM i18n)`).Scan(&counts.Items, &counts.Fluids, &counts.OreGroups, &counts.Groups,
		&counts.Categories, &counts.Recipes, &counts.Domains, &counts.Locales); err != nil {
		return err
	}
	rows, err := c.tx.Query(`SELECT DISTINCT locale FROM i18n ORDER BY locale`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var locale string
		if err := rows.Scan(&locale); err != nil {
			return err
		}
		res.Locales = append(res.Locales, locale)
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if err := c.exec(`INSERT INTO meta VALUES ('defaultLocale',?)`, m.Locale); err != nil {
		return err
	}
	for _, v := range []struct {
		key   string
		value any
	}{
		{"environment", m.Environment}, {"counts", res.Counts}, {"locales", res.Locales},
	} {
		raw, err := json.Marshal(v.value)
		if err != nil {
			return err
		}
		if err := c.exec(`INSERT INTO meta VALUES (?,?)`, v.key, string(raw)); err != nil {
			return err
		}
	}
	return nil
}
