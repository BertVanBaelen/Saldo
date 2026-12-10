// Package till reads the text of a shop's till receipt (a PDF "kasticket")
// into lines, discounts and a total, in integer cents. It is pure: no
// database, no file access (pdf.go aside) and it never decides a category.
//
// Written against the layouts of the Colruyt group (Okay and Colruyt) as
// `pdftotext -raw` gives them, where each product, quantity, unit price and
// amount stay on one line and each promotion sits right under its product:
//
//	A 39137 EVERYDAY emmental geraspt 500g 1 4,10 4,10
//	A 41611 BONI bacon 125g 2 2,85 5,70
//	A Okay korting 4678 50% -2,85
//
// and the older Colruyt form: the name, the article number alone, then
// "A 1 1,59 1,59". Other chains are untested (docs/superpowers/specs/
// 2026-12-10-receipts-learned-list-design.md).
package till

import (
	"regexp"
	"slices"
	"strconv"
	"strings"
	"unicode"

	"github.com/BertVanBaelen/Saldo/server/internal/categorise"
)

// Item is one product line. Cents is what the line printed, Discount the sum
// of the promotions printed under it (zero or negative). A negative Cents is a
// line of its own that had no product above it. Qty is how many identical lines
// (same text, price and promotion: one product scanned twice) were merged into
// it, 1 for a single line; Cents and Discount are then the totals of all of them.
type Item struct {
	Text         string
	Cents        int64
	Discount     int64
	DiscountText string
	Qty          int
}

// Net is what was paid for the line.
func (i Item) Net() int64 { return i.Cents + i.Discount }

// Parsed is what a receipt's text holds. Total is what was paid (nil when the
// text names none); Date is yyyy-mm-dd or empty.
type Parsed struct {
	Merchant string
	Date     string
	Total    *int64
	Items    []Item
	Warnings []string
}

const maxItems = 200 // a longer "receipt" is not one; the rest is dropped with a warning

var (
	// amount is a money value at the end of a line: 1,59 1.234,56 -2,85 1,50-
	// shortcut: decimal commas only, since dots also print phone numbers and
	// opening hours in the page header; add dots when a web-shop sample needs it.
	amountRe = regexp.MustCompile(`(-?\d{1,3}(?:\.\d{3})*,\d{2}|-?\d+,\d{2})(-?)\s*(?:EUR|€)?$`)
	// dataRe is the amount line of the old Colruyt form, without a name.
	dataRe = regexp.MustCompile(`^[A-E]\s+\d+(?:,\d+)?(?:\s*kg)?\s+\d+,\d{2,3}\s+-?\d+,\d{2}$`)
	// headRe is the table header: line reading starts after it.
	headRe = regexp.MustCompile(`(?i)\b(benaming|omschrijving|artikel|désignation|description)\b`)
	// stopRe is the first line after the products.
	stopRe   = regexp.MustCompile(`(?i)^(te betalen|totaal\b|total\b|totale\b|subtotaal|food inc|à payer)`)
	dateRe   = regexp.MustCompile(`\b(\d{2})[/.-](\d{2})[/.-](\d{4}|\d{2})\b|\b(\d{4})-(\d{2})-(\d{2})\b`)
	paidRe   = regexp.MustCompile(`(?i)^totaal betaald\s*€?\s*(\d[\d.]*,\d{2})`)
	backRe   = regexp.MustCompile(`(?i)^teruggave\s*€?\s*(\d[\d.]*,\d{2})`)
	toPayRe  = regexp.MustCompile(`(?i)^te betalen\s*€?\s*(\d[\d.]*,\d{2})`)
	digitsRe = regexp.MustCompile(`^\d{2,8}$`)
	numRe    = regexp.MustCompile(`^\d+(?:[.,]\d+)?$`)
	// lead is a VAT letter and an article number in front of a name.
	leadRe  = regexp.MustCompile(`^[A-E]\s+(?:\d{2,8}\s+)?`)
	legalRe = regexp.MustCompile(`(?i)\b(n\.?v\.?|b\.?v\.?|s\.?a\.?)$`)
)

