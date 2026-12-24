package server

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/ai"
	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/till"
)

// Till receipts (1.2, docs/api.md "Receipts"): a PDF on a booked outgoing
// transaction, read locally into lines the user categorises. Every route hangs
// off the transaction, so access is the transaction's. The PDF lives in
// Options.ReceiptDir under a random name and is never served from a public path.

const (
	receiptMax            = 10 << 20 // bytes of one PDF
	receiptBodyMax        = receiptMax + 64<<10
	receiptUploadTimeout  = 2 * time.Minute
	msgReceiptNotFound    = "Kassabon niet gevonden."
	msgReceiptUnavailable = "Kassabonnen zijn nu niet beschikbaar."
	msgNotPDF             = "Dit is geen PDF-bestand."
	msgReceiptFileTooBig  = "Het bestand is groter dan 10 MB."
	msgReceiptBusy        = "Er wordt al een kassabon gelezen. Probeer het over een minuut opnieuw."
	defaultReceiptName    = "kassabon.pdf"
)

var receiptKeyRe = regexp.MustCompile(`^[0-9a-f]{32}\.pdf$`)

func (s *Server) receiptRoutes() {
	m := s.mux
	m.HandleFunc("POST /api/receipts/match", s.postReceiptMatch)
	m.HandleFunc("GET /api/transactions/{id}/receipt", s.getReceipt)
	m.HandleFunc("POST /api/transactions/{id}/receipt", s.postReceipt)
	m.HandleFunc("DELETE /api/transactions/{id}/receipt", s.deleteReceipt)
	m.HandleFunc("GET /api/transactions/{id}/receipt/file", s.getReceiptFile)
	m.HandleFunc("PATCH /api/transactions/{id}/receipt/items/{itemId}", s.patchReceiptItem)
	m.HandleFunc("DELETE /api/transactions/{id}/receipt/items/{itemId}", s.deleteReceiptItem)
	m.HandleFunc("POST /api/transactions/{id}/receipt/items/{itemId}/ai", s.postReceiptItemAI)
	m.HandleFunc("PUT /api/transactions/{id}/receipt/rest", s.putReceiptRest)
	m.HandleFunc("POST /api/transactions/{id}/receipt/apply", s.postReceiptApply)
}

func (s *Server) getReceipt(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgReceiptNotFound)
	if !ok {
		return
	}
	v, err := s.store.Receipt(r.Context(), viewerOf(r), id)
	if err != nil {
		s.fail(w, r, err, msgReceiptNotFound)
		return
	}
	writeJSON(w, http.StatusOK, v)
}

// postReceipt takes one multipart field, "file". Access, the transaction's
// state and "no receipt yet" are checked before the body is read; the PDF is
// stored, read by till, and removed again if anything fails.
func (s *Server) postReceipt(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgReceiptNotFound)
	if !ok {
		return
	}
	viewer := viewerOf(r)
	if err := s.store.CheckReceiptUpload(r.Context(), viewer, id); err != nil {
		s.fail(w, r, err, msgTxNotFound)
		return
	}
	if s.opts.ReceiptDir == "" {
		writeError(w, http.StatusServiceUnavailable, "unavailable", msgReceiptUnavailable)
		return
	}
	if !multipartRequest(w, r) || s.limited(w, r, s.receiptUploads, strconv.FormatInt(viewer, 10), "receipt_upload", viewer) {
		return
	}
	name, data, ok := readReceiptUpload(w, r)
	if !ok {
		return
	}
	sum := sha256.Sum256(data)
	key, path, err := storeReceiptFile(s.opts.ReceiptDir, data)
	if err != nil {
		s.fail(w, r, err, msgTxNotFound)
		return
	}
	parsed, err := s.readReceiptPDF(r.Context(), path)
	if err == nil {
		var v ledger.ReceiptView
		v, err = s.store.CreateReceipt(r.Context(), viewer, id, ledger.NewReceipt{FileKey: key, FileName: name,
			SHA256: hex.EncodeToString(sum[:]), Size: int64(len(data)), Parsed: parsed})
		if err == nil {
			writeJSON(w, http.StatusCreated, v)
			return
		}
	}
	s.removeReceiptFile(path)
	s.receiptFailed(w, r, err)
}

