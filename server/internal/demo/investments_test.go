package demo

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/bank/fake"
	"github.com/BertVanBaelen/Saldo/server/internal/clock"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/prices"
	"github.com/BertVanBaelen/Saldo/server/internal/secrets"
	"github.com/BertVanBaelen/Saldo/server/internal/wealth"
)

// demoNow is a moment on the clock of demo mode, after 04:00.
var demoNow = time.Date(2026, 11, 18, 20, 0, 0, 0, clock.Brussels)

func priceService(t *testing.T, d *sql.DB, stateDir string) (*prices.Service, *prices.Fake) {
	t.Helper()
	box, err := secrets.Load(filepath.Join(stateDir, "secret.key"))
	if err != nil {
		t.Fatal(err)
	}
	client := Prices()
	return prices.New(d, box, client, func() time.Time { return demoNow }, nil), client
}

// start seeds as demo mode does at every start.
func start(t *testing.T, d *sql.DB, stateDir string) (svc *prices.Service, client *prices.Fake, seeded bool) {
	t.Helper()
	ctx := context.Background()
	svc, client = priceService(t, d, stateDir)
	if _, err := Seed(ctx, d, fake.Provider{}, nil); err != nil {
		t.Fatal(err)
	}
	for _, seed := range []func(context.Context, *sql.DB) (bool, error){
		func(ctx context.Context, d *sql.DB) (bool, error) { return SeedReceivables(ctx, d, nil) },
		func(ctx context.Context, d *sql.DB) (bool, error) { return SeedTickets(ctx, d, nil) },
		func(ctx context.Context, d *sql.DB) (bool, error) { return SeedAI(ctx, d, nil) },
		func(ctx context.Context, d *sql.DB) (bool, error) { return SeedInvestments(ctx, d, svc, nil) },
	} {
		var err error
		if seeded, err = seed(ctx, d); err != nil {
			t.Fatal(err)
		}
	}
	return svc, client, seeded
}

