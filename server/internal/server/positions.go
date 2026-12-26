package server

import (
	"net/http"
	"slices"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/prices"
)

// Purchases and sales of ETFs and shares (2.0, docs/api.md "Positions").

const (
	msgPositionNotFound = "ETF of aandeel niet gevonden."
	msgTradeNotFound    = "Aankoop of verkoop niet gevonden."
)

type (
	positionsBody struct {
		Prices    positionPrices    `json:"prices"`
		Positions []ledger.Position `json:"positions"`
	}
	// positionPrices says how fresh the prices are: the viewer's key and its
	// last round, the newest closing price of what is still held and the first
	// one of the account.
	positionPrices struct {
		Configured bool    `json:"configured"`
		Outcome    *string `json:"outcome"`
		Newest     *string `json:"newest"`
		Since      *string `json:"since"`
	}
	// tradeBody is a whole purchase or sale: a price or costs left out would
	// otherwise count as € 0.
	tradeBody struct {
		Kind     string `json:"kind"`
		Date     string `json:"date"`
		Quantity int64  `json:"quantity"`
		Price    *int64 `json:"price"`
		Costs    *int64 `json:"costs"`
	}
)

func (b tradeBody) input() (ledger.TradeInput, error) {
	switch {
	case b.Kind != "buy" && b.Kind != "sell":
		return ledger.TradeInput{}, apperr.Invalid("Kies aankoop of verkoop.")
	case b.Price == nil || b.Costs == nil:
		return ledger.TradeInput{}, apperr.Invalid("Vul de prijs en de kosten in, ook als ze € 0 zijn.")
	}
	return ledger.TradeInput{Sell: b.Kind == "sell", Date: b.Date, Quantity: b.Quantity, Price: *b.Price, Costs: *b.Costs}, nil
}

func (s *Server) getPositions(w http.ResponseWriter, r *http.Request) {
	account, ok := pathID(w, r, msgAccountNotFound)
	if !ok {
		return
	}
	viewer := viewerOf(r)
	list, err := s.store.Positions(r.Context(), viewer, account, s.now())
	if err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	out := positionsBody{Positions: list}
	if s.opts.Prices != nil {
		st, err := s.opts.Prices.Key(r.Context(), viewer)
		if err != nil {
			s.fail(w, r, err, msgNotFound)
			return
		}
		out.Prices.Configured, out.Prices.Outcome = st.Configured, st.Outcome
	}
	for _, p := range list {
		first, last := p.Closes()
		if first == "" {
			continue
		}
		if out.Prices.Since == nil || first < *out.Prices.Since {
			out.Prices.Since = &first
		}
		if p.Quantity > 0 && (out.Prices.Newest == nil || last > *out.Prices.Newest) {
			out.Prices.Newest = &last
		}
	}
	writeJSON(w, http.StatusOK, out)
}

// postTrade asks the price service only for an ISIN that is new on the account,
// and only when the viewer may save it and it can be right: every call counts
// in the daily limit of their key. Nothing is saved without its answer.
func (s *Server) postTrade(w http.ResponseWriter, r *http.Request) {
	account, ok := pathID(w, r, msgAccountNotFound)
	if !ok {
		return
	}
	var body struct {
		tradeBody
		ISIN       string `json:"isin"`
		PositionID int64  `json:"positionId"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	ctx, viewer := r.Context(), viewerOf(r)
	if err := s.store.CanTrade(ctx, viewer, account); err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	in, err := body.input()
	if err == nil {
		err = in.Check(s.now())
	}
	if err == nil && body.ISIN != "" && body.PositionID != 0 {
		err = apperr.Invalid("De gegevens kloppen niet.")
	}
	if err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	in.PositionID = body.PositionID
	if in.PositionID == 0 && !s.findISIN(w, r, account, body.ISIN, &in) {
		return
	}
	p, err := s.store.AddTrade(ctx, viewer, account, in, s.now())
	if err != nil {
		s.fail(w, r, err, msgPositionNotFound)
		return
	}
	writeJSON(w, http.StatusCreated, p)
}

// findISIN completes in with the position of an ISIN, or with what the price
// service says of a new one (two calls); false once the answer is written.
func (s *Server) findISIN(w http.ResponseWriter, r *http.Request, account int64, isin string, in *ledger.TradeInput) bool {
	ctx, viewer := r.Context(), viewerOf(r)
	list, err := s.store.Positions(ctx, viewer, account, s.now())
	if err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return false
	}
	if i := slices.IndexFunc(list, func(p ledger.Position) bool { return p.ISIN != nil && *p.ISIN == isin }); i >= 0 {
		in.PositionID = list[i].ID
		return true
	}
	if in.Sell && prices.ValidISIN(isin) {
		s.fail(w, r, ledger.Oversold(in.Date, 0, s.now()), msgAccountNotFound)
		return false
	}
	if !s.pricesReady(w) || s.priceLimited(w, r) {
		return false
	}
	l, err := s.opts.Prices.Lookup(ctx, viewer, isin)
	if err != nil {
		s.pricesFail(w, r, err)
		return false
	}
	if in.Closes, err = s.opts.Prices.Year(ctx, viewer, l.Code); err != nil {
		s.pricesFail(w, r, err)
		return false
	}
	in.Listing = &l
	return true
}

func (s *Server) patchTrade(w http.ResponseWriter, r *http.Request) {
	trade, ok := pathID(w, r, msgTradeNotFound)
	if !ok {
		return
	}
	var body tradeBody
	err := decodeJSON(w, r, &body)
	var in ledger.TradeInput
	if err == nil {
		in, err = body.input()
	}
	if err != nil {
		s.fail(w, r, err, msgTradeNotFound)
		return
	}
	p, err := s.store.UpdateTrade(r.Context(), viewerOf(r), trade, in, s.now())
	if err != nil {
		s.fail(w, r, err, msgTradeNotFound)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

func (s *Server) deleteTrade(w http.ResponseWriter, r *http.Request) {
	trade, ok := pathID(w, r, msgTradeNotFound)
	if !ok {
		return
	}
	if err := s.store.DeleteTrade(r.Context(), viewerOf(r), trade, s.now()); err != nil {
		s.fail(w, r, err, msgTradeNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
