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
	msgOtherFields      = "De gegevens kloppen niet."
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
	// tradeBody is a purchase or sale, or the few fields of it that can be typed of one
	// from Saxo: nil is left out.
	tradeBody struct {
		Kind     *string `json:"kind"`
		Date     *string `json:"date"`
		Quantity *int64  `json:"quantity"`
		Price    *int64  `json:"price"`
		Costs    *int64  `json:"costs"`
		Amount   *int64  `json:"amount"`
	}
	postTradeBody struct {
		tradeBody
		ISIN       *string `json:"isin"`
		PositionID *int64  `json:"positionId"`
	}
)

func orZero[T any](v *T) (out T) {
	if v != nil {
		out = *v
	}
	return out
}

// input is a whole purchase or sale: a price or costs left out would otherwise count
// as € 0.
func (b tradeBody) input() (ledger.TradeInput, error) {
	kind := orZero(b.Kind)
	switch {
	case b.Amount != nil: // follows from the price
		return ledger.TradeInput{}, apperr.Invalid(msgOtherFields)
	case kind != "buy" && kind != "sell":
		return ledger.TradeInput{}, apperr.Invalid("Kies aankoop of verkoop.")
	case b.Price == nil || b.Costs == nil:
		return ledger.TradeInput{}, apperr.Invalid("Vul de prijs en de kosten in, ook als ze € 0 zijn.")
	}
	return ledger.TradeInput{Sell: kind == "sell", Date: orZero(b.Date), Quantity: orZero(b.Quantity), Price: *b.Price, Costs: *b.Costs}, nil
}

// difference is the line that settles what Saxo counts more or less, when the body is that.
func (b postTradeBody) difference() (in ledger.DifferenceInput, ok bool) {
	if b.PositionID == nil || b.Quantity == nil || b.Date == nil || b.Amount == nil || b.ISIN != nil || b.Kind != nil || b.Price != nil || b.Costs != nil {
		return in, false
	}
	return ledger.DifferenceInput{PositionID: *b.PositionID, Quantity: *b.Quantity, Date: *b.Date, Amount: *b.Amount}, true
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
// in the daily limit of their key. Nothing is saved without its answer. On an account
// that is linked to Saxo only a difference can be settled.
func (s *Server) postTrade(w http.ResponseWriter, r *http.Request) {
	account, ok := pathID(w, r, msgAccountNotFound)
	if !ok {
		return
	}
	var body postTradeBody
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	ctx, viewer := r.Context(), viewerOf(r)
	if err := s.store.CanTrade(ctx, viewer, account); err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	if d, ok := body.difference(); ok {
		p, err := s.store.AddDifference(ctx, viewer, account, d, s.now())
		if err != nil {
			s.fail(w, r, err, msgPositionNotFound)
			return
		}
		writeJSON(w, http.StatusCreated, p)
		return
	}
	var in ledger.TradeInput
	err := s.store.MayType(ctx, account)
	if err == nil {
		in, err = body.input()
	}
	if err == nil {
		err = in.Check(s.now())
	}
	isin := orZero(body.ISIN)
	in.PositionID = orZero(body.PositionID)
	if err == nil && isin != "" && in.PositionID != 0 {
		err = apperr.Invalid(msgOtherFields)
	}
	if err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	if in.PositionID == 0 && !s.findISIN(w, r, account, isin, &in) {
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

// patchTrade changes what can be typed of a trade: all of a typed one, the costs of one
// from Saxo, and the amount of a "Beginstand" or a difference.
func (s *Server) patchTrade(w http.ResponseWriter, r *http.Request) {
	trade, ok := pathID(w, r, msgTradeNotFound)
	if !ok {
		return
	}
	var body tradeBody
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgTradeNotFound)
		return
	}
	ctx, viewer := r.Context(), viewerOf(r)
	var p ledger.Position
	var err error
	switch {
	case body.Costs != nil && body == tradeBody{Costs: body.Costs}:
		p, err = s.store.SetTradeCosts(ctx, viewer, trade, *body.Costs, s.now())
	case body.Amount != nil && body == tradeBody{Amount: body.Amount}:
		p, err = s.store.SetTradeAmount(ctx, viewer, trade, *body.Amount, s.now())
	default:
		var in ledger.TradeInput
		if in, err = body.input(); err == nil {
			p, err = s.store.UpdateTrade(ctx, viewer, trade, in, s.now())
		}
	}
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

// PUT /api/positions/{id}/price (2.0, docs/api.md): what an ETF or share from Saxo
// follows, by its ISIN, or without one the proposal of GET /api/prices/lookup.
func (s *Server) putPositionPrice(w http.ResponseWriter, r *http.Request) {
	position, ok := pathID(w, r, msgPositionNotFound)
	if !ok {
		return
	}
	var body struct {
		ISIN *string `json:"isin"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgPositionNotFound)
		return
	}
	ctx, viewer := r.Context(), viewerOf(r)
	symbol, err := s.store.BrokerSymbol(ctx, viewer, position)
	if err != nil {
		s.fail(w, r, err, msgPositionNotFound)
		return
	}
	if !s.pricesReady(w) || s.priceLimited(w, r) {
		return
	}
	var l prices.Listing
	if body.ISIN == nil {
		l, ok = s.priceProposal(w, r, symbol)
	} else if l, err = s.opts.Prices.Lookup(ctx, viewer, *body.ISIN); err != nil {
		s.pricesFail(w, r, err)
		ok = false
	}
	if !ok {
		return
	}
	closes, err := s.opts.Prices.Year(ctx, viewer, l.Code)
	if err == nil && len(closes) == 0 {
		err = prices.ErrOffline // no full answer: a "Beginstand" would be worth nothing for good
	}
	if err != nil {
		s.pricesFail(w, r, err)
		return
	}
	p, err := s.store.LinkPrice(ctx, viewer, position, l, closes, s.now())
	if err != nil {
		s.fail(w, r, err, msgPositionNotFound)
		return
	}
	writeJSON(w, http.StatusOK, p)
}
