// SPDX-License-Identifier: AGPL-3.0-only

package engine

import (
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/store"
)

// Pins (#1515) of what each of the six Replay methods answers today, so
// folding their repeated "candidate params override" preambles into one
// helper cannot change a count or an error string. Every case here must pass
// before and after that change.

// pinBase is a fixed instant so every corpus below is deterministic.
var pinBase = time.Date(2026, time.March, 2, 9, 0, 0, 0, time.UTC)

// pinReplayer is the one method under test, shared by all six definitions.
type pinReplayer interface {
	Replay(corpus Corpus, candidate Params) (Result, error)
}

// pinDeclined is the wanted count for a run that declines instead of
// producing a receipt.
const pinDeclined = -1

// pinCount runs Replay and returns the receipt's emission count, or
// pinDeclined when the result is a Decline.
func pinCount(t *testing.T, d pinReplayer, events []store.Event, candidate Params) int {
	t.Helper()
	res, err := d.Replay(fakeCorpus{events: events}, candidate)
	if err != nil {
		t.Fatalf("Replay(%v): unexpected error: %v", candidate, err)
	}
	if res.Decline != nil {
		if res.Receipt != nil {
			t.Fatalf("Replay(%v): both a Decline and a Receipt", candidate)
		}
		return pinDeclined
	}
	if res.Receipt == nil {
		t.Fatalf("Replay(%v): neither a Decline nor a Receipt", candidate)
	}
	return res.Receipt.EmissionCount()
}

// pinCase is one candidate and the emission count it gives today.
type pinCase struct {
	name      string
	candidate Params
	want      int
}

func runPinCases(t *testing.T, d pinReplayer, events []store.Event, cases []pinCase) {
	t.Helper()
	for _, c := range cases {
		if got := pinCount(t, d, events, c.candidate); got != c.want {
			t.Errorf("%s: Replay(%v) emission count = %d, want %d (-1 means a Decline)", c.name, c.candidate, got, c.want)
		}
	}
}

// pinError pins the full text of an error Replay returns today, and that no
// result comes back alongside it.
func pinError(t *testing.T, d pinReplayer, events []store.Event, candidate Params, want string) {
	t.Helper()
	res, err := d.Replay(fakeCorpus{events: events}, candidate)
	if err == nil {
		t.Fatalf("Replay(%v) succeeded (%+v), want error %q", candidate, res, want)
	}
	if err.Error() != want {
		t.Errorf("Replay(%v) error = %q, want %q", candidate, err.Error(), want)
	}
	if res.Receipt != nil || res.Decline != nil {
		t.Errorf("Replay(%v) returned a result alongside its error: %+v", candidate, res)
	}
}

func TestReplayPins1515RuleSpike(t *testing.T) {
	d := newShippedRuleSpikeDefinition(t, newTestFlagsStore(t), ShippedDeps{}, Scope{})
	var events []store.Event
	last := pinBase
	for i := 0; i < 10; i++ {
		last = pinBase.Add(time.Duration(i) * 65 * time.Second)
		events = append(events, ruleEvt("wan-in", last))
	}
	burst := last.Add(65 * time.Second)
	for i := 0; i < 30; i++ {
		events = append(events, ruleEvt("wan-in", burst.Add(time.Duration(i)*time.Second)))
	}

	runPinCases(t, d, events, []pinCase{
		{"no candidate", nil, 8},
		{"empty candidate", Params{}, 8},
		{"multiplier", Params{"multiplier": 0.001}, 19},
		{"multiplier as int", Params{"multiplier": 2}, 19},
		{"minRate", Params{"minRate": 1000.0}, 0},
		{"window", Params{"window": "30s"}, 14},
		{"window longer than half the corpus", Params{"window": "10m"}, pinDeclined},
		{"all three", Params{"window": "30s", "multiplier": 0.001, "minRate": 0.0}, 38},
	})

	id := "rule_spike"
	pinError(t, d, events, Params{"bogus": 1},
		`engine: definition "`+id+`": replay candidate params: param "bogus" is not declared in this definition's schema`)
	pinError(t, d, events, Params{"window": "nonsense"},
		`engine: definition "`+id+`": replay candidate params: param "window": invalid duration "nonsense": time: invalid duration "nonsense"`)
	pinError(t, d, events, Params{"window": "0s"},
		`engine: definition "`+id+`": replay candidate params: param "window": value 0 is below the minimum 1e+09`)
	pinError(t, d, events, Params{"window": 60},
		`engine: definition "`+id+`": replay candidate params: param "window": want a duration string (e.g. "60s"), got int`)
}

