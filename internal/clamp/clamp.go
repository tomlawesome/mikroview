// SPDX-License-Identifier: AGPL-3.0-only

// Package clamp holds the one bound every list query applies to a
// caller-supplied limit. It is a leaf: it imports nothing from the
// project, so any package can use it without a cycle.
package clamp

// Limit maps requested onto [1, max]: zero or negative means "not
// supplied" and gives def; anything above max gives max. Each caller
// keeps its own def and max, scaled for the volume it serves (#1513).
// Every return is either a bound or a value already proven to sit
// inside the range, so the result's bound is evident without tracing
// the caller.
func Limit(requested, def, max int) int {
	if requested <= 0 {
		return def
	}
	if requested > max {
		return max
	}
	return requested
}
