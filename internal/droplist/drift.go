// SPDX-License-Identifier: AGPL-3.0-only

package droplist

import (
	"fmt"
	"net/netip"
	"strings"

	"github.com/tomlawesome/mikroview/internal/ingest"
	"github.com/tomlawesome/mikroview/internal/ipscope"
)

// Held counts how many of entries a device's pushed address-list
// snapshot (internal/routerstate.Store.AddressLists) actually holds
// under ListName -- issue #1225's drift number: the admin API shows
// this next to len(entries) so an operator can see a router that has
// fallen behind (never fetched, or fetching a stale generation) rather
// than assuming a stored entry is already enforced.
//
// Both sides are normalised through netip before comparing, since
// RouterOS itself renders a pushed /32 as a bare address
// ("203.0.113.5") and any broader prefix with its mask
// ("203.0.113.0/24") -- entries' own CIDR is always canonical already
// (see Entry's doc comment), so only the snapshot side ever needs it. A
// snapshot address that fails to parse, or belongs to a list other than
// ListName, never counts -- the same tolerant-of-one-bad-record
// convention routerstate's own decoders use, since this is a read path,
// not something that should fail the whole request over one malformed
// row.
func Held(entries []Entry, snapshot []ingest.AddressListEntry) int {
	held := make(map[string]bool, len(snapshot))
	for _, e := range snapshot {
		if e.List != ListName {
			continue
		}
		p, err := normalizeAddressListEntry(e.Address)
		if err != nil {
			continue
		}
		held[p.String()] = true
	}

	count := 0
	for _, e := range entries {
		if held[e.CIDR.String()] {
			count++
		}
	}
	return count
}

// normalizeAddressListEntry parses one pushed address-list entry's
// Address field into the same canonical form Entry.CIDR always carries:
// a bare address (RouterOS's rendering of a /32, e.g. "203.0.113.5")
// becomes an explicit /32, and a prefix pushed with stray host bits set
// is masked so it still compares equal to the same range's canonical
// CIDR. Both are ipscope.ParsePrefixOrAddr.
//
// The one check kept here: a zone may itself hold a '/', so text such as
// "2001:db8::1%x/64" parses as a zoned bare address. It was never read
// as an address here, and is still refused.
func normalizeAddressListEntry(address string) (netip.Prefix, error) {
	if strings.Contains(address, "/") && strings.Contains(address, "%") {
		return netip.Prefix{}, fmt.Errorf("%q is not an address or a CIDR prefix", address)
	}
	return ipscope.ParsePrefixOrAddr(address)
}
