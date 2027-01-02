package server

import (
	"errors"
	"net/http"
	"strconv"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/prices"
)

// pricesReady answers 503 when the price service is not wired up.
func (s *Server) pricesReady(w http.ResponseWriter) bool {
	if s.opts.Prices == nil {
		writeError(w, http.StatusServiceUnavailable, "unavailable", "Koersen zijn nog niet beschikbaar.")
		return false
	}
	return true
}

// priceKeyFixed answers, and is true, when the viewer's key cannot be changed: no
// price service, or the demo, which has a key and could not get it back.
func (s *Server) priceKeyFixed(w http.ResponseWriter) bool {
	if !s.pricesReady(w) {
		return true
	}
	if s.opts.Demo {
		writeError(w, http.StatusBadRequest, "invalid", "Niet beschikbaar in de demo.")
	}
	return s.opts.Demo
}

// priceLimited answers 429 when the viewer sent too many requests that can ask
// the price service: they share one limit.
func (s *Server) priceLimited(w http.ResponseWriter, r *http.Request) bool {
	viewer := viewerOf(r)
	return s.limited(w, r, s.limits.priceLookup, strconv.FormatInt(viewer, 10), "price_lookup", viewer)
}

// pricesFail answers an error of package prices.
func (s *Server) pricesFail(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case r.Context().Err() != nil: // the user left: nobody reads an answer
	case errors.Is(err, prices.ErrNoKey):
		writeError(w, http.StatusConflict, "no_price_key", "Vul eerst je sleutel voor koersen in bij Instellingen.")
	case errors.Is(err, prices.ErrKey):
		writeError(w, http.StatusConflict, "price_key_refused", "De koersdienst weigert je sleutel.")
	case errors.Is(err, prices.ErrLimit):
		writeError(w, http.StatusConflict, "price_limit", "Daglimiet van de koersdienst bereikt. Probeer het morgen opnieuw.")
	case errors.Is(err, prices.ErrNotFound):
		writeError(w, http.StatusBadRequest, "invalid", "Voor deze ISIN vond Saldo geen koers in euro. Hou deze belegging bij met de totale waarde.")
	case errors.Is(err, prices.ErrOffline):
		writeError(w, http.StatusServiceUnavailable, "unavailable", "De koersdienst is nu niet bereikbaar. Probeer het later opnieuw.")
	default:
		s.fail(w, r, err, msgNotFound)
	}
}

// GET /api/prices/key (2.0, docs/api.md): the state of the viewer's own key,
// never the key.
func (s *Server) getPriceKey(w http.ResponseWriter, r *http.Request) {
	if !s.pricesReady(w) {
		return
	}
	st, err := s.opts.Prices.Key(r.Context(), viewerOf(r))
	if err != nil {
		s.pricesFail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, st)
}

func (s *Server) putPriceKey(w http.ResponseWriter, r *http.Request) {
	if s.priceKeyFixed(w) {
		return
	}
	var body struct {
		Key string `json:"key"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgNotFound)
		return
	}
	if s.priceLimited(w, r) {
		return
	}
	if err := s.opts.Prices.SaveKey(r.Context(), viewerOf(r), body.Key); err != nil {
		s.pricesFail(w, r, err)
		return
	}
	s.getPriceKey(w, r)
}

func (s *Server) deletePriceKey(w http.ResponseWriter, r *http.Request) {
	if s.priceKeyFixed(w) {
		return
	}
	if err := s.opts.Prices.RemoveKey(r.Context(), viewerOf(r)); err != nil {
		s.pricesFail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

type lookupBody struct {
	ISIN     string `json:"isin"`
	Name     string `json:"name"`
	Exchange string `json:"exchange"`
	Price    int64  `json:"price"` // hundredths of a cent
	Date     string `json:"date"`
}

// GET /api/prices/lookup?isin= (2.0, docs/api.md): what an ISIN is, before a
// purchase is saved.
func (s *Server) getPriceLookup(w http.ResponseWriter, r *http.Request) {
	if !s.pricesReady(w) {
		return
	}
	if r.URL.Query().Has("position") {
		s.getPriceProposal(w, r)
		return
	}
	if s.priceLimited(w, r) {
		return
	}
	l, err := s.opts.Prices.Lookup(r.Context(), viewerOf(r), r.URL.Query().Get("isin"))
	if err != nil {
		s.pricesFail(w, r, err)
		return
	}
	writeListing(w, l)
}

func writeListing(w http.ResponseWriter, l prices.Listing) {
	writeJSON(w, http.StatusOK, lookupBody{ISIN: l.ISIN, Name: l.Name, Exchange: prices.Exchange(l.Code), Price: l.Price, Date: l.Date})
}

// getPriceProposal is ?position= of the lookup: which listing an ETF or share from Saxo
// probably is.
func (s *Server) getPriceProposal(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	if q.Has("isin") {
		s.fail(w, r, apperr.Invalid(msgOtherFields), msgPositionNotFound)
		return
	}
	position, _ := strconv.ParseInt(q.Get("position"), 10, 64) // 0 is none
	symbol, err := s.store.BrokerSymbol(r.Context(), viewerOf(r), position)
	if err != nil {
		s.fail(w, r, err, msgPositionNotFound)
		return
	}
	if s.priceLimited(w, r) {
		return
	}
	if l, ok := s.priceProposal(w, r, symbol); ok {
		writeListing(w, l)
	}
}

// priceProposal is the listing of what Saxo calls by symbol; false once the answer is
// written, a 404 when there is none.
func (s *Server) priceProposal(w http.ResponseWriter, r *http.Request, symbol string) (prices.Listing, bool) {
	l, err := s.opts.Prices.Proposal(r.Context(), viewerOf(r), symbol)
	if errors.Is(err, prices.ErrNotFound) {
		writeError(w, http.StatusNotFound, "not_found", "Saldo vond zelf geen koers voor deze ETF of dit aandeel. Vul de ISIN in.")
	} else if err != nil {
		s.pricesFail(w, r, err)
	}
	return l, err == nil
}
