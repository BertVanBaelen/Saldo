package server

import (
	"context"
	"errors"
	"fmt"
	"math"
	"net"
	"net/http"
	"net/netip"
	"strconv"
	"strings"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/auth"
	"github.com/BertVanBaelen/Saldo/server/internal/mail"
	"github.com/BertVanBaelen/Saldo/server/internal/ratelimit"
	"github.com/BertVanBaelen/Saldo/server/internal/users"
)

const deviceCookie = "saldo_device"

const (
	msgLinkNotFound = "Deze link werkt niet meer. Vraag een nieuwe aan."
	msgNoMail       = "Saldo kan nog geen e-mail versturen. Vul de SMTP-instellingen in bij de add-on."
	msgMailFailed   = "De e-mail kon niet verstuurd worden. Probeer het later opnieuw."
)

// limits are the in-memory limits per IP and per account (analysis 7); the
// codes per user are limited in package auth.
type limits struct {
	loginIP, loginEmail, verifyIP, tokenIP, password, bankLink *ratelimit.Limiter
	pushTest                                                   *ratelimit.Limiter // test pushes per user (0.9-2)
	priceLookup                                                *ratelimit.Limiter // per user (2.0)
	brokerKey, brokerLogin                                     *ratelimit.Limiter // per user (2.0)
}

func newLimits(now func() time.Time) limits {
	const window = 10 * time.Minute
	return limits{
		loginIP:     ratelimit.NewLimiter(20, window, now),
		loginEmail:  ratelimit.NewLimiter(5, window, now),
		verifyIP:    ratelimit.NewLimiter(20, window, now),
		tokenIP:     ratelimit.NewLimiter(20, window, now),
		password:    ratelimit.NewLimiter(5, window, now), // wrong current passwords
		bankLink:    ratelimit.NewLimiter(10, time.Hour, now),
		pushTest:    ratelimit.NewLimiter(5, time.Hour, now),
		priceLookup: ratelimit.NewLimiter(20, time.Hour, now),
		brokerKey:   ratelimit.NewLimiter(10, time.Hour, now), // each asks Saxo
		brokerLogin: ratelimit.NewLimiter(10, time.Hour, now),
	}
}

// clientIP is the remote address, or CF-Connecting-IP when the connection
// comes from a trusted peer (the Cloudflared add-on, see trustedPeer).
func clientIP(r *http.Request) string {
	addr, ok := peer(r)
	if !ok {
		return r.RemoteAddr
	}
	if trustedPeer(addr) {
		if cf, err := netip.ParseAddr(strings.TrimSpace(r.Header.Get("CF-Connecting-IP"))); err == nil {
			return cf.Unmap().String()
		}
	}
	return addr.String()
}

func peer(r *http.Request) (netip.Addr, bool) {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err != nil {
		host = r.RemoteAddr
	}
	addr, err := netip.ParseAddr(host)
	return addr.Unmap(), err == nil
}

// supervisorNet is the Supervisor's add-on network, where the Cloudflared add-on reaches Saldo from.
var supervisorNet = netip.MustParsePrefix("172.30.32.0/23")

// trustedPeer is a proxy on this machine or on Home Assistant's add-on network
// (the Cloudflared add-on), whose forwarding headers are believed; another
// private address is not trusted.
// shortcut: hard-coded Supervisor subnet, an option if Saldo runs outside Home Assistant
func trustedPeer(addr netip.Addr) bool { return addr.IsLoopback() || supervisorNet.Contains(addr) }

