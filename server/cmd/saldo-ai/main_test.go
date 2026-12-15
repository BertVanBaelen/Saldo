package main

import (
	"bytes"
	"context"
	"io"
	"log/slog"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

const (
	key    = "sk-test-key-0123"
	secret = "shared-secret-abc"
)

// start runs the add-on on a free port with the given options file content.
// stop ends it and returns the log and what run returned.
func start(t *testing.T, options string) (addr, limitPath string, stop func() (string, error)) {
	t.Helper()
	dir := t.TempDir()
	optionsPath := filepath.Join(dir, "options.json")
	if options != "" {
		if err := os.WriteFile(optionsPath, []byte(options), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	limitPath = filepath.Join(dir, "limit.json")
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	logs := &bytes.Buffer{}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan error, 1)
	go func() { done <- run(ctx, ln, optionsPath, limitPath, slog.New(slog.NewTextHandler(logs, nil))) }()
	t.Cleanup(cancel)
	return ln.Addr().String(), limitPath, func() (string, error) {
		cancel()
		select {
		case err := <-done:
			return logs.String(), err
		case <-time.After(5 * time.Second):
			t.Fatal("run did not stop")
			return "", nil
		}
	}
}

// A client without keep-alive: a pooled connection that was dialled but never
// used stays "new" for the server, and Shutdown waits 5 s for it.
var client = &http.Client{Transport: &http.Transport{DisableKeepAlives: true}, Timeout: 10 * time.Second}

func call(t *testing.T, method, url, token, body string) (int, string) {
	t.Helper()
	req, _ := http.NewRequest(method, url, strings.NewReader(body))
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, strings.TrimSpace(string(b))
}

func TestRunServesThroughTheProvider(t *testing.T) {
	provider := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		io.WriteString(w, `{"choices":[{"message":{"content":"{\"categoryId\":\"7\"}"}}]}`)
	}))
	defer provider.Close()
	addr, limitPath, stop := start(t, `{"provider":"custom","model":"qwen","api_key":"`+key+`","shared_secret":"`+secret+`",`+
		`"base_url":"`+provider.URL+`/v1","daily_limit":1}`)
	base := "http://" + addr

	if code, _ := call(t, "GET", base+"/healthz", "", ""); code != http.StatusOK {
		t.Errorf("healthz = %d", code)
	}
	if err := healthcheck(addr); err != nil {
		t.Errorf("healthcheck: %v", err)
	}
	classify := `{"counterparty":"Bakkerij","communication":"","direction":"out","candidates":[{"id":7,"path":"Eten"}]}`
	if code, _ := call(t, "POST", base+"/v1/classify", "", classify); code != http.StatusUnauthorized {
		t.Errorf("classify without token = %d", code)
	}
	if code, body := call(t, "POST", base+"/v1/classify", secret, classify); code != http.StatusOK || body != `{"categoryId":7}` {
		t.Errorf("classify = %d %s", code, body)
	}
	// The cap of 1 is used up, and the count is on disk where the add-on keeps it.
	if code, _ := call(t, "POST", base+"/v1/classify", secret, classify); code != http.StatusTooManyRequests {
		t.Errorf("second classify = %d, want the daily limit", code)
	}
	if raw, err := os.ReadFile(limitPath); err != nil || !strings.Contains(string(raw), `"count":1`) {
		t.Errorf("limit file = %q, %v", raw, err)
	}

	logs, err := stop()
	if err != nil {
		t.Errorf("run = %v", err)
	}
	if !strings.Contains(logs, "qwen") || strings.Contains(logs, key) || strings.Contains(logs, secret) {
		t.Errorf("log must name the model and hold no key or secret:\n%s", logs)
	}
}

func TestRunWithoutProviderIsOff(t *testing.T) {
	addr, _, stop := start(t, "") // no options file at all
	if err := healthcheck(addr); err != nil {
		t.Errorf("healthcheck: %v", err)
	}
	if code, _ := call(t, "GET", "http://"+addr+"/v1/status", "", ""); code != http.StatusUnauthorized {
		t.Errorf("status without a secret = %d", code)
	}
	if _, err := stop(); err != nil {
		t.Errorf("run = %v", err)
	}
}

func TestRunRefusesBadOptions(t *testing.T) {
	_, _, stop := start(t, `{"provider":"gemini","model":"m","shared_secret":"`+secret+`"}`) // no api_key
	logs, err := stop()
	if err == nil || !strings.Contains(err.Error(), "api_key") || strings.Contains(err.Error()+logs, secret) {
		t.Errorf("run = %v, logs %q", err, logs)
	}
}
