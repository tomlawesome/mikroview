// SPDX-License-Identifier: AGPL-3.0-only

package export

import (
	"fmt"
	"regexp"
	"strings"

	"github.com/tomlawesome/mikroview/internal/routeros"
)

// filterSectionPath is /ip firewall filter, normalized to its
// slash-path form -- the form isFilterSection compares every section
// header against, whichever of the two forms the export actually used.
const filterSectionPath = "/ip/firewall/filter"

// secretKeys is the list half of the secret rule (#435, widened by
// #1633): every setting RouterOS documents as secret, by the part of its
// name after the last dot. Sources: MikroTik's "List of menus with
// sensitive parameters" and the property tables under
// https://manual.mikrotik.com/docs/cli-reference/ (v7.26). Many names
// here are also caught by the pattern in isSecretKey; they stay listed
// so the list can be checked against the documentation on its own, and
// because Parse's refusal uses this list minus undocumentedSecretKeys.
// Sorted within each group. Changing this list or the pattern means
// raising RulesVersion, so every stored export is cleaned again.
var secretKeys = map[string]bool{
	// The original set from #435's design record: the values
	// `/export hide-sensitive` is documented to omit.
	"community":           true, // /snmp/community
	"key":                 true, // /routing/rip/keys, /routing/bfd/authentication, /ip/ipsec/key/psk
	"passphrase":          true, // /interface/wifi/security, /caps-man/security
	"password":            true, // /ppp/secret, the *-client interfaces, /tool/e-mail, ...
	"pre-shared-key":      true,
	"preshared-key":       true, // /interface/wireguard/peers
	"private-key":         true, // /interface/wireguard, /ip/cloud/back-to-home-user
	"psk":                 true,
	"secret":              true, // /ip/ipsec/identity, /radius, /ppp/l2tp-secret
	"wpa-pre-shared-key":  true, // /interface/wireless/security-profiles
	"wpa2-pre-shared-key": true, // /interface/wireless/security-profiles

	// Disks and file sharing: /disk, /ip/socksify.
	"encryption-key":           true,
	"nvme-tcp-password":        true,
	"nvme-tcp-secret":          true,
	"nvme-tcp-server-password": true,
	"nvme-tcp-server-secret":   true,
	"self-encryption-password": true,
	"smb-password":             true,
	"smb-server-password":      true,
	"socks5-password":          true,
	"sshfs-password":           true,

	// Hotspot, User Manager, TR-069, SCEP.
	"challenge-password":          true, // /certificate/scep-server/ra
	"connection-request-password": true, // /tr069-client
	"mac-auth-password":           true, // /ip/hotspot/profile
	"otp-secret":                  true, // /ip/hotspot/user, /user-manager/user
	"paypal-password":             true, // /user-manager/advanced
	"shared-secret":               true, // /user-manager/router
	"web-private-password":        true, // /user-manager/advanced

	// Interfaces and tunnels: /interface/{gre,eoip,ipip,l2tp-*,macsec,ethernet}, /ip/cloud.
	"cak":                  true, // /interface/macsec
	"ipsec-secret":         true, // /interface/l2tp-client, gre, eoip, ipip, 6to4, ...
	"loid-password":        true, // /interface/ethernet (PON)
	"ploam-password":       true, // /interface/ethernet (PON)
	"vpn-peer-private-key": true, // /ip/cloud
	"vpn-private-key":      true, // /ip/cloud

	// Routing, IPsec, SNMP, time, management.
	"authentication-password": true, // /snmp/community
	"encryption-password":     true, // /snmp/community
	"key-val":                 true, // /system/ntp/key
	"ppk-secret":              true, // /ip/ipsec/peer
	"secrets":                 true, // /tool/romon, /tool/romon/port
	"tcp-md5-key":             true, // /routing/bgp/connection, /mpls/ldp

	// Mobile and hardware PINs: /interface/lte, /tool/sms, /lcd/pin.
	"pin":        true,
	"pin-number": true,
	"sim-pin":    true,

	// Wireless: /interface/wifi, /interface/wireless, /caps-man.
	"eap-password":              true, // /interface/wifi/security (and security.eap-password)
	"management-protection-key": true, // /interface/wireless/security-profiles, access-list
	"mschapv2-password":         true, // /interface/wireless/security-profiles
	"nv2-preshared-key":         true, // /interface/wireless
	"nv2-sync-secret":           true, // /interface/wireless
	"private-passphrase":        true, // /caps-man/access-list
	"private-pre-shared-key":    true, // /interface/wireless/access-list
	"static-key-0":              true, // /interface/wireless/security-profiles
	"static-key-1":              true,
	"static-key-2":              true,
	"static-key-3":              true,
	"static-sta-private-key":    true,

	// Listed on purpose although the documentation is silent, ambiguous
	// or shows them only as runtime state (see the #1633 note "The list
	// checked against MikroTik's documentation"). When in doubt a value
	// is blanked: a stored export is only read, never sent back. These
	// are blanked, never refused (undocumentedSecretKeys).
	"auth-key":            true, // secret under /routing/ospf; a key id under /system/ntp, blanked too
	"bhaul-passphrase":    true, // /interface/wifi/easymesh
	"dpp-ppkey":           true, // /interface/wifi/easymesh
	"dpp-priv-proto-key":  true, // /interface/wifi/easymesh
	"enc-key":             true, // /ip/ipsec/installed-sa
	"file-access-token":   true, // /ip/cloud/back-to-home-user
	"hkdf-secret":         true, // /system/keymat-provider
	"identity":            true, // /zerotier holds its secret key here
	"mtik-key":            true, // /iot/bluetooth/peripheral-devices
	"provisioning-code":   true, // /tr069-client
	"radius-password":     true, // /ip/dhcp-server/config
	"reconfigure-key":     true, // /ip/dhcp-client, /ip/dhcp-server/lease
	"secret-download-key": true, // /system/backup/cloud
	"trap-community":      true, // /snmp
}

