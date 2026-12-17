// SPDX-License-Identifier: AGPL-3.0-only

package suggest

import "github.com/tomlawesome/mikroview/internal/portspec"

// maxPortsPerRule bounds how many individual ports one rule's dst-port
// expands into. A rule scoping a genuinely broad range (e.g. an
// operator's own "log everything above 1024" catch-all) is not what
// this feature means by "watch this port" -- it is closer to "watch
// almost everything", which would make the resulting watchlist entry
// indistinguishable from turning the feature off. Such a rule produces
// no candidate at all rather than a candidate covering a huge and
// mostly-meaningless port set.
const maxPortsPerRule = 32

// parsePortSpec expands RouterOS's own dst-port syntax -- a single port
// ("22"), a comma-separated list ("22,23,3389"), a range ("1000-2000"),
// or a mix of those ("22,1000-2000") -- into individual port numbers,
// read by portspec (#1509). Returns nil for an empty spec (a rule with
// no dst-port set, matching every port -- not something this feature
// can turn into a specific port suggestion), for one portspec cannot
// read whole (malformed or out-of-range -- refuse the whole rule rather
// than guess), or for one that would expand past maxPortsPerRule.
func parsePortSpec(spec string) []int {
	if spec == "" {
		return nil
	}
	ranges, err := portspec.Parse(spec)
	if err != nil {
		return nil
	}
	total := 0
	for _, r := range ranges {
		total += r.Hi - r.Lo + 1
		if total > maxPortsPerRule {
			return nil
		}
	}
	ports := make([]int, 0, total)
	for _, r := range ranges {
		for p := r.Lo; p <= r.Hi; p++ {
			ports = append(ports, p)
		}
	}
	return ports
}
