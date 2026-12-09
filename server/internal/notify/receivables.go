package notify

import (
	"context"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"time"

	"github.com/BertVanBaelen/Saldo/server/internal/clock"
	"github.com/BertVanBaelen/Saldo/server/internal/ledger"
	"github.com/BertVanBaelen/Saldo/server/internal/mail"
)

// The weekly receivables reminder (1.1 CLAIM-4, plan receivables-implementation-plan.md
// §6): "Openstaande vorderingen", a digest of the money advanced for other
// people that is still open, to every EDITOR of the account it is on.
//
//   - Each user has their own moment: the weekday and quarter-hour they chose in
//     Instellingen (users.receivable_reminder_day and _time, default Monday
//     09:00). The reminder is due at the LATEST such moment at or before now
//     (reminderDue), which may lie in last week, and expires EventExpiry (three
//     days) later: a restart, a failing mailbox or a push held by the quiet
//     hours is a catch-up, after three days the week's reminder is dropped.
//   - The key is "receivables:<Monday of the due's week>", so one log row per
//     user, channel and week: it is not sent twice in a week (not even when the
//     user moves the time) and repeats next week. Once both channel rows (sent
//     or suppressed) exist the user is skipped without building anything, so the
//     15-minute runs of the rest of the week are cheap.
//   - It stops when everything is settled: with nothing open at evaluation no
//     message is built and no row is written. A receivable made after the due
//     moment but inside the three days is therefore still reminded about this
//     week, as the plan has it.
//   - Read-only members get nothing: the receivables come from
//     ledger.OpenReceivablesFor, which only reads accounts the user edits (this
//     is also the edit check right before building; Deliver checks access, not
//     edit).
//   - The push shows the total and the number of people, never a name
//     (lock-screen privacy, as 0.9.2). The e-mail lists the people, per account
//     when there is more than one.
//   - The trigger keeps no notify_runs marker: every user has their own
//     schedule and the log is the memory. Its baseline only records that the
//     trigger exists; no receivable exists before migration 0026.

const receivablesPath = "/vorderingen"

// Defaults of the reminder, the values of migration 0026.
const (
	defaultReminderDay  = 1 // maandag
	defaultReminderTime = "09:00"
)

// reminderUser is a user with at least one receivable on an account they edit,
// and the moment they chose.
type reminderUser struct {
	id   int64
	day  int
	time string
}

// reminderDue is the latest moment at or before now that falls on ISO weekday
// day (1 = maandag .. 7 = zondag) at hour:minute in Brussels, and the date of
// the Monday of its week (the week of the key). Dates are taken at noon and
// moved with AddDate, never by 24 hours, so daylight saving time cannot shift
// the day.
func reminderDue(now time.Time, day, hour, minute int) (time.Time, string) {
	y, m, d := now.In(clock.Brussels).Date()
	date := time.Date(y, m, d, 12, 0, 0, 0, clock.Brussels)
	iso := (int(date.Weekday())+6)%7 + 1
	date = date.AddDate(0, 0, -((iso - day + 7) % 7))
	at := func(date time.Time) time.Time {
		return time.Date(date.Year(), date.Month(), date.Day(), hour, minute, 0, 0, clock.Brussels)
	}
	due := at(date)
	if due.After(now) {
		date = date.AddDate(0, 0, -7)
		due = at(date)
	}
	return due, date.AddDate(0, 0, -(day - 1)).Format(time.DateOnly)
}

// Receivables delivers the weekly reminders that are due at now. One user's
// failure does not stop the others; the next run, 15 minutes later, tries
// again until the reminder expires.
func (s *Service) Receivables(ctx context.Context, now time.Time) error {
	users, err := s.reminderUsers(ctx)
	if err != nil {
		return err
	}
	var errs []error
	for _, u := range users {
		if err := s.receivablesFor(ctx, now, u); err != nil {
			errs = append(errs, fmt.Errorf("user %d: %w", u.id, err))
		}
	}
	return errors.Join(errs...)
}

func (s *Service) receivablesFor(ctx context.Context, now time.Time, u reminderUser) error {
	hour, minute, ok := ParseReminderTime(u.time)
	if !ok { // a value the database accepts but the settings never write
		hour, minute, _ = ParseReminderTime(defaultReminderTime)
	}
	day := u.day
	if day < 1 || day > 7 {
		day = defaultReminderDay
	}
	due, monday := reminderDue(now, day, hour, minute)
	expires := due.Add(EventExpiry)
	if !now.Before(expires) {
		return nil // dropped: the next due moment has another key
	}
	m := Message{User: u.id, Type: TypeReceivables, Key: "receivables:" + monday, Expires: expires}
	if handled, err := s.handled(ctx, m); err != nil || handled {
		return err
	}
	open, err := s.store.OpenReceivablesFor(ctx, u.id)
	if err != nil {
		return err
	}
	msg, ok, err := s.receivablesMessage(ctx, m, open, now)
	if err != nil || !ok {
		return err
	}
	_, err = s.Deliver(ctx, now, msg)
	return err
}