// readReceiptPDF reads a stored PDF with the injected reader or till.Read.
func (s *Server) readReceiptPDF(ctx context.Context, path string) (till.Parsed, error) {
	read := s.opts.ReadPDF
	if read == nil {
		read = till.Read
	}
	return read(ctx, path)
}

// receiptFailed answers what went wrong reading or storing an upload.
func (s *Server) receiptFailed(w http.ResponseWriter, r *http.Request, err error) {
	switch {
	case errors.Is(err, till.ErrBusy):
		writeError(w, http.StatusServiceUnavailable, "unavailable", msgReceiptBusy)
	case errors.Is(err, till.ErrNoReader):
		s.log.Error("receipts: pdftotext is not installed")
		writeError(w, http.StatusServiceUnavailable, "unavailable", msgReceiptUnavailable)
	default:
		s.fail(w, r, err, msgTxNotFound)
	}
}

// postReceiptMatch reads an uploaded PDF without keeping it and lists the
// viewer's transactions it could belong to (docs/api.md "Receipts"). There is no
// transaction to check: access lives in the candidate query, which only reaches
// accounts the viewer may edit.
func (s *Server) postReceiptMatch(w http.ResponseWriter, r *http.Request) {
	viewer := viewerOf(r)
	if s.opts.ReceiptDir == "" {
		writeError(w, http.StatusServiceUnavailable, "unavailable", msgReceiptUnavailable)
		return
	}
	if !multipartRequest(w, r) || s.limited(w, r, s.receiptUploads, strconv.FormatInt(viewer, 10), "receipt_upload", viewer) {
		return
	}
	name, data, ok := readReceiptUpload(w, r)
	if !ok {
		return
	}
	_, path, err := storeReceiptFile(s.opts.ReceiptDir, data)
	if err != nil {
		s.fail(w, r, err, msgTxNotFound)
		return
	}
	parsed, err := s.readReceiptPDF(r.Context(), path)
	s.removeReceiptFile(path) // a temporary file: gone before the answer, whatever came of the read
	var candidates []ledger.ReceiptCandidate
	if err == nil {
		candidates, err = s.store.ReceiptCandidates(r.Context(), viewer, parsed.Total, parsed.Date)
	}
	if err != nil {
		s.receiptFailed(w, r, err)
		return
	}
	var date *string
	if parsed.Date != "" {
		date = &parsed.Date
	}
	writeJSON(w, http.StatusOK, struct {
		FileName   string                    `json:"fileName"`
		Merchant   string                    `json:"merchant"`
		Date       *string                   `json:"date"`
		TotalCents *int64                    `json:"totalCents"`
		Candidates []ledger.ReceiptCandidate `json:"candidates"`
	}{name, parsed.Merchant, date, parsed.Total, candidates})
}

// readReceiptUpload streams the multipart body: one "file" part, a PDF of at
// most 10 MB. It answers the error itself.
func readReceiptUpload(w http.ResponseWriter, r *http.Request) (name string, data []byte, ok bool) {
	rc := http.NewResponseController(w)
	_ = rc.SetReadDeadline(time.Now().Add(receiptUploadTimeout))
	_ = rc.SetWriteDeadline(time.Now().Add(receiptUploadTimeout + 30*time.Second))
	r.Body = http.MaxBytesReader(w, r.Body, receiptBodyMax)
	bad := func(status int, code, msg string) (string, []byte, bool) {
		writeError(w, status, code, msg)
		return "", nil, false
	}
	mr, err := r.MultipartReader()
	if err != nil {
		return bad(http.StatusBadRequest, "invalid", msgBadUpload)
	}
	for {
		part, err := mr.NextPart()
		if err == io.EOF {
			break
		}
		if err != nil {
			if _, big := errors.AsType[*http.MaxBytesError](err); big {
				return bad(http.StatusRequestEntityTooLarge, "too_large", msgReceiptFileTooBig)
			}
			return bad(http.StatusBadRequest, "invalid", msgBadUpload)
		}
		if part.FormName() != "file" || data != nil {
			return bad(http.StatusBadRequest, "invalid", msgBadUpload)
		}
		name = cleanFileName(part.FileName())
		if name == defaultFileName {
			name = defaultReceiptName
		}
		if data, err = io.ReadAll(io.LimitReader(part, receiptMax+1)); err != nil {
			if _, big := errors.AsType[*http.MaxBytesError](err); big {
				return bad(http.StatusRequestEntityTooLarge, "too_large", msgReceiptFileTooBig)
			}
			return bad(http.StatusBadRequest, "invalid", msgBadUpload)
		}
		if len(data) > receiptMax {
			return bad(http.StatusRequestEntityTooLarge, "too_large", msgReceiptFileTooBig)
		}
	}
	if !bytes.HasPrefix(data, []byte("%PDF-")) {
		return bad(http.StatusBadRequest, "invalid", msgNotPDF)
	}
	return name, data, true
}

