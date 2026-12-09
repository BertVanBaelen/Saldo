package notify

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/apperr"
	"github.com/BertVanBaelen/Saldo/server/internal/clock"
)

// The weekly receivables reminder (1.1 CLAIM-4, plan §6) on the planning world
// of harness_test.go: Wednesday 18 November 2026; Bert (edit) holds the
// personal Zichtrekening (account 1) and, with Partner (edit) and Lezer
// (read-only), the Gedeelde rekening (account 2). The tests drive the
// receivables trigger alone, like the overview tests drive theirs, so planning
// warnings and the cat digest never appear in what they expect.

// The standard story: Bert advanced for Anna, Bram and Chris on his own
// account: € 20,00 + € 25,00 + € 20,00 = € 65,00 open, with 3 people.
const recvSubject = "Nog € 65,00 open bij 3 personen"

// recvTrigger is Run for the receivables trigger alone: its baseline on the
// first call, else the trigger.
func recvTrigger(s *Service, now time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	ctx := context.Background()
	for _, tr := range s.triggers() {
		if tr.name != "receivables" {
			continue
		}
		first, err := s.baseline(ctx, now, tr.name, tr.baseline)
		if err != nil || first {
			return err
		}
		return tr.run(ctx, now)
	}
	return errors.New("no receivables trigger")
}

// recvRun runs the trigger at now and checks what went out.
func (h *harness) recvRun(now time.Time, want ...string) {
	h.t.Helper()
	if err := recvTrigger(h.s, now); err != nil {
		h.t.Fatal(err)
	}
	got := h.take()
	slices.Sort(want)
	if strings.Join(got, "\n") != strings.Join(want, "\n") {
		h.t.Errorf("run at %s:\n got %q\nwant %q", now.Format(time.DateTime), got, want)
	}
}

// recvHarness is the planning world with the reminder chips of all three users
// on for push and e-mail, every reminder on Thursday 18:30, and the trigger's
// baseline already done (a run on Wednesday noon with nothing to remind about).
func recvHarness(t *testing.T) *harness {
	t.Helper()
	h := planningHarness(t)
	for _, u := range []int64{bert, partner, lezer} {
		h.exec(`INSERT INTO notification_prefs (user_id, type, push, email) VALUES (?, 'receivables', 1, 1)`, u)
	}
	h.exec(`UPDATE users SET receivable_reminder_day = 4, receivable_reminder_time = '18:30'`)
	h.recvRun(day(0, 12, 0))
	return h
}

// recvPerson adds a person to an account.
func (h *harness) recvPerson(account int64, name string) int64 {
	h.t.Helper()
	return h.exec(`INSERT INTO receivable_people (account_id, name) VALUES (?, ?)`, account, name)
}

// recvBook adds a booked transaction (negative: out) and returns its id.
func (h *harness) recvBook(account int64, date string, amount int64, counterparty string) int64 {
	h.t.Helper()
	return h.exec(`INSERT INTO transactions (account_id, amount, booking_date, counterparty_name, status, dedupe_key)
		VALUES (?, ?, ?, ?, 'booked', 'recv-' || (SELECT COALESCE(MAX(id), 0) + 1 FROM transactions))`, account, amount, date, counterparty)
}

// recvShare gives a person a share of an anchor (the receivable is made on the
// first share) and returns the share's id.
func (h *harness) recvShare(anchor, person, amount int64) int64 {
	h.t.Helper()
	var recv int64
	if err := h.d.QueryRow(`SELECT id FROM receivables WHERE transaction_id = ?`, anchor).Scan(&recv); err != nil {
		recv = h.exec(`INSERT INTO receivables (transaction_id, split_mode) VALUES (?, 'custom')`, anchor)
	}
	return h.exec(`INSERT INTO receivable_shares (receivable_id, person_id, amount) VALUES (?, ?, ?)`, recv, person, amount)
}

type recvStory struct {
	tx1, tx2                     int64
	anna, bram, chris            int64
	shareAnna, shareBram, shareC int64
}