// isSecretKey is the one test of whether an export setting is secret, as
// Redact blanks it, outside and inside script bodies (#1633). Parse's
// refusal uses only the documented list (isListedSecretKey): a name the
// pattern alone catches is blanked but never refused, since an export
// can carry one legitimately. Only the part of the name after its last
// dot counts, so a RouterOS 7 prefix (`security.passphrase`) does not
// hide a secret. public-key and any name ending in -public-key are
// public by definition and never secret. Otherwise that part is secret
// when it is on secretKeys, or when it matches the pattern for names
// RouterOS may add later:
//
//   - contains password, passphrase, secret or psk;
//   - is key, ends in -key, or is key-<digits> or ends in -key-<digits>;
//   - is pin or ends in -pin;
//   - is token or ends in -token.
//
// When in doubt a value is blanked; known harmless over-blanking is
// `key=` naming an SSH public key, a container variable or an IPsec key.
func isSecretKey(name string) bool {
	last := name[strings.LastIndexByte(name, '.')+1:]
	if last == "" || lastWordIs(last, "public-key") {
		return false
	}
	if secretKeys[last] {
		return true
	}
	for _, word := range []string{"password", "passphrase", "secret", "psk"} {
		if strings.Contains(last, word) {
			return true
		}
	}
	return lastWordIs(last, "key") || lastWordIs(last, "pin") ||
		lastWordIs(last, "token") || endsInKeyNumber(last)
}

// undocumentedSecretKeys is the last group of secretKeys: names listed
// although the documentation is silent, ambiguous or shows them only as
// runtime state. They stay on secretKeys so Redact blanks them, but under
// the #1633 rule only documented names refuse an export, so Parse never
// refuses on these (audit A3-F1).
var undocumentedSecretKeys = map[string]bool{
	"auth-key":            true,
	"bhaul-passphrase":    true,
	"dpp-ppkey":           true,
	"dpp-priv-proto-key":  true,
	"enc-key":             true,
	"file-access-token":   true,
	"hkdf-secret":         true,
	"identity":            true,
	"mtik-key":            true,
	"provisioning-code":   true,
	"radius-password":     true,
	"reconfigure-key":     true,
	"secret-download-key": true,
	"trap-community":      true,
}

// isListedSecretKey reports whether the part of name after its last dot
// is on the documented list: on secretKeys and not on
// undocumentedSecretKeys. Parse refuses on this alone.
func isListedSecretKey(name string) bool {
	last := name[strings.LastIndexByte(name, '.')+1:]
	return secretKeys[last] && !undocumentedSecretKeys[last]
}

// lastWordIs reports whether s is word, or ends in "-" + word.
func lastWordIs(s, word string) bool {
	return s == word || strings.HasSuffix(s, "-"+word)
}