func TestReplayPins1515ActivitySpike(t *testing.T) {
	d := newShippedActivitySpikeDefinition(t, newTestFlagsStore(t), nil, Scope{})
	var events []store.Event
	for i := 0; i < 2000; i++ {
		events = append(events, store.Event{SrcIP: "198.51.100.4", DstIP: "192.0.2.1", DstPort: 80,
			ConnState: "new", ReceivedAt: pinBase.Add(time.Duration(i) * 50 * time.Millisecond)})
	}

	runPinCases(t, d, events, []pinCase{
		{"no candidate", nil, 1801},
		{"empty candidate", Params{}, 1801},
		{"window", Params{"window": "20s"}, 1801},
		{"window longer than the corpus", Params{"window": "5m"}, pinDeclined},
		{"threshold", Params{"threshold": 50}, 1951},
		{"threshold out of reach", Params{"threshold": 100000}, 0},
		// #1602: each override value below moves the count from the
		// no-candidate pin, so a refactor that stops applying one fails here.
		{"baselineMultiplier", Params{"baselineMultiplier": 500.0}, 1402},
		{"baselineMultiplier as int", Params{"baselineMultiplier": 1000}, 164},
		{"all three", Params{"window": "20s", "threshold": 50, "baselineMultiplier": 200.0}, 1761},
	})

	id := "activity_spike"
	pinError(t, d, events, Params{"bogus": 1},
		`engine: definition "`+id+`": replay candidate params: param "bogus" is not declared in this definition's schema`)
	pinError(t, d, events, Params{"window": "nonsense"},
		`engine: definition "`+id+`": replay candidate params: param "window": invalid duration "nonsense": time: invalid duration "nonsense"`)
	pinError(t, d, events, Params{"window": "0s"},
		`engine: definition "`+id+`": replay candidate params: param "window": value 0 is below the minimum 1e+09`)
	pinError(t, d, events, Params{"threshold": 0},
		`engine: definition "`+id+`": replay candidate params: param "threshold": value 0 is below the minimum 1`)
}

func TestReplayPins1515Declarative(t *testing.T) {
	d := buildReplayTestDef(t) // window 10s, threshold 5
	events := watchedEvents(pinBase, 15)

	runPinCases(t, d, events, []pinCase{
		{"no candidate", nil, 11},
		{"empty candidate", Params{}, 11},
		{"threshold", Params{"threshold": 9}, 7},
		{"threshold as int", Params{"threshold": 1}, 15},
		{"window", Params{"window": "3s"}, 0},
		{"window longer than the corpus", Params{"window": "1h"}, pinDeclined},
		{"both", Params{"window": "3s", "threshold": 2}, 14},
	})

	id := d.def.ID
	pinError(t, d, events, Params{"bogus": 1},
		`engine: definition "`+id+`": replay candidate params: param "bogus" is not declared in this definition's schema`)
	pinError(t, d, events, Params{"window": "nonsense"},
		`engine: definition "`+id+`": replay candidate params: param "window": invalid duration "nonsense": time: invalid duration "nonsense"`)
	pinError(t, d, events, Params{"window": "0s"},
		`engine: definition "`+id+`": replay candidate params: param "window": value 0 is below the minimum 1e+09`)
	pinError(t, d, events, Params{"threshold": 0},
		`engine: definition "`+id+`": replay candidate params: param "threshold": value 0 is below the minimum 1`)
}

func TestReplayPins1515GlobalSpike(t *testing.T) {
	d := newShippedGlobalSpikeDefinition(t, newTestFlagsStore(t), &fixedRate{}, nil)
	var events []store.Event
	for i := 0; i < 300; i++ {
		events = append(events, store.Event{SrcIP: "203.0.113.9", ReceivedAt: pinBase.Add(time.Duration(i) * time.Second)})
	}
	burst := pinBase.Add(300 * time.Second)
	for i := 0; i < 600; i++ {
		events = append(events, store.Event{SrcIP: "203.0.113.9", ReceivedAt: burst.Add(time.Duration(i) * 100 * time.Millisecond)})
	}

	runPinCases(t, d, events, []pinCase{
		{"no candidate", nil, 5},
		{"empty candidate", Params{}, 5},
		// #1602: each single-param value moves the count from 5, so a
		// refactor that stops applying one override fails here.
		{"multiplier", Params{"multiplier": 8.0}, 2},
		{"multiplier as int", Params{"multiplier": 10}, 1},
		{"minEPS", Params{"minEPS": 1000.0}, 0},
		{"minEPS as int", Params{"minEPS": 11}, 0},
		{"both", Params{"multiplier": 0.001, "minEPS": 0.0}, 34},
	})

	id := "global_spike"
	pinError(t, d, events, Params{"bogus": 1},
		`engine: definition "`+id+`": replay candidate params: param "bogus" is not declared in this definition's schema`)
	// This definition takes no window override: the schema does not list one.
	pinError(t, d, events, Params{"window": "30s"},
		`engine: definition "`+id+`": replay candidate params: param "window" is not declared in this definition's schema`)
	pinError(t, d, events, Params{"multiplier": "fast"},
		`engine: definition "`+id+`": replay candidate params: param "multiplier": want a number, got string`)
}