// recvAnchors books the standard story on Bert's Zichtrekening.
func (h *harness) recvAnchors() recvStory {
	h.t.Helper()
	var s recvStory
	s.anna, s.bram, s.chris = h.recvPerson(a1, "Anna"), h.recvPerson(a1, "Bram"), h.recvPerson(a1, "Chris")
	s.tx1 = h.recvBook(a1, "2026-11-10", -9000, "Restaurant De Gans")
	s.tx2 = h.recvBook(a1, "2026-11-12", -4000, "Bioscoop")
	s.shareAnna, s.shareBram = h.recvShare(s.tx1, s.anna, 2000), h.recvShare(s.tx1, s.bram, 2500)
	s.shareC = h.recvShare(s.tx2, s.chris, 2000)
	return s
}

func (h *harness) recvSent(user int64) int {
	h.t.Helper()
	return h.count(`user_id = ? AND type = 'receivables' AND status = 'sent'`, user)
}

// Due at the chosen day and time and not before; once per week across many
// runs, whatever the user does with the time afterwards; again the next week.
func TestReceivablesDueOncePerWeekAndAgainNextWeek(t *testing.T) {
	h := recvHarness(t)
	h.recvAnchors()
	push, mail := "Bert push: Openstaande vorderingen /vorderingen", "Bert email: "+recvSubject

	// Not before the moment. Wednesday noon and Thursday 18:29 only have last
	// Thursday's moment behind them, which expired three days after it: dropped.
	h.recvRun(day(0, 12, 0))
	h.recvRun(day(1, 8, 0))
	h.recvRun(day(1, 18, 29))
	if n := h.count(`type = 'receivables'`); n != 0 {
		t.Fatalf("%d log rows before the moment", n)
	}
	// At the moment: both channels, to Bert only (nobody else has a receivable).
	h.recvRun(day(1, 18, 30), push, mail)
	if got := h.count(`user_id = ? AND dedupe = 'receivables:2026-11-16' AND status = 'sent'`, bert); got != 2 {
		t.Errorf("%d sent rows with the key of Monday 16 November, want push and e-mail", got)
	}

	// More runs in the same week send nothing, and neither does the time moved
	// to earlier the same day (the same week, the same key) or to later than now
	// (then the moment is last week's, which expired).
	h.recvRun(day(1, 18, 45))
	h.recvRun(day(1, 19, 0))
	h.exec(`UPDATE users SET receivable_reminder_time = '12:00' WHERE id = ?`, bert)
	h.recvRun(day(1, 20, 0))
	h.exec(`UPDATE users SET receivable_reminder_time = '23:45' WHERE id = ?`, bert)
	h.recvRun(day(1, 22, 0))
	h.exec(`UPDATE users SET receivable_reminder_time = '18:30' WHERE id = ?`, bert)
	h.recvRun(day(2, 12, 0))
	h.recvRun(day(4, 20, 0))
	if h.recvSent(bert) != 2 {
		t.Errorf("%d rows sent in the first week", h.recvSent(bert))
	}

	// Monday to Wednesday of the next week: the moment is still last Thursday's.
	h.recvRun(day(5, 9, 0))
	h.recvRun(day(7, 12, 0))
	// The next Thursday, and the one after: a new key, so again, once each.
	h.recvRun(day(8, 18, 29))
	h.recvRun(day(8, 18, 30), push, mail)
	h.recvRun(day(8, 18, 45))
	h.recvRun(day(15, 18, 30), push, mail)
	h.recvRun(day(15, 19, 0))
	for _, key := range []string{"2026-11-16", "2026-11-23", "2026-11-30"} {
		if n := h.count(`user_id = ? AND dedupe = ? AND status = 'sent'`, bert, "receivables:"+key); n != 2 {
			t.Errorf("week of %s: %d sent rows, want 2", key, n)
		}
	}
	if h.recvSent(bert) != 6 {
		t.Errorf("%d rows sent in three weeks", h.recvSent(bert))
	}
	// Nobody else was reminded of Bert's money.
	if n := h.count(`user_id <> ?`, bert); n != 0 {
		t.Errorf("%d log rows of other users", n)
	}
}