// endsInKeyNumber reports whether s is key-<digits> or ends in
// -key-<digits> (`static-key-7`).
func endsInKeyNumber(s string) bool {
	i := strings.LastIndexByte(s, '-')
	if i < 0 || i == len(s)-1 {
		return false
	}
	for _, c := range s[i+1:] {
		if c < '0' || c > '9' {
			return false
		}
	}
	return lastWordIs(s[:i], "key")
}

// SecretFieldError reports that Parse found a value for a key on the
// documented list (secretKeys) of settings RouterOS's hide-sensitive
// export omits -- the sign that the text handed in is a plain,
// unredacted /export instead. A name only isSecretKey's pattern catches
// is never refused (#1633). Key (the setting's
// name as written, prefix included) and Line (the source's 1-based line
// number) name where.
type SecretFieldError struct {
	Key  string
	Line int
}

func (e *SecretFieldError) Error() string {
	return fmt.Sprintf("export: line %d sets %q, which /export hide-sensitive is documented to omit -- re-export with hide-sensitive", e.Line, e.Key)
}

// ControlCharError reports that Parse found a raw control character.
// RouterOS writes those escaped (`\n`, `\0A`), which is accepted, so a raw
// one means the text is not an export as the router wrote it. Line is the
// 1-based number of the statement's first physical line. Key is the name of
// the key=value word it is in, on either side of the "=", as written (so it
// can hold the character itself: print it with %q); it is empty anywhere
// else.
type ControlCharError struct {
	Key  string
	Line int
}

func (e *ControlCharError) Error() string {
	if e.Key == "" {
		return fmt.Sprintf("export: line %d has a control character", e.Line)
	}
	return fmt.Sprintf("export: line %d has a control character in the %q setting", e.Line, e.Key)
}

// isControlRune reports whether r is a control character no word of an
// export may carry: the C0 set (0x00-0x1F) and DEL (0x7F), C1 (0x80-0x9F,
// e.g. NEL) -- a terminal can act on all of these the same way it acts
// on CR/LF -- and the Unicode line and paragraph separators U+2028 and
// U+2029, which split a line without being either.
func isControlRune(r rune) bool {
	return (r >= 0x00 && r <= 0x1F) || r == 0x7F || (r >= 0x80 && r <= 0x9F) || r == 0x2028 || r == 0x2029
}

// versionPattern reads the RouterOS version out of the export's header
// comment, e.g. "# 2026/09/01 10:00:00 by RouterOS 7.24.1".
var versionPattern = regexp.MustCompile(`by RouterOS (\S+)`)

// Parse reads text as a RouterOS `/export hide-sensitive` and returns
// the decoded Export, or a *SecretFieldError if a key on the documented
// list carries a value (see secretKeys), or a *ControlCharError if any
// line holds a raw control character (see scanForControlChars and
// lineHasControlChar).
//
// Every line is kept verbatim in the returned Export.Lines; only
// /ip firewall filter's add lines (in either the space-separated
// "/ip firewall filter" or slash-path "/ip/firewall/filter" section
// header form) are decoded further. Everything else -- other sections,
// comments, blank lines -- passes through opaque and untouched.
func Parse(text string) (*Export, error) {
	lines := strings.Split(text, "\n")
	e := &Export{Lines: lines}

	currentSection := ""
	filterIndex := 0

	for i := 0; i < len(lines); {
		trimmed := strings.TrimSpace(strings.TrimRight(lines[i], "\r"))

		if trimmed == "" || strings.HasPrefix(trimmed, "#") {
			// Checked untrimmed: TrimSpace drops some control characters.
			if lineHasControlChar(lines[i]) {
				return nil, &ControlCharError{Line: i + 1}
			}
			if e.Version == "" {
				if m := versionPattern.FindStringSubmatch(trimmed); m != nil {
					e.Version = m[1]
				}
			}
			i++
			continue
		}

		logical, lastLine := joinContinuation(lines, i)
		toks := tokenize(logical)

		if err := scanForSecrets(toks, i+1); err != nil {
			return nil, err
		}
		if err := scanForControlChars(toks, i+1); err != nil {
			return nil, err
		}
		// joinContinuation drops every CR at a physical line's end, so the
		// words cannot show one beyond the CRLF's own. Checked before the
		// no-words case below: a lone "\" and a blank line join to nothing.
		for _, l := range lines[i : lastLine+1] {
			if lineHasControlChar(l) {
				return nil, &ControlCharError{Line: i + 1}
			}
		}
		if len(toks) == 0 {
			i = lastLine + 1
			continue
		}

		if strings.HasPrefix(toks[0], "/") {
			currentSection = normalizeSection(logical)
			i = lastLine + 1
			continue
		}

		if currentSection == filterSectionPath && toks[0] == "add" {
			rule := parseRule(toks[1:])
			rule.Index = filterIndex
			rule.Line = i + 1
			rule.LineEnd = lastLine + 1
			e.FilterRules = append(e.FilterRules, rule)
			filterIndex++
		}

		i = lastLine + 1
	}

	return e, nil
}

