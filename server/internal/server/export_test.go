package server

import (
	"archive/zip"
	"encoding/json"
	"io"
	"strings"
	"testing"
)

func TestBudgetExportIncludesMonthlyExtras(t *testing.T) {
	p := newPair(t)
	for _, c := range []struct {
		as   func(string, string, string) response
		body string
	}{
		{p.bert, `{"accountId":1,"categoryId":2,"month":"2026-12","amount":20000}`},
		{p.partner, `{"accountId":5,"categoryId":2,"month":"2026-12","amount":246004}`},
	} {
		if r := c.as("PUT", "/api/planning/budget-extras", c.body); r.status != 200 {
			t.Fatalf("extra: %d %s", r.status, r.body)
		}
	}
	js := p.bert("GET", "/api/export?format=json&parts=budgets", "")
	if js.status != 200 {
		t.Fatalf("export: %d %s", js.status, js.body)
	}
	out := decode[map[string]json.RawMessage](t, js.body)
	equalJSON(t, string(out["budgetExtras"]), `[{"accountId":1,"categoryId":2,"month":"2026-12","amount":20000}]`)
	if len(decode[[]map[string]any](t, string(out["budgets"]))) == 0 || strings.Contains(js.body, "246004") {
		t.Errorf("missing base budgets or leaked extra: %s", js.body)
	}
	files := unzip(t, p.bert("GET", "/api/export?format=csv&parts=budgets", "").body)
	if len(files) != 2 || !strings.Contains(files["budgetExtras.csv"], "1;2;2026-12;20000") || strings.Contains(files["budgetExtras.csv"], "246004") {
		t.Errorf("budget export files: %v", files)
	}
}

// The part "accounts" has the own money of the balances, and what was bought and sold (2.0), of the viewer only.
func TestExportPositionsAndTrades(t *testing.T) {
	e, etfs := tradeEnv(t)
	fund := e.addWealth(`{"name":"Fonds","type":"investment","tracking":"total"}`, `{"balance":120000,"ownIn":100000,"date":"2026-08-01"}`, `{"balance":120500,"date":"2026-09-01"}`)
	e.trade(etfs, `{"isin":"`+priceISIN+`","kind":"buy","date":"2026-02-02","quantity":2500000,"price":1000000,"costs":295}`)
	p := e.trade(etfs, `{"isin":"`+priceISIN+`","kind":"sell","date":"2026-03-03","quantity":500000,"price":1200000,"costs":100}`)
	account, position := id(etfs), id(p.ID)
	buy, sell := id(p.Trades[0].ID), id(p.Trades[1].ID)

	const path = "/api/export?parts=accounts&format="
	js := decode[map[string]json.RawMessage](t, e.getOK(path+"json"))
	equalJSON(t, string(js["balances"]), `[{"accountId":`+id(fund)+`,"date":"2026-08-01","balance":120000,"origin":"manual","ownIn":100000},
		{"accountId":`+id(fund)+`,"date":"2026-09-01","balance":120500,"origin":"manual","ownIn":null}]`)
	// 2 pieces at € 118,40; in 25000 + 295 - (6000 - 100)
	equalJSON(t, string(js["positions"]), `[{"accountId":`+account+`,"id":`+position+`,"isin":"XS0000000009","name":"Fonds Wereld","exchange":"Euronext Amsterdam",
		"quantity":2000000,"price":1184000,"priceDate":"2026-11-17","closeDate":"2026-11-17","value":23680,"own":19395,"growth":4285,"percentTenths":169,"priced":true,"brokerQuantity":null,"oversold":null}]`)
	equalJSON(t, string(js["trades"]), `[
		{"accountId":`+account+`,"positionId":`+position+`,"name":"Fonds Wereld","id":`+buy+`,"kind":"buy","date":"2026-02-02","quantity":2500000,"price":1000000,"amount":25000,"costs":295,"origin":"typed"},
		{"accountId":`+account+`,"positionId":`+position+`,"name":"Fonds Wereld","id":`+sell+`,"kind":"sell","date":"2026-03-03","quantity":500000,"price":1200000,"amount":6000,"costs":100,"origin":"typed"}]`)

	files := unzip(t, e.getOK(path+"csv"))
	const bom = "\xEF\xBB\xBF"
	for name, want := range map[string]string{
		"balances.csv": bom + "accountId;date;balance;origin;ownIn\r\n" + id(fund) + ";2026-08-01;120000;manual;100000\r\n" + id(fund) + ";2026-09-01;120500;manual;\r\n",
		"positions.csv": bom + "accountId;id;isin;name;exchange;quantity;price;priceDate;closeDate;value;own;growth;percentTenths;priced;brokerQuantity;oversold\r\n" +
			account + ";" + position + ";XS0000000009;Fonds Wereld;Euronext Amsterdam;2000000;1184000;2026-11-17;2026-11-17;23680;19395;4285;169;true;;\r\n",
		"trades.csv": bom + "accountId;positionId;name;id;kind;date;quantity;price;amount;costs;origin\r\n" +
			account + ";" + position + ";Fonds Wereld;" + buy + ";buy;2026-02-02;2500000;1000000;25000;295;typed\r\n" +
			account + ";" + position + ";Fonds Wereld;" + sell + ";sell;2026-03-03;500000;1200000;6000;100;typed\r\n",
	} {
		if files[name] != want {
			t.Errorf("%s:\n%s\nwant\n%s", name, files[name], want)
		}
	}
	if len(files) != 4 {
		t.Errorf("files: %v", files)
	}

	other := e.as(e.partner, "GET", path+"json", "")
	if other.status != 200 || !strings.Contains(other.body, `"positions":[]`) || !strings.Contains(other.body, `"trades":[]`) {
		t.Errorf("partner's: %d %s", other.status, other.body)
	}
	// Another part has none of it.
	if r := e.getOK("/api/export?format=json&parts=transactions"); strings.Contains(r, "positions") || strings.Contains(r, "trades") {
		t.Errorf("transactions only: %s", r)
	}
}

