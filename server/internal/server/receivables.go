package server

import (
	"net/http"
	"slices"
	"strconv"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
)

// Receivables (Vorderingen, 1.1-5, docs/api.md "Receivables (1.1)"): money
// advanced for other people on a booked outgoing row (the anchor), the people
// per account, repayments linked to their shares, and shares settled as paid or
// forgiven. The rules, the derivation and the checks live in ledger/receivables.go
// and ledger/receivable_match.go; the handlers only read the request. Members
// read, editors write: a hidden account, row, share, link or person answers the
// not-found message of its route before anything else is looked at.

const (
	msgPersonNotFound        = "Persoon niet gevonden."
	msgReceivableNotFound    = "Voorschot niet gevonden."
	msgRepaymentNotFound     = "Terugbetaling niet gevonden."
	msgReceivableLinkMissing = "Koppeling niet gevonden."
)

func (s *Server) receivableRoutes() {
	m := s.mux
	m.HandleFunc("GET /api/accounts/{id}/receivable-people", s.getReceivablePeople)
	m.HandleFunc("POST /api/accounts/{id}/receivable-people", s.postReceivablePerson)
	m.HandleFunc("PATCH /api/accounts/{id}/receivable-people/{personId}", s.patchReceivablePerson)
	m.HandleFunc("DELETE /api/accounts/{id}/receivable-people/{personId}", s.deleteReceivablePerson)
	m.HandleFunc("DELETE /api/accounts/{id}/receivable-people/{personId}/senders/{senderId}", s.deleteReceivableSender)
	m.HandleFunc("GET /api/accounts/{id}/payment-iban", s.getPaymentIBAN)
	m.HandleFunc("GET /api/receivables", s.getReceivables)
	m.HandleFunc("GET /api/transactions/{id}/receivable", s.getReceivable)
	m.HandleFunc("PUT /api/transactions/{id}/receivable", s.putReceivable)
	m.HandleFunc("DELETE /api/transactions/{id}/receivable", s.deleteReceivable)
	m.HandleFunc("PUT /api/receivable-shares/{id}/settlement", s.putSettlement)
	m.HandleFunc("DELETE /api/receivable-shares/{id}/settlement", s.deleteSettlement)
	m.HandleFunc("GET /api/receivable-shares/{id}/candidates", s.getRepaymentCandidates)
	m.HandleFunc("POST /api/receivable-links", s.postReceivableLinks)
	m.HandleFunc("DELETE /api/receivable-links/{id}", s.deleteReceivableLink)
	m.HandleFunc("POST /api/receivable-rejections", s.postReceivableRejection)
}

// getPaymentIBAN answers the full IBAN of the account, for the repayment
// message: the one deliberate exception to "IBANs are always masked"
// (docs/api.md). Editors only (read-only 403, hidden the 404 of a missing
// account); not cached, not audited, never logged.
func (s *Server) getPaymentIBAN(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgAccountNotFound)
	if !ok {
		return
	}
	iban, err := s.store.PaymentIBAN(r.Context(), viewerOf(r), id)
	if err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	writeJSON(w, http.StatusOK, map[string]*string{"iban": iban})
}

// personPath reads {id} (the account) and {personId}; anything else answers the
// 404 of a missing person.
func personPath(w http.ResponseWriter, r *http.Request) (account, person int64, ok bool) {
	account, ok = pathID(w, r, msgPersonNotFound)
	if !ok {
		return 0, 0, false
	}
	person, err := strconv.ParseInt(r.PathValue("personId"), 10, 64)
	if err != nil || person <= 0 {
		writeError(w, http.StatusNotFound, "not_found", msgPersonNotFound)
		return 0, 0, false
	}
	return account, person, true
}

func (s *Server) getReceivablePeople(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgAccountNotFound)
	if !ok {
		return
	}
	people, err := s.store.People(r.Context(), viewerOf(r), id)
	if err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	if people == nil {
		people = []ledger.Person{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"people": people})
}

func (s *Server) postReceivablePerson(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgAccountNotFound)
	if !ok {
		return
	}
	var body ledger.PersonInput
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	p, err := s.store.AddPerson(r.Context(), viewerOf(r), id, body)
	if err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	writeJSON(w, http.StatusCreated, p)
}

