package main

import (
	"strings"
	"testing"

	"github.com/BertVanBaelen/Saldo/server/internal/config"
)

// ai_host is required: a bare host name or IPv4 address. Anything else turns the
// AI step off (serve logs aiHostWarning once and starts without it).
func TestAIHost(t *testing.T) {
	const secret = "proef-geheim-0123456789"
	for _, host := range []string{"x", "a1b2c3d4-home-ai", "0f0f0f0f-home-ai", "home-ai.example.org", "192.168.1.20"} {
		if got, ok := aiHost(config.AI{Secret: secret, Host: host}); !ok || got != host {
			t.Errorf("aiHost(%q) = %q, %v; want the host and true", host, got, ok)
		}
	}
	for name, host := range map[string]string{
		"empty (the old derivation is gone)": "",
		"scheme":                             "http://x",
		"port":                               "x:8099",
		"path":                               "x/y",
		"space":                              "x y",
		"underscore":                         "x_y",
		"leading hyphen":                     "-x",
		"254 characters":                     strings.Repeat("a", 254),
		"ipv6":                               "::1",
		"ipv6 in brackets":                   "[::1]",
	} {
		if got, ok := aiHost(config.AI{Secret: secret, Host: host}); ok || got != "" {
			t.Errorf("%s: aiHost(%q) = %q, %v; want no host and false", name, host, got, ok)
		}
	}
}

// The one warning names the option and the way out, and holds no value: it is a
// fixed text, and serve logs it with no attributes.
func TestAIHostWarning(t *testing.T) {
	for _, want := range []string{"ai_secret", "ai_host", "in lower case", "AI suggestions are off", "Home AI"} {
		if !strings.Contains(aiHostWarning, want) {
			t.Errorf("the warning %q does not say %q", aiHostWarning, want)
		}
	}
	if strings.ContainsAny(aiHostWarning, "%{}") {
		t.Errorf("the warning looks like a template: %q", aiHostWarning)
	}
}
