// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"encoding/json"
	"reflect"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/config"
	"github.com/tomlawesome/mikroview/internal/flags"
	"github.com/tomlawesome/mikroview/internal/seen"
	"github.com/tomlawesome/mikroview/internal/store"
	"github.com/tomlawesome/mikroview/internal/syslog"
)

// #1530, design step 5: a handler that built its response as a
// map[string]any now builds a named struct, so the front end's type can
// be generated from it. These tests hold the wire to what the map sent:
// the same keys, present or absent alike, with the same values.

// sameJSON fails unless the old map and the new struct marshal to the
// same JSON value. Compared decoded, not byte for byte: a map marshals
// its keys sorted and a struct in field order, and key order means
// nothing on the wire.
func sameJSON(t *testing.T, name string, old map[string]any, now any) {
	t.Helper()
	a, err := json.Marshal(old)
	if err != nil {
		t.Fatalf("%s: marshalling the map: %v", name, err)
	}
	b, err := json.Marshal(now)
	if err != nil {
		t.Fatalf("%s: marshalling the struct: %v", name, err)
	}
	var av, bv any
	if err := json.Unmarshal(a, &av); err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	if err := json.Unmarshal(b, &bv); err != nil {
		t.Fatalf("%s: %v", name, err)
	}
	if !reflect.DeepEqual(av, bv) {
		t.Errorf("%s: wire changed\n map:    %s\n struct: %s", name, a, b)
	}
}

func TestConfigValidateResponseWireUnchanged(t *testing.T) {
	t.Parallel()
	for name, problems := range map[string][]config.TextProblem{
		"none (nil)": nil,
		"empty":      {},
		"two": {
			{Line: 6, Key: "listen.htp", Severity: config.TextFatal, Message: "listen.htp is not a setting MikroView knows"},
			{Severity: config.TextWarning, Message: "a warning about the whole file"},
		},
	} {
		sameJSON(t, name, map[string]any{"problems": problems}, configValidateResponse{Problems: problems})
	}
}

// handleSeenValues built map[string]any{"fields": map[string][]seen.Value}
// with each key string(field).
func TestSeenValuesResponseWireUnchanged(t *testing.T) {
	t.Parallel()
	at := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	for name, fields := range map[string]map[seen.Field][]seen.Value{
		"empty lists": {seen.FieldProto: {}, seen.FieldInterface: {}},
		"values": {
			seen.FieldProto:     {{Value: "tcp", FirstSeen: at, LastSeen: at.Add(time.Hour)}},
			seen.FieldInterface: {{Value: "ether1", FirstSeen: at, LastSeen: at}, {Value: "bridge", FirstSeen: at, LastSeen: at}},
		},
	} {
		old := make(map[string][]seen.Value, len(fields))
		for field, values := range fields {
			old[string(field)] = values
		}
		sameJSON(t, name, map[string]any{"fields": old}, seenValuesResponse{Fields: fields})
	}
}

// handleHealthz and handleSetupOnlyHealthz built maps; the two answers
// now share healthzCommon.
func TestHealthzResponsesWireUnchanged(t *testing.T) {
	t.Parallel()
	at := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	common := healthzCommon{Status: "ok", Time: at, Uptime: "1h0m0s", UptimeSeconds: 3600, Version: "dev"}
	dbip := "dbip"
	for name, src := range map[string]*string{"no source": nil, "dbip": &dbip} {
		sameJSON(t, name, map[string]any{
			"status": "ok", "time": at, "uptime": "1h0m0s", "uptimeSeconds": int64(3600), "version": "dev",
			"geoip": src != nil, "geoSource": src,
		}, healthzResponse{healthzCommon: common, GeoIP: src != nil, GeoSource: src})
	}
	sameJSON(t, "setup-only", map[string]any{
		"status": "ok", "mode": "setup-only", "time": at, "uptime": "1h0m0s", "uptimeSeconds": int64(3600), "version": "dev",
	}, setupOnlyHealthz{healthzCommon: common, Mode: healthzSetupOnly})
}

// handleFlagsList set baselinesWarming only when it could say.
func TestFlagsResponseWireUnchanged(t *testing.T) {
	t.Parallel()
	at := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	series := []flags.FlagTimeBucket{{Time: at, ByType: map[flags.Type]uint64{}}}
	list := []flags.Flag{}
	warm := true
	for name, warming := range map[string]*bool{"cannot say": nil, "warming": &warm} {
		old := map[string]any{"flags": list, "timeSeries": series}
		if warming != nil {
			old["baselinesWarming"] = *warming
		}
		sameJSON(t, name, old, flagsResponse{Flags: list, TimeSeries: series, BaselinesWarming: warming})
	}
}

// handleStats set engine only with an engine wired and restoredTo only
// after a warm restart; oldestHeld is null on an empty buffer.
func TestStatsResponseWireUnchanged(t *testing.T) {
	t.Parallel()
	at := time.Date(2026, 12, 10, 9, 0, 0, 0, time.UTC)
	byAction := map[store.Action]uint64{store.Action("drop"): 4}
	tops := []store.RuleCount{{Rule: "drop-wan", Count: 4}}
	series := []store.TimeBucket{{Time: at, ByAction: byAction}}
	mem := StoreSettings{MaxMemory: 1 << 20, Min: 1 << 10, Max: 1 << 30}
	sl := syslog.ListenerStats{InUse: 1, Capacity: 8}
	for _, warm := range []bool{false, true} {
		old := map[string]any{
			"total": uint64(4), "byAction": byAction, "topRules": tops, "timeSeries": series,
			"eventsPerSecond": 0.5, "capacity": 100, "count": 4, "windowSeconds": 60,
			"oldestHeld": oldestHeldJSON(time.Time{}), "memory": mem,
			"liveSince": at.Format(time.RFC3339), "connectedClients": 2, "syslog": sl,
		}
		now := statsResponse{
			Total: 4, ByAction: byAction, TopRules: tops, TimeSeries: series,
			EventsPerSecond: 0.5, Capacity: 100, Count: 4, WindowSeconds: 60,
			OldestHeld: oldestHeldJSON(time.Time{}), Memory: mem,
			LiveSince: at.Format(time.RFC3339), ConnectedClients: 2, Syslog: sl,
		}
		name := "cold, no engine"
		if warm {
			name = "warm, engine"
			old["oldestHeld"], now.OldestHeld = at, oldestHeldJSON(at)
			old["engine"] = map[string]any{"behind": uint64(3), "behindSeconds": 1.5, "outrun": uint64(0)}
			now.Engine = &statsEngine{Behind: 3, BehindSeconds: 1.5, Outrun: 0}
			old["restoredTo"] = at.Format(time.RFC3339)
			now.RestoredTo = at.Format(time.RFC3339)
		}
		sameJSON(t, name, old, now)
	}
}
