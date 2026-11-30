// SPDX-License-Identifier: AGPL-3.0-only

package routeros

import "testing"

// TestIsFirewallLine: #1589's enrol-line rule (topics=script) stays on
// the router and forwards every script line, not only the marker. With
// remote-log-format=syslog RouterOS sends no topic in the line, so the
// shape is all ingest has to go on. The script lines below are message
// bodies captured from CHR 7.23.3 (the syslog header removed), and the
// first firewall line has the same shape.
func TestIsFirewallLine(t *testing.T) {
	keep := []string{
		"A|probe| output: in:(unknown 0) out:ether1, connection-state:new proto ICMP (type 8, code 0), 192.0.2.15->192.0.2.2, len 56",
		"A|wan-in|forward: in:ether1 out:bridge1, connection-state:new, proto TCP (SYN), 203.0.113.5:51234->192.0.2.10:443, len 60",
		"input: in:ether1 out:(unknown 0), proto UDP, 198.51.100.7:5353->192.0.2.1:5353, len 120",
		"firewall,info D|wan-in-drop| input: in:ether1, connection-state:new, proto TCP (SYN), 198.51.100.7:4000->192.0.2.1:22, len 60",
		"my own prefix srcnat: in:bridge out:ether1, proto TCP (SYN), 192.0.2.5:4000->198.51.100.7:443, NAT (192.0.2.5:4000->203.0.113.2:4000)->198.51.100.7:443, len 60",
	}
	drop := []string{
		"probe2-console-info",
		"probe-in-script",
		"executing script from console failed, please check it manually",
		"(console:admin+ct200w@ttyS0) probe-boom (:error; line 1)",
		"script,info finished run X",
		"",
	}
	for _, l := range keep {
		if !IsFirewallLine(l) {
			t.Errorf("IsFirewallLine(%q) = false, want true", l)
		}
	}
	for _, l := range drop {
		if IsFirewallLine(l) {
			t.Errorf("IsFirewallLine(%q) = true, want false", l)
		}
	}
}
