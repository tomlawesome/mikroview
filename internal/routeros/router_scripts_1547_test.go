// SPDX-License-Identifier: AGPL-3.0-only

package routeros_test

import (
	"errors"
	"fmt"
	"os"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"testing"

	"github.com/tomlawesome/mikroview/internal/blcatalogue"
	"github.com/tomlawesome/mikroview/internal/ingest"
	"github.com/tomlawesome/mikroview/internal/routeros"
)

// #1547: what the generated scripts leave behind when the router does not
// hold still for them. Each test runs the real generated script on
// fakeRouter (fakerouter_1547_test.go) and looks at the outcome, never at
// the script's text, so it holds for any script that behaves.

// The two limits a loader keeps (#1547). 15,000 is the largest list the
// guide says a router is asked to hold; 1 MiB is that many lines at the
// longest format's length, rounded up.
const (
	maxListEntries = 15000
	maxListBytes   = 1 << 20
)

// loadRouter is a router with key's loader pasted, its files served from
// v4 and v6 (v6 "" leaves IPv6 off).
func loadRouter(t *testing.T, key, v4, v6 string) *fakeRouter {
	t.Helper()
	r := newFakeRouter()
	serve(t, r, key, v4, v6)
	block, err := routeros.BlocklistBlock(routeros.BlocklistRequest{RouterOSVersion: "7.24.4", Lists: []routeros.BlocklistChoice{{
		Key: key, Direction: blcatalogue.DirectionFrom, IPv6: v6 != "", Refresh: blcatalogue.RefreshDaily,
	}}})
	if err != nil {
		t.Fatal(err)
	}
	loader := block.Steps()[0]
	if !strings.Contains(loader, "/system script add name="+blcatalogue.ListName(key)) {
		t.Fatalf("the block's first step is not the loader: %.80s", loader)
	}
	if _, err := r.run(loader); err != nil {
		t.Fatal(err)
	}
	return r
}

func serve(t *testing.T, r *fakeRouter, key, v4, v6 string) {
	t.Helper()
	l, ok := blcatalogue.Lookup(key)
	if !ok {
		t.Fatalf("no list %q", key)
	}
	r.web[l.URL] = v4
	if v6 != "" {
		r.web[l.URL6] = v6
	}
}

func load(t *testing.T, r *fakeRouter, key string) {
	t.Helper()
	if cut, err := r.run("/system script run " + blcatalogue.ListName(key)); err != nil || cut {
		t.Fatalf("the loader stopped: cut %v, error %v", cut, err)
	}
}

func spamhausFile(prefixes ...string) string {
	var b strings.Builder
	for i, p := range prefixes {
		fmt.Fprintf(&b, `{"cidr":"%s","sblid":"SBL%d","rir":"ripencc"}`+"\n", p, 1000+i)
	}
	return b.String() + `{"type":"metadata","records":2}` + "\n"
}

func lines(a ...string) string { return strings.Join(a, "\n") + "\n" }

func holdsAll(have, want []string) bool {
	return !slices.ContainsFunc(want, func(a string) bool { return !slices.Contains(have, a) })
}

// nothingLeft fails for a staging entry or a fetched file.
func nothingLeft(t *testing.T, r *fakeRouter) {
	t.Helper()
	for _, menu := range []string{menuV4, menuV6} {
		for _, it := range r.menus[menu] {
			if strings.HasSuffix(text(it.props["list"]), "-next") {
				t.Errorf("a staging entry is left: %v %v", it.props["list"], it.props["address"])
				break
			}
		}
	}
	if n := len(r.menus[fileMenu]); n > 0 {
		t.Errorf("%d fetched files left", n)
	}
}

