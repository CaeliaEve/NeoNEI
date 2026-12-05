package store

import (
	"database/sql"
	"database/sql/driver"
	"strconv"
	"strings"
	"unicode"

	"modernc.org/sqlite"
)

func init() {
	// SQLite's lower() only folds ASCII. Item names and registry keys can contain Unicode.
	sqlite.MustRegisterDeterministicScalarFunction("neonei_contains_any", -1, func(_ *sqlite.FunctionContext, args []driver.Value) (driver.Value, error) {
		if len(args) < 2 {
			return false, nil
		}
		text, _ := args[0].(string)
		text = strings.ToLower(text)
		for _, arg := range args[1:] {
			if term, ok := arg.(string); ok && strings.Contains(text, term) {
				return true, nil
			}
		}
		return false, nil
	})
}

func itemExclusion(terms []string) (string, []any) {
	var params, pinyin []string
	var args []any
	for i, term := range terms {
		if term == "" {
			continue
		}
		name := "exclude" + strconv.Itoa(i)
		arg := ":" + name
		params = append(params, arg)
		pinyin = append(pinyin, `instr(lower(t.pinyin_full),`+arg+`)>0`, `instr(lower(t.pinyin_abbr),`+arg+`)>0`)
		args = append(args, sql.Named(name, strings.ToLower(term)))
	}
	if len(params) == 0 {
		return "", nil
	}
	suffix := `,` + strings.Join(params, `,`) + `)`
	// Use the i18n primary key to check all translations of each candidate.
	return `NOT neonei_contains_any(e.registry` + suffix + ` AND NOT EXISTS (
 SELECT 1 FROM i18n t WHERE t.entity_kind=e.kind AND t.entity_id=e.id AND (
 neonei_contains_any(t.plain_name` + suffix + ` OR ` + strings.Join(pinyin, ` OR `) + `))`, args
}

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

var likeEscapes = strings.NewReplacer(`\`, `\\`, `%`, `\%`, `_`, `\_`)

func searchPrefix(q string) string { return likeEscapes.Replace(q) + "%" }

func oreLike(ore string) string {
	return strings.ReplaceAll(likeEscapes.Replace(strings.ToLower(ore)), "*", "%")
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
