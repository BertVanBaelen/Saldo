package ai

import "strings"

const hostChars = "abcdefghijklmnopqrstuvwxyz0123456789-"

// ValidHost reports whether s is a bare host name or IPv4 address, which is what
// the option ai_host holds (Saldo adds the port itself): labels of a-z, 0-9 and
// "-" (none starting or ending with "-") separated by dots, at most 253
// characters in all. No scheme, port, path, user info, space, underscore, upper
// case or IPv6 literal.
func ValidHost(s string) bool {
	if s == "" || len(s) > 253 {
		return false
	}
	for _, label := range strings.Split(s, ".") {
		// Trim stops at the first character that is not allowed, from either end.
		if label == "" || label[0] == '-' || label[len(label)-1] == '-' || strings.Trim(label, hostChars) != "" {
			return false
		}
	}
	return true
}
