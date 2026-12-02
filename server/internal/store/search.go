package store

import (
	"database/sql"
	"strings"
	"unicode"
)

// Match translations independently of the locale selected for display.
func localizedMatch(kind, id string, tooltip bool) string {
	extra := ""
	if tooltip {
		extra = ` OR instr(lower(t.tooltip_json),:q)>0`
	}
	return `EXISTS (SELECT 1 FROM i18n t WHERE t.entity_kind=` + kind + ` AND t.entity_id=` + id +
		` AND (instr(lower(t.plain_name),:q)>0 OR instr(t.pinyin_full,:q)>0 OR instr(t.pinyin_abbr,:q)>0` + extra + `))`
}

type CategorySearchPage struct {
	Total      int               `json:"total"`
	Categories []CategorySummary `json:"categories"`
}

func (s *Store) SearchCategories(q, lang string, limit int) (*CategorySearchPage, error) {
	const from = ` FROM categories c WHERE instr(lower(c.id),:q)>0 OR `
	match := from + localizedMatch(`'category'`, `c.id`, false)
	args := []any{sql.Named("q", strings.ToLower(q))}
	p := new(CategorySearchPage)
	if err := s.db.QueryRow(`SELECT count(*)`+match, args...).Scan(&p.Total); err != nil {
		return nil, err
	}
	const order = ` ORDER BY c.order_idx,c.id`
	var err error
	p.Categories, err = collect(s.db, `SELECT `+categoryColumns+`c.recipe_count FROM (SELECT c.*`+match+order+
		` LIMIT :limit) c`+localeJoin(`'category'`, `c.id`)+order, scanCategory,
		append(append(args, sql.Named("limit", limit)), s.localeArgs(lang)...)...)
	return p, err
}

func isCJK(r rune) bool {
	return unicode.In(r, unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Hangul)
}

func searchPrefix(q string) string {
	return strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`).Replace(q) + "%"
}

// CJKChars emits separate tokens so FTS can match a contiguous Chinese substring.
func CJKChars(text string) string {
	var b strings.Builder
	gap := false
	for _, r := range text {
		if !isCJK(r) {
			gap = b.Len() > 0
			continue
		}
		if gap {
			b.WriteString(" gap") // Prevent a phrase from spanning a non-CJK run.
			gap = false
		}
		if b.Len() > 0 {
			b.WriteByte(' ')
		}
		b.WriteRune(r)
	}
	return b.String()
}

// Only tokens we construct enter the FTS query language. A run of CJK
// characters becomes a phrase; other words allow prefix matches.
func searchExpression(q string) string {
	var parts []string
	var token strings.Builder
	cjk := false
	flush := func() {
		if token.Len() == 0 {
			return
		}
		part := `"` + token.String() + `"`
		if cjk {
			part = "cjk_chars:" + part
		} else {
			part = "{plain_name pinyin_full pinyin_abbr registry ores}:" + part + "*"
		}
		parts = append(parts, part)
		token.Reset()
	}
	for _, r := range q {
		next := isCJK(r)
		if next != cjk {
			flush()
			cjk = next
		}
		if !next && !unicode.IsLetter(r) && !unicode.IsNumber(r) && !unicode.IsMark(r) {
			flush()
			continue
		}
		if next && token.Len() > 0 {
			token.WriteByte(' ')
		}
		token.WriteRune(r)
	}
	flush()
	return strings.Join(parts, " AND ")
}