// The recorded run this model has to agree with before any of the rest
// means anything: 7.24.4-blocklist.log section 5, "4 loaded, 14 skipped".
func TestFakeRouterMatchesTheRecordedHostileRun(t *testing.T) {
	script, err := os.ReadFile("../../scripts/live-blocklist-chr.sh")
	if err != nil {
		t.Fatal(err)
	}
	_, rest, _ := strings.Cut(string(script), `cat >"$PROBE_DIR/hostile.txt" <<'EOF'`+"\n")
	hostile, _, ok := strings.Cut(rest, "\nEOF\n")
	if !ok {
		t.Fatal("no hostile.txt in scripts/live-blocklist-chr.sh")
	}
	r := loadRouter(t, "et", hostile+"\n", "")
	load(t, r, "et")
	// The fourth is the line with words after its address.
	before, _, ok := strings.Cut(hostile, " trailing words")
	if !ok {
		t.Fatal("no line with trailing words in hostile.txt")
	}
	want := []string{"192.0.2.10", "198.51.100.0/24", "203.0.113.7", strings.TrimSpace(before[strings.LastIndex(before, "\n"):])}
	slices.Sort(want)
	if got := r.addresses(menuV4, "mv-bl-et"); !slices.Equal(got, want) {
		t.Errorf("loaded %v, the router loaded %v", got, want)
	}
	if want := "info mikroview blocklist: et: 4 loaded, 14 skipped"; !slices.Contains(r.log, want) {
		t.Errorf("log %q, the router logged %q", r.log, want)
	}
}

// The power can go after any single change a refresh makes. Whatever the
// moment, the live list holds the whole old list or the whole new one,
// and the next refresh leaves exactly the new one.
func TestBlocklistRefreshCutShortNeverThinsTheList(t *testing.T) {
	type side struct {
		menu, list string
		old, new   []string
	}
	et := func(old, new []string) []side { return []side{{menuV4, "mv-bl-et", old, new}} }
	both := []side{
		{menuV4, "mv-bl-spamhaus", []string{"198.51.100.0/25", "203.0.113.0/24"}, []string{"192.0.2.0/24", "203.0.113.0/24"}},
		{menuV6, "mv-bl-spamhaus6", []string{"2001:db8:1::/48", "2001:db8:2::/48"}, []string{"2001:db8:2::/48", "2001:db8:3::/48"}},
	}
	for _, c := range []struct {
		name, key string
		sides     []side
	}{
		{"some entries change", "et", et([]string{"192.0.2.1", "192.0.2.2", "192.0.2.3"}, []string{"192.0.2.2", "192.0.2.3", "192.0.2.4", "192.0.2.5"})},
		{"every entry changes", "et", et([]string{"192.0.2.1", "192.0.2.2"}, []string{"192.0.2.8", "192.0.2.9"})},
		{"nothing changes", "et", et([]string{"192.0.2.1", "192.0.2.2"}, []string{"192.0.2.1", "192.0.2.2"})},
		{"IPv4 and IPv6", "spamhaus", both},
	} {
		old4, new4, old6, new6 := lines(c.sides[0].old...), lines(c.sides[0].new...), "", ""
		if len(c.sides) == 2 {
			old4, new4 = spamhausFile(c.sides[0].old...), spamhausFile(c.sides[0].new...)
			old6, new6 = spamhausFile(c.sides[1].old...), spamhausFile(c.sides[1].new...)
		}
		t.Run(c.name, func(t *testing.T) {
			for at := 1; !t.Failed(); at++ {
				if at > 500 {
					t.Fatal("the refresh never ends")
				}
				r := loadRouter(t, c.key, old4, old6)
				load(t, r, c.key)
				serve(t, r, c.key, new4, new6)

				writes := 0
				r.afterWrite = func() {
					if writes++; writes == at {
						panic(powerCut{})
					}
				}
				cut, err := r.run("/system script run " + blcatalogue.ListName(c.key))
				if err != nil {
					t.Fatalf("the refresh stopped: %v", err)
				}
				r.afterWrite = nil
				if cut {
					for _, s := range c.sides {
						if live := r.addresses(s.menu, s.list); !holdsAll(live, s.old) && !holdsAll(live, s.new) {
							t.Errorf("power cut after change %d: %s holds %v, neither all of the old list %v nor all of the new %v", at, s.list, live, s.old, s.new)
						}
					}
					load(t, r, c.key)
				}
				for _, s := range c.sides {
					if live := r.addresses(s.menu, s.list); !slices.Equal(live, s.new) {
						t.Errorf("cut after change %d, then a full refresh: %s holds %v, want %v", at, s.list, live, s.new)
					}
				}
				nothingLeft(t, r)
				if !cut {
					if at < 3 {
						t.Errorf("only %d changes seen: this test cut next to nothing", at-1)
					}
					return
				}
			}
		})
	}
}