// Parse reads receipt text (pdftotext output) into a Parsed. It never fails:
// what it cannot read becomes a warning.
func Parse(text string) Parsed {
	lines := cleanLines(text)
	p := Parsed{Merchant: merchant(lines), Date: date(lines)}
	p.Total = total(lines)

	start := 0
	for i, l := range lines {
		if headRe.MatchString(l) {
			start = i + 1
			break
		}
	}
	var last string // the last text line without an amount: the name of an amount line that has none
	var prev string // the text line before the article number
	cont := false   // the line above was a product, so a text line may continue its name
	for _, l := range lines[start:] {
		if stopRe.MatchString(l) {
			break
		}
		if headRe.MatchString(l) { // the header of the next page
			last, prev, cont = "", "", false
			continue
		}
		c, ok := amount(l)
		switch {
		case ok && strings.Contains(l, "€"): // a summary line (a total, a saving), not a product
			cont = false
		case ok && dataRe.MatchString(l): // old Colruyt form: the name was printed above the article number
			p.add(Item{Text: clean(prev), Cents: c})
			cont = false
		case ok && c < 0:
			p.discount(clean(l), c)
			cont = false
		case ok:
			p.add(Item{Text: clean(l), Cents: c})
			cont = true
		case digitsRe.MatchString(l): // an article number on its own
			prev = last
		case cont && continues(l):
			p.Items[len(p.Items)-1].Text += " " + strings.TrimSpace(l)
		default:
			cont = false
			last = l
		}
	}
	p.Items = group(p.Items)
	if len(p.Items) == 0 {
		p.Warnings = append(p.Warnings, "Er zijn geen regels gevonden op deze kassabon.")
	}
	var sum int64
	for _, i := range p.Items {
		sum += i.Net()
	}
	if p.Total == nil {
		p.Warnings = append(p.Warnings, "Het totaal van de kassabon is niet gevonden.")
	} else if len(p.Items) > 0 && sum != *p.Total {
		p.Warnings = append(p.Warnings, "De bedragen van de regels tellen niet op tot het totaal van de kassabon.")
	}
	return p
}

// group merges identical lines into the first of them, so a product scanned twice
// is one line to categorise. The totals stay what they were.
func group(items []Item) []Item {
	type key struct {
		text, discountText string
		cents, discount    int64
	}
	var out []Item
	seen := map[key]int{}
	for _, it := range items {
		k := key{it.Text, it.DiscountText, it.Cents, it.Discount}
		if at, ok := seen[k]; ok {
			out[at].Qty++
			out[at].Cents += it.Cents
			out[at].Discount += it.Discount
			continue
		}
		it.Qty = 1
		seen[k] = len(out)
		out = append(out, it)
	}
	return out
}

const msgTooMany = "Er staan te veel regels op deze kassabon; de rest is weggelaten."

func (p *Parsed) add(i Item) {
	if len(p.Items) == maxItems {
		if !slices.Contains(p.Warnings, msgTooMany) {
			p.Warnings = append(p.Warnings, msgTooMany)
		}
		return
	}
	p.Items = append(p.Items, i)
}

// discount attaches a negative amount to the line above it, or keeps it as a
// line of its own when nothing is above it.
func (p *Parsed) discount(text string, cents int64) {
	if n := len(p.Items); n > 0 && p.Items[n-1].Cents > 0 {
		it := &p.Items[n-1]
		it.Discount += cents
		if it.DiscountText == "" {
			it.DiscountText = text
		} else {
			it.DiscountText += "; " + text
		}
		return
	}
	p.add(Item{Text: text, Cents: cents})
}

// amount reads the money value at the end of a line: cents, and whether there
// was one. A trailing minus ("1,50-") makes it negative.
func amount(l string) (int64, bool) {
	m := amountRe.FindStringSubmatch(l)
	if m == nil {
		return 0, false
	}
	c, ok := cents(m[1])
	if !ok {
		return 0, false
	}
	if m[2] == "-" && c > 0 {
		c = -c
	}
	return c, true
}

// cents turns "1.234,56" or "-2,85" into integer cents.
func cents(s string) (int64, bool) {
	neg := strings.HasPrefix(s, "-")
	s = strings.TrimPrefix(s, "-")
	i := strings.LastIndex(s, ",")
	if i < 0 || len(s)-i-1 != 2 {
		return 0, false
	}
	whole := strings.NewReplacer(".", "", ",", "").Replace(s[:i])
	n, err := strconv.ParseInt(whole+s[i+1:], 10, 64)
	if err != nil || n > 1<<40 {
		return 0, false
	}
	if neg {
		n = -n
	}
	return n, true
}

// strip drops the amount from the end of a line.
func strip(l string) string {
	if loc := amountRe.FindStringIndex(l); loc != nil {
		return strings.TrimSpace(l[:loc[0]])
	}
	return l
}

// clean turns a printed product line into its name: the VAT letter and
// article number in front, and the quantity and unit price behind, go.
func clean(l string) string {
	l = strip(l)
	l = leadRe.ReplaceAllString(strings.TrimSpace(l), "")
	f := strings.Fields(l)
	for len(f) > 1 && numeric(f[len(f)-1]) {
		f = f[:len(f)-1]
	}
	return strings.Join(f, " ")
}

