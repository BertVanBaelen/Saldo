package server

import (
	"archive/zip"
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"io"
	"maps"
	"net/http"
	"reflect"
	"slices"
	"strings"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/auth"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// The export of the viewer's own data (1.0-1, docs/api.md "Export"). Every part is read through the store method
// behind its list endpoint, so scoping, masking and shapes are theirs and nothing is scoped or masked again here.

// exportParts are the values of ?parts, in output order.
var exportParts = []string{"accounts", "transactions", "categories", "rules", "recurring", "planned", "budgets", "receivables"}

// exportTimeout lets a long export finish writing; the server's WriteTimeout is 60 s.
const exportTimeout = 5 * time.Minute

// exportBalance is one point of a manual account's saldo history, with its account.
type exportBalance struct {
	AccountID int64 `json:"accountId"`
	ledger.Balance
}

// exportPosition is one ETF or share, with its account. Its trades are rows of their own.
type exportPosition struct {
	AccountID int64 `json:"accountId"`
	ledger.Position
	Trades []ledger.Trade `json:"trades,omitempty"` // never set: hides that of Position
}

// exportTrade is one purchase or sale, with its account and the ETF or share it is of.
type exportTrade struct {
	AccountID  int64  `json:"accountId"`
	PositionID int64  `json:"positionId"`
	Name       string `json:"name"`
	ledger.Trade
}

// getExport answers ?format=csv|json&parts=...: a zip of ';'-delimited CSV files or one JSON object.
// shortcut: the rows are held in memory (tens of MB for tens of thousands of transactions), stream them if a household outgrows that.
func (s *Server) getExport(w http.ResponseWriter, r *http.Request) {
	q, ctx, viewer, now := r.URL.Query(), r.Context(), viewerOf(r), s.now()
	format := q.Get("format")
	if format != "csv" && format != "json" {
		writeError(w, http.StatusBadRequest, "invalid", "Kies het formaat: csv of json.")
		return
	}
	asked := exportParts
	if q.Has("parts") {
		asked = strings.Split(q.Get("parts"), ",")
	}
	if slices.ContainsFunc(asked, func(p string) bool { return !slices.Contains(exportParts, p) }) {
		writeError(w, http.StatusBadRequest, "invalid", "Kies onderdelen uit: "+strings.Join(exportParts, ", ")+".")
		return
	}
	chosen := slices.DeleteFunc(slices.Clone(exportParts), func(p string) bool { return !slices.Contains(asked, p) })
	_ = http.NewResponseController(w).SetWriteDeadline(time.Now().Add(exportTimeout))

	out := map[string]any{} // the rows by the name of their array or file
	for _, p := range chosen {
		var err error
		switch p {
		case "accounts":
			var accounts []ledger.Account
			if accounts, err = s.store.Accounts(ctx, viewer, now); err == nil {
				out[p] = accounts
				out["balances"], err = s.exportBalances(ctx, viewer, accounts)
			}
			if err == nil {
				out["positions"], out["trades"], err = s.exportPositions(ctx, viewer, accounts, now)
			}
		case "transactions":
			out[p], err = s.exportTransactions(ctx, viewer)
		case "categories":
			out[p], err = s.store.Categories(ctx, viewer)
		case "rules":
			out[p], err = s.store.Rules(ctx, viewer)
		case "recurring":
			out[p], err = s.store.PlanningItems(ctx, viewer, "alles")
		case "planned":
			out[p], err = s.store.PlannedItems(ctx, viewer, "alles", now)
		case "budgets":
			if out[p], err = s.store.Budgets(ctx, viewer, "alles"); err == nil {
				out["budgetExtras"], err = s.store.BudgetExtras(ctx, viewer, "alles")
			}
		case "receivables":
			err = s.exportReceivables(ctx, viewer, now, out)
		}
		if err != nil {
			s.fail(w, r, err, msgNotFound)
			return
		}
	}
	s.audit(r, auth.EventDataExported, viewer, "format="+format+" parts="+strings.Join(chosen, ","))

	name := "saldo-export-" + s.opts.Clock.Today()
	if format == "json" {
		out["exportedAt"] = now.UTC().Format(time.RFC3339)
		w.Header().Set("Content-Disposition", `attachment; filename="`+name+`.json"`)
		writeJSON(w, http.StatusOK, out)
		return
	}
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for _, file := range slices.Sorted(maps.Keys(out)) {
		f, err := zw.Create(file + ".csv")
		if err == nil {
			err = writeCSV(f, out[file])
		}
		if err != nil {
			s.fail(w, r, err, msgNotFound)
			return
		}
	}
	if err := zw.Close(); err != nil {
		s.fail(w, r, err, msgNotFound)
		return
	}
	w.Header().Set("Content-Type", "application/zip")
	w.Header().Set("Content-Disposition", `attachment; filename="`+name+`.zip"`)
	_, _ = w.Write(buf.Bytes())
}

// exportBalances is the saldo history of the manual accounts (a bank account's balance comes from its bank).
func (s *Server) exportBalances(ctx context.Context, viewer int64, accounts []ledger.Account) ([]exportBalance, error) {
	out := []exportBalance{}
	for _, a := range accounts {
		if a.Source != "manual" {
			continue
		}
		list, err := s.store.Balances(ctx, viewer, a.ID)
		if err != nil {
			return nil, err
		}
		for _, b := range list {
			out = append(out, exportBalance{a.ID, b})
		}
	}
	return out, nil
}

// exportPositions is what was bought and sold on the investments kept per ETF or share, those sold completely included.
func (s *Server) exportPositions(ctx context.Context, viewer int64, accounts []ledger.Account, now time.Time) ([]exportPosition, []exportTrade, error) {
	positions, trades := []exportPosition{}, []exportTrade{}
	for _, a := range accounts {
		if a.Tracking == nil || *a.Tracking != "positions" {
			continue
		}
		list, err := s.store.Positions(ctx, viewer, a.ID, now)
		if err != nil {
			return nil, nil, err
		}
		for _, p := range list {
			positions = append(positions, exportPosition{AccountID: a.ID, Position: p})
			for _, t := range p.Trades {
				trades = append(trades, exportTrade{a.ID, p.ID, p.Name, t})
			}
		}
	}
	return positions, trades, nil
}

// exportReceivableLink is one repayment link of the receivableLinks array, flat: the share and its person, the anchor
// row it belongs to and the incoming row that repays it (its booking date and counterparty).
type exportReceivableLink struct {
	ID                  int64  `json:"id"`
	ReceivableID        int64  `json:"receivableId"`
	AnchorTransactionID int64  `json:"anchorTransactionId"`
	AccountID           int64  `json:"accountId"`
	ShareID             int64  `json:"shareId"`
	PersonID            int64  `json:"personId"`
	Person              string `json:"person"`
	TransactionID       int64  `json:"transactionId"`
	BookingDate         string `json:"bookingDate"`
	Counterparty        string `json:"counterparty"`
	Amount              int64  `json:"amount"`
	Source              string `json:"source"`
}

// exportReceivables fills receivablePeople (the people of every account the viewer holds, sender IBANs masked),
// receivables (with their nested shares, as GET /api/receivables with state=all) and receivableLinks (flat).
func (s *Server) exportReceivables(ctx context.Context, viewer int64, now time.Time, out map[string]any) error {
	accounts, err := s.store.Accounts(ctx, viewer, now)
	if err != nil {
		return err
	}
	people := []ledger.Person{}
	for _, a := range accounts {
		list, err := s.store.People(ctx, viewer, a.ID)
		if err != nil {
			return err
		}
		people = append(people, list...)
	}
	receivables, err := s.store.Receivables(ctx, viewer, ledger.ReceivableQuery{Scope: "alles"})
	if err != nil {
		return err
	}
	links := []exportReceivableLink{}
	for _, r := range receivables {
		for _, sh := range r.Shares {
			for _, l := range sh.Links {
				links = append(links, exportReceivableLink{l.ID, r.ID, r.TransactionID, r.AccountID, sh.ID, sh.Person.ID, sh.Person.Name,
					l.TransactionID, l.BookingDate, l.Counterparty, l.Amount, l.Source})
			}
		}
	}
	out["receivablePeople"], out["receivables"], out["receivableLinks"] = people, receivables, links
	return nil
}

// exportTransactions reads every page of the viewer's transactions, as the list endpoint serves them.
func (s *Server) exportTransactions(ctx context.Context, viewer int64) ([]ledger.Transaction, error) {
	out := []ledger.Transaction{}
	q := ledger.TxQuery{Limit: ledger.MaxLimit}
	for {
		page, err := s.store.Transactions(ctx, viewer, q)
		if err != nil {
			return nil, err
		}
		out = append(out, page.Items...)
		if page.Next == nil {
			return out, nil
		}
		q.Before = *page.Next
	}
}

// writeCSV writes rows, a slice of API structs, as one file for a Belgian Excel: BOM, ';' and CRLF. The columns are the
// JSON keys in first-seen order, those of the zero value first so that an empty part still has its header.
func writeCSV(w io.Writer, rows any) error {
	zero, err := exportJSON(reflect.Zero(reflect.TypeOf(rows).Elem()).Interface())
	if err != nil {
		return err
	}
	list, err := exportJSON(rows)
	if err != nil {
		return err
	}
	var objects []json.RawMessage
	if err := json.Unmarshal(list, &objects); err != nil {
		return err
	}
	cols, _ := objectFields(zero, nil)
	table := make([]map[string]json.RawMessage, len(objects))
	for i, o := range objects {
		cols, table[i] = objectFields(o, cols)
	}
	if _, err := w.Write([]byte{0xEF, 0xBB, 0xBF}); err != nil { // the UTF-8 byte order mark
		return err
	}
	cw := csv.NewWriter(w)
	cw.Comma, cw.UseCRLF = ';', true
	_ = cw.Write(cols) // a failed write is kept by the writer and returned by Error below
	for _, vals := range table {
		rec := make([]string, len(cols))
		for i, c := range cols {
			rec[i] = csvCell(vals[c])
		}
		_ = cw.Write(rec)
	}
	cw.Flush()
	return cw.Error()
}

// exportJSON marshals as writeJSON does, without HTML escaping, so that a nested cell reads "Eten & drinken".
func exportJSON(v any) ([]byte, error) {
	var b bytes.Buffer
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	err := enc.Encode(v)
	return b.Bytes(), err
}

// objectFields reads one JSON object into its values and appends the keys that cols lacks, in document order.
// raw comes from exportJSON, so it is well formed and the decoder's errors cannot happen.
func objectFields(raw []byte, cols []string) ([]string, map[string]json.RawMessage) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	vals := map[string]json.RawMessage{}
	_, _ = dec.Token() // {
	for dec.More() {
		k, _ := dec.Token()
		var v json.RawMessage
		_ = dec.Decode(&v)
		key := k.(string)
		vals[key] = v
		if !slices.Contains(cols, key) {
			cols = append(cols, key)
		}
	}
	return cols, vals
}

// csvCell is one value as text: null as nothing, a number or a nested value as its JSON, a string as itself. A string
// Excel could run as a formula gets a leading ' (a number never does: an amount in cents can be negative).
func csvCell(v json.RawMessage) string {
	if len(v) == 0 || string(v) == "null" {
		return ""
	}
	if v[0] != '"' {
		return string(v)
	}
	var s string
	_ = json.Unmarshal(v, &s) // a string literal from exportJSON
	if s != "" && strings.ContainsRune("=+-@\t\r", rune(s[0])) {
		return "'" + s
	}
	return s
}
