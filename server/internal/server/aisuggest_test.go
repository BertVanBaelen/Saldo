package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/categorise"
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

// aiAnswer stores an answer of the add-on for (key, direction).
func (p *pair) aiAnswer(key, direction string, category any, model string) {
	p.t.Helper()
	p.exec(`INSERT INTO ai_suggestions (counterparty_key, direction, category_id, model) VALUES (?, ?, ?, ?)`, key, direction, category, model)
}

// aiItems are the AI items for key in the viewer's suggestions list.
func (p *pair) aiItems(h func(string, string, string) response, key string) []categorise.Suggestion {
	p.t.Helper()
	r := h("GET", "/api/suggestions", "")
	if r.status != http.StatusOK {
		p.t.Fatalf("suggestions: %d %s", r.status, r.body)
	}
	var out []categorise.Suggestion
	for _, s := range decode[[]categorise.Suggestion](p.t, r.body) {
		if s.CounterpartyKey == key && s.Source == "ai" {
			out = append(out, s)
		}
	}
	return out
}

func TestAISuggestionIsOffered(t *testing.T) {
	p := newPair(t)
	const key = "winkel ai proef"
	p.addRow(1, "Winkel AI Proef", -1200, "booked", nil, nil)
	p.addRow(4, "WINKEL AI PROEF", -800, "booked", nil, nil) // the newest spelling
	p.addRow(1, "Winkel AI Proef", 500, "booked", nil, nil)  // a refund: no answer for "in"
	p.aiAnswer(key, "out", 16, "fake/b")                     // another model than the job's: still offered
	p.aiAnswer(key, "in", nil, "fake/b")                     // "no answer": nothing offered
	items := p.aiItems(p.bert, key)
	want := categorise.Suggestion{CounterpartyKey: key, Counterparty: "WINKEL AI PROEF", CategoryID: 16, Confidence: 0, Level: "low",
		Seen: 0, Open: 2, Source: "ai", Direction: "out"}
	if len(items) != 1 || items[0] != want {
		t.Fatalf("AI items %+v, want %+v", items, want)
	}
	r := p.bert("GET", "/api/suggestions", "")
	if !strings.Contains(r.body, `"source":"ai","direction":"out"`) {
		t.Errorf("JSON fields: %s", r.body)
	}
	// Frequency items carry their source and no direction.
	p.addRow(1, "Bakker Freq Proef", -100, "booked", 16, "manual")
	p.addRow(1, "Bakker Freq Proef", -100, "booked", 16, "manual")
	p.addRow(1, "Bakker Freq Proef", -100, "booked", nil, nil)
	if s := p.suggestion(p.bert, "bakker freq proef"); s == nil || s.Source != "frequency" || s.Direction != "" {
		t.Errorf("frequency item %+v", s)
	}
}

// Since 1.4.3 an AI answer is offered beside a frequency suggestion of another
// category (the frequency one first), and never twice for one category.
func TestAIAnswerBesideFrequency(t *testing.T) {
	p := newPair(t)
	const key = "bakker beide proef"
	p.addRow(1, "Bakker Beide Proef", -100, "booked", 16, "manual")
	p.addRow(1, "Bakker Beide Proef", -100, "booked", 16, "manual")
	p.addRow(1, "Bakker Beide Proef", -100, "booked", nil, nil)
	p.exec(`INSERT INTO categories (id, name, type) VALUES (9101, 'AI Proef', 'expense')`)
	offered := func() string {
		t.Helper()
		var out []string
		for _, s := range decode[[]categorise.Suggestion](t, p.bert("GET", "/api/suggestions", "").body) {
			if s.CounterpartyKey == key {
				out = append(out, fmt.Sprintf("%s:%d", s.Source, s.CategoryID))
			}
		}
		return strings.Join(out, " ")
	}
	p.aiAnswer(key, "out", 9101, "fake/a")
	if got := offered(); got != "frequency:16 ai:9101" {
		t.Errorf("another category: %q", got)
	}
	p.exec(`UPDATE ai_suggestions SET category_id = 16 WHERE counterparty_key = ?`, key)
	if got := offered(); got != "frequency:16" {
		t.Errorf("the same category: %q", got)
	}
	p.exec(`UPDATE ai_suggestions SET category_id = 9101 WHERE counterparty_key = ?`, key)
	p.exec(`INSERT INTO category_suggestions (user_id, counterparty_key, category_id, confidence, state) VALUES (1, ?, 9101, 0, 'dismissed')`, key)
	if got := offered(); got != "frequency:16" {
		t.Errorf("a decided category: %q", got)
	}
}

