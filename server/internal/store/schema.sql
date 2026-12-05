CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE items (
    id TEXT PRIMARY KEY, item_key TEXT NOT NULL UNIQUE, registry TEXT NOT NULL,
    meta INTEGER NOT NULL, nbt_json TEXT, mod_id TEXT NOT NULL, nei_order INTEGER NOT NULL,
    group_key TEXT, stack_limit INTEGER NOT NULL, durability INTEGER NOT NULL,
    icon_atlas INTEGER, icon_x INTEGER, icon_y INTEGER,
    hidden INTEGER NOT NULL DEFAULT 0, has_effect INTEGER NOT NULL DEFAULT 0, icon_anim_json TEXT
);
CREATE INDEX items_hidden_order ON items (hidden, nei_order);
CREATE INDEX items_nei_order ON items (nei_order);
CREATE INDEX items_mod_order ON items (mod_id, nei_order);
CREATE INDEX items_group_order ON items (group_key, nei_order);
CREATE INDEX items_registry_meta ON items (registry, meta);
CREATE TABLE fluids (
    id TEXT PRIMARY KEY, fluid_key TEXT NOT NULL UNIQUE, registry TEXT NOT NULL,
    nbt_json TEXT, mod_id TEXT NOT NULL, temperature INTEGER NOT NULL, is_gas INTEGER NOT NULL,
    viscosity INTEGER NOT NULL, luminosity INTEGER NOT NULL, density INTEGER NOT NULL,
    icon_atlas INTEGER, icon_x INTEGER, icon_y INTEGER, icon_anim_json TEXT
);
CREATE INDEX fluids_mod ON fluids (mod_id);
CREATE TABLE i18n (
    entity_kind TEXT NOT NULL, entity_id TEXT NOT NULL, locale TEXT NOT NULL,
    name TEXT NOT NULL, plain_name TEXT NOT NULL, tooltip_json TEXT NOT NULL,
    pinyin_full TEXT NOT NULL DEFAULT '', pinyin_abbr TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (entity_kind, entity_id, locale)
) WITHOUT ROWID;
CREATE VIRTUAL TABLE search_fts USING fts5 (
    entity_id UNINDEXED, entity_kind UNINDEXED, locale UNINDEXED, mod_id UNINDEXED,
    plain_name, cjk_chars, pinyin_full, pinyin_abbr, registry, ores,
    tokenize = 'unicode61 remove_diacritics 1'
);
CREATE TABLE ore_dict (
    ore_name TEXT NOT NULL, item_id TEXT NOT NULL, PRIMARY KEY (ore_name, item_id)
) WITHOUT ROWID;
CREATE INDEX ore_dict_item ON ore_dict (item_id);
CREATE TABLE groups (
    group_key TEXT PRIMARY KEY, order_idx INTEGER NOT NULL, representative_id TEXT,
    member_count INTEGER NOT NULL
);
CREATE TABLE categories (
    id TEXT PRIMARY KEY, order_idx INTEGER NOT NULL, handler TEXT NOT NULL, adapter TEXT NOT NULL,
    icon_atlas INTEGER, icon_x INTEGER, icon_y INTEGER, catalysts_json TEXT NOT NULL,
    recipe_count INTEGER NOT NULL, icon_anim_json TEXT
);
CREATE TABLE recipes (
    id TEXT PRIMARY KEY, category_id TEXT NOT NULL, order_idx INTEGER NOT NULL,
    adapter TEXT NOT NULL, duration_ticks INTEGER, eu_per_tick INTEGER, voltage_tier TEXT,
    payload_json TEXT NOT NULL
);
CREATE INDEX recipes_category_order ON recipes (category_id, order_idx);
CREATE TABLE recipe_edges (
    entity_id TEXT NOT NULL, direction TEXT NOT NULL, category_id TEXT NOT NULL,
    order_idx INTEGER NOT NULL, recipe_id TEXT NOT NULL,
    PRIMARY KEY (entity_id, direction, category_id, order_idx, recipe_id)
) WITHOUT ROWID;
CREATE TABLE domain_records (
    domain TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, search_text TEXT NOT NULL,
    payload_json TEXT NOT NULL, PRIMARY KEY (domain, id)
);
CREATE INDEX domain_records_name ON domain_records (domain, name);
CREATE TABLE domain_item_links (
    domain TEXT NOT NULL, record_id TEXT NOT NULL, item_id TEXT NOT NULL,
    PRIMARY KEY (domain, item_id, record_id)
) WITHOUT ROWID;
CREATE INDEX domain_item_links_item ON domain_item_links (item_id, domain);
