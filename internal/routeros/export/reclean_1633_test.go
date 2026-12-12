// SPDX-License-Identifier: AGPL-3.0-only

// #1633, design note "clean every stored export" point 4: cleaning text
// that is already clean changes nothing, and the first line that says how
// many values were removed is rebuilt from the text each time -- never
// stacked twice, its count the total. Every secret here is a placeholder.
package export

import (
	"regexp"
	"strconv"
	"strings"
	"testing"
)

const secretReclean1633 = "example-secret"

var (
	markerCountReclean1633 = regexp.MustCompile(`^# mikroview: (\d+) `)
	markerLinesReclean1633 = regexp.MustCompile(`\(lines ([0-9, ]+)\)`)
)

// checkMarkerReclean1633 asserts the shape point 4 promises: exactly one
// marker line, on line 1, whose count is the number of blanked values in
// the text, and whose line list (where it has one) names exactly the
// lines that carry a blanked value.
func checkMarkerReclean1633(t *testing.T, label, out string) {
	t.Helper()
	lines := strings.Split(out, "\n")
	var markers []int
	var blankedLines []int
	for i, l := range lines {
		if strings.HasPrefix(l, "# mikroview:") {
			markers = append(markers, i+1)
		}
		if strings.Contains(l, RemovedValue) {
			blankedLines = append(blankedLines, i+1)
		}
	}
	if len(markers) != 1 || markers[0] != 1 {
		t.Fatalf("%s: marker lines at %v, want exactly one, on line 1:\n%s", label, markers, out)
	}
	if strings.Contains(out, secretReclean1633) {
		t.Fatalf("%s: the secret survived:\n%s", label, out)
	}
	m := markerCountReclean1633.FindStringSubmatch(lines[0])
	if m == nil {
		t.Fatalf("%s: marker line %q carries no count", label, lines[0])
	}
	got, _ := strconv.Atoi(m[1])
	want := strings.Count(out, RemovedValue)
	if got != want {
		t.Errorf("%s: marker count = %d, want %d (the blanked values in the body):\n%s", label, got, want, out)
	}
	if lm := markerLinesReclean1633.FindStringSubmatch(lines[0]); lm != nil {
		var listed []int
		for _, f := range strings.Split(lm[1], ",") {
			n, err := strconv.Atoi(strings.TrimSpace(f))
			if err != nil {
				t.Fatalf("%s: marker line list %q does not parse", label, lm[1])
			}
			listed = append(listed, n)
		}
		if !equalIntsReclean1633(listed, blankedLines) {
			t.Errorf("%s: marker names lines %v, want %v (the lines holding %s)", label, listed, blankedLines, RemovedValue)
		}
	}
}

func equalIntsReclean1633(a, b []int) bool {
	if len(a) != len(b) {
		return false
	}
	for i := range a {
		if a[i] != b[i] {
			return false
		}
	}
	return true
}

// A: text already cleaned once (marker on line 1, one blanked value),
// cleaned again after the rules grew to catch a dotted name: one marker,
// its count the total of both.
func TestRedactRebuildsTheMarkerNotStacksItReclean1633(t *testing.T) {
	in := "# mikroview: 1 secret values removed at ingest (lines 3)\n" +
		"/ppp secret\n" +
		"add name=vpn-user password=" + RemovedValue + "\n" +
		"/interface wifi\n" +
		"set [ find default-name=wifi1 ] x.password=" + secretReclean1633 + "\n" +
		"/ip address\n" +
		"add address=192.0.2.1/24 interface=ether1\n"
	out, red := Redact(in)
	if red.Count == 0 {
		t.Errorf("Count = 0, want the newly secret value reported as removed")
	}
	checkMarkerReclean1633(t, "marked text plus one new secret", out)
	if got := strings.Count(out, RemovedValue); got != 2 {
		t.Errorf("blanked values = %d, want 2", got)
	}
	if !strings.Contains(out, "add address=192.0.2.1/24 interface=ether1\n") {
		t.Errorf("a line with no secret changed:\n%s", out)
	}
}

// A: fully clean text that already carries a correct marker comes back
// byte for byte, counting nothing.
func TestRedactLeavesCleanMarkedTextAloneReclean1633(t *testing.T) {
	in := "# mikroview: 2 secret values removed at ingest (lines 3, 5)\n" +
		"/ppp secret\n" +
		"add name=vpn-user password=" + RemovedValue + "\n" +
		"/interface wifi\n" +
		"set [ find default-name=wifi1 ] security.passphrase=" + RemovedValue + "\n" +
		"/ip address\n" +
		"add address=192.0.2.1/24 interface=ether1\n"
	out, red := Redact(in)
	if out != in {
		t.Errorf("clean marked text changed:\nin:  %q\nout: %q", in, out)
	}
	if red.Count != 0 {
		t.Errorf("Count = %d, want 0", red.Count)
	}
}

// A: however many passes run, each after a new secret value appears, the
// marker's count equals the blanked values in the body, and a pass with
// nothing new changes nothing.
func TestRedactMarkerCountMatchesBodyAfterManyPassesReclean1633(t *testing.T) {
	text := "/ppp secret\nadd name=u0 password=" + secretReclean1633 + "\n"
	added := []string{
		"add name=u1 secret=" + secretReclean1633 + "\n",
		"add name=u2 x.password=\"" + secretReclean1633 + "\"\n",
		"add name=u3 security.passphrase=" + secretReclean1633 + " comment=kept\n",
		"add name=u4 a.b.psk=" + secretReclean1633 + "\n",
	}
	for pass := 0; pass <= len(added); pass++ {
		out, _ := Redact(text)
		label := "pass " + strconv.Itoa(pass+1)
		checkMarkerReclean1633(t, label, out)
		if got := strings.Count(out, RemovedValue); got != pass+1 {
			t.Errorf("%s: blanked values = %d, want %d", label, got, pass+1)
		}
		again, red := Redact(out)
		if again != out || red.Count != 0 {
			t.Errorf("%s: a further pass with nothing new changed the text or counted %d", label, red.Count)
		}
		if pass < len(added) {
			text = out + added[pass]
		}
	}
}
