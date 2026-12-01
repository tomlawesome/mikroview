// SPDX-License-Identifier: AGPL-3.0-only

package config

import (
	"regexp"
	"strings"
)

// Groups Settings ▸ Upgrade sorts new settings into (#1587, round 9), in
// the order the panel draws them. GroupFiles is the one that folds.
const (
	GroupAccess  = "Access and sign-in"
	GroupLookups = "Lookups and names"
	GroupDetect  = "Detection"
	GroupKeeping = "Keeping and recovery"
	GroupFiles   = "Where files are kept"
)

// upgradeNote is one optional setting's brief for Settings ▸ Upgrade's
// list (#1587).
type upgradeNote struct {
	// Key is the top-level yaml key, as MissingSetting.Key.
	Key string
	// Group is one of the Group* constants. GroupFiles is reserved for
	// settings that only move one file out of /var/lib/mikroview.
	Group string
	// Description is one plain line, at most 100 characters.
	Description string
	// Default is what MikroView does while the setting is left out.
	Default string
	// Section is the heading in docs/configuration.md that explains the
	// setting, exactly as written there; "" when it has no entry of its
	// own.
	Section string
}

// upgradeNotes is the ONE source of each setting's brief. The panel
// reads it through MissingSettings, and docs/configuration.md's "New
// settings at a glance" table is generated from it: run
//
//	go test ./internal/config/ -run TestUpgradeNotesTableInConfigurationReference -update-docs
//
// after an edit here. The same test fails while the two disagree.
// Order is the table's order: by group, then as the example file has them.
var upgradeNotes = []upgradeNote{
	{"ui", GroupAccess, "Limit which addresses may open the web UI.",
		"every address may", "Limiting which addresses can reach the web UI"},
	{"publicUrl", GroupAccess, "The address people reach MikroView on. Passkeys need it.",
		"no passkeys", "Public URL (`publicUrl`, optional, for passkeys)"},
	{"oidc", GroupAccess, "Sign in through your own identity provider (SSO).",
		"local accounts only", "Single sign-on (OIDC/SSO)"},
	{"auth", GroupAccess, "Session length, the secure cookie and the passkey rule for admins.",
		"1h sessions, 24h at most", "Authentication"},
	{"tls", GroupAccess, "Use your own certificate instead of the one MikroView makes.",
		"its own certificate", "TLS"},

	{"geoip", GroupLookups, "Where the country-flag databases are cached between restarts.",
		"flags on, cached in the data directory", "GeoIP country flags (optional)"},
	{"reputation", GroupLookups, "Add AbuseIPDB's abuse score to the IP lookup. Needs a free key.",
		"Shodan InternetDB only", "IP reputation lookup (optional)"},
	{"blocklist", GroupLookups, "Which known-bad address feeds raise a flag on a match.",
		"both feeds on", "Local IP/CIDR blocklist matching (optional, on by default)"},
	{"netClass", GroupLookups, "Label an address as Tor, VPN, cloud or privacy relay.",
		"Tor, Private Relay, VPN", "Network attribution (optional, on by default)"},
	{"networks", GroupLookups, "Public ranges that are inside your network.",
		"private ranges only", "Home networks (optional)"},
	{"oui", GroupLookups, "Name a device's maker from its hardware address.",
		"on", "MAC vendor lookups (optional, on by default)"},
	{"ruleNames", GroupLookups, "Friendly names in place of rule labels and host addresses.",
		"raw labels and addresses", "Friendly names (optional)"},

	{"notify", GroupDetect, "Send new flags by email, Pushover or webhook.",
		"no alerts sent", "Notifications (optional)"},
	{"watchlist", GroupDetect, "Where watchlist matches are logged, and how many are kept.",
		"200,000 matches", "Watchlist (optional)"},
	{"flags", GroupDetect, "Thresholds and time windows for every detector.",
		"shipped thresholds", "Behavioral flags (optional, on by default)"},
	{"engine", GroupDetect, "Detector state files, and how long a retired range must stay silent.",
		"6h silent", "Network segment decommissioning (issue #460, optional)"},
	{"baseline", GroupDetect, "How many days make a line on the map count as established.",
		"3 days of 14", "Baseline line register (issue #1016, optional)"},

	{"history", GroupKeeping, "How long events are kept on disk, how much, and the key they are sealed with.",
		"on, 30 days, 1 GiB", "On-disk event history (on by default)"},
	{"backup", GroupKeeping, "Address and folder of the drop box routers push backups to.",
		"port 47022", "Router backups over SFTP (issue #394)"},
	{"postgres", GroupKeeping, "Keep accounts, flags and tokens in Postgres, off this host. One-way.",
		"JSON files on this host", "Postgres (optional)"},
	{"log", GroupKeeping, "How much the server log says: debug, info, warn or error.",
		"info", "Logging"},
	{"snapshot", GroupKeeping, "How often the warm-restart snapshot is written, and how many are kept.",
		"every 5m, 6 kept", "Warm restart: what survives a restart"},

	{"deviceMac", GroupFiles, "The register of every device MikroView has seen.",
		"mac-registry.json", "New-device detection (optional, on by default)"},
	{"deviceRegistry", GroupFiles, "Enrolled routers, and devices declared through the API.",
		"device-registry.json", ""},
	{"droplist", GroupFiles, "The ranges you have chosen to block.",
		"droplist.json", "Drop list: operator-authored ranges to block (optional, #1223/#1224)"},
	{"prefs", GroupFiles, "Each person's presets, widgets and layout.",
		"preferences.json", "Preferences: settings live on the server, per user (#1283)"},
	{"entities", GroupFiles, "Labels and tags set under Admin, Entities.",
		"entities.json", "Entities: UI-managed host/rule/port labels and tags (optional)"},
	{"coverage", GroupFiles, "Boundaries you have declared quiet on purpose.",
		"coverage.json", "Coverage-gap declarations (issue #630/#392, optional)"},
	{"hosts", GroupFiles, "Every host seen, and your marks on the quiet ones.",
		"hosts.json", "Host presence register (issue #1016, optional)"},
	{"seen", GroupFiles, "Protocols and interfaces seen, for the filter menus.",
		"seen-values.json", "Seen filter values (issue #1226, optional)"},
	{"audit", GroupFiles, "The log of who changed what, and when.",
		"audit.json", "Audit log: admin action accountability (optional)"},
	{"setup", GroupFiles, "Which setup steps were skipped or forced past.",
		"setup.json", "Setup wizard ledger (optional)"},
}

func upgradeNoteFor(key string) (upgradeNote, bool) {
	for _, n := range upgradeNotes {
		if n.Key == key {
			return n, true
		}
	}
	return upgradeNote{}, false
}

var slugDrop = regexp.MustCompile(`[^a-z0-9 _-]`)

// headingAnchor is the anchor GitHub and GitLab give a markdown heading:
// lower-case, punctuation dropped, spaces to hyphens.
func headingAnchor(heading string) string {
	if heading == "" {
		return ""
	}
	h := slugDrop.ReplaceAllString(strings.ToLower(strings.TrimSpace(heading)), "")
	return strings.ReplaceAll(h, " ", "-")
}
