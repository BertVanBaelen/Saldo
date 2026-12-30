package saxo

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"math/big"
	"net/http"
	"net/url"
	"regexp"
	"slices"
	"strings"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// What a fetch reads at Saxo. A list that cannot be read to its end is no list; a row
// that cannot be read is one Saldo cannot use, which is for the ledger to name.

const (
	pageSize = 100 // rows, of some 1500 bytes
	maxPages = 100 // of one list; a host that ignores $skip gives the same page for ever
)

// clientShape is what goes into an address as the user's number at Saxo.
var clientShape = regexp.MustCompile(`^[A-Za-z0-9|_+/=-]{1,100}$`)

// inPieces are the kinds of instruments that are held in pieces.
var inPieces = []text{"Stock", "Etf", "Etc", "Etn", "Fund", "MutualFund"}

// text is a field in its own words: a string, or a number that never becomes a float.
// Anything else is empty.
type text string

func (t *text) UnmarshalJSON(raw []byte) error {
	var s string
	if json.Unmarshal(raw, &s) != nil && numberShape.Match(raw) {
		s = string(raw)
	}
	*t = text(s)
	return nil
}

func (o OpenAPI) ClientKey(ctx context.Context, session Sessions) (string, error) {
	var a struct{ ClientKey string }
	if err := o.get(ctx, session, "port/v1/clients/me", &a); err != nil {
		return "", err
	}
	if !clientShape.MatchString(a.ClientKey) {
		return "", offline(http.StatusOK)
	}
	return a.ClientKey, nil
}

// get reads one answer. Its errors hold no address, which can name the user.
func (o OpenAPI) get(ctx context.Context, session Sessions, path string, into any) error {
	s, err := session(ctx)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, cmp.Or(o.API, apiURL)+"/"+path, nil)
	if err != nil {
		return ErrOffline
	}
	req.Header.Set("Authorization", "Bearer "+s.Access)
	status, raw, err := send(req)
	if err != nil {
		return err
	}
	if status != http.StatusOK || json.Unmarshal(raw, into) != nil {
		return offline(status)
	}
	return nil
}

// page is a part of a list.
type page struct {
	Data []json.RawMessage
	Next string `json:"__next"`
}

// UnmarshalJSON takes an answer without Data as an empty list, but only when nothing in
// it says that it is something else, or that there are rows: whether Saxo leaves Data
// out of a year without trades is not known.
func (p *page) UnmarshalJSON(raw []byte) error {
	type plain page
	if err := json.Unmarshal(raw, (*plain)(p)); err != nil || p.Data != nil {
		return err
	}
	var rest map[string]json.RawMessage
	err := json.Unmarshal(raw, &rest)
	count := string(rest["__count"])
	for _, name := range []string{"Data", "__next", "__count", "MaxRows"} {
		delete(rest, name)
	}
	if err != nil || rest == nil || len(rest) > 0 { // nil is null
		return errors.New("no list")
	}
	if p.Next != "" || count != "" && count != "null" && count != "0" {
		return errors.New("rows, and no list")
	}
	return nil
}

// rows reads a list to its end. The address of a page is made here: what __next
// holds only says that there is one.
func (o OpenAPI) rows(ctx context.Context, session Sessions, path string) ([]json.RawMessage, error) {
	var all []json.RawMessage
	for range maxPages {
		var p page
		if err := o.get(ctx, session, fmt.Sprintf("%s&$top=%d&$skip=%d", path, pageSize, len(all)), &p); err != nil {
			return nil, err
		}
		all = append(all, p.Data...)
		if len(p.Data) == 0 || len(p.Data) < pageSize && p.Next == "" {
			return all, nil
		}
	}
	return nil, ErrOffline
}

func (o OpenAPI) Positions(ctx context.Context, session Sessions) ([]ledger.BrokerPosition, error) {
	rows, err := o.rows(ctx, session, "port/v1/positions/me?FieldGroups=PositionBase,DisplayAndFormat,ExchangeInfo")
	if err != nil {
		return nil, err
	}
	var out []ledger.BrokerPosition
	for _, raw := range rows {
		var r struct {
			PositionBase     struct{ Uic, AssetType, Amount, ExecutionTimeOpen text }
			DisplayAndFormat struct{ Symbol, Description text }
		}
		_ = json.Unmarshal(raw, &r) // what is no object leaves its fields empty
		b, d := r.PositionBase, r.DisplayAndFormat
		p := ledger.BrokerPosition{Ref: ref(b.Uic, b.AssetType), Name: string(d.Description), Symbol: string(d.Symbol), Opened: day(b.ExecutionTimeOpen)}
		var ok bool
		p.Quantity, ok = number(b.Amount, 6) // below 0 for pieces that were sold and not settled yet
		p.Unusable = !ok || p.Ref == "" || p.Opened == ""
		out = append(out, p)
	}
	return out, nil
}