// shown is all that the screens get of what a user saves and invests.
func shown(t *testing.T, d *sql.DB, viewer int64, now time.Time) string {
	t.Helper()
	ctx, store := context.Background(), ledger.New(d)
	list, err := store.Wealth(ctx, viewer, 0, now)
	if err != nil {
		t.Fatal(err)
	}
	var out []any
	for _, a := range list {
		line := []wealth.Line{a.Line}
		balances, err := store.Balances(ctx, viewer, a.Account.ID)
		if err != nil {
			t.Fatal(err)
		}
		out = append(out, a.Account, balances, a.Transfers, wealth.Chart(line, "", "2026-11-18"), wealth.Growth(line, "", "2026-11-18"))
		if a.Account.Tracking != nil && *a.Account.Tracking == "positions" {
			positions, err := store.Positions(ctx, viewer, a.Account.ID, now)
			if err != nil {
				t.Fatal(err)
			}
			out = append(out, positions)
		}
	}
	b, err := json.Marshal(out)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func TestSeedInvestments(t *testing.T) {
	ctx := context.Background()
	d, dir := openDB(t), t.TempDir()
	svc, client := priceService(t, d, dir)
	if _, err := SeedInvestments(ctx, d, svc, nil); !errors.Is(err, ErrNotDemoDatabase) || len(client.Calls()) != 0 {
		t.Fatalf("on a database without the demo story: %v, want ErrNotDemoDatabase", err)
	}
	if _, err := Seed(ctx, d, fake.Provider{}, nil); err != nil {
		t.Fatal(err)
	}
	if n := count(t, d, `SELECT COUNT(*) FROM accounts WHERE type = 'investment'`) + count(t, d, `SELECT COUNT(*) FROM balance_snapshots WHERE own_in IS NOT NULL`); n != 0 {
		t.Fatalf("Seed alone seeds %d rows: the story belongs to demo mode only", n)
	}
	svc, _, seeded := start(t, d, dir)
	if !seeded {
		t.Fatal("nothing seeded")
	}
	if k, err := svc.Key(ctx, Bert); err != nil || !k.Configured {
		t.Errorf("Bert's key: %+v, %v", k, err)
	}
	if k, err := svc.Key(ctx, Partner); err != nil || k.Configured {
		t.Errorf("Partner's key: %+v, %v", k, err)
	}
	if got := shown(t, d, Partner, demoNow); got != "null" {
		t.Errorf("Partner sees %s", got)
	}

	// A second start adds nothing and changes nothing, and another demo has the same amounts.
	before := shown(t, d, Bert, demoNow)
	if _, _, again := start(t, d, dir); again {
		t.Error("seeded twice")
	}
	if after := shown(t, d, Bert, demoNow); after != before {
		t.Errorf("a second start changes\n%s\nto\n%s", before, after)
	}
	other := openDB(t)
	start(t, other, t.TempDir())
	if got := shown(t, other, Bert, demoNow); got != before {
		t.Errorf("two demos differ\n%s\nand\n%s", before, got)
	}
}

// The amounts are worked out apart from this code: a changed one shows here first.
func TestInvestmentStory(t *testing.T) {
	ctx := context.Background()
	d := openDB(t)
	start(t, d, t.TempDir())
	store := ledger.New(d)
	list, err := store.Wealth(ctx, Bert, 0, demoNow)
	if err != nil {
		t.Fatal(err)
	}
	const today = "2026-11-18"
	var got []string
	var lines []wealth.Line
	for _, a := range list {
		line := []wealth.Line{a.Line}
		lines = append(lines, a.Line)
		value, own := wealth.At(line, today)
		if value != a.Account.Balance {
			t.Errorf("%s: worth %d, balance %d", a.Account.Name, value, a.Account.Balance)
		}
		row := fmt.Sprintf("%s %s %d = %d + %d", a.Account.Name, a.Account.Type, value, own, wealth.Growth(line, "", today))
		if a.Account.Type == "investment" {
			row += fmt.Sprintf(" (%d)", *wealth.Percent(line, today))
		}
		if wealth.Unknown(line, "") {
			row += " unknown"
		}
		got = append(got, row)

		if a.Account.Tracking == nil || *a.Account.Tracking != "positions" {
			continue
		}
		positions, err := store.Positions(ctx, Bert, a.Account.ID, demoNow)
		if err != nil {
			t.Fatal(err)
		}
		var v, o, g int64
		for _, p := range positions {
			v, o, g = v+p.Value, o+p.Own, g+p.Growth
			got = append(got, fmt.Sprintf("- %s %s %d × %d: %d = %d + %d (%d), %d trades", *p.ISIN, p.Name, p.Quantity, *p.Price, p.Value, p.Own, p.Growth, *p.PercentTenths, len(p.Trades)))
			first, last := p.Closes()
			if !prices.ValidISIN(*p.ISIN) || !strings.HasPrefix(p.Name, "Voorbeeld ") || first != "2025-11-18" || last != "2026-11-17" {
				t.Errorf("%s %s, prices from %s to %s", *p.ISIN, p.Name, first, last)
			}
			for _, tr := range p.Trades {
				if tr.Costs <= 0 {
					t.Errorf("%s: a trade without costs: %+v", p.Name, tr)
				}
			}
		}
		if v != value || o != own || g != wealth.Growth(line, "", today) {
			t.Errorf("the positions add up to %d = %d + %d", v, o, g)
		}
	}
	want := []string{
		"Spaarrekening savings 1290000 = 1273530 + 16470",
		"Reserve savings 420000 = 420000 + 0",
		"Beleggingen investment 790638 = 729731 + 60907 (83)",
		"- XS0000000108 Voorbeeld Wereld ETF 57500000 × 1042500: 599438 = 535029 + 64409 (120), 4 trades",
		"- XS0000000207 Voorbeeld Obligaties ETF 40000000 × 478000: 191200 = 202262 + -11062 (-55), 1 trades",
		"- XS0000000306 Voorbeeld Europa ETF 0 × 371000: 0 = -7560 + 7560 (79), 2 trades",
		"Pensioenspaarfonds investment 461235 = 400000 + 61235 (153)",
	}
	if !slices.Equal(got, want) {
		t.Errorf("got\n%s\nwant\n%s", strings.Join(got, "\n"), strings.Join(want, "\n"))
	}
	if value, own := wealth.At(lines, today); value != 2961873 || own != 2823261 {
		t.Errorf("together %d, own %d", value, own)
	}

	// On the savings account every amount but the first is its transfers and interest.
	savings := list[0]
	if e := savings.Account.Estimate; e == nil || e.Since != "2026-10-02" || e.Transfers != 2 {
		t.Errorf("estimate: %+v", e)
	}
	points, err := store.Balances(ctx, Bert, savings.Account.ID)
	if err != nil {
		t.Fatal(err)
	}
	for i, p := range points[1:] {
		var in int64
		for _, tr := range savings.Transfers {
			if tr.Date > points[i].Date && tr.Date <= p.Date {
				in += tr.Amount
			}
		}
		if p.OwnIn == nil || *p.OwnIn != in || p.Balance-points[i].Balance <= in {
			t.Errorf("%s: %+v, transfers %d", p.Date, p, in)
		}
	}
	if len(points) < 3 {
		t.Errorf("%d amounts", len(points))
	}
}

// What Bert typed on the savings account of an older demo stays as it is.
func TestSeedInvestmentsKeepsATypedHistory(t *testing.T) {
	ctx := context.Background()
	d := openDB(t)
	if _, err := Seed(ctx, d, fake.Provider{}, nil); err != nil {
		t.Fatal(err)
	}
	store, own := ledger.New(d), int64(40000)
	if _, err := store.SetBalance(ctx, Bert, 2, 1293600, &own, "2026-11-18", demoNow); err != nil {
		t.Fatal(err)
	}
	before, _ := store.Balances(ctx, Bert, 2)
	if _, _, seeded := start(t, d, t.TempDir()); !seeded {
		t.Fatal("nothing seeded")
	}
	after, err := store.Balances(ctx, Bert, 2)
	if err != nil || len(before) != 2 || !reflect.DeepEqual(after, before) {
		t.Errorf("%+v became %+v, %v", before, after, err)
	}
}

// The round of the night asks the invented service and brings the prices that are there.
func TestDemoNightlyRound(t *testing.T) {
	ctx := context.Background()
	d := openDB(t)
	svc, client, _ := start(t, d, t.TempDir())
	calls := len(client.Calls())
	for i, want := range []string{"2026-11-18 ok closes VOORBEELD-OBLIGATIES.BR 2026-11-11, closes VOORBEELD-WERELD.AS 2026-11-11",
		"2026-11-19 ok closes VOORBEELD-OBLIGATIES.BR 2026-11-12, closes VOORBEELD-WERELD.AS 2026-11-12"} {
		now := demoNow.AddDate(0, 0, i)
		before := shown(t, d, Bert, now)
		if err := svc.Nightly(ctx, now); err != nil {
			t.Fatal(err)
		}
		k, err := svc.Key(ctx, Bert)
		if err != nil || k.Outcome == nil || k.Day == nil {
			t.Fatalf("after the round: %+v, %v", k, err)
		}
		if got := *k.Day + " " + *k.Outcome + " " + strings.Join(client.Calls()[calls:], ", "); got != want {
			t.Errorf("got  %s\nwant %s", got, want)
		}
		calls = len(client.Calls())
		if after := shown(t, d, Bert, now); after != before {
			t.Errorf("the round changes\n%s\nto\n%s", before, after)
		}
	}
}

// An ISIN Bert has, and one Bert does not have yet, is found and can be bought.
func TestDemoPurchase(t *testing.T) {
	ctx := context.Background()
	d := openDB(t)
	svc, _, _ := start(t, d, t.TempDir())
	store := ledger.New(d)
	account := int64(count(t, d, `SELECT id FROM accounts WHERE name = 'Beleggingen'`))
	for isin, held := range map[string]int64{"XS0000000108": 57500000, "XS0000000405": 0} {
		l, err := svc.Lookup(ctx, Bert, isin)
		if err != nil || !strings.HasPrefix(l.Name, "Voorbeeld ") {
			t.Fatalf("%s: %+v, %v", isin, l, err)
		}
		closes, err := svc.Year(ctx, Bert, l.Code)
		if err != nil || len(closes) != 261 {
			t.Fatalf("%s: %d prices, %v", isin, len(closes), err)
		}
		p, err := store.AddTrade(ctx, Bert, account, ledger.TradeInput{Date: "2026-11-17", Quantity: 1000000, Price: l.Price, Listing: &l, Closes: closes}, demoNow)
		if err != nil || p.Quantity != held+1000000 || *p.Price != l.Price {
			t.Errorf("%s: %+v, %v", isin, p, err)
		}
	}
	// What a key is checked with is no invented ETF, so there is no price for it.
	if _, err := svc.Lookup(ctx, Bert, "IE00B4L5Y983"); !errors.Is(err, prices.ErrNotFound) {
		t.Errorf("the ETF a key is checked with: %v", err)
	}
}