// storeReceiptFile writes the PDF as <dir>/<random>.pdf (0600 in a 0700
// directory) and answers its key. The name never comes from the upload.
func storeReceiptFile(dir string, data []byte) (key, path string, err error) {
	if err = os.MkdirAll(dir, 0o700); err != nil {
		return "", "", err
	}
	var b [16]byte
	if _, err = rand.Read(b[:]); err != nil {
		return "", "", err
	}
	key = hex.EncodeToString(b[:])
	path = filepath.Join(dir, key+".pdf")
	return key, path, os.WriteFile(path, data, 0o600)
}

// removeReceiptFile deletes a stored PDF; a failure is logged by file key only.
func (s *Server) removeReceiptFile(path string) {
	if err := os.Remove(path); err != nil && !errors.Is(err, os.ErrNotExist) {
		s.log.Error("receipts: a file could not be removed", "key", strings.TrimSuffix(filepath.Base(path), ".pdf"))
	}
}

// getReceiptFile serves the stored PDF to anyone who can see the transaction.
func (s *Server) getReceiptFile(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgReceiptNotFound)
	if !ok {
		return
	}
	key, _, err := s.store.ReceiptFile(r.Context(), viewerOf(r), id)
	if err != nil {
		s.fail(w, r, err, msgReceiptNotFound)
		return
	}
	f, err := os.Open(filepath.Join(s.opts.ReceiptDir, key+".pdf"))
	if err != nil {
		writeError(w, http.StatusNotFound, "not_found", msgReceiptNotFound)
		return
	}
	defer f.Close()
	h := w.Header()
	h.Set("Content-Type", "application/pdf")
	h.Set("Content-Disposition", `inline; filename="`+defaultReceiptName+`"`)
	h.Set("Cache-Control", "no-store")
	http.ServeContent(w, r, "", time.Time{}, f)
}

func (s *Server) deleteReceipt(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgReceiptNotFound)
	if !ok {
		return
	}
	key, err := s.store.DeleteReceipt(r.Context(), viewerOf(r), id)
	if err != nil {
		s.fail(w, r, err, msgReceiptNotFound)
		return
	}
	s.removeReceiptFile(filepath.Join(s.opts.ReceiptDir, key+".pdf"))
	w.WriteHeader(http.StatusNoContent)
}

// itemID reads {itemId}; anything else answers 404.
func itemID(w http.ResponseWriter, r *http.Request) (int64, bool) {
	id, err := strconv.ParseInt(r.PathValue("itemId"), 10, 64)
	if err != nil || id <= 0 {
		writeError(w, http.StatusNotFound, "not_found", msgReceiptNotFound)
		return 0, false
	}
	return id, true
}

