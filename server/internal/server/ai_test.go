package server

import (
	"bytes"
	"context"
	"errors"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ai"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// deadlineAI notes the deadline Status was given.
type deadlineAI struct {
	ai.Classifier
	left time.Duration
	set  bool
}

func (d *deadlineAI) Status(ctx context.Context) (ai.Status, error) {
	dl, ok := ctx.Deadline()
	d.set, d.left = ok, time.Until(dl)
	return d.Classifier.Status(ctx)
}

// GET /api/ai/status (1.4, docs/api.md "AI status"): every signed-in user may ask;
// anything but a working, enabled add-on answers {"enabled":false}.
func TestAIStatus(t *testing.T) {
	const (
		off    = `{"enabled":false}`
		secret = "proef-geheim-0123456789"
		host   = "a1b2c3d4-home-ai"
	)
	e := newEnv(t)
	e.addUser("bert@example.com", "Bert", "admin", bertPass)
	e.addUser("partner@example.com", "Partner", "user", partnerPass)
	bert, partner := e.signIn("bert@example.com", bertPass), e.signIn("partner@example.com", partnerPass)
	// get asks as both users and wants the same answer for both.
	get := func(c ai.Classifier, want string) {
		t.Helper()
		e.s.opts.AI = c
		for _, dev := range []string{bert, partner} {
			r := e.get("/api/ai/status", dev)
			if r.status != http.StatusOK || !strings.HasPrefix(r.header.Get("Content-Type"), "application/json") {
				t.Fatalf("status %d, content type %q: %s", r.status, r.header.Get("Content-Type"), r.body)
			}
			equalJSON(t, r.body, want)
			for _, leak := range []string{secret, host} {
				if strings.Contains(r.body, leak) {
					t.Errorf("the body holds %q: %s", leak, r.body)
				}
			}
		}
	}

	// No add-on: off. Nobody signed in: 401, whatever the add-on says.
	get(nil, off)
	fake := &ai.Fake{}
	fake.SetStatus(ai.Status{Enabled: true, Provider: "gemini", Model: "gemini-x", LeavesNetwork: true, Ready: true})
	expectError(t, e.get("/api/ai/status", ""), http.StatusUnauthorized, "unauthorized")

	// What the add-on says is passed on, ready or not.
	get(fake, `{"enabled":true,"provider":"gemini","model":"gemini-x","leavesNetwork":true,"ready":true}`)
	fake.SetStatus(ai.Status{Enabled: true, Provider: "custom", Model: "m", LeavesNetwork: false, Ready: false})
	get(fake, `{"enabled":true,"provider":"custom","model":"m","leavesNetwork":false,"ready":false}`)
	// The add-on is installed but has no provider: off, and nothing else of its answer.
	fake.SetStatus(ai.Status{Provider: "gemini", Model: "gemini-x", Ready: true})
	get(fake, off)

	// The add-on is down, or refuses the secret: off, never an error screen.
	for _, err := range []error{errors.New("ai: add-on unreachable"), errors.New("ai: add-on returned status 401"), context.DeadlineExceeded} {
		get(&ai.Fake{StatusErr: err}, off)
	}

	// The question is bounded to 3 s.
	d := &deadlineAI{Classifier: fake}
	fake.SetStatus(ai.Status{Enabled: true, Provider: "openai", Model: "m", Ready: true})
	get(d, `{"enabled":true,"provider":"openai","model":"m","leavesNetwork":false,"ready":true}`)
	if !d.set || d.left > 3*time.Second || d.left <= 0 {
		t.Errorf("deadline given to Status: set %v, %v left", d.set, d.left)
	}

	// The real client, with the secret and the host in its own hands: neither comes back.
	var auth string
	addon := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		auth = r.Header.Get("Authorization")
		if auth != "Bearer "+secret {
			http.Error(w, `{"error":"unauthorized"}`, http.StatusUnauthorized)
			return
		}
		io.WriteString(w, `{"contract":1,"enabled":true,"provider":"openai","model":"gpt-x","leavesNetwork":true,"ready":true}`)
	}))
	defer addon.Close()
	to := &http.Client{Transport: &http.Transport{DialContext: func(ctx context.Context, network, _ string) (net.Conn, error) {
		return (&net.Dialer{}).DialContext(ctx, network, addon.Listener.Addr().String())
	}}}
	get(ai.HTTP{Host: host, Secret: secret, Client: to}, `{"enabled":true,"provider":"openai","model":"gpt-x","leavesNetwork":true,"ready":true}`)
	if auth != "Bearer "+secret {
		t.Errorf("the add-on was sent %q", auth)
	}
	get(ai.HTTP{Host: host, Secret: "een-andere-sleutel-12345", Client: to}, off)
}

