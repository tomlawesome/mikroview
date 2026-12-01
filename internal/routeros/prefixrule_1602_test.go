// SPDX-License-Identifier: AGPL-3.0-only

// #1602 P2-X1: log-prefix assignment must be linear in the rule count and
// hand out the same labels it always has. refLogPrefixForRule below is a
// frozen copy of the pre-fix loop; the differential tests hold
// AssignLogPrefixes to it label for label, and the timing tests hold it to
// a bound only a linear run can meet.
package routeros

import (
	"fmt"
	"math/rand"
	"strconv"
	"strings"
	"testing"
	"time"
)

// refLogPrefixForRule is LogPrefixForRule as it stood before #1602: the
// suffix search restarts at -2 for every rule.
func refLogPrefixForRule(r PrefixRule, taken map[string]bool) string {
	if ownPrefix(r) {
		return r.LogPrefix
	}
	code, ok := logPrefixCode[r.Action]
	if !ok {
		return ""
	}
	base := ruleLabelBase(r)
	label := base
	for n := 2; taken[label] || IsClassPrefix(string(code)+"|"+label+"|", r.Action); n++ {
		suffix := "-" + strconv.Itoa(n)
		cut := base
		if len(cut) > maxSlugLen-len(suffix) {
			cut = strings.TrimRight(cut[:maxSlugLen-len(suffix)], "-")
		}
		label = cut + suffix
	}
	return string(code) + "|" + label + "|"
}

// refAssignLogPrefixes is AssignLogPrefixes as it stood before #1602.
func refAssignLogPrefixes(rules []PrefixRule) []string {
	taken := map[string]bool{}
	for _, r := range rules {
		if !ownPrefix(r) {
			continue
		}
		if a, label, _ := stripPrefix(r.LogPrefix); a != "" {
			taken[label] = true
		}
	}
	out := make([]string, len(rules))
	for i, r := range rules {
		p := refLogPrefixForRule(r, taken)
		out[i] = p
		if p != "" && !ownPrefix(r) {
			if _, label, _ := stripPrefix(p); label != "" {
				taken[label] = true
			}
		}
	}
	return out
}

func prule(action, comment string) PrefixRule {
	return PrefixRule{Action: action, Comment: comment, Chain: "forward"}
}

func repeatRules(n int, action, comment string) []PrefixRule {
	out := make([]PrefixRule, n)
	for i := range out {
		out[i] = prule(action, comment)
	}
	return out
}

