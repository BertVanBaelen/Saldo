package users

import (
	"context"
	"database/sql"
	"errors"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/db"
)

func TestCheckName(t *testing.T) {
	tests := map[string]string{"  Bert ": "Bert", "Émilie": "Émilie", "": "", "   ": "", "Bert\r\nBcc: x": "", "Ber\tt": ""}
	for in, want := range tests {
		got, err := CheckName(in)
		if got != want || (err == nil) != (want != "") {
			t.Errorf("CheckName(%q) = %q, %v", in, got, err)
		}
	}
	if _, err := CheckName("1234567890123456789012345678901234567890"); err != nil {
		t.Error("40 characters is allowed")
	}
	if _, err := CheckName("12345678901234567890123456789012345678901"); err == nil {
		t.Error("41 characters is too long")
	}
}

func TestInitial(t *testing.T) {
	tests := map[string]string{"Bert": "B", "partner": "P", " émilie": "É", "": "?"}
	for name, want := range tests {
		if got := Initial(name); got != want {
			t.Errorf("Initial(%q) = %q, want %q", name, got, want)
		}
	}
}

func isInvalid(err error) bool {
	var inv *apperr.InvalidError
	return errors.As(err, &inv)
}

func TestTabsCheck(t *testing.T) {
	if err := DefaultTabs().Check(); err != nil {
		t.Errorf("default list: %v", err)
	}
	if d := DefaultTabs(); d.Disabled == nil || len(d.Disabled) != 0 || !slices.Equal(d.Order, TabIDs) {
		t.Errorf("default list: %+v", d)
	}
	bad := map[string]Tabs{
		"five ids":       {Order: []string{"start", "transacties", "overzicht", "planning", "vorderingen"}},
		"duplicate":      {Order: []string{"start", "start", "overzicht", "planning", "vorderingen", "vermogen"}},
		"unknown id":     {Order: []string{"start", "transacties", "overzicht", "planning", "vorderingen", "kassabon"}},
		"start off":      {Order: TabIDs, Disabled: []string{"start"}},
		"disabled twice": {Order: TabIDs, Disabled: []string{"planning", "planning"}},
	}
	for name, tabs := range bad {
		if err := tabs.Check(); !isInvalid(err) {
			t.Errorf("%s: want apperr.Invalid, got %v", name, err)
		}
	}
	if err := (Tabs{Order: TabIDs, Disabled: []string{"vermogen"}}).Check(); err != nil {
		t.Errorf("vermogen off: %v", err)
	}
	err := Tabs{Order: TabIDs, Disabled: []string{"start"}}.Check()
	if want := "Alleen Overzicht, Planning, Vorderingen en Vermogen kunnen uit."; err == nil || !strings.HasSuffix(err.Error(), want) {
		t.Errorf("refusal: %v", err)
	}
}

// twoUsers is a migrated database with the users 1 (Bert) and 2 (Partner).
func twoUsers(t *testing.T) *sql.DB {
	t.Helper()
	d, err := db.Open(filepath.Join(t.TempDir(), "saldo.db"))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if _, err := db.Migrate(context.Background(), d, db.Migrations(), "", nil); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(`INSERT INTO users (id, email, display_name) VALUES (1, 'bert@example.com', 'Bert'), (2, 'partner@example.com', 'Partner')`); err != nil {
		t.Fatal(err)
	}
	return d
}

