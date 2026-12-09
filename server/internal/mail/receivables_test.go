package mail

import (
	"strings"
	"testing"
)

func TestReceivablesReminder(t *testing.T) {
	one := ReceivablesReminderData{Links: noticeLinks, Total: 6500, People: 3, ActionURL: testBase + "/vorderingen", Groups: []ReceivablesGroup{{
		Account: "Zichtrekening", Total: 6500, Lines: []ReceivablesLine{
			{"Anna", 2000, "Restaurant De Gans, 2 december"}, {"Bram", 2500, "Restaurant De Gans, 2 december"}, {"Chris", 2000, "Bioscoop, 5 december"},
		}}}}
	m, err := ReceivablesReminder("bert@example.com", one)
	if err != nil {
		t.Fatal(err)
	}
	want := withFooter(nb(`Saldo · Vorderingen

Nog € 65,00 open bij 3 personen

€~65,00
nog open bij 3 personen

Dit geld heb je voor anderen voorgeschoten en is nog niet terugbetaald.

Anna: €~20,00 · Restaurant De Gans, 2 december
Bram: €~25,00 · Restaurant De Gans, 2 december
Chris: €~20,00 · Bioscoop, 5 december

Open Vorderingen:
https://saldo.example.com/vorderingen

Saldo stuurt zelf niets naar deze personen.
`), `Je krijgt dit omdat "Openstaande vorderingen" aanstaat voor e-mail, één keer per week zolang er iets openstaat.`)
	if m.Text != want {
		t.Errorf("text part:\n%s\nwant:\n%s", m.Text, want)
	}
	if m.Subject != "Nog € 65,00 open bij 3 personen" || m.To != "bert@example.com" {
		t.Errorf("subject %q to %q", m.Subject, m.To)
	}
	inBoth(t, "one account", m, nb("€~65,00"), "Anna", "Bram", "Chris", "Open Vorderingen", "/vorderingen", "Saldo stuurt zelf niets naar deze personen.")
	if strings.Contains(m.Text, "Zichtrekening") {
		t.Error("a single account is not repeated as a heading row")
	}

	// More than one account: a heading row per account with its total, the
	// people under it; the singular for one person.
	two := ReceivablesReminderData{Links: noticeLinks, Total: 3000, People: 1, Groups: []ReceivablesGroup{
		{Account: "Zichtrekening", Total: 2000, Lines: []ReceivablesLine{{"Anna", 2000, "Bioscoop, 5 december"}}},
		{Account: "Gedeelde rekening", Total: 1000, Lines: []ReceivablesLine{{"Anna", 1000, ""}}},
	}}
	m, err = ReceivablesReminder("bert@example.com", two)
	if err != nil {
		t.Fatal(err)
	}
	if m.Subject != "Nog € 30,00 open bij 1 persoon" {
		t.Errorf("subject %q", m.Subject)
	}
	order := nb("Zichtrekening: €~20,00\nAnna: €~20,00 · Bioscoop, 5 december\nGedeelde rekening: €~10,00\nAnna: €~10,00\n")
	if !strings.Contains(m.Text, order) {
		t.Errorf("grouping per account:\n%s", m.Text)
	}
	if strings.Contains(m.Text, "Open Vorderingen") {
		t.Error("a button without an address")
	}

	// A name with markup or a line break stays text.
	hostile := one
	hostile.Groups = []ReceivablesGroup{{Account: "A", Total: 6500, Lines: []ReceivablesLine{{"<b>Anna</b>\nBram", 6500, "<script>x</script>"}}}}
	m, err = ReceivablesReminder("bert@example.com", hostile)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(m.HTML, "<b>Anna") || strings.Contains(m.HTML, "<script>x") {
		t.Error("markup in a name reached the HTML")
	}

	// Nothing open: nothing to render.
	if _, err := ReceivablesReminder("bert@example.com", ReceivablesReminderData{}); err == nil {
		t.Error("a reminder without open money must not render")
	}
}
