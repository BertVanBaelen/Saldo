package demo

import (
	"context"
	"fmt"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/saxo"
)

// What Bert has at the invented Saxo, one ETF for each thing the screens can show. Like
// those of investments.go they are made up, prices included.

// saxoETF is an ETF with what Saxo calls it. trades are in Saxo's report. The pieces of
// before and moved are not: bought before the report begins, and brought over from another
// broker, which is no purchase.
type saxoETF struct {
	etf
	symbol        string
	before, moved etfTrade
}

var saxoETFs = []saxoETF{
	{etf: etf{"XS0000000504", "VBTEC.AS", "Voorbeeld Technologie ETF", 4150, 5230, 310,
		[]etfTrade{{"2026-02-04", 20_000_000}, {"2026-07-08", 15_000_000}}}, symbol: "VBTEC:xams"},
	{etf: etf{"XS0000000603", "VBDIV.BR", "Voorbeeld Dividend ETF", 2875, 3120, 140,
		[]etfTrade{{"2026-03-11", 25_000_000}}}, symbol: "VBDIV:xbru", before: etfTrade{"2024-05-14", 40_000_000}},
	// An exchange Saldo proposes nothing for, so its ISIN has to be typed.
	{etf: etf{"XS0000000702", "VBGEZ.XETRA", "Voorbeeld Gezondheid ETF", 3260, 3540, -170,
		[]etfTrade{{"2026-04-15", 10_000_000}}}, symbol: "VBGEZ:xswx", moved: etfTrade{"2026-09-16", 15_000_000}},
}

// Saxo is demo mode's broker: it asks nobody, and signing in comes straight back.
func Saxo(now func() time.Time) *saxo.Fake {
	f := &saxo.Fake{Now: now}
	for i, e := range saxoETFs {
		ref, closes := fmt.Sprintf("%d:Etf", i+1), e.closes()
		held := func(t etfTrade) {
			f.Held = append(f.Held, ledger.BrokerPosition{Ref: ref, Name: e.name, Symbol: e.symbol, Opened: t.date, Quantity: t.pieces})
		}
		report := func(kind string, t etfTrade, amount int64) {
			f.Report = append(f.Report, ledger.BrokerTrade{ID: fmt.Sprintf("demo-%d", len(f.Report)+1), Ref: ref, Name: e.name, Symbol: e.symbol,
				Kind: kind, Date: t.date, Quantity: t.pieces, Amount: amount})
		}
		if e.before.pieces > 0 {
			held(e.before)
		}
		for _, t := range e.trades {
			_, amount, costs, err := t.booked(closes)
			if err != nil {
				panic(err) // a mistake in the table above
			}
			held(t)
			report("buy", t, amount+costs)
		}
		if e.moved.pieces > 0 {
			held(e.moved)
			report("TransferIn", e.moved, 0)
		}
	}
	return f
}

// SeedSaxo gives Bert the key of an app at that Saxo, so that signing in is all that is
// left to do. It is for every start: deleting the account takes the key along.
func SeedSaxo(ctx context.Context, s *saxo.Service) error {
	st, err := s.State(ctx, Bert)
	if err != nil || st.State != nil {
		return err
	}
	return s.SaveApp(ctx, Bert, saxo.App{Key: "demo", Secret: "demo"}, "demo")
}