func tables1602() map[string][]PrefixRule {
	tabs := map[string][]PrefixRule{}

	tabs["300 same comment"] = repeatRules(300, "drop", "x")
	tabs["300 same long comment"] = repeatRules(300, "accept", "abcdefghijkl")

	// 11- and 12-character bases sharing first 10, 9 and 8 characters.
	var trunc []PrefixRule
	bases := []string{
		"abcdefghijk", "abcdefghijl", "abcdefghijkl", "abcdefghijlm",
		"abcdefghixk", "abcdefghixyz", "abcdefghyyk", "abcdefghyyyz",
		"abcdefgxijk", "abcdefgxijkl",
	}
	for round := 0; round < 40; round++ {
		for _, b := range bases {
			trunc = append(trunc, prule("drop", b))
		}
	}
	tabs["truncation collisions"] = trunc

	// Operators' own prefixes already hold suffixed labels.
	own := []PrefixRule{
		{Action: "drop", Comment: "keep", LogPrefix: "D|x-2|"},
		{Action: "drop", Comment: "keep", LogPrefix: "D|x-4|"},
		{Action: "accept", Comment: "keep", LogPrefix: "A|x-10|"},
	}
	own = append(own, repeatRules(40, "drop", "x")...)
	tabs["own suffixed prefixes first"] = own

	own2 := repeatRules(5, "drop", "x")
	own2 = append(own2, own[:3]...)
	own2 = append(own2, repeatRules(30, "drop", "x")...)
	tabs["own suffixed prefixes between"] = own2

	// A comment that is itself x-3, before, between and after x.
	var xs []PrefixRule
	xs = append(xs, prule("drop", "x-3"))
	xs = append(xs, repeatRules(2, "drop", "x")...)
	xs = append(xs, prule("drop", "x-3"))
	xs = append(xs, repeatRules(6, "drop", "x")...)
	xs = append(xs, prule("drop", "x-3"), prule("drop", "x-2"), prule("drop", "x-12"))
	xs = append(xs, repeatRules(20, "drop", "x")...)
	xs = append(xs, prule("drop", "x-3"), prule("drop", "x-15"))
	tabs["comment spelling a suffix"] = xs

	// Class labels, per action.
	var cls []PrefixRule
	for round := 0; round < 4; round++ {
		for _, c := range []string{"drop", "accept", "reject"} {
			for _, a := range []string{"drop", "accept", "reject"} {
				cls = append(cls, prule(a, c))
			}
		}
	}
	tabs["class labels"] = cls

	// Mixed actions sharing one comment.
	var mix []PrefixRule
	acts := []string{"drop", "accept", "reject", "log", "passthrough", "masquerade", "mark-packet"}
	for i := 0; i < 70; i++ {
		mix = append(mix, prule(acts[i%len(acts)], "shared"))
	}
	tabs["mixed actions one comment"] = mix

	// Codeless and commentless rules mixed in.
	var odd []PrefixRule
	for i := 0; i < 20; i++ {
		odd = append(odd,
			prule("tarpit", "t"),
			PrefixRule{Action: "drop", Chain: "input"},
			PrefixRule{Action: "drop", Chain: "forward", InInterface: "ether1"},
			PrefixRule{Action: "accept", InInterface: "ether1", OutInterface: "bridge1"},
			PrefixRule{Action: "accept"},
			PrefixRule{Action: "unknown-thing", Comment: "q"},
			PrefixRule{Action: "drop", Comment: "x", LogPrefix: "D|drop|"}, // class prefix: counts as unnamed
		)
	}
	tabs["codeless and commentless"] = odd

	// Base ending in a hyphen after the cut.
	tabs["hyphen after cut"] = repeatRules(150, "drop", "aaaaaaaaa-bbb")
	tabs["hyphen after cut 2"] = repeatRules(120, "drop", "aaaaaaaa-bbbbb")

	// Seeded random table over a small alphabet.
	rng := rand.New(rand.NewSource(1602))
	comments := []string{"", "x", "x-2", "x-3", "drop", "accept", "reject", "abcdefghijk", "abcdefghijl",
		"abcdefghijkl", "aaaaaaaaa-bbb", "web", "ssh-in", "a", "ab", "abcdefghi-1"}
	actions := []string{"drop", "accept", "reject", "tarpit", "log", "passthrough", "jump"}
	owns := []string{"", "", "", "", "", "", "", "D|x-2|", "A|x-10|", "D|web-3|", "R|abcdefghij-2|", "L|x-4|", "D|drop|", "custom"}
	var rnd []PrefixRule
	for i := 0; i < 4000; i++ {
		rnd = append(rnd, PrefixRule{
			Action:    actions[rng.Intn(len(actions))],
			Comment:   comments[rng.Intn(len(comments))],
			Chain:     "forward",
			LogPrefix: owns[rng.Intn(len(owns))],
		})
	}
	tabs["seeded random 4000"] = rnd
	return tabs
}

// TestAssignLogPrefixesMatchesPreFixLoop1602 is statement 1: every label
// is byte-identical to the pre-fix loop's.
func TestAssignLogPrefixesMatchesPreFixLoop1602(t *testing.T) {
	for name, rules := range tables1602() {
		got := AssignLogPrefixes(rules)
		want := refAssignLogPrefixes(rules)
		if len(got) != len(want) {
			t.Errorf("%s: %d labels, want %d", name, len(got), len(want))
			continue
		}
		bad := 0
		for i := range want {
			if got[i] != want[i] {
				if bad < 5 {
					t.Errorf("%s: rule %d (%+v) = %q, want %q", name, i, rules[i], got[i], want[i])
				}
				bad++
			}
		}
		if bad > 0 {
			t.Errorf("%s: %d of %d labels differ", name, bad, len(want))
		}
	}
}

