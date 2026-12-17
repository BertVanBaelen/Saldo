package ai

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"
)

const (
	port        = "8099"
	callTimeout = 70 * time.Second // the add-on gives its provider 60 s
	maxBody     = 64 << 10         // most that is read of an answer
)

// Candidate is a category the model may pick. Req and Candidate are Saldo's own
// words for a question; encodeChoose turns them into the body of contract v1.
type Candidate struct {
	ID   int64
	Path string
}

// Req is one question. The caller masks Counterparty and Communication (Mask).
type Req struct {
	Counterparty  string
	Communication string
	Direction     string // "in" or "out"
	Candidates    []Candidate
}

// Answer is the category the model picked; 0 means none.
type Answer struct{ CategoryID int64 }

// Status is what the add-on says about itself (GET /v1/status). Contract is the
// version the add-on reported; HTTP.Status returns a status only when it is 1.
// It stays out of the JSON, so GET /api/ai/status holds the five fields it
// always held.
type Status struct {
	Contract      int    `json:"-"`
	Enabled       bool   `json:"enabled"`
	Provider      string `json:"provider"`
	Model         string `json:"model"`
	LeavesNetwork bool   `json:"leavesNetwork"`
	Ready         bool   `json:"ready"`
}

// Classifier is the add-on as the job and the status route see it.
type Classifier interface {
	Classify(context.Context, Req) (Answer, error)
	Status(context.Context) (Status, error)
}

// ErrDailyLimit means the add-on's cap of calls for today is used up.
var ErrDailyLimit = errors.New("ai: daily limit reached")

// Every other error is a fixed phrase (or a status number): the add-on's answer
// body, the secret and the text of the row never end up in an error, and so
// never in a log.
var (
	errNoHost       = errors.New("ai: no add-on host configured")
	errUnreachable  = errors.New("ai: add-on unreachable")
	errTooLarge     = errors.New("ai: add-on answer too large")
	errUnreadable   = errors.New("ai: add-on answer unreadable")
	errIncompatible = errors.New("ai: add-on speaks another contract version")
)

// HTTP talks to the home-ai add-on, contract v1, at http://<Host>:8099 with the
// client's secret. Host is a bare host name or IPv4 address (ValidHost). Client
// is optional (tests); redirects are never followed, whatever the client says,
// and a client without a timeout gets 70 s.
type HTTP struct {
	Host, Secret string
	Client       *http.Client
}

// String hides the secret, so the client can be printed or logged. GoString is
// the %#v form, LogValue the one of slog.
func (h HTTP) String() string {
	secret := ""
	if h.Secret != "" {
		secret = "***"
	}
	return fmt.Sprintf("{Host:%s Secret:%s}", h.Host, secret)
}

func (h HTTP) GoString() string { return "ai.HTTP" + h.String() }

func (h HTTP) LogValue() slog.Value { return slog.StringValue(h.String()) }

func (h HTTP) client() *http.Client {
	c := http.Client{Timeout: callTimeout}
	if h.Client != nil {
		c = *h.Client
		if c.Timeout == 0 {
			c.Timeout = callTimeout
		}
	}
	c.CheckRedirect = func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }
	return &c
}

// failure turns a transport error into a fixed phrase. Cancel and deadline stay
// recognisable with errors.Is: the job tells a shutdown from an outage by them.
func failure(err error) error {
	switch {
	case errors.Is(err, context.Canceled):
		return fmt.Errorf("ai: request cancelled: %w", context.Canceled)
	case errors.Is(err, context.DeadlineExceeded):
		return fmt.Errorf("ai: add-on timed out: %w", context.DeadlineExceeded)
	}
	return errUnreachable
}

// call returns the body of a 200 answer, at most 64 KiB of it.
func (h HTTP) call(ctx context.Context, method, path string, body []byte) ([]byte, error) {
	if !ValidHost(h.Host) { // the secret goes to this host and no other
		return nil, errNoHost
	}
	req, err := http.NewRequestWithContext(ctx, method, "http://"+net.JoinHostPort(h.Host, port)+path, bytes.NewReader(body))
	if err != nil {
		return nil, errUnreachable
	}
	req.Header.Set("Authorization", "Bearer "+h.Secret)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	resp, err := h.client().Do(req)
	if err != nil {
		return nil, failure(err)
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxBody+1))
	if err != nil {
		return nil, failure(err)
	}
	switch {
	case resp.StatusCode == http.StatusTooManyRequests && dailyLimit(raw):
		return nil, ErrDailyLimit
	case resp.StatusCode != http.StatusOK:
		return nil, fmt.Errorf("ai: add-on returned status %d", resp.StatusCode)
	case len(raw) > maxBody:
		return nil, errTooLarge
	}
	return raw, nil
}

// dailyLimit reports whether a 429 body is the add-on's {"error":"daily_limit"}.
func dailyLimit(raw []byte) bool {
	var e struct {
		Error string `json:"error"`
	}
	return len(raw) <= maxBody && json.Unmarshal(raw, &e) == nil && e.Error == "daily_limit"
}

// chooseBody is the body of POST /v1/choose (contract v1, profile saldo-categorise).
type chooseBody struct {
	Fields struct {
		Counterparty  string `json:"counterparty"`
		Communication string `json:"communication"`
		Direction     string `json:"direction"`
	} `json:"fields"`
	Options []chooseOption `json:"options"`
}

