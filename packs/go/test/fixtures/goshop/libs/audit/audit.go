// Package audit records what happened in the shop.
package audit

import "fmt"

// Entry is one audit line.
type Entry struct {
	Actor  string
	Action string
}

// Log prints an entry.
func Log(e Entry) string {
	return fmt.Sprintf("%s: %s", e.Actor, e.Action)
}
