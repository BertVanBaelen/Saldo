package till

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
)

// miniPDF is a one-page PDF with the given text lines, xref table included.
func miniPDF(lines ...string) []byte {
	var content strings.Builder
	content.WriteString("BT /F1 12 Tf 20 250 Td ")
	for _, l := range lines {
		fmt.Fprintf(&content, "(%s) Tj 0 -20 Td ", l)
	}
	content.WriteString("ET")
	objs := []string{
		"<</Type/Catalog/Pages 2 0 R>>",
		"<</Type/Pages/Kids[3 0 R]/Count 1>>",
		"<</Type/Page/Parent 2 0 R/MediaBox[0 0 400 300]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
		fmt.Sprintf("<</Length %d>>\nstream\n%s\nendstream", content.Len(), content.String()),
		"<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>",
	}
	var b strings.Builder
	b.WriteString("%PDF-1.4\n")
	offsets := make([]int, len(objs))
	for i, o := range objs {
		offsets[i] = b.Len()
		fmt.Fprintf(&b, "%d 0 obj\n%s\nendobj\n", i+1, o)
	}
	xref := b.Len()
	fmt.Fprintf(&b, "xref\n0 %d\n0000000000 65535 f \n", len(objs)+1)
	for _, o := range offsets {
		fmt.Fprintf(&b, "%010d 00000 n \n", o)
	}
	fmt.Fprintf(&b, "trailer\n<</Size %d/Root 1 0 R>>\nstartxref\n%d\n%%%%EOF\n", len(objs)+1, xref)
	return []byte(b.String())
}

// Read runs the real pdftotext when there is one (the add-on image has Poppler);
// elsewhere the test is skipped and the parser is covered by text fixtures.
func TestReadPDF(t *testing.T) {
	if _, err := exec.LookPath("pdftotext"); err != nil {
		t.Skip("pdftotext is not installed")
	}
	dir := t.TempDir()
	path := filepath.Join(dir, "a.pdf")
	if err := os.WriteFile(path, miniPDF("OKAY TEST", "Benaming Bedrag", "A 12345 Brood 1 2,10 2,10", "Totaal betaald 2,10"), 0o600); err != nil {
		t.Fatal(err)
	}
	p, err := Read(context.Background(), path)
	if err != nil {
		t.Fatal(err)
	}
	if p.Merchant != "OKAY TEST" || len(p.Items) != 1 || p.Items[0].Text != "Brood" || p.Total == nil || *p.Total != 210 || len(p.Warnings) != 0 {
		t.Errorf("parsed %+v", p)
	}
	bad := filepath.Join(dir, "b.pdf")
	if err := os.WriteFile(bad, []byte("%PDF-1.4 not really"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Read(context.Background(), bad); err == nil {
		t.Error("a damaged PDF was read")
	}
}
