package ledger_test

import (
	"context"
	"errors"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
)

// The payment IBAN (the repayment message): the account's own full IBAN, formatted, for an editor only.
func TestPaymentIBAN(t *testing.T) {
	ctx := context.Background()
	d, s := seeded(t)
	for q, args := range map[string][]any{
		`UPDATE accounts SET iban = 'be68 5390-0754 7034' WHERE id = 4`:                                       nil,
		`UPDATE accounts SET iban = NULL WHERE id = 1`:                                                        nil,
		`UPDATE account_access SET permission = 'read', role = 'member' WHERE account_id = 4 AND user_id = ?`: {partner},
	} {
		if _, err := d.Exec(q, args...); err != nil {
			t.Fatal(err)
		}
	}
	if got, err := s.PaymentIBAN(ctx, bert, 4); err != nil || got == nil || *got != "BE68 5390 0754 7034" {
		t.Errorf("editor: %v %v", got, err)
	}
	if got, err := s.PaymentIBAN(ctx, partner, 4); !errors.Is(err, apperr.ErrForbidden) || got != nil {
		t.Errorf("read-only member: %v %v, want forbidden", got, err)
	}
	if got, err := s.PaymentIBAN(ctx, partner, 1); !errors.Is(err, apperr.ErrNotFound) || got != nil {
		t.Errorf("stranger: %v %v, want not found", got, err)
	}
	if got, err := s.PaymentIBAN(ctx, bert, 1); err != nil || got != nil {
		t.Errorf("account without IBAN: %v %v, want nil", got, err)
	}
}
