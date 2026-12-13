// SPDX-License-Identifier: AGPL-3.0-only

package config

import (
	"math"
	"os"
	"reflect"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"testing"
	"time"
)

// TestDetectorCopyNumbersMatchDefaults (#1649) holds the numbers written
// into frontend/src/lib/detectorCopy.ts's prose to defaults(). The copy is
// written, not generated ("at least 15 distinct destination ports within 60
// seconds by default") and copies values that live here, so a default
// changed in one place would otherwise leave the engine-room text stating
// something the product no longer does.
//
// It sits beside defaults() because that function is unexported, and
// next to detector_defaults_test.go, which pins the same literals to the
// engine's. Same file-locating as env_docs_test.go: a path relative to
// the package directory.
//
// Two rules. (a) Each phrase that states a default is matched by a
// pattern and its captured numbers compared to the Go value, the failure
// naming the detector, the prose value and the Go value. (b) The matched
// text is then removed and any number left in a detector's explanation or
// scope note must be on copyNumberAllowList with a reason, so a new
// number cannot slip in unpinned. Each detector's `example:` line is not
// scanned: its addresses and ports are illustrations, not defaults, and
// its `label:` is a display name.
//
// A detector whose pattern no longer matches fails too: the prose was
// reworded, so the pattern (and the number it pins) must be revisited.

type copyAllow struct {
	detector, token, reason string
}

var copyNumberAllowList = []copyAllow{
	{"outbound_anomaly", "2", "the 2 in \"C2 beaconing\", a name, not a number"},
	{"off_hours_activity", "24", "\"tracked 24 times over\": hours in a day, structural, not a default"},
	{"off_hours_activity", "3", "\"3am\" in the illustration of a phone syncing, not a default"},
}

type copyCheck struct {
	detector string
	// pattern has one capture group per entry in want.
	pattern *regexp.Regexp
	want    []func() float64
}

func flagField(t *testing.T, name string) reflect.Value {
	t.Helper()
	v := reflect.ValueOf(defaults().Flags).FieldByName(name)
	if !v.IsValid() {
		t.Fatalf("config.Flags has no field %s; the copy test is out of date", name)
	}
	return v
}

func flagNum(t *testing.T, name string) func() float64 {
	return func() float64 {
		v := flagField(t, name)
		switch v.Kind() {
		case reflect.Int, reflect.Int64:
			return float64(v.Int())
		case reflect.Float64:
			return v.Float()
		}
		t.Fatalf("Flags.%s has kind %s, want a number", name, v.Kind())
		return 0
	}
}

func flagDur(t *testing.T, name string, unit time.Duration) func() float64 {
	return func() float64 {
		return float64(time.Duration(flagField(t, name).Int())) / float64(unit)
	}
}

