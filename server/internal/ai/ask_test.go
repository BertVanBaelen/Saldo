package ai

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// Ask: one question now, for the row an editor has open. An outcome that is not
// an answer stores nothing; an earlier answer of the unit then stays.
func TestServiceAsk(t *testing.T) {
	u := ledger.AIUnit{Key: "winkel proef", Direction: "out", Counterparty: "Winkel Proef BE68 5390 0754 7034", Communication: "betaald 45,00 EUR"}
	outage := errors.New("ai: add-on returned status 502")
	status := func(st Status) *Fake {
		f := &Fake{Func: func(Req) (Answer, error) { return Answer{2}, nil }}
		f.SetStatus(st)
		return f
	}
	answer := func(a Answer, err error) *Fake {
		f := status(fakeReady)
		f.Func = func(Req) (Answer, error) { return a, err }
		return f
	}
	unreadable := status(fakeReady)
	unreadable.StatusErr = errors.New("ai: add-on unreachable")
	const before = "winkel proef/out=1@fake/old"
	for _, c := range []struct {
		name  string
		f     *Fake
		want  string // stored afterwards
		err   error
		asked int
	}{
		{"an answer replaces the earlier one", answer(Answer{2}, nil), "winkel proef/out=2@fake/m1", nil, 1},
		{"no answer", answer(Answer{}, nil), "winkel proef/out=0@fake/m1", nil, 1},
		{"a category that was not offered", answer(Answer{10}, nil), "winkel proef/out=0@fake/m1", nil, 1},
		{"off", status(Status{Provider: "fake", Model: "m1", Ready: true}), before, ErrOff, 0},
		{"not ready", status(Status{Enabled: true, Provider: "fake", Model: "m1"}), before, ErrOff, 0},
		{"status unreadable", unreadable, before, ErrOff, 0},
		{"daily limit", answer(Answer{}, ErrDailyLimit), before, ErrDailyLimit, 1},
		{"outage", answer(Answer{}, outage), before, outage, 1},
	} {
		t.Run(c.name, func(t *testing.T) {
			w := newWorld(t)
			w.exec(`INSERT INTO ai_suggestions (counterparty_key, direction, category_id, model) VALUES ('winkel proef', 'out', 1, 'fake/old')`)
			err := w.service(c.f, 0).Ask(context.Background(), u)
			if !errors.Is(err, c.err) || (c.err == nil && err != nil) {
				t.Errorf("error %v, want %v", err, c.err)
			}
			if err != nil && strings.Contains(strings.ToLower(err.Error()), "proef") {
				t.Errorf("the error names the counterparty: %v", err)
			}
			if got := strings.Join(w.answers(), " "); got != c.want {
				t.Errorf("stored %s, want %s", got, c.want)
			}
			reqs := c.f.Reqs()
			if len(reqs) != c.asked {
				t.Fatalf("%d questions, want %d", len(reqs), c.asked)
			}
			for _, r := range reqs {
				if r.Counterparty != Mask(u.Counterparty) || r.Communication != Mask(u.Communication) || r.Direction != "out" || len(r.Candidates) != len(outCands) {
					t.Errorf("sent %+v", r)
				}
				if strings.Contains(r.Counterparty, "5390") || strings.Contains(r.Communication, "45") {
					t.Errorf("sent unmasked: %+v", r)
				}
			}
		})
	}

	// The status call has the short limit of the pass: a hanging add-on must not cost the user the whole question.
	d := &statusDeadline{Fake: ready()}
	if err := newWorld(t).service(d, 0).Ask(context.Background(), u); err != nil {
		t.Fatal(err)
	}
	if d.left <= 0 || d.left > statusTimeout {
		t.Errorf("Status got %v, want at most %v", d.left, statusTimeout)
	}

	// No category of the direction's type: nothing to pick from, so "none" without a question.
	w := newWorld(t)
	w.exec(`UPDATE categories SET archived_at = '2026-10-01T00:00:00Z' WHERE type = 'income'`)
	f := ready()
	if err := w.service(f, 0).Ask(context.Background(), ledger.AIUnit{Key: "winkel proef", Direction: "in", Counterparty: "Winkel Proef"}); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(w.answers(), " "); got != "winkel proef/in=0@fake/m1" || len(f.Reqs()) != 0 {
		t.Errorf("no candidates: stored %s, %d questions", got, len(f.Reqs()))
	}
}

// Pick: the question of a receipt line. The same question as Ask's, stored nowhere.
func TestServicePick(t *testing.T) {
	u := ledger.AIUnit{Direction: "out", Counterparty: "Winkel Proef", Communication: "Volkorenbrood proef 45,00 EUR"}
	w, f := newWorld(t), ready()
	pick := func(a Answer) (int64, string) {
		t.Helper()
		f.Func = func(Req) (Answer, error) { return a, nil }
		category, model, err := w.service(f, 0).Pick(t.Context(), u)
		if err != nil {
			t.Fatal(err)
		}
		return category, model
	}
	if c, m := pick(Answer{2}); c != 2 || m != "fake/m1" {
		t.Errorf("picked %d by %s", c, m)
	}
	if c, _ := pick(Answer{10}); c != 0 {
		t.Errorf("a category that was not offered: %d", c)
	}
	if got := w.answers(); len(got) != 0 {
		t.Errorf("stored %v", got)
	}
	for _, r := range f.Reqs() {
		if r.Counterparty != Mask(u.Counterparty) || r.Communication != Mask(u.Communication) || r.Direction != "out" || len(r.Candidates) != len(outCands) || strings.Contains(r.Communication, "45") {
			t.Errorf("sent %+v", r)
		}
	}
}

// statusDeadline notes how long Status may take (0: no limit).
type statusDeadline struct {
	*Fake
	left time.Duration
}

func (d *statusDeadline) Status(ctx context.Context) (Status, error) {
	if dl, ok := ctx.Deadline(); ok {
		d.left = time.Until(dl)
	}
	return d.Fake.Status(ctx)
}