// categoryBodyID reads {"categoryId": n | null} (the key is required).
func categoryBodyID(w http.ResponseWriter, r *http.Request, s *Server) (*int64, bool) {
	var body struct {
		CategoryID ledger.Opt[int64] `json:"categoryId"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		s.fail(w, r, err, msgReceiptNotFound)
		return nil, false
	}
	if !body.CategoryID.Set {
		s.fail(w, r, apperr.Invalid("De gegevens kloppen niet."), msgReceiptNotFound)
		return nil, false
	}
	if body.CategoryID.Null {
		return nil, true
	}
	return &body.CategoryID.V, true
}

func (s *Server) patchReceiptItem(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgReceiptNotFound)
	item, ok2 := itemID(w, r)
	if !ok || !ok2 {
		return
	}
	cat, ok := categoryBodyID(w, r, s)
	if !ok {
		return
	}
	v, err := s.store.SetReceiptItemCategory(r.Context(), viewerOf(r), id, item, cat)
	if err != nil {
		s.fail(w, r, err, msgReceiptNotFound)
		return
	}
	writeJSON(w, http.StatusOK, v)
}

// postReceiptItemAI asks the add-on about one line now (1.4.4) and answers the
// line with what it said. It takes no body; an empty JSON object is allowed.
func (s *Server) postReceiptItemAI(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgReceiptNotFound)
	if !ok {
		return
	}
	item, ok := itemID(w, r)
	if !ok {
		return
	}
	if r.ContentLength != 0 {
		if err := decodeJSON(w, r, &struct{}{}); err != nil {
			s.fail(w, r, err, msgReceiptNotFound)
			return
		}
	}
	u, err := s.store.ReceiptAIUnit(r.Context(), viewerOf(r), id, item)
	if err != nil {
		s.fail(w, r, err, msgReceiptNotFound)
		return
	}
	if s.opts.AI == nil {
		s.aiAskFailed(w, r, ai.ErrOff)
		return
	}
	ctx, cancel := context.WithTimeout(r.Context(), aiAskTimeout)
	defer cancel()
	category, _, err := (&ai.Service{Store: s.store, C: s.opts.AI}).Pick(ctx, u)
	if err != nil {
		s.aiAskFailed(w, r, err)
		return
	}
	line, err := s.store.SaveReceiptItemAI(r.Context(), viewerOf(r), id, item, u.Communication, category)
	if err != nil {
		s.fail(w, r, err, msgReceiptNotFound)
		return
	}
	writeJSON(w, http.StatusOK, line)
}

func (s *Server) deleteReceiptItem(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgReceiptNotFound)
	item, ok2 := itemID(w, r)
	if !ok || !ok2 {
		return
	}
	v, err := s.store.DeleteReceiptItem(r.Context(), viewerOf(r), id, item)
	if err != nil {
		s.fail(w, r, err, msgReceiptNotFound)
		return
	}
	writeJSON(w, http.StatusOK, v)
}

func (s *Server) putReceiptRest(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgReceiptNotFound)
	if !ok {
		return
	}
	cat, ok := categoryBodyID(w, r, s)
	if !ok {
		return
	}
	v, err := s.store.SetReceiptRest(r.Context(), viewerOf(r), id, cat)
	if err != nil {
		s.fail(w, r, err, msgReceiptNotFound)
		return
	}
	writeJSON(w, http.StatusOK, v)
}

// postReceiptApply takes no body; an empty JSON object is allowed.
func (s *Server) postReceiptApply(w http.ResponseWriter, r *http.Request) {
	id, ok := pathID(w, r, msgReceiptNotFound)
	if !ok {
		return
	}
	if r.ContentLength != 0 {
		if err := decodeJSON(w, r, &struct{}{}); err != nil {
			s.fail(w, r, err, msgReceiptNotFound)
			return
		}
	}
	t, v, err := s.store.ApplyReceipt(r.Context(), viewerOf(r), id)
	if err != nil {
		s.fail(w, r, err, msgReceiptNotFound)
		return
	}
	writeJSON(w, http.StatusOK, struct {
		Transaction ledger.Transaction `json:"transaction"`
		Receipt     ledger.ReceiptView `json:"receipt"`
	}{t, v})
}

// sweepReceiptFiles removes PDFs without a receipt row: a transaction or
// account that was deleted took its rows with it (cascade) but not its file.
// Run once at start-up, before any upload can be in flight.
func (s *Server) sweepReceiptFiles() {
	if s.opts.ReceiptDir == "" {
		return
	}
	entries, err := os.ReadDir(s.opts.ReceiptDir)
	if err != nil {
		return // no directory yet: nothing was ever uploaded
	}
	keys, err := s.store.ReceiptKeys(context.Background())
	if err != nil {
		s.log.Error("receipts: sweep skipped", "error", err)
		return
	}
	for _, e := range entries {
		if n := e.Name(); receiptKeyRe.MatchString(n) && !keys[strings.TrimSuffix(n, ".pdf")] {
			s.removeReceiptFile(filepath.Join(s.opts.ReceiptDir, n))
		}
	}
}