// One entry the router will not move must cost that entry at most, and
// the log must not call the refresh a clean load.
func TestBlocklistRefreshWithARefusedMoveKeepsTheListAndSaysSo(t *testing.T) {
	r := loadRouter(t, "et", lines("192.0.2.1", "192.0.2.2"), "")
	load(t, r, "et")
	serve(t, r, "et", lines("192.0.2.2", "192.0.2.3", "192.0.2.4"), "")
	r.log = nil
	refused := false
	r.beforeSet = func(menu, id string) error {
		if it := r.item(menu, id); menu == menuV4 && it != nil && text(it.props["address"]) == "192.0.2.3" {
			refused = true
			return errors.New("failure: not enough memory")
		}
		return nil
	}
	_, _ = r.run("/system script run mv-bl-et") // stopping is allowed; thinning the list is not
	if !refused {
		t.Fatal("no move was refused: this test exercised nothing")
	}
	if live := r.addresses(menuV4, "mv-bl-et"); !holdsAll(live, []string{"192.0.2.2"}) {
		t.Errorf("mv-bl-et holds %v: an entry on both the old and the new list is gone", live)
	}
	if slices.ContainsFunc(r.log, func(l string) bool { return strings.HasPrefix(l, "info ") && strings.Contains(l, " loaded") }) {
		t.Errorf("logged as a clean load: %q", r.log)
	}
}

// A list over either limit is refused whole: the one in place stands, the
// log says which limit in one line, and nothing is left behind.
func TestBlocklistOverALimitLeavesTheListInPlace(t *testing.T) {
	hosts := func(n int) string {
		var b strings.Builder
		for i := range n {
			fmt.Fprintf(&b, "198.18.%d.%d\n", i/256, i%256)
		}
		return b.String()
	}
	// padded is a file of exactly size bytes: a comment line, then body.
	padded := func(body string, size int) string {
		return "#" + strings.Repeat("x", size-len(body)-2) + "\n" + body
	}
	v6 := `{"cidr":"2001:db8:9::/48","sblid":"SBL9","rir":"ripencc"}` + "\n"
	over := strconv.Itoa(maxListBytes + 1)

	for _, c := range []struct {
		name, key, v4, v6 string
		menu, list        string
		loads             int // 0: refused
		log               string
		unread            bool // the file must not be read at all
	}{
		{
			"15,000 entries load", "et", hosts(maxListEntries), "", menuV4, "mv-bl-et", maxListEntries,
			"info mikroview blocklist: et: 15000 loaded, 0 skipped", false,
		},
		{
			"15,001 entries", "et", hosts(maxListEntries + 1), "", menuV4, "mv-bl-et", 0,
			"warning mikroview blocklist: et: the file holds over 15,000 entries; the list stands as it was", false,
		},
		{
			"1 MiB loads", "et", padded("192.0.2.8\n", maxListBytes), "", menuV4, "mv-bl-et", 1,
			"info mikroview blocklist: et: 1 loaded, 0 skipped", false,
		},
		{
			"a byte over 1 MiB", "et", padded("192.0.2.8\n", maxListBytes+1), "", menuV4, "mv-bl-et", 0,
			"warning mikroview blocklist: et: the file is over 1 MiB (" + over + " bytes); the list stands as it was", true,
		},
		{
			"a byte over 1 MiB, IPv6", "spamhaus", spamhausFile("192.0.2.0/24"), padded(v6, maxListBytes+1), menuV6, "mv-bl-spamhaus6", 0,
			"warning mikroview blocklist: spamhaus (IPv6): the file is over 1 MiB (" + over + " bytes); the list stands as it was", false,
		},
	} {
		t.Run(c.name, func(t *testing.T) {
			first4, first6 := lines("192.0.2.1", "192.0.2.2"), ""
			before := []string{"192.0.2.1", "192.0.2.2"}
			if c.v6 != "" {
				first4, first6 = spamhausFile("192.0.2.0/24"), spamhausFile("2001:db8:1::/48")
				before = []string{"2001:db8:1::/48"}
			}
			r := loadRouter(t, c.key, first4, first6)
			load(t, r, c.key)
			serve(t, r, c.key, c.v4, c.v6)
			r.log, r.reads = nil, 0
			load(t, r, c.key)

			live := r.addresses(c.menu, c.list)
			if c.loads > 0 && len(live) != c.loads {
				t.Errorf("%s holds %d entries, want %d", c.list, len(live), c.loads)
			}
			if c.loads == 0 && !slices.Equal(live, before) {
				t.Errorf("%s holds %d entries, want the %d it had", c.list, len(live), len(before))
			}
			var said []string
			for _, l := range r.log {
				if c.v6 == "" || strings.Contains(l, "(IPv6)") {
					said = append(said, l)
				}
			}
			if !slices.Equal(said, []string{c.log}) {
				t.Errorf("logged %q, want only %q", said, c.log)
			}
			if c.unread && r.reads > 0 {
				t.Errorf("read the oversized file %d times; its size alone refuses it", r.reads)
			}
			nothingLeft(t, r)
		})
	}
}

