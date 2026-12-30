package oauthstate

import (
	"strings"
	"testing"
	"time"
)

func TestStates(t *testing.T) {
	now := time.Date(2026, 11, 18, 19, 0, 0, 0, time.UTC)
	s := New(func() time.Time { return now })

	a := s.Add(1, 7)
	if len(a) < 40 || strings.ContainsAny(a, "+/=") {
		t.Errorf("state %q is not 32 random bytes in base64url", a)
	}
	if len(s.list) != 1 || strings.Contains(s.list[0].hash, a) {
		t.Fatal("the state must be kept hashed")
	}
	if c, ok := s.Take(a, 1); !ok || c != 7 {
		t.Fatalf("own state: %d, %v", c, ok)
	}
	if _, ok := s.Take(a, 1); ok {
		t.Error("a used state works again")
	}
	if _, ok := s.Take("unknown", 1); ok {
		t.Error("an unknown state works")
	}

	b := s.Add(1, 7)
	if _, ok := s.Take(b, 2); ok {
		t.Error("someone else's state works")
	}
	if _, ok := s.Take(b, 1); ok {
		t.Error("a state shown by someone else must be spent")
	}

	mine, others := s.Add(1, 7), s.Add(2, 8)
	s.Forget(1)
	if _, ok := s.Take(mine, 1); ok {
		t.Error("a forgotten state works")
	}
	if c, ok := s.Take(others, 2); !ok || c != 8 {
		t.Errorf("someone else's state is forgotten too: %d, %v", c, ok)
	}

	c := s.Add(1, 7)
	now = now.Add(ttl)
	if _, ok := s.Take(c, 1); ok {
		t.Error("an expired state works")
	}
	s.Add(1, 7)
	now = now.Add(ttl)
	s.Add(1, 7)
	if len(s.list) != 1 {
		t.Errorf("expired states are not swept: %d left", len(s.list))
	}
}
