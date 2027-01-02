// Package saxo signs a user in at the broker Saxo and keeps that session alive
// (design 2.0, sections 8 and 9). It only reads: it holds no call of Saxo's order
// service, and TestReadOnly guards that.
//
// The key of the app stands in the address of the sign-in page. So no error here
// ever wraps what Go, a proxy or Saxo says about a request: every one is a fixed
// phrase, at most with a status number.
package saxo

import (
	"cmp"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

const (
	signInURL     = "https://live.logonvalidation.net"
	testSignInURL = "https://sim.logonvalidation.net" // only asked whether it knows a key
	apiURL        = "https://gateway.saxobank.com/openapi"
	callTimeout   = 15 * time.Second
	maxBody       = 1 << 20        // most that is read of an answer
	maxLife       = 24 * time.Hour // most a token is believed to live
)

var (
	ErrRefused    = errors.New("saxo: refused")
	ErrOffline    = errors.New("saxo: no usable answer")
	ErrUnknownKey = errors.New("saxo: unknown app key")
	ErrTestKey    = errors.New("saxo: the key of an app in the test environment")
	ErrAddress    = errors.New("saxo: the app has another address to return to")
)

// App is the user's own app at Saxo. It prints as ***, also within something
// else, as long as that holds it in an exported field: fmt cannot call a method
// of an unexported one.
type App struct{ Key, Secret string }

// Session is what a sign-in or a renewal gives. Redirect is the address it was
// made with, which Saxo wants to see again. It prints as ***, like App.
type Session struct {
	Access, Refresh           string
	AccessUntil, RefreshUntil time.Time
	Redirect                  string
}

const masked = "***"

func (App) Format(f fmt.State, _ rune)     { io.WriteString(f, masked) }
func (Session) Format(f fmt.State, _ rune) { io.WriteString(f, masked) }

// MarshalText is what slog and encoding/json write.
func (App) MarshalText() ([]byte, error)     { return []byte(masked), nil }
func (Session) MarshalText() ([]byte, error) { return []byte(masked), nil }

// Client is Saxo as the rest of Saldo sees it. ErrRefused is a clear no,
// ErrOffline anything that says nothing.
type Client interface {
	// Check asks whether Saxo knows the key and the address to return to:
	// ErrUnknownKey, ErrTestKey, ErrAddress or ErrOffline. It cannot tell whether
	// the secret is right.
	Check(ctx context.Context, app App, redirect string) error
	// AuthURL is Saxo's sign-in page. It holds the key.
	AuthURL(app App, redirect, state string) string
	Exchange(ctx context.Context, app App, code, redirect string) (Session, error)
	// Renew gives the session that replaces s, which may be worth nothing after it.
	Renew(ctx context.Context, app App, s Session) (Session, error)

	// What a fetch reads: everything of a list, or an error. An error of session is
	// passed on, any other is ErrOffline.

	// ClientKey is the user's number at Saxo. It stays out of the database and the log.
	ClientKey(ctx context.Context, session Sessions) (string, error)
	Positions(ctx context.Context, session Sessions) ([]ledger.BrokerPosition, error)
	// Trades reads the report from one day to another, a year at most.
	Trades(ctx context.Context, session Sessions, clientKey, from, to string) ([]ledger.BrokerTrade, error)
}

// Sessions gives a session that is good for some minutes. It is asked before every
// call: whether an old one still works after a renewal is not known.
type Sessions func(ctx context.Context) (Session, error)

// OpenAPI is the real Client. Its fields are empty except in tests.
type OpenAPI struct {
	SignIn, TestSignIn, API string
	Now                     func() time.Time
}

var client = &http.Client{
	Timeout:       callTimeout,
	CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse },
}

// send returns the status and the text of an answer. Its errors hold no address.
func send(req *http.Request) (int, []byte, error) {
	// A connection of its own: the next call is minutes away, and one that died
	// would be used again for every new try.
	req.Close = true
	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, ErrOffline
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxBody+1))
	if err != nil || len(raw) > maxBody {
		return 0, nil, offline(resp.StatusCode)
	}
	return resp.StatusCode, raw, nil
}