// Switching IPv6 off removes the IPv6 list and anything a load kept
// beside it; the undo reaches both already, by ^mv-bl-spamhaus.
func TestBlocklistSwitchingIPv6OffLeavesNoIPv6Entries(t *testing.T) {
	r := loadRouter(t, "spamhaus", spamhausFile("192.0.2.0/24"), spamhausFile("2001:db8:1::/48"))
	load(t, r, "spamhaus")
	block, err := routeros.BlocklistBlock(routeros.BlocklistRequest{
		RouterOSVersion: "7.24.4", HeldIPv6: map[string]bool{"spamhaus": true},
		Lists: []routeros.BlocklistChoice{{Key: "spamhaus", Direction: blcatalogue.DirectionFrom, Refresh: blcatalogue.RefreshDaily}},
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, step := range block.Steps() {
		if strings.HasPrefix(step, "/ipv6 firewall address-list ") {
			if _, err := r.run(step); err != nil {
				t.Fatal(err)
			}
		}
	}
	for _, it := range r.menus[menuV6] {
		t.Errorf("left behind: %v %v", it.props["list"], it.props["address"])
	}
	if len(r.addresses(menuV4, "mv-bl-spamhaus")) != 1 {
		t.Error("the IPv4 list went with it")
	}
}

// Every list offered has to load, so none may sit over a limit.
func TestBlocklistLimitsAdmitEveryListOffered(t *testing.T) {
	facts := regexp.MustCompile(`^\*\*([0-9,]+)\*\* .*?· ([0-9]+) KB`)
	for _, l := range blcatalogue.Lists() {
		m := facts.FindStringSubmatch(l.Facts)
		if m == nil {
			t.Errorf("%s: no count and size in %q", l.Key, l.Facts)
			continue
		}
		entries, _ := strconv.Atoi(strings.ReplaceAll(m[1], ",", ""))
		kb, _ := strconv.Atoi(m[2])
		if entries == 0 || entries > maxListEntries || kb*1024 > maxListBytes {
			t.Errorf("%s: %d entries, %d KB is over the limits", l.Key, entries, kb)
		}
	}
}

// push runs the push script for kinds and returns what arrived, by kind.
func push(t *testing.T, r *fakeRouter, kinds ...string) (map[ingest.Kind]ingest.Payload, error) {
	t.Helper()
	r.posts = nil
	_, err := r.run(routeros.PushScript("mikroview.example", "token", kinds, "a"))
	got := map[ingest.Kind]ingest.Payload{}
	for _, body := range r.posts {
		p, derr := ingest.DecodePayload(strings.NewReader(body))
		if derr != nil {
			t.Fatalf("MikroView refuses the push: %v\n%s", derr, body)
		}
		if p.Page != 1 || p.Pages != 1 {
			t.Errorf("%s arrived as page %d of %d", p.Kind, p.Page, p.Pages)
		}
		got[p.Kind] = p
	}
	return got, err
}

// loadedAt is what the ledger's "refreshed 04:17" reads: the last load
// that succeeded, whether or not it changed anything.
func TestBlocklistLoadedAtIsTheLastSuccessfulLoad(t *testing.T) {
	r := loadRouter(t, "et", lines("192.0.2.1", "192.0.2.2"), "")
	loadedAt := func() string {
		t.Helper()
		got, err := push(t, r, "address-list-count")
		if err != nil {
			t.Fatal(err)
		}
		for _, c := range got[ingest.KindAddressListCount].AddressListCounts {
			if c.List == "mv-bl-et" && c.Family == "ip" {
				if c.Count != 2 {
					t.Errorf("count %d, want 2", c.Count)
				}
				return c.LoadedAt
			}
		}
		t.Fatal("mv-bl-et not reported")
		return ""
	}
	const mon, tue, wed = "2026-10-05 04:31:02", "2026-10-06 04:31:02", "2026-10-07 04:31:02"
	r.now = mon
	load(t, r, "et")
	if got := loadedAt(); got != mon {
		t.Errorf("loadedAt %q after the first load, want %q", got, mon)
	}
	r.now = tue
	load(t, r, "et") // the same list again
	if got := loadedAt(); got != tue {
		t.Errorf("loadedAt %q after an unchanged refresh, want %q", got, tue)
	}
	r.now = wed
	clear(r.web)
	load(t, r, "et") // the fetch fails
	if got := loadedAt(); got != tue {
		t.Errorf("loadedAt %q after a failed fetch, want still %q", got, tue)
	}
}

// A router whose lists an earlier loader wrote still reports them.
func TestBlocklistLoadedAtReadsAListFromAnEarlierLoader(t *testing.T) {
	r := newFakeRouter()
	r.add(menuV4, map[string]any{"list": "mv-bl-et", "address": "192.0.2.1"})
	got, err := push(t, r, "address-list-count")
	if err != nil {
		t.Fatal(err)
	}
	seen := false
	for _, c := range got[ingest.KindAddressListCount].AddressListCounts {
		if c.List == "mv-bl-et" && c.Family == "ip" {
			seen = true
			if c.Count != 1 || c.LoadedAt != r.now {
				t.Errorf("reported %+v, want 1 entry loaded at %s", c, r.now)
			}
		}
	}
	if !seen {
		t.Error("mv-bl-et not reported")
	}
}

// getTables are the pushed tables whose block goes back to the router for
// each row, three rows each, and how a row is named once it arrives.
var getTables = []struct {
	name, kind, menu string
	row              func(i int) map[string]any
	arrived          func(ingest.Payload) []string
	want             []string // rows 0 and 2
}{
	{"filter rules", "filter-rule", "ip/firewall/filter", ruleRow, func(p ingest.Payload) (out []string) {
		for _, x := range p.FilterRules {
			out = append(out, fmt.Sprintf("%d %s", x.Ordinal, x.Comment))
		}
		return
	}, []string{"0 row 0", "2 row 2"}},
	{"IPv4 raw rules", "raw-rule", "ip/firewall/raw", ruleRow, rawArrived, []string{"ip 0 row 0", "ip 2 row 2"}},
	{"IPv6 raw rules", "raw-rule", "ipv6/firewall/raw", ruleRow, rawArrived, []string{"ipv6 0 row 0", "ipv6 2 row 2"}},
	{"address list", "address-list", menuV4, func(i int) map[string]any {
		return map[string]any{"list": "lan", "address": fmt.Sprintf("192.0.2.%d", i), "dynamic": false}
	}, func(p ingest.Payload) (out []string) {
		for _, x := range p.AddressList {
			out = append(out, x.Address)
		}
		return
	}, []string{"192.0.2.0", "192.0.2.2"}},
	{"services", "ip-service", "ip/service", func(i int) map[string]any {
		return map[string]any{"name": fmt.Sprintf("svc%d", i), "port": int64(8000 + i), "disabled": false, "dynamic": false}
	}, func(p ingest.Payload) (out []string) {
		for _, x := range p.IPServices {
			out = append(out, x.Name)
		}
		return
	}, []string{"svc0", "svc2"}},
}

func ruleRow(i int) map[string]any {
	return map[string]any{
		"comment": fmt.Sprintf("row %d", i), "chain": "forward", "action": "drop", "log": false,
		"disabled": false, "dynamic": false, "packets": int64(i), "bytes": int64(i * 100),
	}
}

func rawArrived(p ingest.Payload) (out []string) {
	for _, x := range p.RawRules {
		out = append(out, fmt.Sprintf("%s %d %s", x.Family, x.Ordinal, x.Comment))
	}
	return
}

// A row that goes between the table being read and its own `get`s costs
// that row alone: the others arrive under the ordinals they had, as one
// whole page, and so do the tables after it.
func TestPushSkipsARowThatGoesWhileItRuns(t *testing.T) {
	for _, c := range getTables {
		t.Run(c.name, func(t *testing.T) {
			for nth := 1; !t.Failed(); nth++ {
				r := newFakeRouter()
				var ids []string
				for i := range 3 {
					ids = append(ids, r.add(c.menu, c.row(i)))
				}
				r.add("ip/arp", map[string]any{"address": "192.0.2.77", "mac-address": "00:00:5E:00:53:01"})
				gets, gone := 0, false
				r.beforeGet = func(menu, id, _ string) error {
					if menu == c.menu && id == ids[1] && !gone {
						if gets++; gets == nth {
							gone = true
							r.remove(menu, id)
						}
					}
					return nil
				}
				got, err := push(t, r, c.kind, "arp")
				if !gone {
					if nth == 1 {
						t.Fatal("the block never read the row back: this test removed nothing")
					}
					return
				}
				if err != nil {
					t.Errorf("row 1 gone at its get %d: the script stopped: %v", nth, err)
				}
				if rows := c.arrived(got[ingest.Kind(c.kind)]); !slices.Equal(rows, c.want) {
					t.Errorf("row 1 gone at its get %d: arrived %q, want %q", nth, rows, c.want)
				}
				if len(got[ingest.KindARP].ARP) != 1 {
					t.Errorf("row 1 gone at its get %d: the table after it did not arrive", nth)
				}
			}
		})
	}
}

// Skipping is for a row that has gone. A get that fails on a row still
// there is a real failure: the script stops, and MikroView is not sent a
// table with holes in it that looks whole.
func TestPushStillStopsWhenARowThatIsThereCannotBeRead(t *testing.T) {
	for _, c := range getTables {
		t.Run(c.name, func(t *testing.T) {
			r := newFakeRouter()
			var ids []string
			for i := range 3 {
				ids = append(ids, r.add(c.menu, c.row(i)))
			}
			r.beforeGet = func(menu, id, _ string) error {
				if menu == c.menu && id == ids[1] {
					return errors.New("failure: not permitted")
				}
				return nil
			}
			got, err := push(t, r, c.kind)
			if err == nil || !strings.Contains(err.Error(), "not permitted") {
				t.Errorf("the script ended with %v, want the router's own error", err)
			}
			if p, sent := got[ingest.Kind(c.kind)]; sent {
				t.Errorf("a table missing rows was sent: %q", c.arrived(p))
			}
		})
	}
}

// The count block reads a list a loader may be swapping at that moment.
func TestPushCountsSurviveAListGoingWhileTheyAreRead(t *testing.T) {
	r := newFakeRouter()
	for _, a := range []string{"192.0.2.1", "192.0.2.2"} {
		r.add(menuV4, map[string]any{"list": "mv-bl-et", "address": a})
	}
	r.add(menuV4, map[string]any{"list": "mv-bl-bindef", "address": "192.0.2.9"})
	gone := false
	r.beforeGet = func(menu, id, _ string) error {
		it := r.item(menu, id)
		if gone || menu != menuV4 || it == nil || text(it.props["list"]) != "mv-bl-et" {
			return nil
		}
		gone = true
		for _, x := range slices.Clone(r.menus[menuV4]) {
			if text(x.props["list"]) == "mv-bl-et" {
				r.remove(menuV4, x.id)
			}
		}
		return nil
	}
	got, err := push(t, r, "address-list-count")
	if !gone {
		t.Fatal("the block never read mv-bl-et back: this test removed nothing")
	}
	if err != nil {
		t.Fatalf("the script stopped: %v", err)
	}
	counts := got[ingest.KindAddressListCount].AddressListCounts
	if want := 2 * len(blcatalogue.ListNames()); len(counts) != want {
		t.Errorf("%d counts arrived, want %d", len(counts), want)
	}
	for _, c := range counts {
		if c.List == "mv-bl-bindef" && c.Family == "ip" && (c.Count != 1 || c.LoadedAt != r.now) {
			t.Errorf("another list's count changed: %+v", c)
		}
	}
}

// And a count that cannot be read, on a list still there, is a failure.
func TestPushCountsStillStopWhenAListThatIsThereCannotBeRead(t *testing.T) {
	r := newFakeRouter()
	r.add(menuV4, map[string]any{"list": "mv-bl-et", "address": "192.0.2.1"})
	r.beforeGet = func(string, string, string) error { return errors.New("failure: not permitted") }
	got, err := push(t, r, "address-list-count")
	if err == nil || !strings.Contains(err.Error(), "not permitted") {
		t.Errorf("the script ended with %v, want the router's own error", err)
	}
	if _, sent := got[ingest.KindAddressListCount]; sent {
		t.Error("the counts were sent all the same")
	}
}