// numeric is a quantity or unit-price token: 2, 0,344, kg, x, EUR.
func numeric(t string) bool {
	switch strings.ToLower(t) {
	case "kg", "x", "eur", "€":
		return true
	}
	return numRe.MatchString(t)
}

// continues says whether a text line under a product continues its name:
// not a note with a euro sign, a colon or a "verrekend", and not a heading.
func continues(l string) bool {
	if strings.ContainsAny(l, "€:") || len(l) > 40 {
		return false
	}
	low := strings.ToLower(l)
	for _, w := range []string{"verrekend", "eur/kg", "spaaractie", "uw totale", "hoeveelheidsvoordeel", "gewichtsartikelen"} {
		if strings.Contains(low, w) {
			return false
		}
	}
	return true
}

func total(lines []string) *int64 {
	var paid, back, toPay *int64
	for _, l := range lines {
		if m := paidRe.FindStringSubmatch(l); m != nil {
			paid = cent(m[1])
		} else if m := backRe.FindStringSubmatch(l); m != nil {
			back = cent(m[1])
		} else if m := toPayRe.FindStringSubmatch(l); m != nil && toPay == nil {
			toPay = cent(m[1])
		}
	}
	if paid != nil {
		t := *paid
		if back != nil {
			t -= *back
		}
		return &t
	}
	return toPay
}

func cent(s string) *int64 {
	if c, ok := cents(s); ok {
		return &c
	}
	return nil
}

func date(lines []string) string {
	for _, l := range lines {
		m := dateRe.FindStringSubmatch(l)
		if m == nil {
			continue
		}
		d, mo, y := m[1], m[2], m[3]
		if m[4] != "" {
			y, mo, d = m[4], m[5], m[6]
		}
		if len(y) == 2 {
			y = "20" + y
		}
		if a, _ := strconv.Atoi(mo); a < 1 || a > 12 {
			continue
		}
		if a, _ := strconv.Atoi(d); a < 1 || a > 31 {
			continue
		}
		return y + "-" + mo + "-" + d
	}
	return ""
}

// merchant is the first all-capitals line or line ending in a legal form
// ("Colruyt Food Retail N.V."; the Colruyt ticket opens with a notice), else
// the first line with letters.
func merchant(lines []string) string {
	first := ""
	for _, l := range lines[:min(len(lines), 25)] {
		letters := strings.Map(func(r rune) rune {
			if unicode.IsLetter(r) {
				return r
			}
			return -1
		}, l)
		if len(letters) < 3 || len(l) > 40 {
			continue
		}
		if first == "" {
			first = l
		}
		if l == strings.ToUpper(l) || legalRe.MatchString(l) {
			return l
		}
	}
	return first
}

// cleanLines splits text into trimmed lines without blanks.
func cleanLines(text string) []string {
	var out []string
	for _, l := range strings.Split(text, "\n") {
		if l = strings.Join(strings.Fields(l), " "); l != "" {
			out = append(out, l)
		}
	}
	return out
}

// Norm is the text the learned list compares: lower case, diacritics folded,
// everything but letters and digits a single space ("BONI Maïs 150g" and
// "boni mais 150G" are the same line).
func Norm(s string) string {
	s = categorise.Normalise(s)
	return strings.Join(strings.FieldsFunc(s, func(r rune) bool { return !unicode.IsLetter(r) && !unicode.IsDigit(r) }), " ")
}

// MerchantKey is the chain of a merchant: its first word of three letters or
// more, normalised ("OKAY VOORBEELDDORP" and "Okay Voorbeeldstad" share "okay").
func MerchantKey(m string) string {
	for _, w := range strings.Fields(Norm(m)) {
		if len(w) >= 3 {
			return w
		}
	}
	return ""
}

// Similar is the Dice coefficient of the character trigrams of two normalised
// lines, between 0 and 1.
func Similar(a, b string) float64 { return Dice(Grams(a), Grams(b)) }

// Grams is the set of character trigrams of a normalised line.
func Grams(s string) map[string]bool {
	r := []rune("  " + s + " ")
	m := map[string]bool{}
	for i := 0; i+3 <= len(r); i++ {
		m[string(r[i:i+3])] = true
	}
	return m
}

// Dice is the Dice coefficient of two trigram sets.
func Dice(a, b map[string]bool) float64 {
	if len(a) == 0 || len(b) == 0 {
		return 0
	}
	common := 0
	for g := range a {
		if b[g] {
			common++
		}
	}
	return 2 * float64(common) / float64(len(a)+len(b))
}