// joinContinuation joins lines[start:] into one logical line the way
// RouterOS wrapped it: a physical line ending in "\" (before any "\r" and
// trailing blanks) continues on the next, whose indentation is not part
// of the text. Nothing is added between the two, because RouterOS breaks
// a line anywhere, inside a value or a key included (#1628); blanks
// before the "\" are kept. lastLine is the 0-based index of the last
// physical line consumed.
func joinContinuation(lines []string, start int) (logical string, lastLine int) {
	var b strings.Builder
	for i := start; ; i++ {
		piece := strings.TrimLeft(strings.TrimRight(lines[i], " \t\r"), " \t")
		piece, continues := strings.CutSuffix(piece, `\`)
		b.WriteString(piece)
		if !continues || i+1 >= len(lines) {
			return b.String(), i
		}
	}
}

// normalizeSection turns a section header's logical line -- either
// "/ip firewall filter" or "/ip/firewall/filter" -- into the
// slash-path form, so a caller need only ever compare against one
// shape.
func normalizeSection(logical string) string {
	return strings.ReplaceAll(strings.TrimSpace(logical), " ", "/")
}

// scanForSecrets checks every key=value token in toks against the
// documented list (isListedSecretKey, #1633), refusing the whole parse
// on the first hit whose value is
// non-empty. An empty value (RouterOS's own redaction, or simply an
// unset property) is not a hit -- see secretKeys' doc comment. Neither
// is mikroview's own removal marker (#895): Redact has already taken
// the value out, and refusing the copy it produced would mean the
// readable half of a stored backup could never be parsed at all.
func scanForSecrets(toks []string, line int) error {
	for _, t := range toks {
		key, raw, ok := strings.Cut(t, "=")
		if !ok || !isListedSecretKey(key) {
			continue
		}
		if unquote(raw) == "" || raw == RemovedValue {
			continue
		}
		return &SecretFieldError{Key: key, Line: line}
	}
	return nil
}

// scanForControlChars checks every word, as written, for a raw control
// character (isControlRune), refusing the whole parse on the first hit:
// verbs, section headers, bare and quoted words, and both sides of a
// key=value word, in every section (#1824). A tab between words is not in
// one, so it passes; a tab inside quotes does not. An escaped character is
// data: a script's source="..." is full of \r\n (#1628).
func scanForControlChars(toks []string, line int) error {
	for _, t := range toks {
		if !strings.ContainsFunc(t, isControlRune) {
			continue
		}
		key, _, ok := strings.Cut(t, "=")
		if !ok || strings.Contains(key, `"`) {
			key = "" // a bare word, or a quoted one with "=" in its text
		}
		return &ControlCharError{Key: key, Line: line}
	}
	return nil
}

// lineHasControlChar reports whether a physical line holds a raw control
// character other than a tab or the one CR a CRLF line end leaves.
func lineHasControlChar(line string) bool {
	return strings.ContainsFunc(strings.TrimSuffix(line, "\r"), func(r rune) bool {
		return r != '\t' && isControlRune(r)
	})
}

// parseRule decodes one add line's words (with "add" itself already
// stripped) into a Rule, keeping every word's raw text for Render to
// reuse verbatim, those that are not key=value included.
func parseRule(toks []string) Rule {
	var r Rule
	for _, t := range toks {
		key, raw, ok := strings.Cut(t, "=")
		if !ok {
			r.tokens = append(r.tokens, ruleToken{raw: t, bare: true})
			continue
		}
		r.tokens = append(r.tokens, ruleToken{key: key, raw: raw})
		val := unquote(raw)
		switch key {
		case "chain":
			r.Chain = val
		case "action":
			r.Action = val
		case "comment":
			r.Comment = val
		case "in-interface":
			r.InInterface = val
		case "out-interface":
			r.OutInterface = val
		case "in-interface-list":
			r.InInterfaceList = val
		case "out-interface-list":
			r.OutInterfaceList = val
		case "connection-state":
			r.ConnectionState = val
		case "src-address":
			r.SrcAddress = val
		case "src-address-list":
			r.SrcAddressList = val
		case "dst-address":
			r.DstAddress = val
		case "protocol":
			r.Protocol = val
		case "dst-port":
			r.DstPort = val
		case "log":
			r.Log = val == "yes" || val == "true"
		case "log-prefix":
			r.LogPrefix = val
		case "disabled":
			r.Disabled = val == "yes" || val == "true"
		}
	}
	return r
}