// aiPair is newPair with an add-on; its log comes back too.
func aiPair(t *testing.T, c ai.Classifier) (*pair, *bytes.Buffer) {
	t.Helper()
	log := &bytes.Buffer{}
	set := func(o *Options) { o.AI, o.Logger = c, slog.New(slog.NewTextHandler(log, nil)) }
	h, d := demoServer(t, set)
	o := Options{DB: d, Version: "test", Demo: true, Clock: demoClock}
	set(&o)
	asPartner(&o)
	return &pair{t: t, db: d, bertH: h, partnerH: New(o)}, log
}

// refused are the rows neither AI route answers for: another user's, a row that
// does not exist, a read-only member's and one AI has nothing to say about.
func (p *pair) refused(method string) {
	p.t.Helper()
	p.exec(`UPDATE account_access SET permission = 'read' WHERE account_id = 4 AND user_id = 2`)
	expectError(p.t, p.partner(method, txPath(p.addRow(1, "Verborgen Proef", -100, "booked", nil, nil), "/ai"), ""), http.StatusNotFound, "not_found")
	expectError(p.t, p.bert(method, txPath(999999, "/ai"), ""), http.StatusNotFound, "not_found")
	expectError(p.t, p.partner(method, txPath(p.addRow(4, "Alleen Lezen Proef", -100, "booked", nil, nil), "/ai"), ""), http.StatusForbidden, "forbidden")
	msg := expectError(p.t, p.bert(method, txPath(p.addRow(1, "Gecategoriseerd Proef", -100, "booked", 16, "manual"), "/ai"), ""), http.StatusBadRequest, "invalid")
	if msg != "Voor deze transactie kan AI geen voorstel doen." {
		p.t.Errorf("message %q", msg)
	}
}

// GET /api/transactions/{id}/ai (1.4.3): what is stored for the row, asking nobody.
func TestTransactionAIState(t *testing.T) {
	fake := &ai.Fake{}
	fake.SetStatus(ai.Status{Enabled: true, Provider: "fake", Model: "m", Ready: true})
	p, _ := aiPair(t, fake)
	id := p.addRow(1, "Winkel Proef", -100, "booked", nil, nil)
	p.exec(`UPDATE transactions SET created_at = '2026-11-02T10:00:00Z' WHERE id = ?`, id) // there when AI was asked
	path := txPath(id, "/ai")
	state := func(want string) {
		t.Helper()
		r := p.bert("GET", path, "")
		if r.status != http.StatusOK {
			t.Fatalf("%d %s", r.status, r.body)
		}
		equalJSON(t, r.body, want)
	}
	state(`{"state":"unasked","askedAt":null,"categoryId":null}`)
	p.exec(`INSERT INTO ai_suggestions (counterparty_key, direction, category_id, model, created_at) VALUES ('winkel proef', 'out', NULL, 'fake/m', '2026-11-02T10:00:00Z')`)
	state(`{"state":"none","askedAt":"2026-11-02T10:00:00Z","categoryId":null}`)
	p.exec(`UPDATE ai_suggestions SET category_id = 16`)
	state(`{"state":"answer","askedAt":"2026-11-02T10:00:00Z","categoryId":16}`)
	p.refused("GET")
	if n := len(fake.Reqs()); n != 0 {
		t.Errorf("the add-on was asked %d times", n)
	}
	expectError(t, newEnv(t).get("/api/transactions/1/ai", ""), http.StatusUnauthorized, "unauthorized")
}