// A stored list is read forgivingly (strict on write, forgiving on read; the
// same rule as resolveTabs in web/src/app/nav.ts): a later version that adds a
// tab must not turn every stored list into "never chosen".
func TestTabsReadIsForgiving(t *testing.T) {
	ctx := context.Background()
	d := twoUsers(t)
	store := func(text string) {
		t.Helper()
		if _, err := d.Exec(`UPDATE users SET nav_tabs = ? WHERE id = 1`, text); err != nil {
			t.Fatal(err)
		}
	}
	read := func() *Tabs {
		t.Helper()
		_, p, err := Get(ctx, d, 1)
		if err != nil {
			t.Fatal(err)
		}
		return p.Tabs
	}

	// A list of five, from before vermogen: it is appended and on, nothing else changes.
	store(`{"order":["overzicht","start","planning","transacties","vorderingen"]}`)
	want := &Tabs{Order: []string{"overzicht", "start", "planning", "transacties", "vorderingen", "vermogen"}, Disabled: []string{}}
	if got := read(); !reflect.DeepEqual(got, want) {
		t.Errorf("five ids: %+v, want %+v", got, want)
	}

	// Several ids missing: appended in the default order.
	store(`{"order":["planning"],"disabled":null}`)
	want = &Tabs{Order: []string{"planning", "start", "transacties", "overzicht", "vorderingen", "vermogen"}, Disabled: []string{}}
	if got := read(); !reflect.DeepEqual(got, want) {
		t.Errorf("one id: %+v, want %+v", got, want)
	}

	// An unknown id and a duplicate are dropped; start is not a feature, so it cannot be off.
	store(`{"order":["transacties","kassabon","start","transacties","overzicht","planning","vorderingen"],"disabled":["start","planning","planning"]}`)
	want = &Tabs{Order: []string{"transacties", "start", "overzicht", "planning", "vorderingen", "vermogen"}, Disabled: []string{"planning"}}
	if got := read(); !reflect.DeepEqual(got, want) {
		t.Errorf("unknown and duplicate: %+v, want %+v", got, want)
	}

	// Muted notifications stay muted: only the known feature counts, once.
	store(`{"order":["start","transacties","overzicht","planning"],"disabled":["planning","bogus","planning"]}`)
	if got, err := DisabledFeatures(ctx, d, 1); err != nil || !reflect.DeepEqual(got, map[string]bool{"planning": true}) {
		t.Errorf("DisabledFeatures = %v, %v", got, err)
	}

	// Text that is not JSON still reads as never chosen.
	store(`nope`)
	if got := read(); got != nil {
		t.Errorf("unreadable text: %+v", got)
	}
	if got, err := DisabledFeatures(ctx, d, 1); err != nil || len(got) != 0 {
		t.Errorf("DisabledFeatures on unreadable text = %v, %v", got, err)
	}

	// Writes stay strict.
	if _, err := SetPreferences(ctx, d, 1, nil, nil, &Tabs{Order: []string{"start"}}); !isInvalid(err) {
		t.Errorf("a short list on write: %v", err)
	}
}

func TestTabsStored(t *testing.T) {
	ctx := context.Background()
	d := twoUsers(t)

	if _, p, err := Get(ctx, d, 1); err != nil || p.Tabs != nil {
		t.Fatalf("before a choice: %+v, %v", p.Tabs, err)
	}
	want := Tabs{Order: []string{"vorderingen", "planning", "overzicht", "transacties", "start", "vermogen"}, Disabled: []string{"vorderingen"}}
	p, err := SetPreferences(ctx, d, 1, nil, nil, &want)
	if err != nil || !reflect.DeepEqual(p.Tabs, &want) {
		t.Fatalf("SetPreferences: %+v, %v", p.Tabs, err)
	}
	if _, p, _ := Get(ctx, d, 1); !reflect.DeepEqual(p.Tabs, &want) {
		t.Errorf("read back: %+v", p.Tabs)
	}
	if _, p, _ := Get(ctx, d, 2); p.Tabs != nil {
		t.Errorf("the other user: %+v", p.Tabs)
	}

	scope := "gedeeld"
	if p, err := SetPreferences(ctx, d, 1, &scope, nil, nil); err != nil || p.Scope != "gedeeld" || !reflect.DeepEqual(p.Tabs, &want) {
		t.Errorf("scope only: %+v, %v", p, err)
	}

	if got, err := DisabledFeatures(ctx, d, 1); err != nil || !reflect.DeepEqual(got, map[string]bool{"vorderingen": true}) {
		t.Errorf("DisabledFeatures(1) = %v, %v", got, err)
	}
	if got, err := DisabledFeatures(ctx, d, 2); err != nil || len(got) != 0 {
		t.Errorf("DisabledFeatures(2) = %v, %v", got, err)
	}

	// A refused list stores nothing.
	if _, err := SetPreferences(ctx, d, 2, nil, nil, &Tabs{Order: TabIDs, Disabled: []string{"start"}}); !isInvalid(err) {
		t.Errorf("bad list: %v", err)
	}
	if _, p, _ := Get(ctx, d, 2); p.Tabs != nil {
		t.Errorf("bad list was stored: %+v", p.Tabs)
	}

	// A hand edit that is not JSON reads as never chosen (Review Focus 2).
	if _, err := d.Exec(`UPDATE users SET nav_tabs = 'nope' WHERE id = 1`); err != nil {
		t.Fatal(err)
	}
	if _, p, err := Get(ctx, d, 1); err != nil || p.Tabs != nil {
		t.Errorf("unreadable text: %+v, %v", p.Tabs, err)
	}
	if got, err := DisabledFeatures(ctx, d, 1); err != nil || len(got) != 0 {
		t.Errorf("DisabledFeatures on unreadable text = %v, %v", got, err)
	}

	if _, err := SetPreferences(ctx, d, 1, nil, nil, nil); !isInvalid(err) {
		t.Errorf("nothing given: %v", err)
	}
}
