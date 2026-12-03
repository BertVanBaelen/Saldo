package server

import (
	"archive/zip"
	"io"
	"strings"
	"testing"
)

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
	for as, own := range map[string][]string{"bert": {"Zichtrekening", "Geheimnotitie", "1250000"}, "partner": {"Eigen rekening", "Partnergeheim", "7700"}} {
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
		if lines := strings.Count(text, "\n"); len(files) != 7 || (lines != 1 && name != "categories.csv") {
			t.Errorf("a user without accounts: %d files, %s has %d lines", len(files), name, lines)
		}
	}
}
