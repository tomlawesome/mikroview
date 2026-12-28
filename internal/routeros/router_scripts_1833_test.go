// SPDX-License-Identifier: AGPL-3.0-only

package routeros_test

import (
	"fmt"
	"slices"
	"strings"
	"testing"

	"github.com/tomlawesome/mikroview/internal/ingest"
	"github.com/tomlawesome/mikroview/internal/routeros"
)

// #1833: a real router (7.23.3 and 7.25.3) answers `get <id> <property>` on
// a row that has been removed with nothing and no error, so a push script
// that waits for an error sends the deleted row once more with blank
// counters. These tests hold fakeRouter to that answer and the push to
// leaving the row out.

// eachNothing runs f once for each name RouterOS gives the type of an unset
// value: "nothing" on 7.23.3 and 7.25.3, "nil" on 7.18.2 and 7.24.4
// (docs/routeros-verification-logs/7.24.4-push-filter-counters.log:155,164).
func eachNothing(t *testing.T, f func(t *testing.T)) {
	t.Helper()
	for _, name := range []string{"nothing", "nil"} {
		t.Run("typeof "+name, func(t *testing.T) {
			nothingType = name
			t.Cleanup(func() { nothingType = "" })
			f(t)
		})
	}
}

// A `get` on a gone row answers nothing; a `get` given no id at all (a
// `[find ...]` that found nothing) is still the "no such item" error, which
// docs/routeros-verification-logs/7.23.3-find.log records.
func TestFakeRouterAnswersNothingForAGetOnAGoneRow(t *testing.T) {
	r := newFakeRouter()
	_, err := r.run(`:local id [/ip/firewall/filter add chain=input action=drop]
/ip/firewall/filter remove $id
:local v [/ip/firewall/filter get $id bytes]
:log info ("typeof " . [:typeof $v])`)
	if err != nil {
		t.Fatalf("a get on a gone row stopped the script: %v", err)
	}
	if !slices.Equal(r.log, []string{"info typeof nothing"}) {
		t.Errorf("log %q, want the get to answer typeof nothing", r.log)
	}
	_, err = r.run(`:local v [/ip/firewall/filter get [find where comment="none"] bytes]`)
	if err == nil || !strings.Contains(err.Error(), "no such item") {
		t.Errorf("a get on an empty find ended with %v, want no such item", err)
	}
}

// counterTables are the pushed tables that carry counters.
var counterTables = []struct {
	name, kind, menu string
	arrived          func(ingest.Payload) []string // "ordinal comment packets bytes"
}{
	{"filter rules", "filter-rule", "ip/firewall/filter", func(p ingest.Payload) (out []string) {
		for _, x := range p.FilterRules {
			out = append(out, fmt.Sprintf("%d %s %d %d", x.Ordinal, x.Comment, x.Packets, x.Bytes))
		}
		return
	}},
	{"IPv4 raw rules", "raw-rule", "ip/firewall/raw", func(p ingest.Payload) (out []string) {
		for _, x := range p.RawRules {
			if x.Family == "ip" {
				out = append(out, fmt.Sprintf("%d %s %d %d", x.Ordinal, x.Comment, x.Packets, x.Bytes))
			}
		}
		return
	}},
	{"IPv6 raw rules", "raw-rule", "ipv6/firewall/raw", func(p ingest.Payload) (out []string) {
		for _, x := range p.RawRules {
			if x.Family == "ipv6" {
				out = append(out, fmt.Sprintf("%d %s %d %d", x.Ordinal, x.Comment, x.Packets, x.Bytes))
			}
		}
		return
	}},
}