// The default is Monday 09:00; the trigger is the one registered right after
// the cat digest and runs through Run like the others (the baseline first).
func TestReceivablesDefaultMondayAndRegistration(t *testing.T) {
	names := []string{}
	for _, tr := range (&Service{}).triggers() {
		names = append(names, tr.name)
	}
	if i := slices.Index(names, "receivables"); i < 1 || names[i-1] != "digest" {
		t.Fatalf("triggers %v: receivables should come right after digest", names)
	}

	h := planningHarness(t)
	h.exec(`INSERT INTO notification_prefs (user_id, type, push, email) VALUES (1, 'receivables', 1, 1)`)
	// The first Run is every trigger's baseline: nothing goes out, whatever is due.
	h.run(day(0, 12, 0))
	// Created after the Monday of that week has expired (Monday 16 + 3 days).
	h.recvAnchors()
	h.run(day(1, 12, 0)) // Thursday: nothing; the next moment is Monday 23 November 09:00
	h.run(day(5, 8, 59))
	h.run(day(5, 9, 0), "Bert push: Openstaande vorderingen /vorderingen", "Bert email: "+recvSubject)
	h.run(day(5, 9, 15))
	h.run(day(12, 9, 0), "Bert push: Openstaande vorderingen /vorderingen", "Bert email: "+recvSubject)
}

// Nothing when everything is settled (paid, forgiven, or repaid by links), and
// the reminder shrinks with a partial repayment.
func TestReceivablesNothingWhenSettled(t *testing.T) {
	h := recvHarness(t)
	s := h.recvAnchors()
	h.exec(`INSERT INTO receivable_settlements (share_id, kind, amount) VALUES (?, 'paid', 2000)`, s.shareAnna)
	h.exec(`INSERT INTO receivable_settlements (share_id, kind, amount) VALUES (?, 'forgiven', 2500)`, s.shareBram)
	incoming := h.recvBook(a1, "2026-11-17", 2000, "Chris")
	h.exec(`INSERT INTO receivable_links (share_id, transaction_id, amount, source) VALUES (?, ?, 2000, 'manual')`, s.shareC, incoming)

	// Everything settled: nothing is built, nothing is logged.
	h.recvRun(day(1, 18, 30))
	h.recvRun(day(1, 18, 45))
	if n := h.count(`type = 'receivables'`); n != 0 {
		t.Fatalf("%d log rows for a settled account", n)
	}

	// Chris' repayment is undone for 5 euro: € 15,00 open, one person, still
	// the same week, so it is sent now (nothing was logged before).
	h.exec(`UPDATE receivable_links SET amount = 500 WHERE share_id = ?`, s.shareC)
	h.recvRun(day(1, 19, 0), "Bert push: Openstaande vorderingen /vorderingen", "Bert email: Nog € 15,00 open bij 1 persoon")
	// Settled again before the next Thursday: nothing, and the week's rows stay.
	h.exec(`INSERT INTO receivable_settlements (share_id, kind, amount) VALUES (?, 'paid', 1500)`, s.shareC)
	h.recvRun(day(8, 18, 30))
	h.recvRun(day(15, 18, 30))
	if n := h.recvSent(bert); n != 2 {
		t.Errorf("%d rows sent, want the 2 of the first week only", n)
	}
}