// AIUnitOf: the question about one row, for an editor of its account only.
func TestAIUnitOf(t *testing.T) {
	p := newPair(t)
	s, ctx := ledger.New(p.db), context.Background()
	const day = "2025-01-15" // long before the 90 days of AIUnits: the owner asked, so its age does not matter
	open := p.aiRow(1, "Winkel  ALFA Proef", -1200, day, "aankoop", "")
	refund := p.aiRow(1, "Winkel Alfa Proef", 500, day, "terug", "")
	shared := p.aiRow(4, "Gedeeld Proef", -100, day, "", "")
	for id, want := range map[int64]ledger.AIUnit{
		open:   {Key: "winkel alfa proef", Direction: "out", Counterparty: "Winkel  ALFA Proef", Communication: "aankoop"},
		refund: {Key: "winkel alfa proef", Direction: "in", Counterparty: "Winkel Alfa Proef", Communication: "terug"},
	} {
		if u, err := s.AIUnitOf(ctx, 1, id); err != nil || u != want {
			t.Errorf("unit %+v, %v, want %+v", u, err, want)
		}
	}

	p.exec(`UPDATE account_access SET permission = 'read' WHERE account_id = 4 AND user_id = 2`)
	if _, err := s.AIUnitOf(ctx, 2, open); !errors.Is(err, apperr.ErrNotFound) {
		t.Errorf("a hidden row: %v", err)
	}
	if _, err := s.AIUnitOf(ctx, 2, shared); !errors.Is(err, apperr.ErrForbidden) {
		t.Errorf("a read-only row: %v", err)
	}

	var ownIBAN string
	if err := p.db.QueryRow(`SELECT iban FROM accounts WHERE id = 2`).Scan(&ownIBAN); err != nil {
		t.Fatal(err)
	}
	categorised := p.aiRow(1, "Gecategoriseerd Proef", -100, day, "", "")
	p.exec(`UPDATE transactions SET category_id = 16, category_origin = 'manual' WHERE id = ?`, categorised)
	split := p.aiRow(1, "Gesplitst Proef", -350, day, "", "")
	p.exec(`INSERT INTO transaction_splits (transaction_id, category_id, amount) VALUES (?, 2, -200), (?, 3, -150)`, split, split)
	for name, id := range map[string]int64{
		"categorised": categorised,
		"split":       split,
		"amount 0":    p.aiRow(1, "Nul Proef", 0, day, "", ""),
		"nameless":    p.aiRow(1, "  ", -100, day, "mededeling proef", ""),
		"own account": p.aiRow(1, "Eigen Rekening Proef", -100, day, "", " "+strings.ToLower(ownIBAN)+" "),
	} {
		var invalid *apperr.InvalidError
		if _, err := s.AIUnitOf(ctx, 1, id); !errors.As(err, &invalid) || invalid.Message != "Voor deze transactie kan AI geen voorstel doen." {
			t.Errorf("%s: %v", name, err)
		}
	}
}

// AIStateOf: what is stored for a unit, with the rule of what is offered (a live category of the direction's type).
func TestAIStateOf(t *testing.T) {
	p := newPair(t)
	s := ledger.New(p.db)
	p.exec(`INSERT INTO categories (id, name, type, archived_at) VALUES (9001, 'Weg Proef', 'expense', '2026-10-01T00:00:00Z')`)
	for _, name := range []string{"Geen Proef", "Archief Proef", "Type Proef", "Wel Proef"} {
		p.exec(`UPDATE transactions SET created_at = '2026-11-02T09:00:00Z' WHERE id = ?`, p.addRow(1, name, -100, "booked", nil, nil))
	}
	p.exec(`INSERT INTO ai_suggestions (counterparty_key, direction, category_id, model, created_at) VALUES
		('geen proef', 'out', NULL, 'fake/a', '2026-11-02T10:00:00Z'), ('archief proef', 'out', 9001, 'fake/a', '2026-11-02T10:00:00Z'),
		('type proef', 'out', 7, 'fake/a', '2026-11-02T10:00:00Z'), ('wel proef', 'out', 16, 'fake/a', '2026-11-02T10:00:00Z')`)
	for _, c := range []struct{ key, direction, want string }{
		{"nooit proef", "out", "unasked - -"},
		{"wel proef", "in", "unasked - -"},
		{"geen proef", "out", "none 2026-11-02T10:00:00Z -"},
		{"archief proef", "out", "none 2026-11-02T10:00:00Z -"},
		{"type proef", "out", "none 2026-11-02T10:00:00Z -"},
		{"wel proef", "out", "answer 2026-11-02T10:00:00Z 16"},
	} {
		st, err := s.AIStateOf(context.Background(), 1, ledger.AIUnit{Key: c.key, Direction: c.direction})
		at, category := "-", "-"
		if st.AskedAt != nil {
			at = *st.AskedAt
		}
		if st.CategoryID != nil {
			category = fmt.Sprint(*st.CategoryID)
		}
		if got := st.State + " " + at + " " + category; err != nil || got != c.want {
			t.Errorf("%s/%s: %q, %v, want %q", c.key, c.direction, got, err, c.want)
		}
	}
}