// patchReceivablePerson merges the fields that are present onto the stored
// person (`null` clears a phone or an e-mail; a name cannot be cleared) and
// saves the result: the store replaces all three fields.
func (s *Server) patchReceivablePerson(w http.ResponseWriter, r *http.Request) {
	account, person, ok := personPath(w, r)
	if !ok {
		return
	}
	var body struct {
		Name  ledger.Opt[string] `json:"name"`
		Phone ledger.Opt[string] `json:"phone"`
		Email ledger.Opt[string] `json:"email"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgPersonNotFound)
		return
	}
	viewer := viewerOf(r)
	people, err := s.store.People(r.Context(), viewer, account)
	if err != nil {
		s.fail(w, r, err, msgPersonNotFound)
		return
	}
	i := slices.IndexFunc(people, func(p ledger.Person) bool { return p.ID == person })
	if i < 0 {
		s.fail(w, r, apperr.ErrNotFound, msgPersonNotFound)
		return
	}
	in := ledger.PersonInput{Name: people[i].Name, Phone: people[i].Phone, Email: people[i].Email}
	if body.Name.Set {
		if body.Name.Null {
			s.fail(w, r, apperr.Invalid("Geef een naam van 1 tot 60 tekens."), msgPersonNotFound)
			return
		}
		in.Name = body.Name.V
	}
	if body.Phone.Set {
		in.Phone = optionalText(body.Phone)
	}
	if body.Email.Set {
		in.Email = optionalText(body.Email)
	}
	p, err := s.store.UpdatePerson(r.Context(), viewer, account, person, in)
	if err != nil {
		s.fail(w, r, err, msgPersonNotFound)
		return
	}
	writeJSON(w, http.StatusOK, p)
}

// optionalText is the value of a field that was sent: nil for `null`.
func optionalText(o ledger.Opt[string]) *string {
	if o.Null {
		return nil
	}
	return &o.V
}

func (s *Server) deleteReceivablePerson(w http.ResponseWriter, r *http.Request) {
	account, person, ok := personPath(w, r)
	if !ok {
		return
	}
	if err := s.store.RemovePerson(r.Context(), viewerOf(r), account, person); err != nil {
		s.fail(w, r, err, msgPersonNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// deleteReceivableSender forgets a learned sender of a person ("Vergeten"). The
// sender must be one of that person's: another person's, or a missing one, is a
// missing sender.
func (s *Server) deleteReceivableSender(w http.ResponseWriter, r *http.Request) {
	account, person, ok := personPath(w, r)
	if !ok {
		return
	}
	sender, err := strconv.ParseInt(r.PathValue("senderId"), 10, 64)
	if err != nil || sender <= 0 {
		writeError(w, http.StatusNotFound, "not_found", msgSenderNotFound)
		return
	}
	viewer := viewerOf(r)
	people, err := s.store.People(r.Context(), viewer, account)
	if err != nil {
		s.fail(w, r, err, msgSenderNotFound)
		return
	}
	i := slices.IndexFunc(people, func(p ledger.Person) bool { return p.ID == person })
	if i < 0 || !slices.ContainsFunc(people[i].Senders, func(x ledger.PersonSender) bool { return x.ID == sender }) {
		s.fail(w, r, apperr.ErrNotFound, msgSenderNotFound)
		return
	}
	if err := s.store.ForgetSender(r.Context(), viewer, account, sender); err != nil {
		s.fail(w, r, err, msgSenderNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// receivableTotals sums the answered receivables, in positive cents.
type receivableTotals struct {
	Owed        int64 `json:"owed"`
	Linked      int64 `json:"linked"`
	Paid        int64 `json:"paid"`
	Forgiven    int64 `json:"forgiven"`
	Outstanding int64 `json:"outstanding"`
}

// getReceivables answers the receivables of a scope or account (state open by
// default: only those with money outstanding; all: every one), the repayment
// proposals of the accounts the viewer edits and the totals of the receivables
// answered.
func (s *Server) getReceivables(w http.ResponseWriter, r *http.Request) {
	v := r.URL.Query()
	q := ledger.ReceivableQuery{Scope: v.Get("scope")}
	if raw := v.Get("account"); raw != "" {
		id, err := strconv.ParseInt(raw, 10, 64)
		if err != nil || id <= 0 {
			writeError(w, http.StatusNotFound, "not_found", msgAccountNotFound)
			return
		}
		q.AccountID = id
	}
	switch v.Get("state") {
	case "", "open":
		q.Open = true
	case "all":
	default:
		writeError(w, http.StatusBadRequest, "invalid", "Kies open of alles.")
		return
	}
	viewer := viewerOf(r)
	list, err := s.store.Receivables(r.Context(), viewer, q)
	if err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	if list == nil {
		list = []ledger.Receivable{}
	}
	proposals, err := s.store.Proposals(r.Context(), viewer, q.Scope, q.AccountID)
	if err != nil {
		s.fail(w, r, err, msgAccountNotFound)
		return
	}
	if proposals == nil {
		proposals = []ledger.Proposal{}
	}
	var totals receivableTotals
	for _, rc := range list {
		totals.Owed += rc.Owed
		totals.Linked += rc.Linked
		totals.Paid += rc.Paid
		totals.Forgiven += rc.Forgiven
		totals.Outstanding += rc.Outstanding
	}
	writeJSON(w, http.StatusOK, map[string]any{"receivables": list, "proposals": proposals, "totals": totals})
}

func (s *Server) getReceivable(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgReceivableNotFound)
	if !ok {
		return
	}
	rc, err := s.store.ReceivableOf(r.Context(), viewerOf(r), id)
	if err != nil {
		s.fail(w, r, err, msgReceivableNotFound)
		return
	}
	writeJSON(w, http.StatusOK, rc)
}

// putReceivable creates or replaces the receivable of a booked outgoing row.
// The server derives everything from the shares: there is no "repayable" field.
func (s *Server) putReceivable(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgTxNotFound)
	if !ok {
		return
	}
	var body ledger.ReceivableInput
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgTxNotFound)
		return
	}
	rc, err := s.store.SetReceivable(r.Context(), viewerOf(r), id, body)
	if err != nil {
		s.fail(w, r, err, msgTxNotFound)
		return
	}
	writeJSON(w, http.StatusOK, rc)
}

func (s *Server) deleteReceivable(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgReceivableNotFound)
	if !ok {
		return
	}
	if err := s.store.RemoveReceivable(r.Context(), viewerOf(r), id); err != nil {
		s.fail(w, r, err, msgReceivableNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) putSettlement(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgReceivableNotFound)
	if !ok {
		return
	}
	var body struct {
		Kind string `json:"kind"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgReceivableNotFound)
		return
	}
	rc, err := s.store.Settle(r.Context(), viewerOf(r), id, body.Kind)
	if err != nil {
		s.fail(w, r, err, msgReceivableNotFound)
		return
	}
	writeJSON(w, http.StatusOK, rc)
}

