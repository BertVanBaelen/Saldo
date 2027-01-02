// Package prices asks closing prices of ETFs and shares at EODHD.
//
// The service wants the key in the address. So no error here ever wraps what Go
// or a proxy says about a request: every error is one of the fixed ones below.
package prices

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"
	"unicode"

	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

const (
	baseURL     = "https://eodhd.com"
	callTimeout = 15 * time.Second
	maxBody     = 1 << 20 // most that is read of an answer
	maxName     = 100     // characters
	maxAge      = 10      // days a last price may be old
)

var (
	ErrKey      = errors.New("prices: the service refuses the key")
	ErrRefused  = errors.New("prices: the service refuses this request")
	ErrLimit    = errors.New("prices: daily limit of the service reached")
	ErrNotFound = errors.New("prices: unknown at the service")
	ErrOffline  = errors.New("prices: no usable answer of the service")
)

var codeShape = regexp.MustCompile(`^[A-Z0-9-]{1,20}\.[A-Z0-9]{1,10}$`)

// Listing is one ETF or share on one exchange. Price is in hundredths of a cent;
// it is 0 when the service has none, and Date is "" when it has no real day.
type Listing struct {
	ISIN, Code, Name, Currency string // Code is "IWDA.AS"
	Price                      int64
	Date                       string
}

// Client is the price service as the rest of Saldo sees it.
type Client interface {
	// Search looks for an ISIN or a ticker and returns every listing found.
	Search(ctx context.Context, key, text string) ([]Listing, error)
	// Closes returns the closing prices from a day on, oldest first.
	Closes(ctx context.Context, key, code, from string) ([]wealth.Close, error)
}

// EODHD is the real Client. Base is empty except in tests, HTTP is optional.
// Redirects are never followed, and a client without a timeout gets 15 s.
type EODHD struct {
	Base string
	HTTP *http.Client
}

func (e EODHD) client() *http.Client {
	var c http.Client
	if e.HTTP != nil {
		c = *e.HTTP
	}
	if c.Timeout == 0 {
		c.Timeout = callTimeout
	}
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &c
}

// failure drops the transport error, which holds the address. Cancel and
// deadline stay recognisable, and a timeout is also ErrOffline.
func failure(err error) error {
	switch {
	case errors.Is(err, context.Canceled):
		return fmt.Errorf("prices: request cancelled: %w", context.Canceled)
	case errors.Is(err, context.DeadlineExceeded):
		return fmt.Errorf("%w: %w", ErrOffline, context.DeadlineExceeded)
	}
	return ErrOffline
}

// list asks /api/<path> and reads the JSON list it answers into out.
func list[T any](ctx context.Context, e EODHD, key, path string, q url.Values) ([]T, error) {
	base := e.Base
	if base == "" {
		base = baseURL
	}
	q.Set("api_token", key)
	q.Set("fmt", "json")
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, base+"/api/"+path+"?"+q.Encode(), nil)
	if err != nil {
		return nil, ErrOffline
	}
	resp, err := e.client().Do(req)
	if err != nil {
		return nil, failure(err)
	}
	defer resp.Body.Close()
	switch resp.StatusCode {
	case http.StatusOK:
	case http.StatusUnauthorized:
		return nil, ErrKey
	case http.StatusForbidden: // can be about this one ETF, with a key that is good
		return nil, ErrRefused
	case http.StatusPaymentRequired, http.StatusTooManyRequests:
		return nil, ErrLimit
	case http.StatusNotFound:
		return nil, ErrNotFound
	default:
		return nil, ErrOffline
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxBody+1))
	if err != nil {
		return nil, failure(err)
	}
	var out []T
	// Unmarshal refuses trailing text; a nil list means the answer was "null".
	if len(raw) > maxBody || json.Unmarshal(raw, &out) != nil || out == nil {
		return nil, ErrOffline
	}
	return out, nil
}

// Search asks for at most 50 listings; without a limit the service gives 15.
func (e EODHD) Search(ctx context.Context, key, text string) ([]Listing, error) {
	if text == "" || text == "." || text == ".." { // would be another path
		return nil, nil
	}
	rows, err := list[struct {
		Code, Exchange, Name, Currency, ISIN, PreviousCloseDate string
		PreviousClose                                           json.RawMessage
	}](ctx, e, key, "search/"+url.PathEscape(text), url.Values{"limit": {"50"}})
	if err != nil {
		return nil, err
	}
	now := today()
	var out []Listing
	for _, r := range rows {
		l := Listing{ISIN: r.ISIN, Code: r.Code + "." + r.Exchange, Name: Clean(r.Name), Currency: r.Currency}
		if !codeShape.MatchString(l.Code) {
			continue
		}
		if pastDay(r.PreviousCloseDate, now) {
			l.Date = r.PreviousCloseDate
			l.Price, _ = price(r.PreviousClose)
		}
		out = append(out, l)
	}
	return out, nil
}

