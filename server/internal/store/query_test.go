package store

import (
	"maps"
	"path/filepath"
	"slices"
	"testing"
)

func TestEntityIDsByKeys(t *testing.T) {
	db, err := CreateDB(filepath.Join(t.TempDir(), "catalog.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &Store{db: db, defaultLocale: "en_US"}
	const steelKey, fluidKey = "gregtech:gt.metaitem.01@11305", "fluid:water"
	if _, err := db.Exec(`INSERT INTO items (id, item_key, registry, meta, mod_id, nei_order, stack_limit, durability, hidden)
 VALUES ('i_steel', ?, 'gregtech:gt.metaitem.01', 11305, 'gregtech', 1, 64, 0, 0)`, steelKey); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO fluids (id, fluid_key, registry, mod_id, temperature, is_gas, viscosity, luminosity, density)
 VALUES ('f_water', ?, 'water', 'minecraft', 300, 0, 1000, 0, 1000)`, fluidKey); err != nil {
		t.Fatal(err)
	}

	got, err := s.EntityIDsByKeys([]string{steelKey, fluidKey, "missing:key@0", steelKey})
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{steelKey: "i_steel", fluidKey: "f_water"}
	if !maps.Equal(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	if empty, err := s.EntityIDsByKeys(nil); err != nil || empty == nil || len(empty) != 0 {
		t.Fatalf("empty input: %v (%v)", empty, err)
	}
}

func TestHydrateItemFallbacks(t *testing.T) {
	db, err := CreateDB(filepath.Join(t.TempDir(), "catalog.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &Store{db: db, defaultLocale: "en_US"}
	const gt, tool, hidden = "gregtech:gt.metaitem.01", "minecraft:iron_sword", "fixture:hidden"
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	for _, v := range []struct {
		id, key, reg string
		meta, order  int
		hidden       bool
	}{
		{"i_tool", tool + "@0", tool, 0, 1, false},
		{"i_tool_tagged", tool + "@0#tagged", tool, 0, 2, false},
		{"i_hidden", hidden + "@3", hidden, 3, 1, true},
		{"i_gt_zero", gt + "@0", gt, 0, 1, false},
		{"i_gt_other", gt + "@5", gt, 5, 1, true},
		{"i_rank_hidden", "fixture:rank@0", "fixture:rank", 0, 1, true},
		{"i_rank_later", "fixture:rank@2", "fixture:rank", 2, 10, false},
		{"i_rank_first", "fixture:rank@2#tagged", "fixture:rank", 2, 5, false},
		{"i_rank_higher", "fixture:rank@7", "fixture:rank", 7, 1, false},
		{"i_exact_wild", "fixture:rank@32767", "fixture:rank", 32767, 1, true},
		{"i_zero", "fixture:zero@0", "fixture:zero", 0, 2, false},
		{"i_negative", "fixture:zero@-1", "fixture:zero", -1, 1, false},
	} {
		exec(`INSERT INTO items (id, item_key, registry, meta, mod_id, nei_order, stack_limit, durability, hidden)
 VALUES (?, ?, ?, ?, 'test', ?, 64, 0, ?)`, v.id, v.key, v.reg, v.meta, v.order, v.hidden)
	}
	exec(`UPDATE items SET icon_atlas=3, icon_x=0, icon_y=64, has_effect=1,
 icon_anim_json='{"frames":[[0,64],[64,64]],"frameTimesMs":[40,80]}' WHERE id='i_hidden'`)
	exec(`INSERT INTO i18n (entity_kind, entity_id, locale, name, plain_name, tooltip_json) VALUES
 ('item','i_hidden','en_US','Hidden','Hidden','[]'), ('item','i_hidden','zh_CN','Localized','Localized','[]')`)
	exec(`INSERT INTO fluids (id, fluid_key, registry, mod_id, temperature, is_gas, viscosity, luminosity, density)
 VALUES ('f_water','fluid:water','water','minecraft',300,0,1000,0,1000)`)

	cases := []struct{ raw, kind, want string }{
		{"i_tool_tagged", "item", "i_tool_tagged"},
		{"f_water", "fluid", "f_water"},
		{tool + "@0#untagged", "item", "i_tool"},
		{tool + "@5", "item", "i_tool"},
		{tool + "@8#damaged", "item", "i_tool"},
		{hidden + "@3#tagged", "item", "i_hidden"},
		{hidden + "@32767", "item", "i_hidden"},
		{hidden + "@3#fluid", "fluid", hidden + "@3#fluid"},
		{gt + "@999", "item", gt + "@999"},
		{gt + "@32767", "item", "i_gt_zero"},
		{"fixture:rank@32767", "item", "i_rank_first"},
		{"fixture:rank@32767#tagged", "item", "i_exact_wild"},
		{"fixture:zero@32767", "item", "i_zero"},
		{"fixture:absent@1", "item", "fixture:absent@1"},
	}
	refs := make(map[string]string, len(cases))
	for _, tc := range cases {
		refs[tc.raw] = tc.kind
	}
	items, err := s.Hydrate(refs, "zh_CN")
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range cases {
		got := items[tc.raw]
		if got.ID != tc.want || got.Kind != tc.kind {
			t.Errorf("%q (%s): got %+v, want ID %q", tc.raw, tc.kind, got, tc.want)
		}
		if tc.raw == tc.want && got.ID != "i_tool_tagged" && got.ID != "f_water" && got.Name != tc.raw {
			t.Errorf("%q should retain its raw display name: %+v", tc.raw, got)
		}
	}
	for _, raw := range []string{hidden + "@3#tagged", hidden + "@32767"} {
		got := items[raw]
		if got.Key != hidden+"@3" || got.Locale != "zh_CN" || got.Name != "Localized" || got.IconAtlas == nil || *got.IconAtlas != 3 ||
			!got.HasEffect || got.IconAnim == nil || !slices.Equal(got.IconAnim.Frames, [][2]int{{0, 64}, {64, 64}}) ||
			!slices.Equal(got.IconAnim.FrameTimesMs, []int{40, 80}) {
			t.Errorf("%q lost hidden item metadata: %+v, icon animation %+v", raw, got, got.IconAnim)
		}
	}
}

func TestDomainRecordIcons(t *testing.T) {
	db, err := CreateDB(filepath.Join(t.TempDir(), "catalog.db"))
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	s := &Store{db: db, defaultLocale: "en_US"}
	exec := func(query string, args ...any) {
		t.Helper()
		if _, err := db.Exec(query, args...); err != nil {
			t.Fatal(err)
		}
	}
	exec(`INSERT INTO items (id, item_key, registry, meta, mod_id, nei_order, stack_limit, durability, hidden, icon_atlas, icon_x, icon_y)
 VALUES ('i_ctrl','gregtech:gt.blockmachines@1000','gregtech:gt.blockmachines',1000,'gregtech',1,64,0,0,2,64,128),
        ('i_ctrl2','gregtech:gt.blockmachines@1001','gregtech:gt.blockmachines',1001,'gregtech',2,64,0,0,2,0,0),
        ('i_ingot','gregtech:gt.metaitem.01@11305','gregtech:gt.metaitem.01',11305,'gregtech',3,64,0,0,1,0,64),
        ('i_dust','gregtech:gt.metaitem.01@2305','gregtech:gt.metaitem.01',2305,'gregtech',4,64,0,0,1,192,64),
        ('i_link','minecraft:diamond@0','minecraft:diamond',0,'minecraft',5,64,0,0,0,128,0)`)
	exec(`INSERT INTO fluids (id, fluid_key, registry, mod_id, temperature, is_gas, viscosity, luminosity, density, icon_atlas, icon_x, icon_y)
 VALUES ('f_water','fluid:ic2distilledwater','ic2distilledwater','IC2',300,0,1000,0,1000,5,64,0)`)
	exec(`INSERT INTO domain_records (domain, id, name, search_text, payload_json) VALUES
 ('structures','1000','EBF','ebf','{"controller":"gregtech:gt.blockmachines@1000","layout":[[[0]]]}'),
 ('gt_materials','Steel','Steel','steel','{"color":"#808080","forms":{"ingot":"gregtech:gt.metaitem.01@11305"}}'),
 ('gt_underground_fluids','Europa','Europa','europa','{"fluids":[{"fluid":"fluid:ic2distilledwater"}]}'),
 ('tc4_aspects','aqua','Aqua','aqua','{"color":"#3CD4FC"}'),
 ('tc4_aspects','ignis','Ignis','ignis','{"color":"#FF5A01","iconAtlas":7,"iconX":128,"iconY":64}'),
 ('tc4_research','FALLBACK','Fallback','fallback','{}')`)
	exec(`INSERT INTO domain_item_links (domain, record_id, item_id) VALUES
 ('structures','1000','i_link'),
 ('tc4_aspects','aqua','i_link'),
 ('tc4_research','FALLBACK','i_link')`)

	domains, err := s.ListDomains()
	if err != nil {
		t.Fatal(err)
	}
	if len(domains) != 5 {
		t.Fatalf("got %d domains, want 5", len(domains))
	}
	byDomain := make(map[string]DomainCount, len(domains))
	for _, d := range domains {
		byDomain[d.Domain] = d
	}
	if got := byDomain["structures"]; got.IconAtlas == nil || *got.IconAtlas != 2 || *got.IconX != 64 {
		t.Errorf("structures should resolve exact multi-meta controller item_key: %+v", got)
	}
	if got := byDomain["gt_materials"]; got.IconAtlas == nil || *got.IconAtlas != 1 || *got.IconX != 0 || got.Color != "#808080" {
		t.Errorf("gt_materials should resolve exact multi-meta ingot item_key and color: %+v", got)
	}
	if got := byDomain["gt_underground_fluids"]; got.IconAtlas == nil || *got.IconAtlas != 5 || *got.IconX != 64 {
		t.Errorf("gt_underground_fluids should resolve fluid_key directly: %+v", got)
	}
	if got := byDomain["tc4_aspects"]; got.IconAtlas != nil || got.Color != "#3CD4FC" {
		t.Errorf("tc4_aspects should keep aspect color swatch without random linked item: %+v", got)
	}
	if got := byDomain["tc4_research"]; got.IconAtlas == nil || *got.IconAtlas != 0 || *got.IconX != 128 {
		t.Errorf("tc4_research should fall back to linked item icon: %+v", got)
	}

	page, err := s.ListDomain("structures", "", "", "en_US", 1, 20)
	if err != nil {
		t.Fatal(err)
	}
	if len(page.Records) != 1 || page.Records[0].IconAtlas == nil || *page.Records[0].IconAtlas != 2 || *page.Records[0].IconX != 64 {
		t.Errorf("ListDomain structures missing exact controller icon: %+v", page.Records)
	}
	aspects, err := s.ListDomain("tc4_aspects", "", "", "en_US", 1, 20)
	if err != nil {
		t.Fatal(err)
	}
	if len(aspects.Records) != 2 || aspects.Records[1].IconAtlas == nil || *aspects.Records[1].IconAtlas != 7 || *aspects.Records[1].IconX != 128 {
		t.Errorf("ListDomain tc4_aspects should resolve compiled iconAtlas: %+v", aspects.Records)
	}
	ignisRec, err := s.GetDomainRecord("tc4_aspects", "ignis", "en_US")
	if err != nil {
		t.Fatal(err)
	}
	if ignisRec.IconAtlas == nil || *ignisRec.IconAtlas != 7 || ignisRec.Color != "#FF5A01" {
		t.Errorf("GetDomainRecord tc4_aspects missing compiled icon: %+v", ignisRec)
	}
}
