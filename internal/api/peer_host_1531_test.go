// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"net/http"
	"testing"
)

// Characterisation of peerHost (#1531). It becomes a caller of
// ipscope.Canonical after splitting off the port; these verdicts must not
// move.
func TestPeerHostVerdicts(t *testing.T) {
	t.Parallel()
	cases := []struct{ name, remote, want string }{
		{"v4 with port", "192.0.2.1:41234", "192.0.2.1"},
		{"mapped v4 with port is unmapped", "[::ffff:192.0.2.1]:41234", "192.0.2.1"},
		{"v6 with port", "[2001:db8::1]:41234", "2001:db8::1"},
		{"v6 expanded form with port is shortened", "[2001:0db8:0000::1]:41234", "2001:db8::1"},
		{"zoned v6 with port keeps its zone", "[2001:db8::1%eth0]:41234", "2001:db8::1%eth0"},
		{"unparsable host with port", "not-an-ip:41234", "not-an-ip"},
		{"padded host with port is trimmed", " 192.0.2.1 :41234", "192.0.2.1"},
		// No port: SplitHostPort fails and the raw RemoteAddr comes back
		// without normalisation. #1531 does not list this as a change; a
		// builder who routes it through Canonical must say so.
		{"v4 with no port is returned as is", "192.0.2.1", "192.0.2.1"},
		{"mapped v4 with no port is returned as is", "::ffff:192.0.2.1", "::ffff:192.0.2.1"},
		{"unix peer is returned as is", "@", "@"},
		{"empty is returned as is", "", ""},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			r := &http.Request{RemoteAddr: c.remote}
			if got := peerHost(r); got != c.want {
				t.Errorf("peerHost(%q) = %q, want %q", c.remote, got, c.want)
			}
		})
	}
}