func (s *Server) deleteSettlement(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgReceivableNotFound)
	if !ok {
		return
	}
	rc, err := s.store.Unsettle(r.Context(), viewerOf(r), id)
	if err != nil {
		s.fail(w, r, err, msgReceivableNotFound)
		return
	}
	writeJSON(w, http.StatusOK, rc)
}

func (s *Server) getRepaymentCandidates(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgReceivableNotFound)
	if !ok {
		return
	}
	items, err := s.store.RepaymentCandidates(r.Context(), viewerOf(r), id)
	if err != nil {
		s.fail(w, r, err, msgReceivableNotFound)
		return
	}
	if items == nil {
		items = []ledger.Candidate{}
	}
	writeJSON(w, http.StatusOK, map[string]any{"items": items})
}

// postReceivableLinks allocates cents of one incoming booked row to shares and
// answers every receivable it touched.
func (s *Server) postReceivableLinks(w http.ResponseWriter, r *http.Request) {
	var body struct {
		TransactionID int64              `json:"transactionId"`
		Links         []ledger.LinkInput `json:"links"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgRepaymentNotFound)
		return
	}
	list, err := s.store.Link(r.Context(), viewerOf(r), body.TransactionID, body.Links)
	if err != nil {
		s.fail(w, r, err, msgRepaymentNotFound)
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"receivables": list})
}

func (s *Server) deleteReceivableLink(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgReceivableLinkMissing)
	if !ok {
		return
	}
	rc, err := s.store.Unlink(r.Context(), viewerOf(r), id)
	if err != nil {
		s.fail(w, r, err, msgReceivableLinkMissing)
		return
	}
	writeJSON(w, http.StatusOK, rc)
}

// postReceivableRejection is "Nee" on a proposal: the pair is never proposed or
// linked automatically again.
func (s *Server) postReceivableRejection(w http.ResponseWriter, r *http.Request) {
	var body struct {
		TransactionID int64 `json:"transactionId"`
		ShareID       int64 `json:"shareId"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgRepaymentNotFound)
		return
	}
	if err := s.store.Reject(r.Context(), viewerOf(r), body.ShareID, body.TransactionID); err != nil {
		s.fail(w, r, err, msgRepaymentNotFound)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}
