package server

import (
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ai"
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