// One answer per household, but its state tells nobody that somebody else had such a row: a question of before the
// viewer had one themselves is "unasked" to them.
func TestAIStateIsPerViewer(t *testing.T) {
	p := newPair(t)
	s := ledger.New(p.db)
	row := func(account int64, amount int64, created string) {
		t.Helper()
		p.exec(`UPDATE transactions SET created_at = ? WHERE id = ?`, created, p.addRow(account, "Juwelier Proef", amount, "booked", nil, nil))
	}
	state := func(viewer int64) string {
		t.Helper()
		st, err := s.AIStateOf(context.Background(), viewer, ledger.AIUnit{Key: "juwelier proef", Direction: "out"})
		if err != nil {
			t.Fatal(err)
		}
		return st.State
	}
	p.exec(`INSERT INTO ai_suggestions (counterparty_key, direction, model, created_at) VALUES ('juwelier proef', 'out', 'fake/a', '2026-11-03T04:12:09Z')`)
	row(1, -100, "2026-11-01T10:00:00Z") // Bert's own account
	row(5, 100, "2026-11-01T10:00:00Z")  // Partner's own: money in, another question
	row(5, -100, "2026-11-10T10:00:00Z") // Partner's own, a week after the question
	if b, partner := state(1), state(2); b != "none" || partner != "unasked" {
		t.Errorf("Bert %s, want none; Partner %s, want unasked", b, partner)
	}
	row(4, -100, "2026-11-03T04:12:09Z") // the shared account, at the latest when it was asked
	if got := state(2); got != "none" {
		t.Errorf("Partner with a row of that time: %s, want none", got)
	}
}

// Review Focus 5: an answer is stored viewer-free, the list is per viewer.
func TestAISuggestionIsPerViewer(t *testing.T) {
	p := newPair(t)
	p.addRow(1, "Bert Alleen Proef", -100, "booked", nil, nil) // account 1: Bert's only
	p.addRow(4, "Gedeeld Proef", -100, "booked", nil, nil)     // account 4: shared
	p.aiAnswer("bert alleen proef", "out", 16, "fake/a")
	p.aiAnswer("gedeeld proef", "out", 16, "fake/a")
	if len(p.aiItems(p.bert, "bert alleen proef")) != 1 || len(p.aiItems(p.bert, "gedeeld proef")) != 1 {
		t.Fatal("Bert must see both: the test setup is wrong")
	}
	if r := p.partner("GET", "/api/suggestions", ""); strings.Contains(r.body, "bert alleen proef") || strings.Contains(r.body, "Bert Alleen") {
		t.Errorf("Partner sees Bert's counterparty: %s", r.body)
	}
	if len(p.aiItems(p.partner, "gedeeld proef")) != 1 {
		t.Error("Partner with edit access misses the shared item")
	}
	p.exec(`UPDATE account_access SET permission = 'read' WHERE account_id = 4 AND user_id = 2`)
	if r := p.partner("GET", "/api/suggestions", ""); strings.Contains(r.body, "gedeeld proef") {
		t.Errorf("Partner read-only sees the item: %s", r.body)
	}
	expectError(t, p.partner("POST", "/api/suggestions/confirm", `{"counterpartyKey":"bert alleen proef","categoryId":16}`), http.StatusNotFound, "not_found")
	expectError(t, p.partner("POST", "/api/suggestions/confirm", `{"counterpartyKey":"gedeeld proef","categoryId":16}`), http.StatusNotFound, "not_found")
}