func (o OpenAPI) Trades(ctx context.Context, session Sessions, clientKey, from, to string) ([]ledger.BrokerTrade, error) {
	// QueryEscape, for PathEscape leaves the = of a key as it is
	rows, err := o.rows(ctx, session, "cs/v1/reports/trades/"+url.QueryEscape(clientKey)+"?FromDate="+from+"&ToDate="+to)
	if err != nil {
		return nil, err
	}
	var out []ledger.BrokerTrade
	for _, raw := range rows {
		var r struct {
			TradeID, Uic, AssetType, TradeEventType, TradeDate, Amount text
			AccountCurrency, BookedAmountAccountCurrency               text
			ClientCurrency, BookedAmountClientCurrency                 text
			InstrumentSymbol, InstrumentDescription                    text
		}
		_ = json.Unmarshal(raw, &r)
		t := ledger.BrokerTrade{Ref: ref(r.Uic, r.AssetType), Name: string(r.InstrumentDescription), Symbol: string(r.InstrumentSymbol),
			Kind: string(r.TradeEventType), Date: day(r.TradeDate)}
		if shape.MatchString(string(r.TradeID)) {
			t.ID = string(r.TradeID)
		}
		var known, booked bool
		t.Quantity, known = number(r.Amount, 6)
		switch text("EUR") { // what was booked, in whichever of the two is in euro
		case r.AccountCurrency:
			t.Amount, booked = number(r.BookedAmountAccountCurrency, 2)
		case r.ClientCurrency:
			t.Amount, booked = number(r.BookedAmountClientCurrency, 2)
		}
		t.Quantity, t.Amount = abs(t.Quantity), abs(t.Amount) // the kind says which way it went
		switch t.Kind {
		case "Bought":
			t.Kind = "buy"
		case "Sold":
			t.Kind = "sell"
		default:
			t.Unusable = true
		}
		t.Unusable = t.Unusable || !known || !booked || t.ID == "" || t.Ref == "" || t.Date == ""
		out = append(out, t)
	}
	return out, nil
}

func abs(n int64) int64 { return max(n, -n) }

// ref is Saxo's number of an instrument with its kind, "" for one that is not held in
// pieces: the number is only unique together with the kind.
func ref(uic, kind text) string {
	if !uicShape.MatchString(string(uic)) || !slices.Contains(inPieces, kind) {
		return ""
	}
	return string(uic + "/" + kind)
}

var uicShape = regexp.MustCompile(`^[0-9]{1,18}$`)

// day is the date of a moment, "" when there is none. Saxo's empty one is in the year 1.
func day(s text) string {
	d, _, _ := strings.Cut(string(s), "T")
	if _, err := time.Parse(time.DateOnly, d); err != nil || d < "1970-01-01" {
		return ""
	}
	return d
}

// numberShape bounds what number works out exactly. Saxo writes 1E-05 and 239.49000000000001.
var numberShape = regexp.MustCompile(`^-?[0-9]{1,20}(\.[0-9]{1,30})?([eE][+-]?[0-9]{1,2})?$`)

// number reads a number as so many decimals of a whole one, half away from 0. False
// when it is none, or too large.
func number(s text, decimals int) (int64, bool) {
	if !numberShape.MatchString(string(s)) { // first: working out 1e999999999 takes for ever
		return 0, false
	}
	r, _ := new(big.Rat).SetString(string(s))
	r.Mul(r, big.NewRat(int64(math.Pow10(decimals)), 1))
	r.Add(r, big.NewRat(int64(r.Sign()), 2))
	n := new(big.Int).Quo(r.Num(), r.Denom()) // towards 0
	if !n.IsInt64() {
		return 0, false
	}
	return n.Int64(), true
}