// baselineReceivables is the first run of the trigger: nothing to record.
func (s *Service) baselineReceivables(context.Context, time.Time) error { return nil }

// reminderUsers are the users that hold at least one receivable on an account
// they may edit, in id order, with their chosen day and time.
func (s *Service) reminderUsers(ctx context.Context) ([]reminderUser, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT u.id, u.receivable_reminder_day, u.receivable_reminder_time FROM users u
		WHERE EXISTS (SELECT 1 FROM receivables r JOIN transactions t ON t.id = r.transaction_id
			JOIN account_access aa ON aa.account_id = t.account_id AND aa.user_id = u.id AND aa.permission = 'edit')
		ORDER BY u.id`)
	if err != nil {
		return nil, fmt.Errorf("notify: %w", err)
	}
	defer rows.Close()
	var out []reminderUser
	for rows.Next() {
		var u reminderUser
		if err := rows.Scan(&u.id, &u.day, &u.time); err != nil {
			return nil, fmt.Errorf("notify: %w", err)
		}
		out = append(out, u)
	}
	return out, rows.Err()
}

// receivablesMessage is the user's reminder for the open receivables: the push
// with the total and the number of people, and the e-mail with a line per open
// share. ok is false when nothing is open: no message is built.
func (s *Service) receivablesMessage(ctx context.Context, base Message, open []ledger.Receivable, now time.Time) (Message, bool, error) {
	var total int64
	people := map[int64]bool{}
	var groups []mail.ReceivablesGroup
	at := map[int64]int{} // account id -> index in groups
	year := now.In(clock.Brussels).Year()
	for _, r := range open {
		for _, sh := range r.Shares {
			if sh.State != "open" || sh.Outstanding < 1 {
				continue
			}
			total += sh.Outstanding
			people[sh.Person.ID] = true
			i, seen := at[r.AccountID]
			if !seen {
				name, err := s.accountName(ctx, r.AccountID)
				if err != nil {
					return base, false, err
				}
				i = len(groups)
				at[r.AccountID] = i
				groups = append(groups, mail.ReceivablesGroup{Account: name})
			}
			groups[i].Total += sh.Outstanding
			groups[i].Lines = append(groups[i].Lines, mail.ReceivablesLine{Person: sh.Person.Name, Amount: sh.Outstanding,
				What: receivableWhat(r.Counterparty, r.BookingDate, year)})
		}
	}
	if total < 1 {
		return base, false, nil
	}
	em, err := mail.ReceivablesReminder("", mail.ReceivablesReminderData{Links: s.links(), Total: total, People: len(people),
		Groups: groups, ActionURL: s.abs(receivablesPath)})
	if err != nil {
		return base, false, err
	}
	p := Payload(TypeReceivables, Text{Count: len(people), Amount: total}, Detail)
	p.URL, p.Tag = receivablesPath, "receivables"
	base.Push, base.Email = &p, &em
	return base, true, nil
}

// accountName is the name of an account (the user holds it: the receivable
// was read through their access).
func (s *Service) accountName(ctx context.Context, id int64) (string, error) {
	var name string
	if err := s.db.QueryRowContext(ctx, `SELECT name FROM accounts WHERE id = ?`, id).Scan(&name); err != nil {
		return "", fmt.Errorf("notify: %w", err)
	}
	return name, nil
}

// receivableWhat is "Restaurant De Gans, 2 december" (with the year when it is
// not this year); the counterparty may be empty.
func receivableWhat(counterparty, date string, year int) string {
	when := date
	if t, err := time.Parse(time.DateOnly, date); err == nil {
		when = strconv.Itoa(t.Day()) + " " + ledger.MonthDutch(t.Month())
		if t.Year() != year {
			when += " " + strconv.Itoa(t.Year())
		}
	}
	if counterparty = strings.TrimSpace(counterparty); counterparty != "" {
		return counterparty + ", " + when
	}
	return when
}

// eurCents is an amount in cents with its cents, as the app writes it:
// "€ 65,00", "€ 1.033,47".
func eurCents(cents int64) string {
	sign := ""
	if cents < 0 {
		sign, cents = "−", -cents
	}
	whole := strconv.FormatInt(cents/100, 10)
	var b strings.Builder
	for i, r := range whole {
		if i > 0 && (len(whole)-i)%3 == 0 {
			b.WriteByte('.')
		}
		b.WriteRune(r)
	}
	return fmt.Sprintf("%s€ %s,%02d", sign, b.String(), cents%100)
}
