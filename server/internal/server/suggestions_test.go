package server

import (
	"net/http"
	"strings"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/categorise"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

func (p *pair) suggestion(h func(string, string, string) response, key string) *categorise.Suggestion {
	p.t.Helper()
	r := h("GET", "/api/suggestions", "")
	if r.status != http.StatusOK {
		p.t.Fatalf("suggestions: %d %s", r.status, r.body)
	}
	for _, s := range decode[[]categorise.Suggestion](p.t, r.body) {
		if s.CounterpartyKey == key {
			return &s
		}
	}
	return nil
}

func TestSuggestions(t *testing.T) {
	p := newPair(t)
	const key = "bakkerij graanveld proef"
	var training, echoes []int64
	for range 3 {
		training = append(training, p.addRow(1, "Bakkerij Graanveld Proef", -350, "booked", 16, "manual"))
	}
	training = append(training,
		p.addRow(1, "BAKKERIJ GRAANVELD  PROEF", -350, "booked", 16, "import"),
		p.addRow(4, "bakkerij graanveld proef", -350, "booked", 2, "manual")) // the shared account counts too
	// Echoes of rules and suggestions, and a split row, do not train.
	for range 4 {
		echoes = append(echoes, p.addRow(1, "Bakkerij Graanveld Proef", -350, "booked", 3, "rule"))
	}
	for range 3 {
		echoes = append(echoes, p.addRow(1, "Bakkerij Graanveld Proef", -350, "booked", 3, "suggestion"))
	}
	split := p.addRow(1, "Bakkerij Graanveld Proef", -350, "booked", 3, "manual")
	splitOpen := p.addRow(1, "Bakkerij Graanveld Proef", -350, "booked", nil, nil)
	p.exec(`INSERT INTO transaction_splits (transaction_id, category_id, amount) VALUES (?, 2, -200), (?, 3, -150), (?, 2, -200), (?, 3, -150)`,
		split, split, splitOpen, splitOpen)
	open := []int64{
		p.addRow(1, "Bakkerij Graanveld Proef", -350, "booked", nil, nil),
		p.addRow(4, "Bakkerij Graanveld Proef", -350, "booked", nil, nil),
		p.addRow(2, "Bakkerij Graanveld proef", -350, "pending", nil, nil), // the newest spelling
	}
	// Partner's own choices on her own account never reach Bert.
	var hers []int64
	for range 10 {
		hers = append(hers, p.addRow(5, "Bakkerij Graanveld Proef", -350, "booked", 5, "manual"))
	}
	herOpen := p.addRow(5, "Bakkerij Graanveld Proef", -350, "booked", nil, nil)
	p.exec(`INSERT INTO category_suggestions (user_id, counterparty_key, category_id, confidence, state) VALUES (2, ?, 16, 80, 'dismissed')`, key)
	p.addRow(1, "Eenmaal Proef", -100, "booked", 6, "manual")
	p.addRow(1, "Eenmaal Proef", -100, "booked", nil, nil)

	before := p.dump()
	got := p.suggestion(p.bert, key)
	want := categorise.Suggestion{CounterpartyKey: key, Counterparty: "Bakkerij Graanveld proef", CategoryID: 16, Confidence: 57, Level: "low", Seen: 5, Open: 3, Source: "frequency"}
	if got == nil || *got != want {
		t.Fatalf("Bert's suggestion %+v, want %+v", got, want)
	}
	if p.suggestion(p.bert, "eenmaal proef") != nil {
		t.Error("a counterparty seen once is offered")
	}
	// Partner: her own choices (and the shared row); open on the accounts she may edit.
	if s := p.suggestion(p.partner, key); s == nil || s.CategoryID != 5 || s.Seen != 11 || s.Confidence != 77 || s.Open != 2 {
		t.Errorf("Partner's suggestion %+v", s)
	}
	p.exec(`UPDATE account_access SET permission = 'read' WHERE account_id = 4 AND user_id = 2`)
	p.assertInvariant()
	if s := p.suggestion(p.partner, key); s == nil || s.Open != 1 {
		t.Errorf("Partner read-only: %+v", s)
	}
	if p.dump() != before {
		t.Fatal("GET /api/suggestions wrote")
	}

	// Partner confirms hers: only her editable account changes.
	body := `{"counterpartyKey":"` + key + `","categoryId":5}`
	if r := p.partner("POST", "/api/suggestions/confirm", body); r.status != 200 || decode[ledger.SuggestionResult](t, r.body).Updated != 1 {
		t.Fatalf("Partner's confirm: %d %s", r.status, r.body)
	}
	if p.row(herOpen) != "5:suggestion:-:-" || p.row(open[1]) != "-:-:-:-" {
		t.Errorf("Partner's confirm: hers %s, shared %s", p.row(herOpen), p.row(open[1]))
	}

	protected := map[int64]string{split: p.row(split), splitOpen: p.row(splitOpen)}
	for _, id := range append(append(append([]int64{}, training...), echoes...), hers...) {
		protected[id] = p.row(id)
	}
	// Bert confirms, with a rule (1.4.0 shape): every open row on his editable accounts, through Assign.
	body = `{"counterpartyKey":"` + key + `","categoryId":16,"createRule":true}`
	if r := p.bert("POST", "/api/suggestions/confirm", body); r.status != 200 || decode[ledger.SuggestionResult](t, r.body).Updated != 3 {
		t.Fatalf("confirm: %d %s", r.status, r.body)
	}
	for _, id := range open {
		if got := p.row(id); got != "16:suggestion:-:-" {
			t.Errorf("open row %d: %s", id, got)
		}
	}
	for id, was := range protected {
		if got := p.row(id); got != was {
			t.Errorf("protected row %d: %s, was %s", id, got, was)
		}
	}
	// Twice: 200 and nothing more; never offered again, also not for a new row.
	after := p.dump()
	if r := p.bert("POST", "/api/suggestions/confirm", body); r.status != 200 || r.body != "{\"updated\":0,\"rule\":null}\n" || p.dump() != after {
		t.Errorf("second confirm: %d %s", r.status, r.body)
	}
	late := p.addRow(1, "Bakkerij Graanveld Proef", -350, "booked", nil, nil)
	if s := p.suggestion(p.bert, key); s != nil {
		t.Errorf("a confirmed suggestion is offered again: %+v", s)
	}
	if p.row(late) != "-:-:-:-" {
		t.Error("a new row was categorised")
	}
	if p.count(`SELECT COUNT(*) FROM category_suggestions WHERE user_id = 1 AND counterparty_key = ? AND category_id = 16 AND state = 'confirmed'
		AND confidence = 57 AND times_seen = 5`, key) != 1 {
		t.Error("the confirmed state is not stored")
	}

	// Dismiss: stored, idempotent, then gone for confirm too.
	p.addRow(1, "Kiosk Proefplein", -100, "booked", 6, "manual")
	p.addRow(1, "Kiosk Proefplein", -100, "booked", 6, "manual")
	kiosk := p.addRow(1, "Kiosk Proefplein", -100, "booked", nil, nil)
	kb := `{"counterpartyKey":"kiosk proefplein","categoryId":6}`
	if p.suggestion(p.bert, "kiosk proefplein") == nil {
		t.Fatal("kiosk not offered")
	}
	expectError(t, p.partner("POST", "/api/suggestions/dismiss", kb), http.StatusNotFound, "not_found")
	for range 2 {
		if r := p.bert("POST", "/api/suggestions/dismiss", kb); r.status != http.StatusNoContent {
			t.Fatalf("dismiss: %d %s", r.status, r.body)
		}
	}
	if p.suggestion(p.bert, "kiosk proefplein") != nil || p.row(kiosk) != "-:-:-:-" {
		t.Error("a dismissed suggestion is offered or applied")
	}
	for _, path := range []string{"/api/suggestions/confirm", "/api/suggestions/dismiss"} {
		for _, b := range []string{
			`{"counterpartyKey":"bestaat niet","categoryId":6}`,
			`{"counterpartyKey":"kiosk proefplein","categoryId":7}`,
		} {
			r := p.bert("POST", path, b)
			if msg := expectError(t, r, http.StatusNotFound, "not_found"); msg != "Deze suggestie bestaat niet meer." || strings.Contains(r.body, "kiosk") {
				t.Errorf("%s %s: %s", path, b, r.body)
			}
		}
		expectError(t, p.partner("POST", path, kb), http.StatusNotFound, "not_found") // Bert's decision, not hers
		expectError(t, p.bert("POST", path, `{"counterpartyKey":"x","categoryId":6,"extra":1}`), http.StatusBadRequest, "invalid")
	}
	expectError(t, p.bert("POST", "/api/suggestions/confirm", kb), http.StatusNotFound, "not_found")
	if p.row(kiosk) != "-:-:-:-" {
		t.Error("a dismissed suggestion was confirmed")
	}
}

// offerSuggestion trains two manual rows of name in category 6, leaves two open
// rows and returns the confirm body for it (no createRule).
func offerSuggestion(p *pair, name string) (body string, open []int64) {
	for range 2 {
		p.addRow(1, name, -100, "booked", 6, "manual")
		open = append(open, p.addRow(1, name, -100, "booked", nil, nil))
	}
	return `{"counterpartyKey":"` + strings.ToLower(name) + `","categoryId":6}`, open
}

// withRule adds "createRule":true to a confirm body.
func withRule(body string) string {
	return strings.TrimSuffix(body, "}") + `,"createRule":true}`
}

// confirmSuggestion is Bert's confirm; it must answer 200.
func confirmSuggestion(p *pair, body string) ledger.SuggestionResult {
	p.t.Helper()
	r := p.bert("POST", "/api/suggestions/confirm", body)
	if r.status != http.StatusOK {
		p.t.Fatalf("confirm: %d %s", r.status, r.body)
	}
	return decode[ledger.SuggestionResult](p.t, r.body)
}

// Confirming without createRule (the default) categorises the waiting rows and
// nothing else: no rule and no stored decision, so the counterparty is offered
// again for the next row.
func TestSuggestionConfirmWithoutRule(t *testing.T) {
	t.Run("categorises, makes no rule, stores no decision", func(t *testing.T) {
		p := newPair(t)
		body, open := offerSuggestion(p, "Kraam Vier")
		rules := p.count(`SELECT COUNT(*) FROM rules`)
		r := p.bert("POST", "/api/suggestions/confirm", body)
		if r.status != http.StatusOK || r.body != "{\"updated\":2,\"rule\":null}\n" {
			t.Fatalf("answer %d %s", r.status, r.body)
		}
		if p.count(`SELECT COUNT(*) FROM rules`) != rules {
			t.Error("a rule was made")
		}
		if p.count(`SELECT COUNT(*) FROM category_suggestions WHERE counterparty_key = ?`, "kraam vier") != 0 {
			t.Error("a decision was stored")
		}
		for _, id := range open {
			if got := p.row(id); got != "6:suggestion:-:-" {
				t.Errorf("open row %d: %s", id, got)
			}
		}
	})
	t.Run("offers it again for a new row", func(t *testing.T) {
		p := newPair(t)
		body, _ := offerSuggestion(p, "Kraam Vijf")
		confirmSuggestion(p, body)
		if p.suggestion(p.bert, "kraam vijf") != nil {
			t.Fatal("offered with no row waiting")
		}
		p.addRow(1, "Kraam Vijf", -100, "booked", nil, nil)
		if s := p.suggestion(p.bert, "kraam vijf"); s == nil || s.CategoryID != 6 || s.Open != 1 {
			t.Errorf("not offered again: %+v", s)
		}
	})
	t.Run("a repeat answers not found", func(t *testing.T) {
		p := newPair(t)
		body, _ := offerSuggestion(p, "Kraam Zes")
		confirmSuggestion(p, body)
		after := p.dump()
		r := p.bert("POST", "/api/suggestions/confirm", body)
		if msg := expectError(t, r, http.StatusNotFound, "not_found"); msg != "Deze suggestie bestaat niet meer." || p.dump() != after {
			t.Errorf("repeat: %s, changed: %t", msg, p.dump() != after)
		}
	})
	t.Run("createRule false is the default", func(t *testing.T) {
		p := newPair(t)
		body, _ := offerSuggestion(p, "Kraam Zeven")
		res := confirmSuggestion(p, strings.TrimSuffix(body, "}")+`,"createRule":false}`)
		if res.Updated != 2 || res.Rule != nil || p.count(`SELECT COUNT(*) FROM category_suggestions WHERE counterparty_key = ?`, "kraam zeven") != 0 {
			t.Errorf("answer %+v %+v", res, res.Rule)
		}
	})
	// Review Focus 1: Partner may only read the shared account: not offered to
	// her, so nothing is categorised, no rule and no decision, with or without a rule.
	t.Run("read-only viewer", func(t *testing.T) {
		p := newPair(t)
		for range 2 {
			p.addRow(4, "Kraam Acht", -100, "booked", 6, "manual")
		}
		open := p.addRow(4, "Kraam Acht", -100, "booked", nil, nil)
		p.exec(`UPDATE account_access SET permission = 'read' WHERE account_id = 4 AND user_id = 2`)
		if p.suggestion(p.bert, "kraam acht") == nil {
			t.Fatal("not offered to Bert: the test setup is wrong")
		}
		body := `{"counterpartyKey":"kraam acht","categoryId":6}`
		before := p.dump()
		for _, b := range []string{body, withRule(body)} {
			expectError(t, p.partner("POST", "/api/suggestions/confirm", b), http.StatusNotFound, "not_found")
		}
		if p.dump() != before || p.row(open) != "-:-:-:-" {
			t.Error("a read-only viewer's confirm wrote")
		}
	})
}

// Confirming with createRule also makes the viewer's rule "counterparty is
// equal to": made, reused, or, with another category, left as it is.
func TestSuggestionConfirmMakesRule(t *testing.T) {
	t.Run("creates", func(t *testing.T) {
		p := newPair(t)
		body, open := offerSuggestion(p, "Kraam Een")
		res := confirmSuggestion(p, withRule(body))
		if res.Updated != 2 || res.Rule == nil || !res.Rule.Created || res.Rule.Conflict {
			t.Fatalf("answer %+v %+v", res, res.Rule)
		}
		if p.count(`SELECT COUNT(*) FROM rules WHERE id = ? AND user_id = 1 AND account_id IS NULL AND counterparty_exact = 1
			AND counterparty_match = 'Kraam Een' AND category_id = 6`, res.Rule.ID) != 1 {
			t.Error("the rule is not a user rule 'is equal to' Kraam Een in category 6")
		}
		for _, id := range open {
			if got := p.row(id); got != "6:suggestion:-:-" {
				t.Errorf("open row %d: %s", id, got)
			}
		}
		if p.count(`SELECT COUNT(*) FROM category_suggestions WHERE user_id = 1 AND counterparty_key = 'kraam een' AND category_id = 6 AND state = 'confirmed'`) != 1 {
			t.Error("the confirmed state is not stored")
		}
	})
	t.Run("reuses an equivalent rule", func(t *testing.T) {
		p := newPair(t)
		body, _ := offerSuggestion(p, "Kraam Twee")
		id := p.newRule(p.bert, `{"counterparty":"kraam twee","counterpartyExact":true,"categoryId":6}`)
		before := p.count(`SELECT COUNT(*) FROM rules`)
		res := confirmSuggestion(p, withRule(body))
		if res.Updated != 2 || res.Rule == nil || *res.Rule != (ledger.SuggestionRule{ID: id}) || p.count(`SELECT COUNT(*) FROM rules`) != before {
			t.Errorf("answer %+v %+v, rules %d before", res, res.Rule, before)
		}
	})
	t.Run("leaves a rule with another category", func(t *testing.T) {
		p := newPair(t)
		body, open := offerSuggestion(p, "Kraam Drie")
		id := p.newRule(p.bert, `{"counterparty":"kraam drie","categoryId":5}`)
		before := p.count(`SELECT COUNT(*) FROM rules`)
		res := confirmSuggestion(p, withRule(body))
		if res.Updated != 2 || res.Rule == nil || *res.Rule != (ledger.SuggestionRule{ID: id, Conflict: true}) || p.count(`SELECT COUNT(*) FROM rules`) != before {
			t.Errorf("answer %+v %+v, rules %d before", res, res.Rule, before)
		}
		if p.count(`SELECT COUNT(*) FROM rules WHERE id = ? AND category_id = 5`, id) != 1 {
			t.Error("the rule's category changed")
		}
		if got := p.row(open[0]); got != "6:suggestion:-:-" {
			t.Errorf("open row: %s", got)
		}
	})
}
