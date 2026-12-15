package till

import (
	"bytes"
	"context"
	"errors"
	"os/exec"
	"path/filepath"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
)

// The PDF reader is Poppler's pdftotext, started with an argument list (never
// a shell), a timeout and bounded output, one document at a time.
const (
	readTimeout = 20 * time.Second
	maxText     = 1 << 20 // bytes of text; a till receipt has a few kilobytes
	maxPages    = 10
)

var (
	// ErrBusy: another receipt is being read; the caller answers 503.
	ErrBusy = errors.New("till: reader busy")
	// ErrNoReader: pdftotext is not installed; the caller answers 503.
	ErrNoReader = errors.New("till: no pdf reader")

	slot = make(chan struct{}, 1)
)

// Read extracts the text of the PDF at path and parses it. It reads in
// content-stream order (-raw), which keeps each product with its amounts, and
// falls back to the page layout (-layout) when that finds no lines.
func Read(ctx context.Context, path string) (Parsed, error) {
	select {
	case slot <- struct{}{}:
		defer func() { <-slot }()
	default:
		return Parsed{}, ErrBusy
	}
	bin, err := exec.LookPath("pdftotext")
	if err != nil {
		return Parsed{}, ErrNoReader
	}
	// An absolute path can never start with "-", so pdftotext cannot take it for an option.
	if path, err = filepath.Abs(path); err != nil {
		return Parsed{}, err
	}
	ctx, cancel := context.WithTimeout(ctx, readTimeout)
	defer cancel()
	raw, err := run(ctx, bin, "-raw", path)
	if err != nil {
		return Parsed{}, err
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		return Parsed{}, apperr.Invalid("In deze PDF staat geen leesbare tekst. Een foto of scan van een kassabon werkt niet.")
	}
	p := Parse(string(raw))
	if len(p.Items) == 0 {
		if lay, err := run(ctx, bin, "-layout", path); err == nil {
			if q := Parse(string(lay)); len(q.Items) > 0 {
				p = q
			}
		}
	}
	return p, nil
}

func run(ctx context.Context, bin, mode, path string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, bin, mode, "-enc", "UTF-8", "-nopgbrk", "-l", "10", path, "-")
	out := &capped{max: maxText}
	cmd.Stdout = out
	if err := cmd.Run(); err != nil {
		if out.over {
			return nil, apperr.Invalid("Deze PDF bevat te veel tekst voor een kassabon.")
		}
		return nil, apperr.Invalid("Deze PDF is niet te lezen. Is hij beveiligd of beschadigd?")
	}
	return out.buf.Bytes(), nil
}

// capped keeps at most max bytes and fails the write beyond that, which ends
// the child with a broken pipe.
type capped struct {
	buf  bytes.Buffer
	max  int
	over bool
}

func (c *capped) Write(p []byte) (int, error) {
	if c.buf.Len()+len(p) > c.max {
		c.over = true
		return 0, errors.New("till: output too long")
	}
	return c.buf.Write(p)
}
