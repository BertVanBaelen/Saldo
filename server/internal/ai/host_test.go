package ai

import (
	"strings"
	"testing"
)

// ai_host is a bare host name or IPv4 address: Saldo adds the port itself.
func TestValidHost(t *testing.T) {
	label63 := strings.Repeat("a", 63)
	for _, h := range []string{
		"x",
		"a1b2c3d4-home-ai", // what Home Assistant calls an add-on
		"0f0f0f0f-home-ai", // may start with a digit
		"a1b2c3d4-home-ai.local.hass.io",
		"home-ai.example.org",
		"192.168.1.20",
		"10.0.0.1",
		"a-b-c",
		strings.Repeat("a", 253),
		label63 + "." + label63 + "." + label63 + "." + strings.Repeat("a", 61), // 253 characters
	} {
		if !ValidHost(h) {
			t.Errorf("ValidHost(%q) = false, want true", h)
		}
	}

	for name, h := range map[string]string{
		"empty":                "",
		"only spaces":          "   ",
		"scheme":               "http://x",
		"scheme and port":      "http://x:8099",
		"port":                 "x:8099",
		"path":                 "x/y",
		"trailing slash":       "x/",
		"space inside":         "x y",
		"leading space":        " x",
		"trailing space":       "x ",
		"new line":             "x\n",
		"underscore":           "x_y",
		"home assistant slug":  "a1b2c3d4_home_ai",
		"leading hyphen":       "-x",
		"trailing hyphen":      "x-",
		"hyphen after a dot":   "a.-b",
		"hyphen before a dot":  "a-.b",
		"254 characters":       strings.Repeat("a", 254),
		"254 with dots":        label63 + "." + label63 + "." + label63 + "." + strings.Repeat("a", 62),
		"ipv6":                 "::1",
		"ipv6 in brackets":     "[::1]",
		"ipv6 with port":       "[::1]:8099",
		"ipv6 full":            "2001:db8::1",
		"userinfo":             "user@x",
		"user and password":    "user:pw@x",
		"query":                "x?y=1",
		"fragment":             "x#y",
		"backslash":            "x\\y",
		"leading dot":          ".x",
		"trailing dot":         "x.",
		"empty label":          "a..b",
		"only a dot":           ".",
		"upper case":           "A1B2C3D4-home-ai",
		"non ascii":            "café",
		"non ascii look-alike": "x‐y",
		"full width letter":    "ｘ",
		"percent encoding":     "x%2fy",
		"wildcard":             "*.example.org",
		"nul":                  "x\x00",
		"comma":                "x,y",
	} {
		if ValidHost(h) {
			t.Errorf("%s: ValidHost(%q) = true, want false", name, h)
		}
	}
}
