// SPDX-License-Identifier: AGPL-3.0-only

// Package portspec is the one reading of RouterOS's dst-port grammar
// (#1509): a single port ("22"), a comma-separated list ("22,23"), an
// inclusive range ("1000-2000"), or any mix of those. Every port is
// 0..65535, RouterOS's own bounds.
//
// A malformed part makes the whole spec an error. Nothing is skipped
// and nothing is guessed: a caller that reads half a spec answers a
// different question from the one the rule asks.
//
// Callers whose ports are typed by a person (1..65535) refuse 0 on top
// of this; the grammar itself admits it because RouterOS does.
//
// This package imports nothing else under internal/, so every package
// that reads a port can call it.
package portspec

import (
	"errors"
	"fmt"
	"strconv"
	"strings"
)

// Max is the highest port number, RouterOS's and the wire's.
const Max = 65535

// Range is one part of a spec, inclusive at both ends. A single port is
// a Range with Lo == Hi.
type Range struct {
	Lo, Hi int
}

// Valid reports whether n is a port number in the grammar: 0..65535.
func Valid(n int) bool {
	return n >= 0 && n <= Max
}

// Parse reads spec into its parts, in the order written. Whitespace
// around a part and around a range's dash is accepted. An empty or
// blank spec, an empty part, a sign, anything but decimal digits, a
// port past 65535, or a range whose low end is above its high end is an
// error, and the result is then nil.
func Parse(spec string) ([]Range, error) {
	if strings.TrimSpace(spec) == "" {
		return nil, errors.New("portspec: empty port spec")
	}
	parts := strings.Split(spec, ",")
	out := make([]Range, 0, len(parts))
	for _, part := range parts {
		part = strings.TrimSpace(part)
		if part == "" {
			return nil, fmt.Errorf("portspec: empty part in %q", spec)
		}
		if lo, hi, isRange := strings.Cut(part, "-"); isRange {
			loN, ok1 := number(lo)
			hiN, ok2 := number(hi)
			if !ok1 || !ok2 {
				return nil, fmt.Errorf("portspec: %q is not a port range", part)
			}
			if loN > hiN {
				return nil, fmt.Errorf("portspec: range %q runs backwards", part)
			}
			out = append(out, Range{Lo: loN, Hi: hiN})
			continue
		}
		n, ok := number(part)
		if !ok {
			return nil, fmt.Errorf("portspec: %q is not a port", part)
		}
		out = append(out, Range{Lo: n, Hi: n})
	}
	return out, nil
}

// number reads one end of a part: decimal digits only (no sign, no
// exponent, no hex), trimmed of surrounding whitespace, within Valid.
func number(s string) (int, bool) {
	s = strings.TrimSpace(s)
	if s == "" {
		return 0, false
	}
	for i := 0; i < len(s); i++ {
		if s[i] < '0' || s[i] > '9' {
			return 0, false
		}
	}
	n, err := strconv.Atoi(s)
	if err != nil || !Valid(n) {
		return 0, false
	}
	return n, true
}

// Coverage is Covers' answer.
type Coverage int

const (
	// Unknown: the spec could not be read, so whether it admits the
	// port cannot be said either way.
	Unknown Coverage = iota
	// Covered: some part of the spec admits the port.
	Covered
	// NotCovered: the spec was read whole and no part admits the port.
	NotCovered
)

func (c Coverage) String() string {
	switch c {
	case Covered:
		return "covered"
	case NotCovered:
		return "not covered"
	default:
		return "unknown"
	}
}

// Covers reports whether spec admits port. An unreadable spec, the
// empty one included, is Unknown: what an empty dst-port means is the
// caller's call, not the grammar's.
func Covers(spec string, port int) Coverage {
	ranges, err := Parse(spec)
	if err != nil {
		return Unknown
	}
	for _, r := range ranges {
		if port >= r.Lo && port <= r.Hi {
			return Covered
		}
	}
	return NotCovered
}
