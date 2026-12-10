package till

import (
	"os"
	"slices"
	"testing"
)

func read(t *testing.T, name string) Parsed {
	t.Helper()
	b, err := os.ReadFile("testdata/" + name)
	if err != nil {
		t.Fatal(err)
	}
	return Parse(string(b))
}

// The Okay layout: one line per product, a promotion under its product, a header
// repeated on page two, information lines that must not be counted twice.
func TestParseOkay(t *testing.T) {
	p := read(t, "okay.txt")
	if p.Merchant != "OKAY VOORBEELDDORP" || p.Date != "2026-12-15" {
		t.Errorf("merchant %q date %q", p.Merchant, p.Date)
	}
	if p.Total == nil || *p.Total != 2971 {
		t.Fatalf("total %v", p.Total)
	}
	if len(p.Warnings) != 0 {
		t.Errorf("warnings %v", p.Warnings)
	}
	var names []string
	var gross, disc, net int64
	for _, i := range p.Items {
		names = append(names, i.Text)
		gross += i.Cents
		disc += i.Discount
		net += i.Net()
	}
	want := []string{"BONI volkorenbrood 800g", "EVERYDAY melk halfvol 1L", "BONI bacon 125g",
		"LOTUS koekjes met stukjes chocolade 900ml", "BONI afwasmiddel 500ml", "wortelen", "kippengehakt ±500g",
		"BONI keukenrol 3l", "EVERYDAY pasta 500g"}
	if !slices.Equal(names, want) {
		t.Errorf("names %q", names)
	}
	if gross != 3612 || disc != -641 || net != 2971 {
		t.Errorf("gross %d discount %d net %d", gross, disc, net)
	}
	if b := p.Items[2]; b.Cents != 570 || b.Discount != -285 || b.DiscountText != "Okay korting 4001 50%" {
		t.Errorf("bacon %+v", b)
	}
}

// The older Colruyt layout: the name, the article number alone, then the amounts.
func TestParseColruyt(t *testing.T) {
	p := read(t, "colruyt.txt")
	if p.Merchant != "Colruyt Food Retail N.V." || p.Date != "2026-11-19" {
		t.Errorf("merchant %q date %q", p.Merchant, p.Date)
	}
	if p.Total == nil || *p.Total != 712 || len(p.Warnings) != 0 || len(p.Items) != 3 {
		t.Fatalf("total %v warnings %v items %+v", p.Total, p.Warnings, p.Items)
	}
	if i := p.Items[1]; i.Text != "BONI maïs blik 150g" || i.Cents != 55 {
		t.Errorf("item %+v", i)
	}
}

func TestParseWarnsWhenItDoesNotAddUp(t *testing.T) {
	p := Parse("WINKEL\nBenaming Bedrag\nA 1 melk 1,00\nTotaal betaald € 2,00\n")
	if len(p.Warnings) != 1 {
		t.Errorf("warnings %v", p.Warnings)
	}
	if p := Parse("niets\n"); len(p.Items) != 0 || len(p.Warnings) == 0 {
		t.Errorf("empty %+v", p)
	}
}

// A product scanned twice is one line with a quantity; the totals do not move.
func TestParseGroupsIdenticalLines(t *testing.T) {
	p := Parse("OKAY TEST\nBenaming Bedrag\nA 10001 Ei met spek 1 4,70 4,70\nA Okay korting 4001 50% -2,35\nA 10002 Brood 1 2,49 2,49\nA 10001 Ei met spek 1 4,70 4,70\nA Okay korting 4001 50% -2,35\nTotaal betaald € 7,19\n")
	if len(p.Items) != 2 || len(p.Warnings) != 0 {
		t.Fatalf("items %+v warnings %v", p.Items, p.Warnings)
	}
	if e := p.Items[0]; e.Text != "Ei met spek" || e.Qty != 2 || e.Cents != 940 || e.Discount != -470 || e.Net() != 470 {
		t.Errorf("grouped %+v", e)
	}
	if b := p.Items[1]; b.Qty != 1 || b.Cents != 249 {
		t.Errorf("single %+v", b)
	}
}

func TestCentsAndNorm(t *testing.T) {
	for in, want := range map[string]int64{"1,59": 159, "1.234,56": 123456, "-2,85": -285} {
		if got, ok := cents(in); !ok || got != want {
			t.Errorf("cents(%q) = %d, %v", in, got, ok)
		}
	}
	if c, ok := amount("korting 1,50-"); !ok || c != -150 {
		t.Errorf("trailing minus: %d %v", c, ok)
	}
	if Norm("BONI  Maïs 150G!") != "boni mais 150g" || MerchantKey("OKAY VOORBEELDDORP") != "okay" || MerchantKey("De Bakker") != "bakker" {
		t.Error("norm or merchant key")
	}
	if Similar("boni mais 150g", "boni mais blik 150g") < 0.8 || Similar("boni mais 150g", "wortelen") > 0.3 {
		t.Error("similar")
	}
}