// wordSpan is one word's byte range within its logical line.
type wordSpan struct{ start, end int }

// wordSpans splits a logical line on whitespace, treating a
// double-quoted span (its escapes included) as atomic even when it
// contains whitespace of its own -- e.g. `comment="lan to wan"` is one
// word, not three. Parse and Redact both split with this, so they cannot
// disagree about where a value ends.
func wordSpans(s string) []wordSpan {
	var out []wordSpan
	inQuotes := false
	start := -1
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c == ' ' || c == '\t') && !inQuotes {
			if start >= 0 {
				out = append(out, wordSpan{start, i})
				start = -1
			}
			continue
		}
		if start < 0 {
			start = i
		}
		switch {
		case c == '"':
			inQuotes = !inQuotes
		case c == '\\' && inQuotes && i+1 < len(s):
			i++
		}
	}
	if start >= 0 {
		out = append(out, wordSpan{start, len(s)})
	}
	return out
}

// tokenize returns a logical line's words as text.
func tokenize(s string) []string {
	var toks []string
	for _, w := range wordSpans(s) {
		toks = append(toks, s[w.start:w.end])
	}
	return toks
}

// letterEscapes are RouterOS's escapes inside double quotes whose letter
// stands for another character.
var letterEscapes = map[byte]byte{
	'n': '\n', 'r': '\r', 't': '\t', 'a': '\a', 'b': '\b', 'f': '\f', 'v': '\v', '_': ' ',
}

// unquote strips a raw token value's surrounding quotes (if any) and
// decodes RouterOS's escapes: the letters in letterEscapes, "\" and two
// upper-case hex digits for one byte, and any other character after a
// "\" for itself. A bare (unquoted) value is returned unchanged.
func unquote(raw string) string {
	if len(raw) < 2 || raw[0] != '"' || raw[len(raw)-1] != '"' {
		return raw
	}
	inner := raw[1 : len(raw)-1]
	var b strings.Builder
	for i := 0; i < len(inner); i++ {
		if inner[i] != '\\' || i+1 >= len(inner) {
			b.WriteByte(inner[i])
			continue
		}
		i++
		c := inner[i]
		if i+1 < len(inner) {
			hi, lo := strings.IndexByte(upperHex, c), strings.IndexByte(upperHex, inner[i+1])
			if hi >= 0 && lo >= 0 {
				b.WriteByte(byte(hi<<4 | lo))
				i++
				continue
			}
		}
		if ctrl, ok := letterEscapes[c]; ok {
			c = ctrl
		}
		b.WriteByte(c)
	}
	return b.String()
}

const upperHex = "0123456789ABCDEF"

// Quote renders s the way RouterOS quotes a value: wrapped in double
// quotes, escaped by routeros.QuoteScriptString -- '"', '\' and '$',
// the last because RouterOS expands `$name` and `$[cmd]` inside any
// double-quoted string, and a rule's comment comes out of an uploaded
// /export written by whoever can edit rules on the router, then lands
// in commands an admin pastes (POST /api/tune-logging/render). Every byte
// outside printable ASCII is written as "\" and two hex digits, as
// RouterOS's own export does: a terminal acts on a raw line break, and
// may not pass on a raw accented letter as the bytes the router holds
// (#1628). Exported so that caller quotes a value the same way this
// package does, rather than a second, possibly diverging implementation.
func Quote(s string) string {
	escaped := routeros.QuoteScriptString(s)
	var b strings.Builder
	b.WriteByte('"')
	for i := 0; i < len(escaped); i++ {
		c := escaped[i]
		if c < 0x20 || c > 0x7E {
			b.WriteByte('\\')
			b.WriteByte(upperHex[c>>4])
			b.WriteByte(upperHex[c&0x0F])
			continue
		}
		b.WriteByte(c)
	}
	b.WriteByte('"')
	return b.String()
}

func joinLines(lines []string) string {
	return strings.Join(lines, "\n")
}
