package server

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// aiRow stores an invented open row with the given booking date, communication and counterparty IBAN.
func (p *pair) aiRow(account int64, name string, amount int64, date, communication, iban string) int64 {
	p.t.Helper()
	id := p.addRow(account, name, amount, "booked", nil, nil)
	p.exec(`UPDATE transactions SET booking_date = ?, communication = ?, counterparty_iban = NULLIF(?, '') WHERE id = ?`, date, communication, iban, id)
	return id
}

// proefUnits are the units of the rows this test added (every invented name holds "proef").
func proefUnits(t *testing.T, s *ledger.Store, now time.Time, model string) []ledger.AIUnit {
	t.Helper()
	all, err := s.AIUnits(context.Background(), now, model, 10000)
	if err != nil {
		t.Fatal(err)
	}
	var out []ledger.AIUnit
	for _, u := range all {
		if u.Key == "" {
			t.Errorf("a unit without counterparty: %+v", u)
		}
		if strings.Contains(u.Key+" "+u.Communication, "proef") {
			out = append(out, u)
		}
	}
	return out
}

func TestAIUnits(t *testing.T) {
	p := newPair(t)
	s := ledger.New(p.db)
	now := demoClock.Now() // 2026-11-18
	day := func(back int) string { return now.AddDate(0, 0, -back).Format("2006-01-02") }
	ago := func(back int) string { return now.AddDate(0, 0, -back).UTC().Format("2006-01-02T15:04:05Z") }

	// Asked: one unit per (key, direction), the newest row's spelling and communication.
	p.aiRow(1, "Winkel Alfa Proef", -1200, day(8), "oude aankoop", "")
	p.aiRow(4, "WINKEL ALFA PROEF", -800, day(3), "nieuwe aankoop", "")
	p.aiRow(1, "Winkel Alfa Proef", 500, day(6), "terugbetaling", "") // a refund: its own unit
	p.aiRow(2, "Garage Beta Proef", -9000, day(1), "onderhoud", "")
	p.aiRow(1, "Grens Proef", -100, day(90), "", "")
	// Asked again: an old "no answer", an answer of another model, an old answer to an archived or wrong-type category.
	p.aiRow(1, "Lang Geleden Proef", -100, day(20), "", "")
	p.aiRow(1, "Ander Model Proef", -100, day(20), "", "")
	p.aiRow(1, "Gearchiveerd Proef", -100, day(20), "", "")
	p.aiRow(1, "Verkeerd Type Proef", -100, day(20), "", "")
	p.exec(`INSERT INTO categories (id, name, type, archived_at) VALUES (9001, 'Weg Proef', 'expense', '2026-10-01T00:00:00Z')`)
	p.exec(`INSERT INTO ai_suggestions (counterparty_key, direction, category_id, model, created_at) VALUES
		('lang geleden proef', 'out', NULL, 'fake/a', ?), ('ander model proef', 'out', 16, 'fake/b', ?),
		('gearchiveerd proef', 'out', 9001, 'fake/a', ?), ('verkeerd type proef', 'out', 7, 'fake/a', ?)`, ago(31), ago(2), ago(31), ago(31))

	// Skipped.
	p.aiRow(1, "Te Oud Proef", -100, day(91), "", "")
	p.aiRow(1, "", -100, day(2), "", "")
	p.aiRow(1, "", -100, day(2), "mededeling proef", "") // no counterparty, no unit
	p.aiRow(1, "  ", -100, day(2), "mededeling proef", "")
	var ownIBAN string
	if err := p.db.QueryRow(`SELECT iban FROM accounts WHERE id = 2`).Scan(&ownIBAN); err != nil || ownIBAN == "" {
		t.Fatalf("account 2 IBAN %q: %v", ownIBAN, err)
	}
	p.aiRow(1, "Eigen Rekening Proef", -5000, day(2), "", " "+strings.ToLower(ownIBAN)+" ")
	cat := p.aiRow(1, "Gecategoriseerd Proef", -100, day(2), "", "")
	p.exec(`UPDATE transactions SET category_id = 16, category_origin = 'manual' WHERE id = ?`, cat)
	split := p.aiRow(1, "Gesplitst Proef", -350, day(2), "", "")
	p.exec(`INSERT INTO transaction_splits (transaction_id, category_id, amount) VALUES (?, 2, -200), (?, 3, -150)`, split, split)
	// A frequency suggestion offered to Partner only (her account 5); Bert's open row is not asked either.
	p.addRow(5, "Kiosk Proef", -100, "booked", 6, "manual")
	p.addRow(5, "Kiosk Proef", -100, "booked", 6, "manual")
	p.aiRow(5, "Kiosk Proef", -100, day(2), "", "")
	p.aiRow(1, "Kiosk Proef", -100, day(2), "", "")
	p.aiRow(1, "Bevestigd Proef", -100, day(2), "", "")
	p.aiRow(1, "Afgewezen Proef", -100, day(2), "", "")
	p.exec(`INSERT INTO category_suggestions (user_id, counterparty_key, category_id, confidence, state) VALUES
		(2, 'bevestigd proef', 16, 80, 'confirmed'), (1, 'afgewezen proef', 16, 80, 'dismissed')`)
	p.aiRow(1, "Beantwoord Proef", -100, day(2), "", "")
	p.aiRow(1, "Vast Antwoord Proef", -100, day(2), "", "")
	p.aiRow(1, "Jong Proef", -100, day(2), "", "")
	p.exec(`INSERT INTO ai_suggestions (counterparty_key, direction, category_id, model, created_at) VALUES
		('beantwoord proef', 'out', 16, 'fake/a', ?), ('vast antwoord proef', 'out', 16, 'fake/a', ?), ('jong proef', 'out', NULL, 'fake/a', ?)`,
		ago(1), ago(60), ago(10))

	if p.suggestion(p.partner, "kiosk proef") == nil || p.suggestion(p.bert, "kiosk proef") != nil {
		t.Fatal("the kiosk key must be offered to Partner only: the test setup is wrong")
	}

	var got []string
	units := proefUnits(t, s, now, "fake/a")
	for _, u := range units {
		got = append(got, u.Key+"/"+u.Direction)
	}
	want := "garage beta proef/out winkel alfa proef/out winkel alfa proef/in verkeerd type proef/out gearchiveerd proef/out " +
		"ander model proef/out lang geleden proef/out grens proef/out"
	if g := strings.Join(got, " "); g != want {
		t.Fatalf("units\n got %s\nwant %s", g, want)
	}
	if u := units[1]; u.Counterparty != "WINKEL ALFA PROEF" || u.Communication != "nieuwe aankoop" {
		t.Errorf("newest row: %+v", u)
	}
	if u := units[2]; u.Counterparty != "Winkel Alfa Proef" || u.Communication != "terugbetaling" {
		t.Errorf("refund unit: %+v", u)
	}
	// Another model: its own answers no longer count, the others' still do.
	var other []string
	for _, u := range proefUnits(t, s, now, "fake/b") {
		other = append(other, u.Key)
	}
	if g := strings.Join(other, ","); !strings.Contains(g, "beantwoord proef") || !strings.Contains(g, "jong proef") || strings.Contains(g, "ander model proef") {
		t.Errorf("model fake/b units: %s", g)
	}
	// limit caps the batch, newest first.
	all, err := s.AIUnits(context.Background(), now, "fake/a", 10000)
	if err != nil {
		t.Fatal(err)
	}
	two, err := s.AIUnits(context.Background(), now, "fake/a", 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(two) != 2 || len(all) < 3 || two[0] != all[0] || two[1] != all[1] {
		t.Errorf("limit 2: %+v", two)
	}
}

func TestAICandidates(t *testing.T) {
	p := newPair(t)
	s := ledger.New(p.db)
	p.exec(`UPDATE categories SET archived_at = '2026-10-01T00:00:00Z' WHERE id = 16`)
	for _, c := range []struct{ direction, typ string }{{"out", "expense"}, {"in", "income"}} {
		list, err := s.AICandidates(context.Background(), c.direction)
		if err != nil {
			t.Fatal(err)
		}
		if n := p.count(`SELECT COUNT(*) FROM categories WHERE type = ? AND archived_at IS NULL`, c.typ); len(list) != n || n == 0 {
			t.Errorf("%s: %d candidates, want %d", c.direction, len(list), n)
		}
		for _, cand := range list {
			var want string
			if err := p.db.QueryRow(`SELECT COALESCE(pa.name || ' > ', '') || c.name FROM categories c LEFT JOIN categories pa ON pa.id = c.parent_id
				WHERE c.id = ? AND c.type = ? AND c.archived_at IS NULL`, cand.ID, c.typ).Scan(&want); err != nil {
				t.Errorf("%s: candidate %+v: %v", c.direction, cand, err)
			} else if cand.Path != want {
				t.Errorf("%s: path %q, want %q", c.direction, cand.Path, want)
			}
		}
	}
	list, _ := s.AICandidates(context.Background(), "out")
	var paths []string
	for _, c := range list {
		paths = append(paths, c.Path)
	}
	if g := strings.Join(paths, "|"); !strings.Contains(g, " > Huur|") || strings.Contains(g, "Salaris") {
		t.Errorf("out paths: %s", g)
	}
}

func TestSaveAIAnswer(t *testing.T) {
	p := newPair(t)
	s := ledger.New(p.db)
	ctx := context.Background()
	u := ledger.AIUnit{Key: "winkel alfa proef", Direction: "out", Counterparty: "Winkel Alfa Proef"}
	if err := s.SaveAIAnswer(ctx, u, 0, "fake/a"); err != nil {
		t.Fatal(err)
	}
	if p.count(`SELECT COUNT(*) FROM ai_suggestions WHERE counterparty_key = ? AND direction = 'out' AND category_id IS NULL AND model = 'fake/a'`, u.Key) != 1 {
		t.Fatal("no answer not stored")
	}
	p.exec(`UPDATE ai_suggestions SET created_at = '2026-01-01T00:00:00Z'`)
	if err := s.SaveAIAnswer(ctx, u, 16, "fake/b"); err != nil {
		t.Fatal(err)
	}
	if p.count(`SELECT COUNT(*) FROM ai_suggestions`) != 1 ||
		p.count(`SELECT COUNT(*) FROM ai_suggestions WHERE category_id = 16 AND model = 'fake/b' AND created_at > '2026-01-01T00:00:00Z'`) != 1 {
		t.Error("the answer did not replace the previous one")
	}
	if err := s.SaveAIAnswer(ctx, ledger.AIUnit{Key: u.Key, Direction: "in"}, 7, "fake/b"); err != nil || p.count(`SELECT COUNT(*) FROM ai_suggestions`) != 2 {
		t.Errorf("the other direction: %v", err)
	}
	if err := s.SaveAIAnswer(ctx, ledger.AIUnit{Direction: "out"}, 16, "fake/b"); err == nil || p.count(`SELECT COUNT(*) FROM ai_suggestions`) != 2 {
		t.Errorf("an empty key: %v", err)
	}
}