// Read-only members get nothing; every editor gets their own digest at their
// own moment; downgrading an editor to read-only stops theirs.
func TestReceivablesOnlyEditors(t *testing.T) {
	h := recvHarness(t)
	h.exec(`UPDATE users SET receivable_reminder_day = 5, receivable_reminder_time = '08:00' WHERE id = ?`, partner) // Friday 08:00
	dirk := h.recvPerson(a2, "Dirk")
	h.recvShare(h.recvBook(a2, "2026-11-14", -3000, "Pizzeria"), dirk, 1500)
	mail := "email: Nog € 15,00 open bij 1 persoon"
	push := "push: Openstaande vorderingen /vorderingen"

	h.recvRun(day(1, 18, 30), "Bert "+mail, "Bert "+push)     // Thursday: the manager, who edits
	h.recvRun(day(2, 8, 0), "Partner "+mail, "Partner "+push) // Friday: the other editor, at her own moment
	h.recvRun(day(2, 9, 0))                                   // nothing more
	h.recvRun(day(1, 18, 30))                                 // nor twice
	if n := h.count(`user_id = ?`, lezer); n != 0 {
		t.Errorf("the read-only member has %d log rows", n)
	}
	h.recvRun(day(8, 18, 30), "Bert "+mail, "Bert "+push) // Lezer's moment (Thursday 18:30) is here too: still nothing for him

	// Partner loses edit rights: the next Friday brings nothing for her.
	h.exec(`UPDATE account_access SET permission = 'read' WHERE account_id = ? AND user_id = ?`, a2, partner)
	h.recvRun(day(9, 8, 0))
	if n := h.count(`user_id = ?`, lezer); n != 0 {
		t.Errorf("the read-only member has %d log rows", n)
	}
	if n := h.recvSent(partner); n != 2 {
		t.Errorf("Partner: %d rows sent, want the 2 of the week she could edit", n)
	}
}

// A moment late on Sunday sits in the quiet hours: the e-mail goes at once, the
// push waits for Monday 07:00 and is not sent twice; a catch-up inside three
// days is delivered, one after them is dropped and the next week is on time.
func TestReceivablesQuietHoursAndExpiry(t *testing.T) {
	mail := "Bert email: " + recvSubject
	push := "Bert push: Openstaande vorderingen /vorderingen"

	h := recvHarness(t)
	h.recvAnchors()
	h.exec(`UPDATE users SET receivable_reminder_day = 7, receivable_reminder_time = '23:00' WHERE id = ?`, bert)
	h.recvRun(day(4, 22, 45))
	h.recvRun(day(4, 23, 0), mail) // the push is held by the quiet hours
	h.recvRun(day(4, 23, 30))
	h.recvRun(day(5, 6, 45))
	h.recvRun(day(5, 7, 0), push)
	h.recvRun(day(5, 7, 15))
	if n := h.count(`user_id = ? AND dedupe = 'receivables:2026-11-16' AND status = 'sent'`, bert); n != 2 {
		t.Errorf("%d sent rows for the week of Monday 16 November, want 2", n)
	}

	// A service that was down since Sunday 20:00 catches up inside three days ...
	h = recvHarness(t)
	h.recvAnchors()
	h.exec(`UPDATE users SET receivable_reminder_day = 7, receivable_reminder_time = '20:00' WHERE id = ?`, bert)
	h.recvRun(day(7, 19, 45), "Bert push: Openstaande vorderingen /vorderingen", mail) // Wednesday 25 November, 2 minutes before it expires

	// ... and drops the reminder at the expiry, three days after Sunday 20:00. The next Sunday is on time.
	h = recvHarness(t)
	h.recvAnchors()
	h.exec(`UPDATE users SET receivable_reminder_day = 7, receivable_reminder_time = '20:00' WHERE id = ?`, bert)
	h.recvRun(day(7, 20, 0))
	h.recvRun(day(7, 21, 0))
	h.recvRun(day(10, 12, 0))
	if n := h.count(`type = 'receivables'`); n != 0 {
		t.Fatalf("%d log rows for an expired reminder", n)
	}
	h.recvRun(day(11, 19, 59))
	h.recvRun(day(11, 20, 0), push, mail)
	if n := h.count(`user_id = ? AND dedupe = 'receivables:2026-11-23' AND status = 'sent'`, bert); n != 2 {
		t.Errorf("%d sent rows for the week of Monday 23 November, want 2", n)
	}

	// The first run of the trigger is its baseline: even a due reminder is not sent then.
	h = planningHarness(t)
	h.exec(`INSERT INTO notification_prefs (user_id, type, push, email) VALUES (1, 'receivables', 1, 1)`)
	h.exec(`UPDATE users SET receivable_reminder_day = 4, receivable_reminder_time = '18:30'`)
	h.recvAnchors()
	h.recvRun(day(1, 18, 30))
	h.recvRun(day(1, 18, 45), push, mail)
}

