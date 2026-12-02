package store

import (
	"strings"
	"unicode"
)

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