type chooseOption struct {
	ID    string `json:"id"` // the decimal form of the category id
	Label string `json:"label"`
}

// encodeChoose is the exact body of POST /v1/choose for r. The text is sent as it
// is (the caller masked it, Mask); the add-on clips what is over its cap.
func encodeChoose(r Req) ([]byte, error) {
	b := chooseBody{Options: make([]chooseOption, 0, len(r.Candidates))} // [] and not null when empty
	b.Fields.Counterparty, b.Fields.Communication, b.Fields.Direction = r.Counterparty, r.Communication, r.Direction
	for _, c := range r.Candidates {
		b.Options = append(b.Options, chooseOption{ID: strconv.FormatInt(c.ID, 10), Label: c.Path})
	}
	var out bytes.Buffer
	enc := json.NewEncoder(&out)
	enc.SetEscapeHTML(false) // "Wonen > Energie" stays readable on the wire
	if err := enc.Encode(b); err != nil {
		return nil, err
	}
	return bytes.TrimSuffix(out.Bytes(), []byte("\n")), nil
}

// Classify asks the add-on for the category of r (POST /v1/choose). {"choice":null}
// is the answer "none" (Answer{0}). A choice that is not, as text, the decimal
// form of an id that was offered ("07", "+7", "7.0", " 7", a number, "") or not
// an answer at all is an error, so it is asked again later and never stored as
// "no answer".
func (h HTTP) Classify(ctx context.Context, r Req) (Answer, error) {
	body, err := encodeChoose(r)
	if err != nil {
		return Answer{}, errUnreadable
	}
	raw, err := h.call(ctx, http.MethodPost, "/v1/choose", body)
	if err != nil {
		return Answer{}, err
	}
	// Unknown fields are fine; a missing choice is not.
	var out struct {
		Choice json.RawMessage `json:"choice"`
	}
	if json.Unmarshal(raw, &out) != nil || len(out.Choice) == 0 {
		return Answer{}, errUnreadable
	}
	if string(out.Choice) == "null" {
		return Answer{}, nil
	}
	var choice string
	if json.Unmarshal(out.Choice, &choice) != nil {
		return Answer{}, errUnreadable
	}
	for _, c := range r.Candidates {
		if strconv.FormatInt(c.ID, 10) == choice {
			return Answer{CategoryID: c.ID}, nil
		}
	}
	return Answer{}, errUnreadable
}

// Status asks the add-on what it is and whether it is ready (GET /v1/status). A
// status that does not say "contract": 1 is errIncompatible, never a status.
func (h HTTP) Status(ctx context.Context) (Status, error) {
	raw, err := h.call(ctx, http.MethodGet, "/v1/status", nil)
	if err != nil {
		return Status{}, err
	}
	var wire struct {
		Status
		Contract int `json:"contract"`
	}
	if json.Unmarshal(raw, &wire) != nil {
		return Status{}, errUnreadable
	}
	if wire.Contract != 1 {
		return Status{}, errIncompatible
	}
	wire.Status.Contract = wire.Contract
	return wire.Status, nil
}

// Fake is a Classifier that asks nobody, for tests and demo mode. Set the
// exported fields before the Fake is shared; the calls, SetStatus and Reqs are
// safe to use from several goroutines.
type Fake struct {
	// Answers maps a lower-cased counterparty to the category ID to answer. Any
	// other counterparty gets "none". An ID need not be a candidate: the job's
	// own check of the answer is something to test.
	Answers map[string]int64
	// Err fails every Classify (not Status) with it.
	Err error
	// Func, when set, decides each Classify call and wins over Answers and Err.
	Func func(Req) (Answer, error)
	// StatusErr fails every Status (not Classify) with it.
	StatusErr error

	mu     sync.Mutex
	status Status
	reqs   []Req
}

// Classify records r (a copy) and answers as scripted. A cancelled context
// fails like the real client and records nothing.
func (f *Fake) Classify(ctx context.Context, r Req) (Answer, error) {
	if err := ctx.Err(); err != nil {
		return Answer{}, err
	}
	r.Candidates = slices.Clone(r.Candidates)
	f.mu.Lock()
	f.reqs = append(f.reqs, r)
	fn, err, id := f.Func, f.Err, f.Answers[strings.ToLower(r.Counterparty)]
	f.mu.Unlock()
	switch {
	case fn != nil: // outside the lock: it may look at Reqs itself
		return fn(r)
	case err != nil:
		return Answer{}, err
	}
	return Answer{CategoryID: id}, nil
}

// Status returns what SetStatus set: the zero Status (off) until then. With
// StatusErr set it fails with that instead.
func (f *Fake) Status(context.Context) (Status, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.StatusErr != nil {
		return Status{}, f.StatusErr
	}
	return f.status, nil
}

// SetStatus sets what Status returns.
func (f *Fake) SetStatus(s Status) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.status = s
}

// Reqs returns a copy of every request Classify recorded, oldest first.
func (f *Fake) Reqs() []Req {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := slices.Clone(f.reqs)
	for i := range out {
		out[i].Candidates = slices.Clone(out[i].Candidates)
	}
	return out
}