// A channel that is off is a suppressed row, so switching it on later never
// replays the week.
func TestReceivablesChipsOff(t *testing.T) {
	h := recvHarness(t)
	h.recvAnchors()
	h.exec(`UPDATE notification_prefs SET push = 0, email = 1 WHERE user_id = ? AND type = 'receivables'`, bert)
	h.recvRun(day(1, 18, 30), "Bert email: "+recvSubject)
	h.exec(`UPDATE notification_prefs SET push = 1 WHERE user_id = ? AND type = 'receivables'`, bert)
	h.recvRun(day(1, 18, 45))
	h.recvRun(day(8, 18, 30), "Bert push: Openstaande vorderingen /vorderingen", "Bert email: "+recvSubject)
}

// The push shows the total and the number of people, never a name: not of a
// person, a shop or an account; the e-mail lists the people.
func TestReceivablesPushHasNoNames(t *testing.T) {
	Detail = DetailFull
	t.Cleanup(func() { Detail = DetailGeneric })
	h := recvHarness(t)
	h.recvAnchors()
	// A fourth person on a second anchor: 4 people, € 75,00.
	h.recvShare(h.recvBook(a1, "2026-11-15", -2000, "Frituur"), h.recvPerson(a1, "Anna Jans"), 1000)
	if err := recvTrigger(h.s, day(1, 18, 30)); err != nil {
		t.Fatal(err)
	}
	pushes := h.push.Sent()[h.seen:]
	if len(pushes) != 1 {
		t.Fatalf("%d pushes, want 1", len(pushes))
	}
	p := pushes[0].Message
	if p.Title != "Nog € 75,00 open" || p.Body != "Bij 4 personen · tik om te bekijken" || p.URL != "/vorderingen" {
		t.Errorf("push %q / %q at %s", p.Title, p.Body, p.URL)
	}
	for _, name := range []string{"Anna", "Bram", "Chris", "Restaurant", "Bioscoop", "Frituur", "Zichtrekening", "De Gans"} {
		if strings.Contains(p.Title+" "+p.Body, name) {
			t.Errorf("the push names %q: %q / %q", name, p.Title, p.Body)
		}
	}
	h.mail.mu.Lock()
	mails := slices.Clone(h.mail.sent)
	h.mail.mu.Unlock()
	h.take()
	if len(mails) != 1 {
		t.Fatalf("%d e-mails, want 1", len(mails))
	}
	m := mails[0]
	if m.Subject != "Nog € 75,00 open bij 4 personen" || m.To != "bert@example.com" {
		t.Errorf("e-mail %q to %q", m.Subject, m.To)
	}
	for _, want := range []string{"Anna", "Bram", "Chris", "Anna Jans", "Restaurant De Gans, 10 november", "Bioscoop, 12 november",
		"https://saldo.example.com/vorderingen", "Saldo stuurt zelf niets naar deze personen."} {
		if !strings.Contains(m.Text, want) {
			t.Errorf("the e-mail lacks %q:\n%s", want, m.Text)
		}
	}
	// One account: no account heading row.
	if strings.Contains(m.Text, "Zichtrekening") {
		t.Errorf("a single account is named in the e-mail:\n%s", m.Text)
	}

	// The generic level says nothing but the type.
	Detail = DetailGeneric
	h.recvRun(day(8, 18, 30), "Bert push: Openstaande vorderingen /vorderingen", "Bert email: Nog € 75,00 open bij 4 personen")
}