func TestAIArchivedCategoryNotOffered(t *testing.T) {
	p := newPair(t)
	p.exec(`INSERT INTO categories (id, name, type) VALUES (9101, 'Weg Proef', 'expense'), (9102, 'Verwijderd Proef', 'expense')`)
	for _, n := range []string{"Gearchiveerd Proef", "Verkeerd Type Proef", "Verwijderd Proef"} {
		p.addRow(1, n, -100, "booked", nil, nil)
	}
	p.aiAnswer("gearchiveerd proef", "out", 9101, "fake/a")
	p.aiAnswer("verkeerd type proef", "out", 7, "fake/a") // 7 is income
	p.aiAnswer("verwijderd proef", "out", 9102, "fake/a")
	p.exec(`UPDATE categories SET archived_at = '2026-10-01T00:00:00Z' WHERE id = 9101`)
	p.exec(`DELETE FROM categories WHERE id = 9102`)
	for _, k := range []string{"gearchiveerd proef", "verkeerd type proef", "verwijderd proef"} {
		if items := p.aiItems(p.bert, k); len(items) != 0 {
			t.Errorf("%s offered: %+v", k, items)
		}
	}
}

func TestAIDismissedNotOffered(t *testing.T) {
	p := newPair(t)
	id := p.addRow(1, "Afwijzen Proef", -100, "booked", nil, nil)
	p.aiAnswer("afwijzen proef", "out", 16, "fake/a")
	body := `{"counterpartyKey":"afwijzen proef","categoryId":16}`
	for range 2 {
		if r := p.bert("POST", "/api/suggestions/dismiss", body); r.status != http.StatusNoContent {
			t.Fatalf("dismiss: %d %s", r.status, r.body)
		}
	}
	if len(p.aiItems(p.bert, "afwijzen proef")) != 0 || p.row(id) != "-:-:-:-" {
		t.Error("a dismissed AI item is offered or applied")
	}
	if p.count(`SELECT COUNT(*) FROM category_suggestions WHERE user_id = 1 AND counterparty_key = 'afwijzen proef' AND category_id = 16 AND state = 'dismissed'`) != 1 {
		t.Error("the dismissal is not stored")
	}
	expectError(t, p.bert("POST", "/api/suggestions/confirm", body), http.StatusNotFound, "not_found")
}

// Review Focus 1: a counterparty with open rows in both directions.
func TestAIConfirmOnlyTouchesItsDirection(t *testing.T) {
	p := newPair(t)
	const key = "winkel twee proef"
	out1 := p.addRow(1, "Winkel Twee Proef", -100, "booked", nil, nil)
	out2 := p.addRow(4, "Winkel Twee Proef", -200, "booked", nil, nil)
	in := p.addRow(1, "Winkel Twee Proef", 300, "booked", nil, nil)
	done := p.addRow(1, "Winkel Twee Proef", -400, "booked", 3, "manual")
	hers := p.addRow(5, "Winkel Twee Proef", -500, "booked", nil, nil) // Partner's account: Bert has no access
	p.aiAnswer(key, "out", 16, "fake/a")
	p.aiAnswer(key, "in", 7, "fake/a")
	if len(p.aiItems(p.bert, key)) != 2 {
		t.Fatalf("both directions must be offered: %+v", p.aiItems(p.bert, key))
	}
	body := `{"counterpartyKey":"winkel twee proef","categoryId":16,"createRule":true}`
	r := p.bert("POST", "/api/suggestions/confirm", body)
	if r.status != http.StatusOK {
		t.Fatalf("confirm: %d %s", r.status, r.body)
	}
	res := decode[ledger.SuggestionResult](t, r.body)
	if res.Updated != 2 || res.Rule == nil || !res.Rule.Created {
		t.Errorf("answer %+v %+v", res, res.Rule)
	}
	for id, want := range map[int64]string{out1: "16:suggestion:-:-", out2: "16:suggestion:-:-", in: "-:-:-:-", done: "3:manual:-:-", hers: "-:-:-:-"} {
		if got := p.row(id); got != want {
			t.Errorf("row %d: %s, want %s", id, got, want)
		}
	}
	if p.count(`SELECT COUNT(*) FROM rules WHERE user_id = 1 AND counterparty_exact = 1 AND category_id = 16`) < 1 {
		t.Error("no rule for Bert")
	}
	if p.count(`SELECT COUNT(*) FROM category_suggestions WHERE user_id = 1 AND counterparty_key = ? AND category_id = 16 AND state = 'confirmed'`, key) != 1 {
		t.Error("the confirmed state is not stored")
	}
	if items := p.aiItems(p.bert, key); len(items) != 1 || items[0].Direction != "in" || items[0].Open != 1 {
		t.Errorf("after the confirm: %+v", items)
	}
	// A repeated confirm changes nothing; a forged pair or an empty key is refused.
	if r := p.bert("POST", "/api/suggestions/confirm", body); r.status != 200 || r.body != "{\"updated\":0,\"rule\":null}\n" {
		t.Errorf("second confirm: %d %s", r.status, r.body)
	}
	expectError(t, p.bert("POST", "/api/suggestions/confirm", `{"counterpartyKey":"winkel twee proef","categoryId":6}`), http.StatusNotFound, "not_found")
	expectError(t, p.bert("POST", "/api/suggestions/confirm", `{"counterpartyKey":"","categoryId":7}`), http.StatusNotFound, "not_found")
	if p.row(in) != "-:-:-:-" {
		t.Error("the in row changed")
	}
}