func offline(status int) error { return fmt.Errorf("%w (status %d)", ErrOffline, status) }

func authURL(host string, app App, redirect, state string) string {
	return host + "/authorize?" + url.Values{"response_type": {"code"}, "client_id": {app.Key}, "state": {state}, "redirect_uri": {redirect}}.Encode()
}

func (o OpenAPI) AuthURL(app App, redirect, state string) string {
	return authURL(cmp.Or(o.SignIn, signInURL), app, redirect, state)
}

func (o OpenAPI) Check(ctx context.Context, app App, redirect string) error {
	err := check(ctx, cmp.Or(o.SignIn, signInURL), app, redirect)
	if errors.Is(err, ErrUnknownKey) {
		if err := check(ctx, cmp.Or(o.TestSignIn, testSignInURL), app, redirect); err == nil || errors.Is(err, ErrAddress) {
			return ErrTestKey
		}
	}
	return err
}

// check asks for the sign-in page without going there. For an app it knows, with
// its own address, a host sends the browser on.
func check(ctx context.Context, host string, app App, redirect string) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, authURL(host, app, redirect, "check"), nil)
	if err != nil {
		return ErrOffline
	}
	status, raw, err := send(req)
	if err != nil {
		return err
	}
	if status == http.StatusFound {
		return nil
	}
	var answer struct {
		Why string `json:"error_description"`
	}
	if status == http.StatusBadRequest && json.Unmarshal(raw, &answer) == nil {
		switch {
		case strings.Contains(answer.Why, "client_id"):
			return ErrUnknownKey
		case strings.Contains(answer.Why, "redirect_uri"):
			return ErrAddress
		}
	}
	return offline(status)
}

func (o OpenAPI) Exchange(ctx context.Context, app App, code, redirect string) (Session, error) {
	return o.token(ctx, app, redirect, url.Values{"grant_type": {"authorization_code"}, "code": {code}})
}

func (o OpenAPI) Renew(ctx context.Context, app App, s Session) (Session, error) {
	return o.token(ctx, app, s.Redirect, url.Values{"grant_type": {"refresh_token"}, "refresh_token": {s.Refresh}})
}

// token asks for a session. It is the only thing Saldo posts to Saxo.
func (o OpenAPI) token(ctx context.Context, app App, redirect string, form url.Values) (Session, error) {
	now := time.Now
	if o.Now != nil {
		now = o.Now
	}
	asked := now() // the times in the answer count from here, so never too long
	form.Set("redirect_uri", redirect)
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, cmp.Or(o.SignIn, signInURL)+"/token", strings.NewReader(form.Encode()))
	if err != nil {
		return Session{}, ErrOffline
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.SetBasicAuth(app.Key, app.Secret)
	status, raw, err := send(req)
	if err != nil {
		return Session{}, err
	}
	var a struct {
		Access      string `json:"access_token"`
		AccessLife  int64  `json:"expires_in"` // seconds
		Refresh     string `json:"refresh_token"`
		RefreshLife int64  `json:"refresh_token_expires_in"`
		Error       string `json:"error"`
		Why         string `json:"error_description"`
	}
	if json.Unmarshal(raw, &a) != nil {
		return Session{}, offline(status)
	}
	until := func(life int64) time.Time {
		return asked.Add(time.Duration(min(life, int64(maxLife/time.Second))) * time.Second)
	}
	switch {
	case status/100 == 2 && a.Access != "" && a.Refresh != "" && a.AccessLife > 0 && a.RefreshLife > 0:
		return Session{Access: a.Access, Refresh: a.Refresh, AccessUntil: until(a.AccessLife), RefreshUntil: until(a.RefreshLife), Redirect: redirect}, nil
	case (status == http.StatusBadRequest || status == http.StatusUnauthorized || status == http.StatusForbidden) && a.Error+a.Why != "":
		return Session{}, fmt.Errorf("%w (status %d)", ErrRefused, status)
	}
	return Session{}, offline(status)
}