// Two accounts: the e-mail groups the lines per account, the push stays count and total.
func TestReceivablesTwoAccountsInOneMail(t *testing.T) {
	h := recvHarness(t)
	h.recvAnchors()
	h.recvShare(h.recvBook(a2, "2026-11-14", -3000, "Pizzeria"), h.recvPerson(a2, "Anna"), 1500)
	if err := recvTrigger(h.s, day(1, 18, 30)); err != nil {
		t.Fatal(err)
	}
	h.mail.mu.Lock()
	mails := slices.Clone(h.mail.sent)
	h.mail.mu.Unlock()
	h.take()
	// Partner edits the shared account too and gets her own mail, with her one person.
	var bertMail, partnerMail string
	for _, m := range mails {
		switch m.To {
		case "bert@example.com":
			bertMail = m.Subject + "\n" + m.Text
		case "partner@example.com":
			partnerMail = m.Subject
		}
	}
	if len(mails) != 2 || partnerMail != "Nog € 15,00 open bij 1 persoon" || !strings.HasPrefix(bertMail, "Nog € 80,00 open bij 4 personen\n") {
		t.Fatalf("%d e-mails: %q to Bert, %q to Partner", len(mails), bertMail, partnerMail)
	}
	text := strings.ReplaceAll(bertMail, "\u00a0", " ")
	if i, j := strings.Index(text, "Zichtrekening: € 65,00"), strings.Index(text, "Gedeelde rekening: € 15,00"); i < 0 || j < 0 {
		t.Errorf("one heading row per account, with its total:\n%s", text)
	}
	for _, line := range []string{"Anna: € 20,00 · Restaurant De Gans, 10 november", "Bram: € 25,00 · Restaurant De Gans, 10 november",
		"Chris: € 20,00 · Bioscoop, 12 november", "Anna: € 15,00 · Pizzeria, 14 november"} {
		if !strings.Contains(text, line) {
			t.Errorf("the e-mail lacks %q:\n%s", line, text)
		}
	}
}

// reminderDue is the latest chosen moment at or before now, and the Monday of its week.
func TestReminderDue(t *testing.T) {
	at := func(y int, m time.Month, d, h, min int) time.Time {
		return time.Date(y, m, d, h, min, 0, 0, clock.Brussels)
	}
	for _, c := range []struct {
		what      string
		now       time.Time
		day, h, m int
		due       time.Time
		monday    string
	}{
		{"on the moment", at(2026, 11, 19, 18, 30), 4, 18, 30, at(2026, 11, 19, 18, 30), "2026-11-16"},
		{"a minute before it", at(2026, 11, 19, 18, 29), 4, 18, 30, at(2026, 11, 12, 18, 30), "2026-11-09"},
		{"Monday morning before 09:00", at(2026, 11, 23, 8, 59), 1, 9, 0, at(2026, 11, 16, 9, 0), "2026-11-16"},
		{"Monday at 09:00", at(2026, 11, 23, 9, 0), 1, 9, 0, at(2026, 11, 23, 9, 0), "2026-11-23"},
		{"the end of Sunday, for Monday", at(2026, 11, 22, 23, 59), 1, 9, 0, at(2026, 11, 16, 9, 0), "2026-11-16"},
		{"Sunday, the same week as its Monday", at(2026, 11, 22, 20, 0), 7, 20, 0, at(2026, 11, 22, 20, 0), "2026-11-16"},
		{"Monday after Sunday's moment", at(2026, 11, 23, 0, 30), 7, 20, 0, at(2026, 11, 22, 20, 0), "2026-11-16"},
		{"midnight", at(2026, 11, 18, 0, 0), 3, 0, 0, at(2026, 11, 18, 0, 0), "2026-11-16"},
		{"a month boundary", at(2026, 12, 1, 7, 0), 5, 8, 15, at(2026, 11, 27, 8, 15), "2026-11-23"},
		{"a year boundary", at(2027, 1, 1, 12, 0), 1, 9, 0, at(2026, 12, 28, 9, 0), "2026-12-28"},
		{"after the clocks went back", at(2026, 10, 26, 10, 0), 7, 20, 0, at(2026, 10, 25, 20, 0), "2026-10-19"},
		{"across the end of daylight saving time", at(2026, 10, 26, 8, 0), 1, 9, 0, at(2026, 10, 19, 9, 0), "2026-10-19"},
		{"after the clocks went forward", at(2027, 3, 29, 8, 0), 7, 12, 0, at(2027, 3, 28, 12, 0), "2027-03-22"},
		{"across the start of daylight saving time", at(2027, 3, 29, 9, 0), 1, 9, 0, at(2027, 3, 29, 9, 0), "2027-03-29"},
		{"a UTC clock", time.Date(2026, 11, 19, 17, 30, 0, 0, time.UTC), 4, 18, 30, at(2026, 11, 19, 18, 30), "2026-11-16"},
	} {
		due, monday := reminderDue(c.now, c.day, c.h, c.m)
		if !due.Equal(c.due) || monday != c.monday {
			t.Errorf("%s: due %s, Monday %s; want %s, %s", c.what, due.Format(time.DateTime+" MST"), monday, c.due.Format(time.DateTime+" MST"), c.monday)
		}
		if due.After(c.now) || c.now.Sub(due) >= 7*25*time.Hour {
			t.Errorf("%s: %s is not the latest moment at or before %s", c.what, due, c.now)
		}
	}
}