// overHTTPS reports whether the browser reached Saldo over https. Behind the
// Cloudflared add-on the request arrives over plain http, so without an https
// public_url the cookie would otherwise lose its Secure flag; the edge's
// scheme is taken from a trusted peer only.
func (s *Server) overHTTPS(r *http.Request) bool {
	if s.secure || r.TLS != nil {
		return true
	}
	if addr, ok := peer(r); !ok || !trustedPeer(addr) {
		return false
	}
	return strings.EqualFold(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto")), "https") ||
		strings.Contains(strings.ReplaceAll(r.Header.Get("CF-Visitor"), " ", ""), `"scheme":"https"`)
}

// limited counts an attempt for key and answers 429 when its window is used
// up; the first refusal of a window is audited.
func (s *Server) limited(w http.ResponseWriter, r *http.Request, l *ratelimit.Limiter, key, name string, user int64) bool {
	wait, first := l.Allow(key)
	if wait <= 0 {
		return false
	}
	if first {
		s.audit(r, auth.EventRateLimited, user, name)
	}
	rateLimited(w, wait, "Te veel pogingen. Probeer het over %d %s opnieuw.")
	return true
}

// rateLimited answers 429 with Retry-After; message has %d and %s for the
// minutes left.
func rateLimited(w http.ResponseWriter, wait time.Duration, message string) {
	minutes := int(math.Ceil(wait.Minutes()))
	unit := "minuten"
	if minutes == 1 {
		unit = "minuut"
	}
	w.Header().Set("Retry-After", strconv.Itoa(int(math.Ceil(wait.Seconds()))))
	writeError(w, http.StatusTooManyRequests, "rate_limited", fmt.Sprintf(message, minutes, unit))
}

// audit writes an audit line; a failure is logged, never shown.
func (s *Server) audit(r *http.Request, event string, user int64, detail string) {
	// What it tells has happened, also when the browser has left.
	if err := s.auth.Audit(context.WithoutCancel(r.Context()), event, user, deviceOf(r), clientIP(r), detail); err != nil {
		s.log.ErrorContext(r.Context(), "audit log", "event", event, "error", err)
	}
}

func (s *Server) setDeviceCookie(w http.ResponseWriter, r *http.Request, token string) {
	http.SetCookie(w, &http.Cookie{Name: deviceCookie, Value: token, Path: "/", MaxAge: int(auth.DeviceIdle.Seconds()),
		HttpOnly: true, Secure: s.overHTTPS(r), SameSite: http.SameSiteStrictMode})
}

func (s *Server) clearDeviceCookie(w http.ResponseWriter, r *http.Request) {
	http.SetCookie(w, &http.Cookie{Name: deviceCookie, Value: "", Path: "/", MaxAge: -1,
		HttpOnly: true, Secure: s.overHTTPS(r), SameSite: http.SameSiteStrictMode})
}

// sendLater sends a mail in the background. The login code goes this way so
// a right password does not answer slower than a wrong one.
func (s *Server) sendLater(m mail.Message) {
	s.mails.Add(1)
	go func() {
		defer s.mails.Done()
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		defer cancel()
		if err := s.opts.Mailer.Send(ctx, m); err != nil {
			s.log.Error("mail not sent", "error", err)
		}
	}()
}

// notifyDeviceLater delivers "Nieuw toestel aangemeld" through the
// notification dispatcher in the background (0.9-3b), on its own context: the
// request's is gone once the answer is written.
func (s *Server) notifyDeviceLater(user, device int64, name string, now time.Time) {
	s.mails.Add(1)
	go func() {
		defer s.mails.Done()
		ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
		defer cancel()
		if err := s.opts.Notify.NewDevice(ctx, now, user, device, name); err != nil {
			s.log.Error("new device notification", "error", err)
		}
	}()
}

func (s *Server) postLogin(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Email    string `json:"email"`
		Password string `json:"password"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgNotFound)
		return
	}
	email, err := auth.CleanEmail(body.Email)
	if err != nil {
		s.fail(w, r, err, msgNotFound)
		return
	}
	if body.Password == "" {
		writeError(w, http.StatusBadRequest, "invalid", "Vul je wachtwoord in.")
		return
	}
	if s.opts.Mailer == nil {
		writeError(w, http.StatusServiceUnavailable, "unavailable", msgNoMail)
		return
	}
	ip := clientIP(r)
	// Per address and IP: a stranger who knows an address then only uses up
	// their own attempts and cannot keep its owner from signing in. The answer is
	// the same for a right and a wrong password, so guessing from many IPs
	// learns nothing, and the codes per user are limited in package auth.
	if s.limited(w, r, s.limits.loginIP, ip, "login_ip", 0) ||
		s.limited(w, r, s.limits.loginEmail, strings.ToLower(email)+"|"+ip, "login_email", 0) {
		return
	}
	device := auth.DeviceName(r.UserAgent())
	login, err := s.auth.StartLogin(r.Context(), email, body.Password, device, ip)
	if err != nil {
		s.fail(w, r, err, msgNotFound)
		return
	}
	if login.Code != "" {
		m, err := mail.LoginCode(login.Email, login.Code, login.SentAt, auth.CodeTTL, device)
		if err != nil {
			s.fail(w, r, err, msgNotFound)
			return
		}
		s.sendLater(m)
	}
	writeJSON(w, http.StatusOK, map[string]string{"challenge": login.Challenge, "email": auth.MaskEmail(email)})
}

func (s *Server) postVerify(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Challenge string `json:"challenge"`
		Code      string `json:"code"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgNotFound)
		return
	}
	ip := clientIP(r)
	if s.limited(w, r, s.limits.verifyIP, ip, "verify_ip", 0) {
		return
	}
	device := auth.DeviceName(r.UserAgent())
	sess, err := s.auth.VerifyCode(r.Context(), body.Challenge, body.Code, device, ip)
	if errors.Is(err, auth.ErrInvalidCode) {
		writeError(w, http.StatusUnauthorized, "invalid_code", "Deze code klopt niet of is verlopen. Vraag een nieuwe code aan.")
		return
	}
	if err != nil {
		s.fail(w, r, err, msgNotFound)
		return
	}
	u, _, err := users.Get(r.Context(), s.db, sess.UserID)
	if err != nil {
		s.fail(w, r, err, msgNotFound)
		return
	}
	s.setDeviceCookie(w, r, sess.Token)
	if s.opts.Notify != nil {
		// 0.9-3b: through the dispatcher, in the background like sendLater, so
		// the answer and its timing do not change.
		s.notifyDeviceLater(sess.UserID, sess.DeviceID, device, s.opts.Now())
	} else if s.opts.Mailer != nil {
		devicesURL := ""
		if s.opts.PublicURL != "" {
			devicesURL = s.opts.PublicURL + "/instellingen/toestellen"
		}
		if m, err := mail.NewDevice(u.Email, device, s.opts.Now(), devicesURL); err != nil {
			s.log.ErrorContext(r.Context(), "new device mail", "error", err)
		} else {
			s.sendLater(m)
		}
	}
	writeJSON(w, http.StatusOK, map[string]users.User{"user": u})
}