// Closes skips a day without a price or a real date, and a date that comes twice:
// the price before it then stays, which is never wrong by much.
func (e EODHD) Closes(ctx context.Context, key, code, from string) ([]wealth.Close, error) {
	if !codeShape.MatchString(code) {
		return nil, ErrNotFound
	}
	// close, not adjusted_close: that one is recalculated after a split or
	// dividend and would change the past.
	rows, err := list[struct {
		Date  string
		Close json.RawMessage
	}](ctx, e, key, "eod/"+code, url.Values{"from": {from}})
	if err != nil {
		return nil, err
	}
	now := today()
	seen := map[string]int{}
	var out []wealth.Close
	for _, r := range rows {
		if p, ok := price(r.Close); ok && pastDay(r.Date, now) {
			seen[r.Date]++
			out = append(out, wealth.Close{Date: r.Date, Price: p})
		}
	}
	out = slices.DeleteFunc(out, func(c wealth.Close) bool { return seen[c.Date] > 1 })
	slices.SortFunc(out, func(a, b wealth.Close) int { return strings.Compare(a.Date, b.Date) })
	return out, nil
}

func today() string { return time.Now().Format(time.DateOnly) }

// pastDay reports whether s is a real day that is not after today.
func pastDay(s, today string) bool {
	_, err := time.Parse(time.DateOnly, s)
	return err == nil && s <= today
}

// Clean strips control characters of a name from outside and cuts it.
func Clean(name string) string {
	r := []rune(strings.Map(func(r rune) rune {
		if unicode.Is(unicode.C, r) {
			return -1
		}
		return r
	}, name))
	return string(r[:min(len(r), maxName)])
}

// price reads a JSON number or string, as its own text: never through a float.
func price(raw json.RawMessage) (int64, bool) { return parsePrice(strings.Trim(string(raw), `"`)) }

var priceShape = regexp.MustCompile(`^([0-9]{1,8})(?:\.([0-9]+))?$`)

// parsePrice reads a price in hundredths of a cent, rounded at the fifth
// decimal. False for anything that is no price above 0, or one of 100 million
// or more: a sum of such values could run over.
func parsePrice(s string) (int64, bool) {
	m := priceShape.FindStringSubmatch(s)
	if m == nil {
		return 0, false
	}
	frac := m[2] + "00000"
	var n int64
	for _, d := range m[1] + frac[:4] {
		n = n*10 + int64(d-'0')
	}
	if frac[4] >= '5' {
		n++
	}
	return n, n > 0
}

// rank is the place of the exchange of a code in the order of §4.
func rank(code string) int {
	_, exchange, _ := strings.Cut(code, ".")
	order := []string{"AS", "XETRA", "PA", "BR", "MI"}
	if i := slices.Index(order, exchange); i >= 0 {
		return i
	}
	return len(order)
}

// Exchange is the Dutch name of the exchange of a code, or its own abbreviation.
func Exchange(code string) string {
	_, exchange, _ := strings.Cut(code, ".")
	switch exchange {
	case "AS":
		return "Euronext Amsterdam"
	case "XETRA":
		return "Xetra"
	case "PA":
		return "Euronext Parijs"
	case "BR":
		return "Euronext Brussel"
	case "MI":
		return "Borsa Italiana"
	}
	return exchange
}

// Pick chooses the listing Saldo follows for an ISIN: in euro, with a price of
// at most 10 days old, Amsterdam, Xetra, Paris, Brussels, Milan, then any other.
func Pick(list []Listing, isin, today string) (Listing, bool) {
	now, err := time.Parse(time.DateOnly, today)
	if err != nil {
		return Listing{}, false
	}
	oldest := now.AddDate(0, 0, -maxAge).Format(time.DateOnly)
	var best Listing
	found := false
	for _, l := range list {
		if l.Currency != "EUR" || l.ISIN != isin || l.Price <= 0 || l.Date < oldest || !pastDay(l.Date, today) {
			continue
		}
		if !found || rank(l.Code) < rank(best.Code) {
			best, found = l, true
		}
	}
	return best, found
}

var isinShape = regexp.MustCompile(`^[A-Z]{2}[A-Z0-9]{9}[0-9]$`)

// ValidISIN checks the shape and the check digit, so a typing error costs no call.
func ValidISIN(s string) bool {
	if !isinShape.MatchString(s) {
		return false
	}
	// Letters become two digits (A is 10), then Luhn from the right.
	var digits []int
	for _, c := range s {
		if c >= 'A' {
			n := int(c-'A') + 10
			digits = append(digits, n/10, n%10)
		} else {
			digits = append(digits, int(c-'0'))
		}
	}
	sum := 0
	for i := range digits {
		n := digits[len(digits)-1-i] * (1 + i%2)
		sum += n/10 + n%10
	}
	return sum%10 == 0
}