// The quarter-hour rule and the weekday are Go's: the database only checks the
// shape of the time.
func TestReminderTimeValidation(t *testing.T) {
	for _, ok := range []string{"00:00", "00:15", "09:00", "12:30", "18:45", "23:45"} {
		h, m, valid := ParseReminderTime(ok)
		if !valid || ok != strings.Join([]string{twoDigits(h), twoDigits(m)}, ":") {
			t.Errorf("%q refused or misread: %d %d %v", ok, h, m, valid)
		}
	}
	for _, bad := range []string{"", "9:00", "09:5", "09:10", "09:01", "09:59", "09:60", "09:75", "09:99", "24:00", "25:15", "23:46", "09:00:00",
		" 09:00", "09:00 ", "ab:cd", "0900", "09-00", "09.00", "+9:00", "-1:00", "９:00", "09:0\n"} {
		if _, _, valid := ParseReminderTime(bad); valid {
			t.Errorf("%q accepted", bad)
		}
	}

	ctx := context.Background()
	d := settingsDB(t)
	if s, err := LoadSettings(ctx, d, 1); err != nil || s.ReminderDay != 1 || s.ReminderTime != "09:00" {
		t.Fatalf("defaults: %+v, %v", s, err)
	}
	// Day and time together, each alone, and nothing at all.
	for _, c := range []struct {
		patch SettingsPatch
		day   int
		time  string
	}{
		{SettingsPatch{ReminderDay: settingsPtr(7), ReminderTime: settingsPtr("23:45")}, 7, "23:45"},
		{SettingsPatch{ReminderTime: settingsPtr("00:15")}, 7, "00:15"},
		{SettingsPatch{ReminderDay: settingsPtr(2)}, 2, "00:15"},
		{SettingsPatch{Lookahead: settingsPtr(6)}, 2, "00:15"},
	} {
		if err := UpdateSettings(ctx, d, 1, c.patch); err != nil {
			t.Fatalf("%+v: %v", c.patch, err)
		}
		if s, _ := LoadSettings(ctx, d, 1); s.ReminderDay != c.day || s.ReminderTime != c.time {
			t.Errorf("after %+v: %d %q, want %d %q", c.patch, s.ReminderDay, s.ReminderTime, c.day, c.time)
		}
	}
	if o, _ := LoadSettings(ctx, d, 2); o.ReminderDay != 1 || o.ReminderTime != "09:00" {
		t.Errorf("another user changed: %+v", o)
	}

	// An invalid patch changes nothing, and names the first thing wrong: the
	// look-ahead, the day, the time, then the types.
	for name, c := range map[string]struct {
		patch SettingsPatch
		msg   string
	}{
		"day 0":            {SettingsPatch{ReminderDay: settingsPtr(0)}, "Kies een dag van de week."},
		"day 8":            {SettingsPatch{ReminderDay: settingsPtr(8)}, "Kies een dag van de week."},
		"time 09:10":       {SettingsPatch{ReminderTime: settingsPtr("09:10")}, "Kies een tijdstip per kwartier."},
		"time 24:00":       {SettingsPatch{ReminderTime: settingsPtr("24:00")}, "Kies een tijdstip per kwartier."},
		"day and time":     {SettingsPatch{ReminderDay: settingsPtr(9), ReminderTime: settingsPtr("9:00")}, "Kies een dag van de week."},
		"valid day, bad t": {SettingsPatch{ReminderDay: settingsPtr(3), ReminderTime: settingsPtr("12:10")}, "Kies een tijdstip per kwartier."},
		"look-ahead first": {SettingsPatch{Lookahead: settingsPtr(2), ReminderDay: settingsPtr(9)}, "Kies 1, 3 of 6 maanden."},
		"before the types": {SettingsPatch{ReminderTime: settingsPtr("12:10"), Types: map[string]PrefPatch{"toestel": {Push: settingsPtr(true)}}}, "Kies een tijdstip per kwartier."},
	} {
		err := UpdateSettings(ctx, d, 1, c.patch)
		var inv *apperr.InvalidError
		if !errors.As(err, &inv) || inv.Message != c.msg {
			t.Errorf("%s: %v, want invalid %q", name, err, c.msg)
		}
	}
	if s, _ := LoadSettings(ctx, d, 1); s.ReminderDay != 2 || s.ReminderTime != "00:15" || s.Lookahead != 6 {
		t.Errorf("an invalid patch changed something: %+v", s)
	}
	if err := UpdateSettings(ctx, d, 99, SettingsPatch{ReminderDay: settingsPtr(1)}); !errors.Is(err, apperr.ErrNotFound) {
		t.Errorf("a missing user: %v", err)
	}
}