// A row deleted at any of its reads is left out; the rows around it arrive
// with their counters, and a live row whose counters are 0 still arrives,
// with 0.
func TestPushLeavesAGoneRowOutAndKeepsTheCounters(t *testing.T) {
	eachNothing(t, func(t *testing.T) {
		for _, c := range counterTables {
			for _, zero := range []bool{false, true} {
				t.Run(fmt.Sprintf("%s zero=%v", c.name, zero), func(t *testing.T) {
					want := func(i int) string {
						if zero {
							return fmt.Sprintf("%d row %d 0 0", i, i)
						}
						return fmt.Sprintf("%d row %d %d %d", i, i, i, i*100)
					}
					for nth := 0; !t.Failed(); nth++ { // nth 0: nothing goes
						r := newFakeRouter()
						var ids []string
						for i := range 3 {
							row := ruleRow(i)
							if zero {
								row["packets"], row["bytes"] = int64(0), int64(0)
							}
							ids = append(ids, r.add(c.menu, row))
						}
						gets, gone := 0, false
						r.beforeGet = func(menu, id, _ string) error {
							if nth > 0 && menu == c.menu && id == ids[1] && !gone {
								if gets++; gets == nth {
									gone = true
									r.remove(menu, id)
								}
							}
							return nil
						}
						got, err := push(t, r, c.kind)
						if nth > 0 && !gone {
							return
						}
						if err != nil {
							t.Fatalf("row 1 gone at its get %d: the script stopped: %v", nth, err)
						}
						wantRows := []string{want(0), want(1), want(2)}
						if nth > 0 {
							wantRows = []string{want(0), want(2)}
						}
						if rows := c.arrived(got[ingest.Kind(c.kind)]); !slices.Equal(rows, wantRows) {
							t.Errorf("row 1 gone at its get %d: arrived %q, want %q", nth, rows, wantRows)
						}
					}
				})
			}
		}
	})
}

// Address lists hold thousands of entries: finding a row again by searching
// the whole table (`find where .id=`) for each one that fails is not
// affordable. A gone row must be left out without any find over its table.
func TestPushDoesNotSearchTheTableForAGoneRow(t *testing.T) {
	eachNothing(t, func(t *testing.T) {
		const rows, goneRow = 1000, 500
		for _, c := range getTables {
			t.Run(c.name, func(t *testing.T) {
				r := newFakeRouter()
				var ids []string
				for i := range rows {
					row := c.row(i)
					if c.menu == menuV4 { // 192.0.2.x holds 256 addresses only
						row["address"] = fmt.Sprintf("10.%d.%d.1", i/250, i%250)
					}
					ids = append(ids, r.add(c.menu, row))
				}
				gone := false
				r.beforeGet = func(menu, id, _ string) error {
					if menu == c.menu && id == ids[goneRow] && !gone {
						gone = true
						r.remove(menu, id)
					}
					return nil
				}
				got, err := push(t, r, c.kind)
				if !gone {
					t.Fatal("the block never read the row back: this test removed nothing")
				}
				if err != nil {
					t.Fatalf("the script stopped: %v", err)
				}
				if n := len(c.arrived(got[ingest.Kind(c.kind)])); n != rows-1 {
					t.Errorf("%d rows arrived, want %d", n, rows-1)
				}
				if n := r.finds[c.menu]; n != 0 {
					t.Errorf("the script ran find over %s %d times; a gone row needs none", c.menu, n)
				}
			})
		}
	})
}

// A live row whose value comes back as a type nobody expected (here the
// counters as text) is still sent: only an absent value leaves a row out,
// so a release that types live values differently cannot empty a table.
func TestPushKeepsALiveRowWhoseValuesHaveAnUnexpectedType(t *testing.T) {
	for _, c := range counterTables {
		t.Run(c.name, func(t *testing.T) {
			eachNothing(t, func(t *testing.T) {
				r := newFakeRouter()
				for i := range 3 {
					row := ruleRow(i)
					row["packets"], row["bytes"] = fmt.Sprint(i), fmt.Sprint(i*100)
					r.add(c.menu, row)
				}
				// Not decoded: MikroView's own decoder refuses a text counter,
				// and what is asked here is only whether the row was sent.
				r.posts = nil
				if _, err := r.run(routeros.PushScript("mikroview.example", "token", []string{c.kind}, "a")); err != nil {
					t.Fatal(err)
				}
				n := 0
				for _, body := range r.posts {
					if strings.Contains(body, `"kind":"`+c.kind+`"`) {
						n += strings.Count(body, `"ordinal":`)
					}
				}
				if n != 3 {
					t.Errorf("%d rows sent, want 3", n)
				}
			})
		})
	}
}
