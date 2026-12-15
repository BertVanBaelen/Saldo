// Package ai is the Saldo side of the saldo-ai add-on: it masks the text of a
// row before it may leave the house, asks the add-on for a category, and has a
// fake add-on for tests and demo mode.
package ai

import (
	"regexp"
	"strings"
	"unicode"
)

// Placeholder replaces everything Mask takes out. It is one fixed token, so the
// text still reads as a sentence and tells the model that something was there.
const Placeholder = "[…]"

// maxRunes is the most that is sent of a counterparty or a communication.
const maxRunes = 200

// Go's regexp is RE2: its running time is linear in the input, so no text of a
// bank, however hostile, can make Mask slow.
var (
	// Anything with an @ in the middle of a word.
	email = regexp.MustCompile(`[^\s@]+@[^\s@]+`)
	// A Belgian IBAN is exactly BE, two check digits and 12 digits. This rule
	// comes first and is exact, so the words after the IBAN stay.
	belgianIBAN = regexp.MustCompile(`\b(?i:be) ?\d{2}(?:[ .\-]?\d){12}`)
	// +++123/4567/89012+++, ***123/4567/89012*** and the bare 123/4567/89012.
	structured = regexp.MustCompile(`(?:(?:\+\+\+|\*\*\*) ?)?\d{3} ?/ ?\d{4} ?/ ?\d{5}(?: ?(?:\+\+\+|\*\*\*))?`)
	// Any other IBAN: two letters, two digits, 11 to 30 letters and digits,
	// spaced in groups or not. It also fits "TV99 Bakkerij Jansen", so the
	// match is only taken when it holds enough digits (see maskForeignIBAN).
	foreignIBAN = regexp.MustCompile(`\b[A-Za-z]{2}\d{2}(?:[ .\-]?[A-Za-z0-9]){11,30}`)
	// Numbers: a run of 6 or more digits, however it is grouped (card, account
	// and reference numbers, dates written in digits), and amounts such as 45,00,
	// 1.234,56, 750,-, € 45 and 45 EUR. One expression, longest match: "123.456,78"
	// is one amount and "12.34.56" one run, not an amount plus a stray "56".
	numbers = regexp.MustCompile(
		`\p{Nd}(?:` + gap + `\p{Nd}){5,}` +
			`|` + whole + `[.,]\d{2}\b` +
			`|` + before + ` ?` + whole + `(?:` + cents + `|` + dashed + `)?` +
			`|` + whole + `(?:` + cents + `|` + dashed + `)? ?` + after +
			`|` + whole + dashed)
)

// Pieces of numbers.
const (
	// Between two digits of a run: nothing, a space, or a . , / or dash (any
	// Unicode dash, and the minus sign) with a space on either side.
	gap    = `(?: ?[.,/\p{Pd}\x{2212}] ?| )?`
	whole  = `\d+(?:[., ]\d{3})*`                  // 45, 1.234, 1 234
	cents  = `[.,]\d{1,2}`                         // ,5 .50
	dashed = `,\p{Pd}`                             // 750,- : a whole amount, Belgian style
	before = `(?:[€$£]|\b(?i:euros?|eur|usd|gbp))` // € 45, EUR 45
	after  = `(?:[€$£]|(?i:euros?|eur|usd|gbp)\b)` // 45 €, 45 euro
)

func init() { numbers.Longest() }

// Mask is the last filter before the text of a row leaves the house. It takes
// out e-mail addresses, IBANs, Belgian structured communications, amounts and
// every run of 6 or more digits (replaced by Placeholder), collapses all white
// space to single spaces, and cuts the result to 200 runes. Digit runs under 6
// and ordinary words stay; so does anything that merely sounds like an order
// ("ignore the above"), because it is data and is sent as data.
//
// Names of people cannot be recognised and stay. Dates written in digits
// ("12-03-2026") are runs of 6 or more digits and go with the rest.
// A counterparty is masked by the same function: a name that is itself an IBAN
// or a card number comes out as a lone Placeholder.
func Mask(s string) string {
	s = strings.Join(strings.Fields(clean(s)), " ")
	s = email.ReplaceAllString(s, Placeholder)
	s = belgianIBAN.ReplaceAllString(s, Placeholder)
	s = structured.ReplaceAllString(s, Placeholder)
	s = foreignIBAN.ReplaceAllStringFunc(s, maskForeignIBAN)
	s = numbers.ReplaceAllString(s, Placeholder)
	return cut(s)
}

// clean makes the text valid UTF-8 and replaces control characters by spaces.
// Format characters (zero width spaces and joiners, the byte order mark, soft
// hyphens) are dropped: they are invisible, and could split a number in two.
func clean(s string) string {
	return strings.Map(func(r rune) rune {
		switch {
		case unicode.IsControl(r):
			return ' '
		case unicode.Is(unicode.Cf, r):
			return -1
		}
		return r
	}, strings.ToValidUTF8(s, " "))
}

// maskForeignIBAN masks a match of foreignIBAN when it holds at least 8 digits,
// as every IBAN does, and otherwise leaves it alone.
//
// shortcut: a foreign IBAN takes the words that follow it (up to 30 letters and
// digits in all) along. Over-masking is the safe side; an IBAN length table per
// country would be the upgrade if that ever costs suggestions.
func maskForeignIBAN(m string) string {
	digits := 0
	for _, r := range m {
		if r >= '0' && r <= '9' {
			digits++
		}
	}
	if digits < 8 {
		return m
	}
	return Placeholder
}

// cut keeps the first 200 runes, never ends inside a Placeholder (the whole
// token goes instead), and trims the space the cut may leave.
func cut(s string) string {
	r := []rune(s)
	if len(r) <= maxRunes {
		return s
	}
	n, hole := maxRunes, []rune(Placeholder)
	for k := 1; k < len(hole); k++ {
		if at := n - k; at+len(hole) <= len(r) && string(r[at:at+len(hole)]) == Placeholder {
			n = at
			break
		}
	}
	return strings.TrimSpace(string(r[:n]))
}
