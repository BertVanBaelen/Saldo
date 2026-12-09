package mail

import (
	"errors"
	"strconv"
	"strings"
)

// ReceivablesReminderData is the input of ReceivablesReminder (1.1 CLAIM-4, the
// weekly "Openstaande vorderingen" mail). Everything is plain: the notify
// package turns the receivables into names, cents and a short description, so
// this package imports neither ledger nor notify.
type ReceivablesReminderData struct {
	Links
	Total     int64 // cents still owed to the user, over every group
	People    int   // how many different people owe it
	Groups    []ReceivablesGroup
	ActionURL string // "Open Vorderingen"
}

// ReceivablesGroup is the open money of one account; the mail shows the
// account name as a heading row only when it has more than one group.
type ReceivablesGroup struct {
	Account string
	Total   int64
	Lines   []ReceivablesLine
}

// ReceivablesLine is one open share: who owes how much, for what.
type ReceivablesLine struct {
	Person string
	Amount int64
	What   string // "Restaurant De Gans, 2 december"; may be empty
}

// ReceivablesReminder is "Openstaande vorderingen": per person what is still
// owed, with the total and a button to the Vorderingen screen. Saldo sends
// nothing to those people; the footer says so.
func ReceivablesReminder(to string, d ReceivablesReminderData) (Message, error) {
	if d.People < 1 || d.Total < 1 || len(d.Groups) == 0 {
		return Message{}, errors.New("mail: the reminder needs open money")
	}
	// A plain space in the subject: a no-break space only matters in the body.
	subject := "Nog " + strings.ReplaceAll(euro(d.Total), nbsp, " ") + " open bij " + strconv.Itoa(d.People) + plural(d.People, " persoon", " personen")
	var rows []row
	for _, g := range d.Groups {
		if len(d.Groups) > 1 {
			rows = append(rows, row{oneLine(g.Account), euro(g.Total)})
		}
		for _, l := range g.Lines {
			value := euro(l.Amount)
			if what := oneLine(l.What); what != "" {
				value += " · " + what
			}
			rows = append(rows, row{oneLine(l.Person), value})
		}
	}
	l := layout{
		Subject:     subject,
		Preheader:   "Zo staat het ervoor met wat je voorschoot.",
		Kicker:      "Vorderingen",
		Heading:     subject,
		Figure:      euro(d.Total),
		FigureNote:  "nog open bij " + strconv.Itoa(d.People) + plural(d.People, " persoon", " personen"),
		Intro:       "Dit geld heb je voor anderen voorgeschoten en is nog niet terugbetaald.",
		Rows:        rows,
		Note:        "Saldo stuurt zelf niets naar deze personen.",
		Why:         `Je krijgt dit omdat "Openstaande vorderingen" aanstaat voor e-mail, één keer per week zolang er iets openstaat.`,
		BaseURL:     d.BaseURL,
		SettingsURL: d.SettingsURL,
	}
	if d.ActionURL != "" {
		l.Button, l.ButtonURL = "Open Vorderingen", d.ActionURL
	}
	return render(to, l)
}