// Review Focus 2: confirming an AI item without a rule categorises only its
// direction, makes no rule and stores no decision, so the item comes back.
func TestAIConfirmWithoutRule(t *testing.T) {
	p := newPair(t)
	const name = "winkel drie proef"
	out1 := p.addRow(1, "Winkel Drie Proef", -100, "booked", nil, nil)
	out2 := p.addRow(4, "Winkel Drie Proef", -200, "booked", nil, nil)
	in := p.addRow(1, "Winkel Drie Proef", 300, "booked", nil, nil) // the refund
	p.aiAnswer(name, "out", 16, "fake/a")
	p.aiAnswer(name, "in", 7, "fake/a")
	rules := p.count(`SELECT COUNT(*) FROM rules`)
	r := p.bert("POST", "/api/suggestions/confirm", `{"counterpartyKey":"winkel drie proef","categoryId":16}`)
	if r.status != http.StatusOK || r.body != "{\"updated\":2,\"rule\":null}\n" {
		t.Fatalf("confirm: %d %s", r.status, r.body)
	}
	for id, want := range map[int64]string{out1: "16:suggestion:-:-", out2: "16:suggestion:-:-", in: "-:-:-:-"} {
		if got := p.row(id); got != want {
			t.Errorf("row %d: %s, want %s", id, got, want)
		}
	}
	if p.count(`SELECT COUNT(*) FROM rules`) != rules {
		t.Error("a rule was made")
	}
	if p.count(`SELECT COUNT(*) FROM category_suggestions WHERE counterparty_key = ?`, name) != 0 {
		t.Error("a decision was stored")
	}
	if items := p.aiItems(p.bert, name); len(items) != 1 || items[0].Direction != "in" || items[0].Open != 1 {
		t.Errorf("after the confirm: %+v", items)
	}
	p.addRow(1, "Winkel Drie Proef", -50, "booked", nil, nil)
	items := p.aiItems(p.bert, name)
	if len(items) != 2 || items[0].Direction != "out" && items[1].Direction != "out" {
		t.Errorf("not offered again for a new out row: %+v", items)
	}
}

func TestAIItemsNotInBackfill(t *testing.T) {
	p := newPair(t)
	id := p.addRow(1, "Aanvul Proef", -100, "booked", nil, nil)
	p.aiAnswer("aanvul proef", "out", 16, "fake/a")
	if len(p.aiItems(p.bert, "aanvul proef")) != 1 {
		t.Fatal("not offered: the test setup is wrong")
	}
	if g := p.backfillGroup(p.backfill(p.bert), "aanvul proef"); g != nil {
		t.Errorf("AI group in the backfill: %+v", g)
	}
	r := p.bert("POST", "/api/suggestions/backfill", `{"items":[{"counterpartyKey":"aanvul proef","categoryId":16}]}`)
	if res := decode[ledger.BackfillResult](t, r.body); r.status != 200 || res != (ledger.BackfillResult{Stale: 1}) || p.row(id) != "-:-:-:-" {
		t.Errorf("backfill: %d %s", r.status, r.body)
	}
}