func TestDetectorCopyNumbersMatchDefaults(t *testing.T) {
	src, err := os.ReadFile("../../frontend/src/lib/detectorCopy.ts")
	if err != nil {
		t.Fatal(err)
	}
	text := string(src)
	start := strings.Index(text, "export const DETECTORS")
	if start < 0 {
		t.Fatal("detectorCopy.ts: no `export const DETECTORS`")
	}
	end := strings.Index(text[start:], "\n}\n")
	if end < 0 {
		t.Fatal("detectorCopy.ts: DETECTORS block has no closing brace")
	}
	body := text[start : start+end]

	// Split into per-detector prose, dropping label: and example: lines.
	keyRe := regexp.MustCompile(`^  (\w+): \{$`)
	prose := map[string]string{}
	var cur string
	for _, line := range strings.Split(body, "\n") {
		if m := keyRe.FindStringSubmatch(line); m != nil {
			cur = m[1]
			prose[cur] = ""
			continue
		}
		trimmed := strings.TrimSpace(line)
		if cur == "" || strings.HasPrefix(trimmed, "example:") || strings.HasPrefix(trimmed, "label:") {
			continue
		}
		prose[cur] += line + "\n"
	}
	if len(prose) < 10 {
		t.Fatalf("detectorCopy.ts: found only %d detectors; the parser is out of date", len(prose))
	}

	num := func(n string) func() float64 { return flagNum(t, n) }
	sec := func(n string) func() float64 { return flagDur(t, n, time.Second) }
	min := func(n string) func() float64 { return flagDur(t, n, time.Minute) }
	re := regexp.MustCompile
	checks := []copyCheck{
		{"port_scan", re(`touches at least (\d+) distinct destination ports within (\d+) seconds`), []func() float64{num("PortScanThreshold"), sec("PortScanWindow")}},
		{"activity_spike", re(`at least (\d+)x its own baseline and at least (\d+) events in (\d+) seconds`), []func() float64{num("HostActivityMultiplier"), num("ActivitySpikeThreshold"), sec("ActivitySpikeWindow")}},
		{"critical_port", re(`at least (\d+) attempts within (\d+) minutes`), []func() float64{num("CriticalPortThreshold"), min("CriticalPortWindow")}},
		{"global_spike", re(`at least (\d+)x that baseline and at least (\d+) events/sec`), []func() float64{num("GlobalSpikeMultiplier"), num("GlobalSpikeMinEPS")}},
		{"distributed_brute_force", re(`at least (\d+) distinct external source IPs hitting the same critical port within (\d+) minutes`), []func() float64{num("DistributedBruteForceThreshold"), min("DistributedBruteForceWindow")}},
		{"outbound_anomaly", re(`at least (\d+) distinct external destinations within (\d+) minutes`), []func() float64{num("OutboundAnomalyThreshold"), min("OutboundAnomalyWindow")}},
		{"internal_recon", re(`at least (\d+) distinct internal destinations within (\d+) seconds`), []func() float64{num("InternalReconThreshold"), sec("InternalReconWindow")}},
		{"rule_spike", re(`at least (\d+)x its own historical baseline and at least ([\d.]+) events/sec \(~(\d+)/min\)`), []func() float64{num("RuleSpikeMultiplier"), num("RuleSpikeMinRate"), func() float64 { return math.Round(flagNum(t, "RuleSpikeMinRate")() * 60) }}},
		{"repeated_drops", re(`at least (\d+) times within (\d+) minutes`), []func() float64{num("RepeatedDropsThreshold"), min("RepeatedDropsWindow")}},
		{"low_slow_scan", re(`short (\d+)-second window`), []func() float64{sec("PortScanWindow")}},
		{"low_slow_scan", re(`Judged over a (\d+)-hour window`), []func() float64{flagDur(t, "LowSlowScanWindow", time.Hour)}},
		{"low_slow_scan", re(`at least (\d+) distinct ports AND (\d+) distinct hosts`), []func() float64{num("LowSlowScanPortThreshold"), num("LowSlowScanHostThreshold")}},
		{"low_slow_scan", re(`at least (\d+)% of tracked attempts`), []func() float64{func() float64 { return math.Round(flagNum(t, "LowSlowScanDropRatio")() * 100) }}},
		{"low_slow_scan", re(`observed for at least (\d+) minutes`), []func() float64{min("LowSlowScanMinObservation")}},
		{"off_hours_activity", re(`\((\d+):00-(\d+):00 by default\)`), []func() float64{num("OffHoursStartHour"), num("OffHoursEndHour")}},
		{"off_hours_activity", re(`at least (\d+) distinct prior days`), []func() float64{num("OffHoursMinSampleDays")}},
		{"off_hours_activity", re(`absolute floor of (\d+) events`), []func() float64{num("OffHoursMinCount")}},
		{"stale_rule", re(`\((\d+) days by default\)`), []func() float64{num("StaleRuleDays")}},
		{"device_silence", re(`\((\d+) minutes by default\)`), []func() float64{min("DeviceStaleAfter")}},
	}

	fmtNum := func(f float64) string { return strconv.FormatFloat(f, 'f', -1, 64) }
	for _, c := range checks {
		p, ok := prose[c.detector]
		if !ok {
			t.Errorf("%s: no entry in detectorCopy.ts DETECTORS", c.detector)
			continue
		}
		m := c.pattern.FindStringSubmatchIndex(p)
		if m == nil {
			t.Errorf("%s: prose no longer matches %q; it was reworded, so revisit this check", c.detector, c.pattern)
			continue
		}
		for i, w := range c.want {
			got := p[m[2+2*i]:m[3+2*i]]
			// Compared as numbers, so a zero-padded hour ("06") equals 6.
			gf, perr := strconv.ParseFloat(got, 64)
			if want := fmtNum(w()); perr != nil || fmtNum(gf) != want {
				t.Errorf("%s: prose says %s, config default is %s (pattern %q, capture %d)", c.detector, got, want, c.pattern, i+1)
			}
		}
		// Blank the matched span so the leftover scan does not see it.
		p = p[:m[0]] + strings.Repeat(" ", m[1]-m[0]) + p[m[1]:]
		prose[c.detector] = p
	}

	// critical_port's list: names, not numbers, so map each port to the
	// name the prose uses and require the name present iff the port is.
	portNames := map[int]string{21: "FTP", 22: "SSH", 23: "Telnet", 445: "SMB", 3389: "RDP", 5900: "VNC", 8291: "Winbox", 8728: "API", 8729: "API"}
	allNames := map[string]bool{}
	for _, n := range portNames {
		allNames[n] = true
	}
	listRe := regexp.MustCompile(`curated critical ports (?:—|\\u2014|-)\s*([^.]*?) by default`)
	if lm := listRe.FindStringSubmatch(prose["critical_port"]); lm == nil {
		t.Errorf("critical_port: prose no longer lists the critical ports as \"curated critical ports — ... by default\"; revisit this check")
	} else {
		have := map[string]bool{}
		for _, p := range defaults().Flags.CriticalPorts {
			n, ok := portNames[p]
			if !ok {
				t.Errorf("critical_port: Go default includes port %d, which the prose check has no name for; add it to the copy and to this test", p)
				continue
			}
			have[n] = true
		}
		for n := range allNames {
			if has := strings.Contains(lm[1], n); has != have[n] {
				t.Errorf("critical_port: prose lists %s: %v, config default CriticalPorts %v lists it: %v", n, has, defaults().Flags.CriticalPorts, have[n])
			}
		}
	}

	// unexpected_mail_sender's ports are not in defaults(): the shipped
	// definition carries them (internal/engine/definitions_convert.go).
	if pm := regexp.MustCompile(`\((\d+, \d+, \d+)\)`).FindStringSubmatchIndex(prose["unexpected_mail_sender"]); pm == nil {
		t.Errorf("unexpected_mail_sender: prose no longer lists its SMTP ports as \"(25, 465, 587)\"; revisit this check")
	} else {
		eng, err := os.ReadFile("../engine/definitions_convert.go")
		if err != nil {
			t.Fatal(err)
		}
		got := prose["unexpected_mail_sender"][pm[2]:pm[3]]
		if !strings.Contains(string(eng), `"ports":      []int{`+got+`}`) {
			t.Errorf("unexpected_mail_sender: prose says ports (%s), not found as the shipped definition's \"ports\" in internal/engine/definitions_convert.go", got)
		}
		p := prose["unexpected_mail_sender"]
		prose["unexpected_mail_sender"] = p[:pm[0]] + strings.Repeat(" ", pm[1]-pm[0]) + p[pm[1]:]
	}

	// (b) every number left over must be allow-listed.
	allowed := map[string]bool{}
	used := map[string]bool{}
	for _, a := range copyNumberAllowList {
		allowed[a.detector+"/"+a.token] = true
		if a.reason == "" {
			t.Errorf("allow-list entry %s/%s has no reason", a.detector, a.token)
		}
	}
	numRe := regexp.MustCompile(`\d+(?:\.\d+)?`)
	var ids []string
	for id := range prose {
		ids = append(ids, id)
	}
	sort.Strings(ids)
	for _, id := range ids {
		for _, tok := range numRe.FindAllString(prose[id], -1) {
			key := id + "/" + tok
			if allowed[key] {
				used[key] = true
				continue
			}
			t.Errorf("%s: prose number %s is not tied to a config default; add a check for it, or allow-list it with a reason", id, tok)
		}
	}
	for k := range allowed {
		if !used[k] {
			t.Errorf("allow-list entry %s no longer appears in the prose; remove it", k)
		}
	}
}