// TestAssignLogPrefixesNoRepeats1602 is statement 2: no two rules without
// an own prefix share a label, and none wears its action's class prefix.
func TestAssignLogPrefixesNoRepeats1602(t *testing.T) {
	for name, rules := range tables1602() {
		got := AssignLogPrefixes(rules)
		seen := map[string]int{}
		for i, r := range rules {
			if ownPrefix(r) {
				continue
			}
			p := got[i]
			if p == "" {
				continue
			}
			if IsClassPrefix(p, r.Action) {
				t.Errorf("%s: rule %d got its class prefix %q", name, i, p)
			}
			_, label, _ := stripPrefix(p)
			if j, dup := seen[label]; dup {
				t.Errorf("%s: rules %d and %d share label %q", name, j, i, label)
			}
			seen[label] = i
		}
	}
}

// TestLogPrefixForRuleLeavesTakenAlone1602 is statement 4: the exported
// per-rule call does not write to taken, even when it walks suffixes, and
// still answers what the pre-fix loop answers.
func TestLogPrefixForRuleLeavesTakenAlone1602(t *testing.T) {
	taken := map[string]bool{"x": true, "x-2": true, "x-3": true, "x-5": true, "abcdefghij-2": true}
	before := map[string]bool{}
	for k, v := range taken {
		before[k] = v
	}
	for _, r := range []PrefixRule{
		prule("drop", "x"), prule("drop", "x"), prule("accept", "abcdefghijk"),
		prule("drop", "abcdefghijl"), prule("drop", "drop"), prule("tarpit", "x"),
	} {
		got := LogPrefixForRule(r, taken)
		if want := refLogPrefixForRule(r, taken); got != want {
			t.Errorf("LogPrefixForRule(%+v) = %q, want %q", r, got, want)
		}
	}
	if len(taken) != len(before) {
		t.Errorf("taken has %d keys after, %d before", len(taken), len(before))
	}
	for k := range before {
		if !taken[k] {
			t.Errorf("taken lost key %q", k)
		}
	}
}

// within runs fn and reports whether it returned inside limit. On a miss
// the goroutine is abandoned (the test binary exits soon after), so a
// quadratic run costs the limit, not minutes.
func within(limit time.Duration, fn func()) bool {
	done := make(chan struct{})
	go func() {
		fn()
		close(done)
	}()
	select {
	case <-done:
		return true
	case <-time.After(limit * raceSlack1602):
		return false
	}
}

// Linear takes tens of milliseconds at 50,000 rules; the pre-fix loop takes
// more than seven minutes. The bound is far above the one and far below the
// other, so host load cannot flip the verdict.
const linearBound1602 = 5 * time.Second

// TestAssignLogPrefixesLinearSameComment1602 is statement 5, first half.
func TestAssignLogPrefixesLinearSameComment1602(t *testing.T) {
	rules := repeatRules(50000, "drop", "x")
	var got []string
	if !within(linearBound1602, func() { got = AssignLogPrefixes(rules) }) {
		t.Fatalf("AssignLogPrefixes over 50000 same-comment rules did not finish in %v: quadratic", linearBound1602)
	}
	if len(got) != 50000 || got[0] != "D|x|" || got[1] != "D|x-2|" || got[49999] != "D|x-50000|" {
		t.Errorf("labels = first %q, second %q, last %q", got[0], got[1], got[len(got)-1])
	}
}

// TestAssignLogPrefixesLinearTruncationCollisions1602 is statement 5,
// second half: 12-character comments sharing their first 8 characters,
// each used twice.
func TestAssignLogPrefixesLinearTruncationCollisions1602(t *testing.T) {
	const n = 50000
	rules := make([]PrefixRule, 0, n)
	for i := 0; len(rules) < n; i++ {
		c := fmt.Sprintf("abcdefgh%04d", i%10000) // 12 chars, shared first 8
		rules = append(rules, prule("drop", c), prule("drop", c))
	}
	rules = rules[:n]
	var got []string
	if !within(linearBound1602, func() { got = AssignLogPrefixes(rules) }) {
		t.Fatalf("AssignLogPrefixes over %d colliding-stem rules did not finish in %v: quadratic", n, linearBound1602)
	}
	seen := map[string]bool{}
	for i, p := range got {
		if seen[p] {
			t.Fatalf("rule %d repeats label %q", i, p)
		}
		seen[p] = true
	}
}