// unzip returns the files of a zip answer by name.
func unzip(t *testing.T, body string) map[string]string {
	t.Helper()
	zr, err := zip.NewReader(strings.NewReader(body), int64(len(body)))
	if err != nil {
		t.Fatal(err)
	}
	files := map[string]string{}
	for _, f := range zr.File {
		rc, err := f.Open()
		if err != nil {
			t.Fatal(err)
		}
		b, err := io.ReadAll(rc)
		rc.Close()
		if err != nil {
			t.Fatal(err)
		}
		files[f.Name] = string(b)
	}
	return files
}

// Rule 1 for the export (1.0-1): the other user's sentinels are in none of a viewer's files, in both formats, while the
// viewer's own are; archived rides on the categories, a counterparty that starts with = is quoted for Excel (a negative
// amount is not), and a user without accounts gets valid header-only files.
func TestExportIsPerViewer(t *testing.T) {
	w := newWorld(t)
	w.exec(`INSERT INTO transactions (account_id, amount, booking_date, counterparty_name, status, dedupe_key)
		VALUES (?, -1250, '2026-11-12', '=cmd', 'booked', 'export-1')`, w.bertAcc)
	p := probe{method: "GET", path: "/api/export"}
	for as, own := range map[string][]string{"bert": {"Zichtrekening", "Geheimnotitie", "1250000", "Geheimfonds", "626363"},
		"partner": {"Eigen rekening", "Partnergeheim", "770707", "Partnerfonds", "818383"}} {
		js := w.ok(w.user(as), "GET", "/api/export?format=json", "", 200)
		zr := w.ok(w.user(as), "GET", "/api/export?format=csv", "", 200)
		files, csvText := unzip(t, zr.body), ""
		leaks(t, "GET /api/export", as, "json", p, js)
		for name, text := range files {
			csvText += text
			leaks(t, "GET /api/export", as, name, p, response{body: text})
		}
		for _, s := range own {
			if !strings.Contains(js.body, s) || !strings.Contains(csvText, s) {
				t.Errorf("%s's export lacks %q", as, s)
			}
		}
		if as != "bert" {
			continue
		}
		if zr.header.Get("Content-Disposition") != `attachment; filename="saldo-export-2026-11-18.zip"` || zr.header.Get("Cache-Control") != "no-store" {
			t.Errorf("headers of the zip: %v", zr.header)
		}
		if !strings.Contains(files["transactions.csv"], ";-1250;'=cmd;") {
			t.Errorf("the =cmd row is not quoted, or the amount is: %s", files["transactions.csv"])
		}
		if !strings.Contains(files["categories.csv"], "archived") || !strings.Contains(js.body, `"archived"`) {
			t.Error("categories lack archived")
		}
	}

	empty := w.e.addUser("leeg@example.com", "Leeg", "user", "Leeg kiest ook een zin")
	if r := w.ok(empty, "GET", "/api/export?format=json", "", 200); !strings.Contains(r.body, `"transactions":[]`) || !strings.Contains(r.body, `"balances":[]`) {
		t.Errorf("a user without accounts: %s", r.body)
	}
	files := unzip(t, w.ok(empty, "GET", "/api/export?format=csv", "", 200).body)
	for name, text := range files {
		if lines := strings.Count(text, "\n"); len(files) != 14 || (lines != 1 && name != "categories.csv") {
			t.Errorf("a user without accounts: %d files, %s has %d lines", len(files), name, lines)
		}
	}
}
