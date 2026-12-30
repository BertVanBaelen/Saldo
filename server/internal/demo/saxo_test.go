package demo

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"net/url"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/prices"
	"github.com/BertVanBaelen/Saldo/server/internal/saxo"
	"github.com/BertVanBaelen/Saldo/server/internal/secrets"
)

func broker(t *testing.T, d *sql.DB, stateDir string) *saxo.Service {
	t.Helper()
	box, err := secrets.Load(filepath.Join(stateDir, "secret.key"))
	if err != nil {
		t.Fatal(err)
	}
	now := func() time.Time { return demoNow }
	s := saxo.New(d, box, Saxo(now), now, nil)
	t.Cleanup(s.Wait)
	return s
}

// Signing in is one tap and comes straight back. The amounts are worked out apart from this code.
func TestDemoSaxo(t *testing.T) {
	ctx := context.Background()
	d, dir := openDB(t), t.TempDir()
	priced, _, _ := start(t, d, dir)
	svc, store := broker(t, d, dir), ledger.New(d)
	before := shown(t, d, Bert, demoNow)
	for range 2 { // every start
		if err := SeedSaxo(ctx, svc); err != nil {
			t.Fatal(err)
		}
	}
	st, err := svc.State(ctx, Bert)
	if err != nil || st.State == nil || *st.State != "new" || shown(t, d, Bert, demoNow) != before {
		t.Fatalf("before signing in: %+v, %v", st, err)
	}
	if st, err := svc.State(ctx, Partner); err != nil || st.State != nil {
		t.Errorf("Partner: %+v, %v", st, err)
	}

	const back = "http://localhost:5180/instellingen/saxo/terug"
	page, err := svc.Login(ctx, Bert, back, false)
	if err != nil || !strings.HasPrefix(page, back+"?") {
		t.Fatalf("the sign-in page is %q, %v: the demo stays on its own address", page, err)
	}
	u, err := url.Parse(page)
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.Complete(ctx, Bert, u.Query().Get("code"), u.Query().Get("state"), back); err != nil {
		t.Fatal(err)
	}
	if err := svc.Fetch(ctx, Bert, demoNow); err != nil { // after the one of the sign-in, and changes nothing
		t.Fatal(err)
	}
	st, err = svc.State(ctx, Bert)
	if err != nil || *st.State != "on" || st.AccountID == nil || !slices.Equal(st.Skipped, []string{"Voorbeeld Gezondheid ETF (TransferIn)"}) {
		t.Fatalf("signed in: %+v, %v", st, err)
	}
	is := func(when string, want ...string) []ledger.Position {
		t.Helper()
		list, err := store.Positions(ctx, Bert, *st.AccountID, demoNow)
		if err != nil {
			t.Fatal(err)
		}
		var got []string
		for _, p := range list {
			row := fmt.Sprintf("%s %d of %d: %d = %d + %d", p.Name, p.Quantity, *p.BrokerQuantity, p.Value, p.Own, p.Growth)
			for _, tr := range p.Trades {
				row += fmt.Sprintf(", %s %s %d", tr.Origin, tr.Date, tr.Amount)
			}
			got = append(got, row)
		}
		if !slices.Equal(got, want) {
			t.Errorf("%s: got\n%s\nwant\n%s", when, strings.Join(got, "\n"), strings.Join(want, "\n"))
		}
		return list
	}
	list := is("fetched",
		"Voorbeeld Gezondheid ETF 10000000 of 25000000: 34681 = 34681 + 0, saxo 2026-04-15 34681",
		"Voorbeeld Technologie ETF 35000000 of 35000000: 166068 = 166068 + 0, saxo 2026-02-04 89146, saxo 2026-07-08 76922",
		"Voorbeeld Dividend ETF 65000000 of 65000000: 189636 = 189636 + 0, opening 2026-02-04 116699, saxo 2026-03-11 72937")

	// Two prices are proposed by the ticker; the third is found by its ISIN only.
	for _, p := range list {
		e := saxoETFs[slices.IndexFunc(saxoETFs, func(e saxoETF) bool { return e.name == p.Name })]
		l, err := priced.Proposal(ctx, Bert, e.symbol)
		if e.moved.pieces > 0 {
			if !errors.Is(err, prices.ErrNotFound) {
				t.Errorf("a proposal for %s: %+v, %v", e.symbol, l, err)
			}
			l, err = priced.Lookup(ctx, Bert, e.isin)
		}
		if err != nil || l.Name != p.Name || !prices.ValidISIN(l.ISIN) {
			t.Fatalf("%s: %+v, %v", p.Name, l, err)
		}
		closes, err := priced.Year(ctx, Bert, l.Code)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := store.LinkPrice(ctx, Bert, p.ID, l, closes, demoNow); err != nil {
			t.Fatal(err)
		}
	}
	is("priced",
		"Voorbeeld Gezondheid ETF 10000000 of 25000000: 35400 = 34681 + 719, saxo 2026-04-15 34681",
		"Voorbeeld Technologie ETF 35000000 of 35000000: 183050 = 166068 + 16982, saxo 2026-02-04 89146, saxo 2026-07-08 76922",
		"Voorbeeld Dividend ETF 65000000 of 65000000: 202800 = 190977 + 11823, opening 2026-02-04 118040, saxo 2026-03-11 72937")

	// The next start leaves the link alone, and gives the key again once the account is deleted.
	if err := SeedSaxo(ctx, svc); err != nil {
		t.Fatal(err)
	}
	if st, err := svc.State(ctx, Bert); err != nil || *st.State != "on" {
		t.Errorf("after another start: %+v, %v", st, err)
	}
	if err := store.DeleteAccount(ctx, Bert, *st.AccountID, "", demoNow); err != nil {
		t.Fatal(err)
	}
	if err := SeedSaxo(ctx, svc); err != nil {
		t.Fatal(err)
	}
	if st, err := svc.State(ctx, Bert); err != nil || st.State == nil || *st.State != "new" || st.AccountID != nil {
		t.Errorf("after deleting the account: %+v, %v", st, err)
	}
}