func TestReplayPins1515DestSpread(t *testing.T) {
	d := newShippedDestSpreadDefinition(t, "outbound_anomaly", FlagsSink(newTestFlagsStore(t)), nil, Scope{}, true)
	var events []store.Event
	for i := 0; i < 40; i++ {
		// A loopback source: it must be non-public for this definition, and the
		// documentation ranges count as public to the engine.
		events = append(events, lanEvt("127.0.0.50", pub3(i), pinBase.Add(time.Duration(i)*10*time.Second)))
	}

	runPinCases(t, d, events, []pinCase{
		{"no candidate", nil, 16},
		{"empty candidate", Params{}, 16},
		{"threshold", Params{"threshold": 5}, 36},
		{"threshold out of reach", Params{"threshold": 1000}, 0},
	})

	id := "outbound_anomaly"
	pinError(t, d, events, Params{"bogus": 1},
		`engine: definition "`+id+`": replay candidate params: param "bogus" is not declared in this definition's schema`)
	pinError(t, d, events, Params{"window": "30s"},
		`engine: definition "`+id+`": replay candidate params: param "window" is not declared in this definition's schema`)
	pinError(t, d, events, Params{"threshold": 0},
		`engine: definition "`+id+`": replay candidate params: param "threshold": value 0 is below the minimum 1`)
}

func TestReplayPins1515LowSlowScan(t *testing.T) {
	params := Params{
		"window":             (5 * time.Minute).String(),
		"portThreshold":      3,
		"hostThreshold":      3,
		"minObservation":     (30 * time.Second).String(),
		"dropRatio":          0.5,
		"baselineMultiplier": 1.0,
	}
	d := newShippedLowSlowScanDefinition(t, FlagsSink(newTestFlagsStore(t)), params, Scope{}, true)
	events := lowSlowRampEvents("203.0.113.21", 70, 5*time.Second, pinBase)

	runPinCases(t, d, events, []pinCase{
		{"no candidate", nil, 34},
		{"empty candidate", Params{}, 34},
		{"portThreshold", Params{"portThreshold": 30}, 11},
		{"hostThreshold", Params{"hostThreshold": 30}, 11},
		{"baselineMultiplier", Params{"baselineMultiplier": 50.0}, 0},
		{"baselineMultiplier as int", Params{"baselineMultiplier": 4}, 22},
		{"all four", Params{"portThreshold": 30, "hostThreshold": 30, "dropRatio": 0.9, "baselineMultiplier": 2.0}, 11},
	})

	// #1602: every event above is a drop, so no dropRatio can move that
	// count. Here only one event in three is a drop: the configured 0.5
	// never fires, and only an applied lower dropRatio lets it.
	mixed := lowSlowRampEvents("203.0.113.21", 70, 5*time.Second, pinBase)
	for i := range mixed {
		if i%3 != 0 {
			mixed[i].Action = store.ActionAccept
		}
	}
	runPinCases(t, d, mixed, []pinCase{
		{"mixed: no candidate", nil, 0},
		{"mixed: dropRatio", Params{"dropRatio": 0.3}, 34},
		{"mixed: dropRatio as int", Params{"dropRatio": 0}, 34},
	})

	id := "low_slow_scan"
	pinError(t, d, events, Params{"bogus": 1},
		`engine: definition "`+id+`": replay candidate params: param "bogus" is not declared in this definition's schema`)
	pinError(t, d, events, Params{"window": "30s"},
		`engine: definition "`+id+`": replay candidate params: param "window" is not declared in this definition's schema`)
	pinError(t, d, events, Params{"dropRatio": 2.0},
		`engine: definition "`+id+`": replay candidate params: param "dropRatio": value 2 exceeds the maximum 1`)
}
