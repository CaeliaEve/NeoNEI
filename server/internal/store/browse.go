package store

import (
	"database/sql"
	"strings"
)

type OreSummary struct {
	Ore   string `json:"ore"`
	Count int    `json:"count"`
}

type OrePage struct {
	Total int          `json:"total"`
	Ores  []OreSummary `json:"ores"`
}

func (s *Store) ListOres(q string, page, limit int) (*OrePage, error) {
	const from = ` FROM ore_dict WHERE :q='' OR instr(lower(ore_name),:q)>0`
	args := []any{sql.Named("q", strings.ToLower(q))}
	p := new(OrePage)
	if err := s.db.QueryRow(`SELECT count(DISTINCT ore_name)`+from, args...).Scan(&p.Total); err != nil {
		return nil, err
	}
	var err error
	p.Ores, err = collect(s.db, `SELECT ore_name,count(*)`+from+
		` GROUP BY ore_name ORDER BY ore_name LIMIT :limit OFFSET :offset`, func(row scanner) (v OreSummary, err error) {
		err = row.Scan(&v.Ore, &v.Count)
		return
	}, append(args, pagination(page, limit)...)...)
	return p, err
}

func (s *Store) OreItems(ore, lang string, page, limit int) (*ItemPage, error) {
	const from = ` FROM ore_dict o JOIN items i ON i.id=o.item_id WHERE o.ore_name=:ore AND i.hidden=0`
	args := []any{sql.Named("ore", ore)}
	p := new(ItemPage)
	if err := s.db.QueryRow(`SELECT count(*)`+from, args...).Scan(&p.Total); err != nil {
		return nil, err
	}
	if p.Total == 0 {
		return nil, ErrNotFound
	}
	var err error
	p.Items, err = collect(s.db, `WITH members AS MATERIALIZED (SELECT i.id`+from+
		` ORDER BY i.nei_order,i.id LIMIT :limit OFFSET :offset)
 SELECT `+entityColumns+` FROM (`+itemEntities+` WHERE id IN (SELECT id FROM members)) e`+
		localeJoin(`e.kind`, `e.id`)+` ORDER BY e.nei_order,e.id`, scanItem,
		append(append(args, pagination(page, limit)...), s.localeArgs(lang)...)...)
	return p, err
}

type GroupSummary struct {
	Key            string       `json:"key"`
	Order          int          `json:"order"`
	MemberCount    int          `json:"memberCount"`
	Representative *ItemSummary `json:"representative"`
}

type GroupPage struct {
	Total  int            `json:"total"`
	Groups []GroupSummary `json:"groups"`
}

type GroupDetail struct {
	Group GroupSummary `json:"group"`
	*ItemPage
}

type groupRow struct {
	GroupSummary
	representativeID sql.NullString
}

const groupColumns = `g.group_key,g.order_idx,g.member_count,g.representative_id`

func scanGroup(row scanner) (g groupRow, err error) {
	err = row.Scan(&g.Key, &g.Order, &g.MemberCount, &g.representativeID)
	return
}

func (s *Store) groupSummaries(rows []groupRow, lang string) ([]GroupSummary, error) {
	ids := make([]string, 0, len(rows))
	for _, g := range rows {
		if g.representativeID.Valid {
			ids = append(ids, g.representativeID.String)
		}
	}
	found, err := s.hydrateFound(ids, lang)
	if err != nil {
		return nil, err
	}
	items := make(map[string]ItemSummary, len(found))
	for _, item := range found {
		if item.Kind == "item" {
			items[item.ID] = item
		}
	}
	summaries := make([]GroupSummary, 0, len(rows))
	for _, g := range rows {
		if item, ok := items[g.representativeID.String]; ok {
			g.Representative = &item
		}
		summaries = append(summaries, g.GroupSummary)
	}
	return summaries, nil
}

func (s *Store) ListGroups(q, lang string, page, limit int) (*GroupPage, error) {
	from := ` FROM groups g`
	var args []any
	if q != "" {
		from += ` WHERE instr(lower(g.group_key),:q)>0 OR EXISTS (
 SELECT 1 FROM items i` + localeJoin(`'item'`, `i.id`) + ` WHERE i.id=g.representative_id AND
 (instr(lower(coalesce(l.plain_name,i.registry)),:q)>0 OR instr(l.pinyin_full,:q)>0 OR instr(l.pinyin_abbr,:q)>0))`
		args = append(s.localeArgs(lang), sql.Named("q", strings.ToLower(q)))
	}
	p := new(GroupPage)
	if err := s.db.QueryRow(`SELECT count(*)`+from, args...).Scan(&p.Total); err != nil {
		return nil, err
	}
	rows, err := collect(s.db, `SELECT `+groupColumns+from+
		` ORDER BY g.order_idx,g.group_key LIMIT :limit OFFSET :offset`, scanGroup, append(args, pagination(page, limit)...)...)
	if err != nil {
		return nil, err
	}
	p.Groups, err = s.groupSummaries(rows, lang)
	return p, err
}

func (s *Store) GetGroup(key, lang string, page, limit int) (*GroupDetail, error) {
	g, err := scanGroup(s.db.QueryRow(`SELECT `+groupColumns+` FROM groups g WHERE g.group_key=?`, key))
	if err != nil {
		return nil, notFound(err)
	}
	groups, err := s.groupSummaries([]groupRow{g}, lang)
	if err != nil {
		return nil, err
	}
	items, err := s.SearchItems(ItemQuery{Kind: "item", Group: key, Lang: lang, Page: page, Limit: limit})
	return &GroupDetail{Group: groups[0], ItemPage: items}, err
}
