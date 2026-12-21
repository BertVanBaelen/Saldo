package ai

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strconv"
	"strings"
	"testing"
)

// goldenCase is one file of testdata/contract/v1 (format: home-ai contract/v1/README.md).
// provider and state are for a gateway; a client ignores them.
type goldenCase struct {
	Name       string          `json:"name"`
	Method     string          `json:"method"`
	Path       string          `json:"path"`
	Auth       string          `json:"auth"`
	Request    json.RawMessage `json:"request"`
	RawRequest string          `json:"rawRequest"`
	Status     int             `json:"status"`
	Response   json.RawMessage `json:"response"`
}

func goldenCases(t *testing.T) []goldenCase {
	t.Helper()
	files, err := filepath.Glob(filepath.Join("testdata", "contract", "v1", "*.json"))
	if err != nil || len(files) == 0 {
		t.Fatalf("no golden files: %v", err)
	}
	var out []goldenCase
	for _, f := range files {
		raw, err := os.ReadFile(f)
		if err != nil {
			t.Fatal(err)
		}
		var c goldenCase
		if err := json.Unmarshal(raw, &c); err != nil {
			t.Fatalf("%s: %v", f, err)
		}
		if c.Name+".json" != filepath.Base(f) {
			t.Errorf("%s: name is %q", f, c.Name)
		}
		out = append(out, c)
	}
	return out
}

// The bodies of these cases are ones this client cannot produce: a field name
// the profile does not know, a missing field, an option id that is not a number,
// and two objects in one body. Their response is replayed against an ordinary
// request; every other case also has its request checked against what is sent.
var clientCannotSend = []string{
	"err_bad_request_missing_field",
	"err_bad_request_option_id_none",
	"err_bad_request_second_object",
	"err_bad_request_unknown_field",
}

// reqOf maps a golden request back to a Req (id string to int64, label to Path);
// ok is false when the client has no way to say it.
func reqOf(raw json.RawMessage) (r Req, ok bool) {
	var in struct {
		Fields  map[string]string `json:"fields"`
		Options []struct {
			ID    string `json:"id"`
			Label string `json:"label"`
		} `json:"options"`
	}
	if json.Unmarshal(raw, &in) != nil || len(in.Fields) != 3 {
		return Req{}, false
	}
	cp, ok1 := in.Fields["counterparty"]
	cm, ok2 := in.Fields["communication"]
	dir, ok3 := in.Fields["direction"]
	if !ok1 || !ok2 || !ok3 {
		return Req{}, false
	}
	r = Req{Counterparty: cp, Communication: cm, Direction: dir}
	for _, o := range in.Options {
		id, err := strconv.ParseInt(o.ID, 10, 64)
		if err != nil || strconv.FormatInt(id, 10) != o.ID {
			return Req{}, false
		}
		r.Candidates = append(r.Candidates, Candidate{ID: id, Path: o.Label})
	}
	return r, true
}

func equalJSON(t *testing.T, got, want []byte) bool {
	t.Helper()
	var a, b any
	if err := json.Unmarshal(got, &a); err != nil {
		t.Errorf("not JSON: %v: %s", err, got)
		return false
	}
	if err := json.Unmarshal(want, &b); err != nil {
		t.Fatalf("golden is not JSON: %v", err)
	}
	return reflect.DeepEqual(a, b)
}

// Every golden case of the contract, replayed through the real client: the test
// server checks what the client sends and answers what the contract says the
// gateway answers.
func TestGoldenReplay(t *testing.T) {
	cases := goldenCases(t)
	var names []string
	for _, c := range cases {
		names = append(names, c.Name)
	}
	if len(cases) != 18 {
		t.Fatalf("%d golden cases, want 18: %v", len(cases), names)
	}
	for _, c := range cases {
		t.Run(c.Name, func(t *testing.T) {
			req, expressible := reqOf(c.Request)
			if cannot := slices.Contains(clientCannotSend, c.Name); c.Method == http.MethodPost && cannot == expressible {
				t.Fatalf("expressible = %v, but the list of cases the client cannot send says %v", expressible, cannot)
			}
			if !expressible {
				req = testReq
			}
			cl := newHTTP(t, func(w http.ResponseWriter, r *http.Request) {
				if r.Method != c.Method || r.URL.Path != c.Path {
					t.Errorf("sent %s %s, want %s %s", r.Method, r.URL.Path, c.Method, c.Path)
				}
				// The client always sends its own secret; the cases with another or no
				// secret only say what a gateway answers to one.
				if got := r.Header.Get("Authorization"); c.Auth == "client" && got != "Bearer "+testSecret {
					t.Errorf("Authorization %q", got)
				}
				body, _ := io.ReadAll(r.Body)
				if expressible && c.Method == http.MethodPost && !equalJSON(t, body, c.Request) {
					t.Errorf("body\n got %s\nwant %s", body, c.Request)
				}
				w.Header().Set("Content-Type", "application/json")
				w.WriteHeader(c.Status)
				w.Write(c.Response)
			})
			ctx := context.Background()
			switch {
			case c.Path == "/v1/status":
				st, err := cl.Status(ctx)
				if err != nil {
					t.Fatalf("Status: %v", err)
				}
				if st.Contract != 1 {
					t.Errorf("contract %d", st.Contract)
				}
				switch c.Name {
				case "status_ready":
					want := Status{Contract: 1, Enabled: true, Provider: "custom", Model: "test-model", Ready: true}
					if st != want {
						t.Errorf("Status = %+v, want %+v", st, want)
					}
				case "status_off":
					if st.Enabled || st.Ready || st.Provider != "" || st.Model != "" || st.LeavesNetwork {
						t.Errorf("Status = %+v, want off", st)
					}
				default:
					t.Fatalf("no expectation for %s", c.Name)
				}
			case c.Path == "/v1/choose":
				ans, err := cl.Classify(ctx, req)
				checkChoose(t, c, ans, err)
			default:
				t.Fatalf("no expectation for %s %s", c.Method, c.Path)
			}
		})
	}
}

func checkChoose(t *testing.T, c goldenCase, ans Answer, err error) {
	t.Helper()
	switch c.Name {
	case "choose_answered", "choose_text_clipped":
		if err != nil || ans != (Answer{CategoryID: 15}) {
			t.Errorf("Classify = %+v, %v; want category 15", ans, err)
		}
	case "choose_none", "choose_answer_not_offered", "choose_hostile_text":
		// null is an answer: asked, nothing found.
		if err != nil || ans != (Answer{}) {
			t.Errorf("Classify = %+v, %v; want no suggestion and no error", ans, err)
		}
	case "err_daily_limit":
		if !errors.Is(err, ErrDailyLimit) || ans != (Answer{}) {
			t.Errorf("Classify = %+v, %v; want ErrDailyLimit", ans, err)
		}
	default:
		if !strings.HasPrefix(c.Name, "err_") {
			t.Fatalf("no expectation for %s", c.Name)
		}
		// Every other error is no answer, and its text holds nothing of the call.
		if err == nil || errors.Is(err, ErrDailyLimit) || ans != (Answer{}) {
			t.Fatalf("Classify = %+v, %v; want an error", ans, err)
		}
		for _, leak := range []string{testSecret, testHost, "127.0.0.1", "bad_request", "unauthorized", "provider", "off", string(c.Response), "ENERGIEBEDRIJF", "Boodschappen"} {
			if strings.Contains(err.Error(), leak) {
				t.Errorf("error %q holds %q", err, leak)
			}
		}
		if want := "ai: add-on returned status " + strconv.Itoa(c.Status); err.Error() != want {
			t.Errorf("error %q, want %q", err, want)
		}
	}
}