// POST /api/transactions/{id}/ai (1.4.3): one question now.
func TestAskAI(t *testing.T) {
	on := ai.Status{Enabled: true, Provider: "fake", Model: "m", Ready: true}
	fake := &ai.Fake{}
	fake.SetStatus(on)
	p, log := aiPair(t, fake)
	path := txPath(p.addRow(1, "Winkel Proef", -100, "booked", nil, nil), "/ai")
	ask := func(category int64, wantState string) {
		t.Helper()
		fake.Func = func(ai.Req) (ai.Answer, error) { return ai.Answer{CategoryID: category}, nil }
		r := p.bert("POST", path, "")
		if r.status != http.StatusOK {
			t.Fatalf("%d %s", r.status, r.body)
		}
		st := decode[ledger.AIState](t, r.body)
		if st.State != wantState || st.AskedAt == nil || (wantState == "answer") != (st.CategoryID != nil && *st.CategoryID == category) {
			t.Errorf("state %s, want %s of %d", r.body, wantState, category)
		}
	}
	ask(16, "answer")
	ask(2, "answer") // asked again: the newer answer counts
	ask(0, "none")
	ask(16, "answer")

	// What goes wrong keeps the stored answer, says one fixed sentence and logs no name.
	fails := func(err error, status int, code, message string) {
		t.Helper()
		log.Reset()
		fake.Func = func(ai.Req) (ai.Answer, error) { return ai.Answer{}, err }
		if msg := expectError(t, p.bert("POST", path, ""), status, code); msg != message {
			t.Errorf("message %q, want %q", msg, message)
		}
		if strings.Contains(strings.ToLower(log.String()), "winkel") {
			t.Errorf("the log names the counterparty: %s", log)
		}
		if p.count(`SELECT COUNT(*) FROM ai_suggestions WHERE counterparty_key = 'winkel proef' AND category_id = 16`) != 1 {
			t.Error("the stored answer changed")
		}
	}
	const off, down = "AI staat uit of is nu niet klaar.", "AI antwoordt nu niet. Probeer het later opnieuw."
	fails(ai.ErrDailyLimit, http.StatusTooManyRequests, "ai_limit", "De daglimiet van AI is bereikt. Probeer het morgen opnieuw.")
	fails(errors.New("ai: add-on returned status 502"), http.StatusBadGateway, "ai_unavailable", down)
	if !strings.Contains(log.String(), "ai: ask failed") {
		t.Errorf("an outage is not logged: %s", log)
	}

	asked := len(fake.Reqs())
	fake.SetStatus(ai.Status{Provider: "fake", Model: "m", Ready: true})
	fails(nil, http.StatusConflict, "ai_off", off)
	fake.SetStatus(ai.Status{Enabled: true, Provider: "fake", Model: "m"})
	fails(nil, http.StatusConflict, "ai_off", off)
	fake.SetStatus(on)
	p.refused("POST")
	if n := len(fake.Reqs()); n != asked {
		t.Errorf("the add-on was asked %d times for rows or states it may not see", n-asked)
	}

	// No add-on configured. The row still comes first: a hidden one is 404.
	none, _ := aiPair(t, nil)
	expectError(t, none.bert("POST", txPath(none.addRow(1, "Winkel Proef", -100, "booked", nil, nil), "/ai"), ""), http.StatusConflict, "ai_off")
	none.refused("POST")
}

// hangingAI answers no question until the question is given up.
type hangingAI struct{ *ai.Fake }

func (hangingAI) Classify(ctx context.Context, _ ai.Req) (ai.Answer, error) {
	<-ctx.Done()
	return ai.Answer{}, ctx.Err()
}

// A slow provider is given up before the server's write timeout would cut the answer.
func TestAskAITimesOut(t *testing.T) {
	old := aiAskTimeout
	aiAskTimeout = 50 * time.Millisecond
	t.Cleanup(func() { aiAskTimeout = old })
	if old >= 60*time.Second {
		t.Errorf("aiAskTimeout %v is not under the 60 s WriteTimeout", old)
	}
	fake := &ai.Fake{}
	fake.SetStatus(ai.Status{Enabled: true, Provider: "fake", Model: "m", Ready: true})
	p, _ := aiPair(t, hangingAI{fake})
	id := p.addRow(1, "Winkel Proef", -100, "booked", nil, nil)
	expectError(t, p.bert("POST", txPath(id, "/ai"), ""), http.StatusBadGateway, "ai_unavailable")
	if p.count(`SELECT COUNT(*) FROM ai_suggestions WHERE counterparty_key = 'winkel proef'`) != 0 {
		t.Error("a given-up question stored an answer")
	}
}