func (s *Server) postLogout(w http.ResponseWriter, r *http.Request) {
	if dev := deviceOf(r); dev != 0 {
		if err := s.auth.SignOut(r.Context(), viewerOf(r), dev, clientIP(r)); err != nil && !errors.Is(err, apperr.ErrNotFound) {
			s.fail(w, r, err, msgNotFound)
			return
		}
	}
	s.clearDeviceCookie(w, r)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) getToken(w http.ResponseWriter, r *http.Request) {
	if s.limited(w, r, s.limits.tokenIP, clientIP(r), "token_ip", 0) {
		return
	}
	info, err := s.auth.Lookup(r.Context(), r.PathValue("token"))
	if err != nil {
		s.fail(w, r, err, msgLinkNotFound)
		return
	}
	writeJSON(w, http.StatusOK, info)
}

func (s *Server) postRedeem(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Token    string `json:"token"`
		Password string `json:"password"`
		Name     string `json:"name"`
		Email    string `json:"email"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgLinkNotFound)
		return
	}
	ip := clientIP(r)
	if s.limited(w, r, s.limits.tokenIP, ip, "token_ip", 0) {
		return
	}
	if err := s.auth.Redeem(r.Context(), body.Token, body.Name, body.Email, body.Password, ip); err != nil {
		s.fail(w, r, err, msgLinkNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
