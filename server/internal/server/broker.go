package server

import (
	"errors"
	"fmt"
	"net/http"
	"strconv"

	"github.com/BertVanBaelen/Saldo/server/internal/auth"
	"github.com/BertVanBaelen/Saldo/server/internal/saxo"
)

// brokerReady answers 503 when the link with Saxo is not wired up.
func (s *Server) brokerReady(w http.ResponseWriter) bool {
	if s.opts.Broker == nil {
		writeError(w, http.StatusServiceUnavailable, "unavailable", "De koppeling met Saxo is nog niet beschikbaar.")
		return false
	}
	return true
}

// brokerFixed answers, and is true, when the key cannot be changed: no service, or the
// demo, which has one of its own, so nobody leaves a real one there.
func (s *Server) brokerFixed(w http.ResponseWriter) bool {
	if !s.brokerReady(w) {
		return true
	}
	if s.opts.Demo {
		writeError(w, http.StatusBadRequest, "invalid", "Niet beschikbaar in de demo.")
	}
	return s.opts.Demo
}

// brokerFail answers an error of package saxo.
func (s *Server) brokerFail(w http.ResponseWriter, r *http.Request, err error) {
	var typed saxo.TypedTrades
	switch {
	case errors.As(err, &typed):
		what := "staat 1 aankoop"
		if typed != 1 {
			what = fmt.Sprintf("staan %d aankopen", int(typed))
		}
		writeError(w, http.StatusConflict, "typed_trades", "Op deze rekening "+what+" die je zelf intikte. Saxo vervangt ze.")
	case errors.Is(err, saxo.ErrOffline):
		writeError(w, http.StatusServiceUnavailable, "unavailable", "Saxo is nu niet bereikbaar. Probeer het later opnieuw.")
	case errors.Is(err, saxo.ErrNoRedirectURL):
		writeError(w, http.StatusServiceUnavailable, "unavailable", msgNoPublicURL)
	default:
		s.fail(w, r, err, msgNotFound)
	}
}

// brokerURL is the web page Saxo sends the browser back to, "" without public_url.
func (s *Server) brokerURL(r *http.Request) string {
	return s.returnURL(r, "/instellingen/saxo/terug")
}

// GET /api/broker/saxo (2.0, docs/api.md): the viewer's own link, never what is
// sealed in it.
func (s *Server) getBroker(w http.ResponseWriter, r *http.Request) {
	if !s.brokerReady(w) {
		return
	}
	st, err := s.opts.Broker.State(r.Context(), viewerOf(r))
	if err != nil {
		s.brokerFail(w, r, err)
		return
	}
	body := struct {
		saxo.State
		RedirectURL *string `json:"redirectUrl"`
	}{State: st}
	if u := s.brokerURL(r); u != "" {
		body.RedirectURL = &u
	}
	writeJSON(w, http.StatusOK, body)
}

func (s *Server) putBroker(w http.ResponseWriter, r *http.Request) {
	if s.brokerFixed(w) {
		return
	}
	var body struct {
		Key    string `json:"key"`
		Secret string `json:"secret"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgNotFound)
		return
	}
	viewer := viewerOf(r)
	if s.limited(w, r, s.limits.brokerKey, strconv.FormatInt(viewer, 10), "broker_key", viewer) {
		return
	}
	if err := s.opts.Broker.SaveApp(r.Context(), viewer, saxo.App{Key: body.Key, Secret: body.Secret}, s.brokerURL(r)); err != nil {
		s.brokerFail(w, r, err)
		return
	}
	s.getBroker(w, r)
}

func (s *Server) deleteBroker(w http.ResponseWriter, r *http.Request) {
	if s.brokerFixed(w) {
		return
	}
	viewer := viewerOf(r)
	link, err := s.opts.Broker.Remove(r.Context(), viewer)
	if err != nil {
		s.brokerFail(w, r, err)
		return
	}
	if link != 0 {
		s.audit(r, auth.EventBrokerLinkRemoved, viewer, "link="+strconv.FormatInt(link, 10))
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) postBrokerLogin(w http.ResponseWriter, r *http.Request) {
	if !s.brokerReady(w) {
		return
	}
	var body struct {
		ReplaceTyped bool `json:"replaceTyped"`
	}
	if r.ContentLength != 0 {
		if err := decodeJSON(w, r, &body); err != nil {
			s.fail(w, r, err, msgNotFound)
			return
		}
	}
	viewer := viewerOf(r)
	if s.limited(w, r, s.limits.brokerLogin, strconv.FormatInt(viewer, 10), "broker_login", viewer) {
		return
	}
	u, err := s.opts.Broker.Login(r.Context(), viewer, s.brokerURL(r), body.ReplaceTyped)
	if err != nil {
		s.brokerFail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"url": u})
}

func (s *Server) postBrokerCallback(w http.ResponseWriter, r *http.Request) {
	if !s.brokerReady(w) {
		return
	}
	var body struct {
		Code  string `json:"code"`
		State string `json:"state"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgNotFound)
		return
	}
	if err := s.opts.Broker.Complete(r.Context(), viewerOf(r), body.Code, body.State, s.brokerURL(r)); err != nil {
		s.brokerFail(w, r, err)
		return
	}
	s.getBroker(w, r)
}