func twoDigits(n int) string {
	return string(rune('0'+n/10)) + string(rune('0'+n%10))
}

// The push text of the type at both levels: the full one has the amount and the
// count and no other field; the generic one nothing but the title.
func TestReceivablesPayload(t *testing.T) {
	d := Text{Account: "Zichtrekening", Bank: "Argenta", Who: "Anna", Device: "Safari", Month: "februari", Amount: 6500, Count: 3}
	for _, c := range []struct {
		d           Text
		detail      string
		title, body string
	}{
		{d, DetailFull, "Nog € 65,00 open", "Bij 3 personen · tik om te bekijken"},
		{Text{Amount: 100_000_50, Count: 1}, DetailFull, "Nog € 100.000,50 open", "Bij 1 persoon · tik om te bekijken"},
		{Text{Amount: 5, Count: 2}, DetailFull, "Nog € 0,05 open", "Bij 2 personen · tik om te bekijken"},
		{d, DetailGeneric, "Openstaande vorderingen", Line},
	} {
		p := Payload(TypeReceivables, c.d, c.detail)
		if p.Title != c.title || p.Body != c.body || p.Tone != "info" {
			t.Errorf("%s: %q / %q (%s), want %q / %q", c.detail, p.Title, p.Body, p.Tone, c.title, c.body)
		}
		for _, leak := range []string{d.Account, d.Bank, d.Who, d.Device, "februari"} {
			if strings.Contains(p.Title+p.Body, leak) {
				t.Errorf("%s push leaks %q", c.detail, leak)
			}
		}
	}
	if got := eurCents(-103347); got != "−€ 1.033,47" {
		t.Errorf("eurCents negative: %q", got)
	}
	if got := receivableWhat("", "2026-11-10", 2026); got != "10 november" {
		t.Errorf("no counterparty: %q", got)
	}
	if got := receivableWhat("  Bioscoop ", "2025-12-02", 2026); got != "Bioscoop, 2 december 2025" {
		t.Errorf("last year: %q", got)
	}
}
