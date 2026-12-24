// SPDX-License-Identifier: AGPL-3.0-only

package config

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"regexp"
	"sort"
	"strings"
	"unicode/utf8"

	"go.yaml.in/yaml/v4"
)

// secretKey is one config.yaml setting that is, or points at, something
// secret.
type secretKey struct {
	// Key is the full dotted yaml path.
	Key string
	// Path is true when the setting holds the path to a file with the
	// secret in it rather than the secret itself. Those are not masked:
	// a path is not the secret, and the operator needs to see which file
	// is meant.
	Path bool
	// Map is true when the setting is a map whose every value is secret
	// (notify.webhook.headers, usually an Authorization credential):
	// each value is masked under "<key>.<map key>".
	Map bool
}

// secretKeys is the one list of config.yaml settings that hold a secret
// or the path to one (#1347). Before it the knowledge lived only in
// per-field comments on config.go and two checks in validate.go; the
// config editor's masking reads it, and so should anything else that
// ever prints config.
//
// TestSecretKeysExist holds every entry to a real field, so a rename in
// config.go cannot leave a secret unmasked here without a failing test.
var secretKeys = []secretKey{
	{Key: "reputation.abuseIPDBKey"},
	{Key: "notify.smtp.password"},
	{Key: "notify.pushover.token"},
	// The Pushover user/group key is borderline -- it identifies rather
	// than authenticates -- but with the app token it is enough to send
	// as the operator, so it is masked with it.
	{Key: "notify.pushover.user"},
	{Key: "notify.webhook.headers", Map: true},
	{Key: "oidc.clientSecret"},
	{Key: "notify.smtp.passwordFile", Path: true},
	{Key: "notify.pushover.tokenFile", Path: true},
	{Key: "notify.webhook.headerFiles", Path: true},
	{Key: "oidc.clientSecretFile", Path: true},
	{Key: "postgres.dsnFile", Path: true},
	{Key: "tls.keyFile", Path: true},
	{Key: "history.keyFile", Path: true},
	{Key: "auth.recoveryPepperPath", Path: true},
	{Key: "auth.recoveryKeysPath", Path: true},
}

// hiddenFileKey stands where a setting's key would in the placeholder for
// a whole hidden file. It is not a config key.
const hiddenFileKey = "file"

// placeholderKeyChars is what the KEY of a placeholder is written in: a
// dotted config path, and a webhook header name escaped by
// escapeHeaderName. None of it can end a plain YAML value or a
// placeholder early. (As the inside of a regexp character class.)
const placeholderKeyChars = "A-Za-z0-9!#$&'*+\\-.^_`|~%"

var (
	// secretPlaceholderPattern matches anything that starts like a
	// placeholder, whole or damaged, and captures as much of its KEY as
	// there is: the one test of "this text still holds a mask", so a mask
	// no value can be put back for is never taken for a secret.
	secretPlaceholderPattern = regexp.MustCompile("<<secret:([" + placeholderKeyChars + "]*)")
	// secretRefPattern matches a whole placeholder and captures its REF.
	secretRefPattern = regexp.MustCompile("<<secret:([" + placeholderKeyChars + "]+@[0-9a-f]{8})>>")
	// standingPlaceholderPattern matches a value's source text that is
	// nothing but a placeholder, damaged and quoted ones included: there
	// is no secret in it to hide.
	standingPlaceholderPattern = regexp.MustCompile("^[\"']?<<secret:[" + placeholderKeyChars + "@]+>{0,2}[\"']?$")
)

// SecretPlaceholder is the mask MaskSecrets writes for ref, "KEY@ID": the
// setting the value belongs to, and an ID of its own for every value
// masked, so a placeholder only ever means the one value it was written
// for.
func SecretPlaceholder(ref string) string { return "<<secret:" + ref + ">>" }

// SecretRefs lists the REF of every whole placeholder in text.
func SecretRefs(text string) []string {
	var out []string
	for _, m := range secretRefPattern.FindAllStringSubmatch(text, -1) {
		out = append(out, m[1])
	}
	return out
}

// SecretPlaceholders lists the keys (without the ID) of every mask still
// in text, whole or damaged, sorted and without repeats -- after
// UnmaskSecrets, any left are ones there was no value for.
func SecretPlaceholders(text string) []string {
	seen := map[string]bool{}
	var out []string
	for _, m := range secretPlaceholderPattern.FindAllStringSubmatch(text, -1) {
		key := m[1]
		if key == "" {
			key = m[0] // damaged past naming a key: show what is there
		}
		if !seen[key] {
			seen[key] = true
			out = append(out, key)
		}
	}
	sort.Strings(out)
	return out
}

// MaskSecrets replaces the value of every secret-holding setting in text
// with a placeholder, "<<secret:oidc.clientSecret@1a2b3c4d>>", leaving
// every other byte of the file -- comments, quoting, spacing -- as it was.
//
// values maps each placeholder's REF (SecretPlaceholder) to the source
// text it replaced exactly as written, quotes, tag, anchor and line breaks
// included, so UnmaskSecrets puts back the original text rather than a
// re-encoding of it. Empty values are left alone: there is nothing to
// hide, and a placeholder would turn "not set" into "set". So is a
// placeholder already standing as a value.
//
// It fails closed. The masked text is read again and used only if it is
// the same document with placeholders where the secrets were. When that
// fails, when the text does not parse, or when a secret has no place of
// its own (an alias, a list, a second document), the whole text is hidden
// behind one placeholder, "<<secret:file@1a2b3c4d>>", whose value is the
// text.
func MaskSecrets(text string) (string, map[string]string) {
	doc, more, err := parseDocument(text)
	if err != nil || more {
		return hideFile(text)
	}
	sites, ok := secretSites(&doc)
	if !ok {
		return hideFile(text)
	}
	values := map[string]string{}
	placeholders := map[*yaml.Node]string{}
	lines := lineStarts(text)
	var masked strings.Builder
	at := 0
	for _, s := range sites {
		start, end, ok := valueSpan(text, lines, s)
		if !ok || start < at {
			return hideFile(text)
		}
		raw := text[start:end]
		if standingPlaceholderPattern.MatchString(raw) {
			continue
		}
		ref := newSecretRef(s.key, text, values)
		values[ref] = raw
		placeholders[s.value] = SecretPlaceholder(ref)
		masked.WriteString(text[at:start] + SecretPlaceholder(ref))
		at = end
	}
	if len(values) == 0 {
		return text, values
	}
	masked.WriteString(text[at:])
	out := masked.String()

	again, more, err := parseDocument(out)
	if err != nil || more || !sameButMasked(&doc, &again, placeholders) || UnmaskSecrets(out, values) != text {
		return hideFile(text)
	}
	return out, values
}

// hideFile is MaskSecrets' answer for a text it cannot hide value by value.
func hideFile(text string) (string, map[string]string) {
	ref := newSecretRef(hiddenFileKey, text, nil)
	return SecretPlaceholder(ref), map[string]string{ref: text}
}

// hiddenFile returns the file a text stands for when the text is nothing
// but the placeholder of a whole hidden file that values holds.
func hiddenFile(text string, values map[string]string) (string, bool) {
	ref, ok := wholePlaceholder(strings.TrimSpace(text), hiddenFileKey)
	if !ok {
		return "", false
	}
	file, ok := values[ref]
	return file, ok
}

// wholePlaceholder returns the REF of s when s is exactly one placeholder
// for key.
func wholePlaceholder(s, key string) (string, bool) {
	m := secretRefPattern.FindStringSubmatch(s)
	if m == nil || m[0] != s || !strings.HasPrefix(m[1], key+"@") {
		return "", false
	}
	return m[1], true
}

// newSecretRef makes a REF for key that neither text nor values has.
func newSecretRef(key, text string, values map[string]string) string {
	for {
		var id [4]byte
		_, _ = rand.Read(id[:]) // never fails (crypto/rand)
		ref := key + "@" + hex.EncodeToString(id[:])
		if _, used := values[ref]; !used && !strings.Contains(text, ref) {
			return ref
		}
	}
}

// parseDocument reads the first YAML document of text; more reports that
// another follows it. Text with none (empty, only comments) gives a zero
// node.
func parseDocument(text string) (doc yaml.Node, more bool, err error) {
	dec := yaml.NewDecoder(strings.NewReader(text))
	if err := dec.Decode(&doc); err != nil {
		if errors.Is(err, io.EOF) {
			err = nil
		}
		return doc, false, err
	}
	var next yaml.Node
	if err := dec.Decode(&next); errors.Is(err, io.EOF) {
		return doc, false, nil
	} else if err != nil {
		return doc, true, err
	}
	return doc, true, nil
}

// sameButMasked reports whether b is a with each node in placeholders
// replaced by its placeholder as a plain value, and nothing else changed.
func sameButMasked(a, b *yaml.Node, placeholders map[*yaml.Node]string) bool {
	if want, ok := placeholders[a]; ok {
		return b.Kind == yaml.ScalarNode && b.Value == want && b.Style == 0 && b.Anchor == ""
	}
	if a.Kind != b.Kind || a.Tag != b.Tag || a.Value != b.Value || a.Anchor != b.Anchor ||
		a.Style != b.Style || len(a.Content) != len(b.Content) {
		return false
	}
	for i := range a.Content {
		if !sameButMasked(a.Content[i], b.Content[i], placeholders) {
			return false
		}
	}
	return true
}

// secretSite is one secret setting's value in a document.
type secretSite struct {
	key         string // the KEY its placeholder carries
	name, value *yaml.Node
}

// secretSites is every value standing at a secret-holding setting
// (secretKeys, Path ones excluded) in file order, duplicate keys included.
// Empty values are not listed. Only a scalar written at the setting itself
// counts: a mask anywhere else -- a comment, another setting, a key -- is
// not a secret's place.
//
// ok is false when the document also has a secret with no such place: an
// alias or a merge brings it in, something else refers to it, or it is a
// list or map where a string belongs.
func secretSites(doc *yaml.Node) (sites []secretSite, ok bool) {
	ok = true
	add := func(key string, name, v *yaml.Node, copied bool) {
		if v.Kind == yaml.AliasNode {
			v, copied = v.Alias, true
		}
		switch {
		case emptyNode(v):
		case copied || v.Kind != yaml.ScalarNode:
			ok = false
		default:
			sites = append(sites, secretSite{key: key, name: name, value: v})
		}
	}

	// seen stops a node reached many times over from being walked again. An
	// alias that leads back to itself ends because only the paths to a
	// secret are followed.
	type visit struct {
		node   *yaml.Node
		path   string
		copied bool
	}
	seen := map[visit]bool{}
	var walk func(n *yaml.Node, path string, copied bool)
	walk = func(n *yaml.Node, path string, copied bool) {
		if n.Kind == yaml.AliasNode {
			n, copied = n.Alias, true
		}
		if seen[visit{n, path, copied}] {
			return
		}
		seen[visit{n, path, copied}] = true

		_, secretMap := secretAt(path)
		if secretMap && !emptyNode(n) && (n.Kind != yaml.MappingNode || explicitTag(n) || len(n.Content) == 0) {
			ok = false
			return
		}
		if n.Kind != yaml.MappingNode {
			return
		}
		for i := 0; i+1 < len(n.Content); i += 2 {
			k, v := n.Content[i], n.Content[i+1]
			if k.Tag == "!!merge" {
				from := v
				if from.Kind == yaml.AliasNode {
					from = from.Alias
				}
				if from.Kind != yaml.SequenceNode {
					walk(from, path, true)
					continue
				}
				for _, c := range from.Content {
					walk(c, path, true)
				}
				continue
			}
			name := keyName(k)
			if secretMap {
				add(path+"."+escapeHeaderName(name), k, v, copied || k.Kind == yaml.AliasNode)
				continue
			}
			if strings.Contains(name, ".") {
				continue // one key that only looks like a path
			}
			child := name
			if path != "" {
				child = path + "." + name
			}
			if secret, _ := secretAt(child); secret {
				add(child, k, v, copied || k.Kind == yaml.AliasNode)
			} else if leadsToSecret(child) {
				walk(v, child, copied || k.Kind == yaml.AliasNode)
			}
		}
	}
	if root := documentRoot(doc); root != nil {
		walk(root, "", false)
	}

	referred := map[*yaml.Node]bool{}
	collectAliased(doc, referred)
	for _, s := range sites {
		if referred[s.value] {
			ok = false
		}
	}
	sort.SliceStable(sites, func(i, j int) bool {
		a, b := sites[i].value, sites[j].value
		if a.Line != b.Line {
			return a.Line < b.Line
		}
		return a.Column < b.Column
	})
	return sites, ok
}

// secretAt reports whether path is a setting that holds a secret, or a map
// whose every value is one.
func secretAt(path string) (secret, secretMap bool) {
	for _, sk := range secretKeys {
		if sk.Key == path && !sk.Path {
			return !sk.Map, sk.Map
		}
	}
	return false, false
}

// leadsToSecret reports whether path is a map of secrets, or has a setting
// under it that holds one.
func leadsToSecret(path string) bool {
	for _, sk := range secretKeys {
		if !sk.Path && (sk.Key == path || strings.HasPrefix(sk.Key, path+".")) {
			return true
		}
	}
	return false
}

// collectAliased adds to out every node an alias under n refers to.
func collectAliased(n *yaml.Node, out map[*yaml.Node]bool) {
	if n.Kind == yaml.AliasNode {
		out[n.Alias] = true
	}
	for _, c := range n.Content {
		collectAliased(c, out)
	}
}

// keyName is the name MikroView reads the mapping key k as, whatever way
// it is written.
func keyName(k *yaml.Node) string {
	var name string
	if err := k.Decode(&name); err != nil {
		return k.Value
	}
	return name
}

// explicitTag reports whether n was written with a tag.
func explicitTag(n *yaml.Node) bool { return n.Style&yaml.TaggedStyle != 0 || n.Tag == "!" }

// emptyNode reports whether n is a value with nothing in it to hide. One
// written with a tag or an anchor never is: an unquoted password starting
// with "!" or "&" reads as exactly that, with no value after it.
func emptyNode(n *yaml.Node) bool {
	if explicitTag(n) || n.Anchor != "" {
		return false
	}
	if n.Kind == yaml.ScalarNode {
		return n.Value == "" || n.Tag == "!!null"
	}
	return len(n.Content) == 0
}

// escapeHeaderName writes a header name for a placeholder's KEY: what an
// HTTP header name may hold as it is ("%" apart), every other byte as %XX,
// so no name can end the placeholder or the YAML value early and no two
// names read the same.
func escapeHeaderName(name string) string {
	var b strings.Builder
	for i := 0; i < len(name); i++ {
		c := name[i]
		if c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9' || strings.IndexByte("!#$&'*+-.^_`|~", c) >= 0 {
			b.WriteByte(c)
		} else {
			fmt.Fprintf(&b, "%%%02X", c)
		}
	}
	return b.String()
}

// putBack is one value unmask put in place of its placeholder: the line
// the placeholder was on, and how many lines the value added.
type putBack struct{ line, added int }

// UnmaskSecrets puts each value back in place of its placeholder, but
// only where the placeholder stands as the whole, unquoted value of the
// secret setting it names -- the one place MaskSecrets would mask it
// again. A placeholder anywhere else (a comment, a non-secret setting, a
// key, a quoted string) is left as the literal text, and so is every
// placeholder in text that does not parse: with no positions there is no
// safe place. The placeholder of a whole hidden file is put back only when
// it is all there is. A placeholder values does not hold is left as it is,
// for the caller to refuse (see SecretPlaceholders): writing it out would
// ship a file whose secret is the literal text of a mask.
func UnmaskSecrets(text string, values map[string]string) string {
	out, _ := unmask(text, values)
	return out
}

func unmask(text string, values map[string]string) (string, []putBack) {
	if file, ok := hiddenFile(text, values); ok {
		return file, nil
	}
	doc, _, err := parseDocument(text)
	if err != nil {
		return text, nil
	}
	sites, _ := secretSites(&doc)
	lines := lineStarts(text)
	var out strings.Builder
	var done []putBack
	at := 0
	for _, s := range sites {
		start, end, ok := valueSpan(text, lines, s)
		if !ok || start < at {
			continue
		}
		ref, ok := wholePlaceholder(text[start:end], s.key)
		if !ok {
			continue
		}
		v, ok := values[ref]
		if !ok {
			continue
		}
		out.WriteString(text[at:start] + v)
		at = end
		done = append(done, putBack{line: s.value.Line, added: strings.Count(v, "\n")})
	}
	out.WriteString(text[at:])
	return out.String(), done
}

// lineStarts is the byte offset each line of text starts at.
func lineStarts(text string) []int {
	starts := []int{0}
	for i := 0; i < len(text); i++ {
		if text[i] == '\n' {
			starts = append(starts, i+1)
		}
	}
	return starts
}

// lineEnd is where the line that offset i is on ends, its line break not
// included.
func lineEnd(text string, i int) int {
	end := len(text)
	if n := strings.IndexByte(text[i:], '\n'); n >= 0 {
		end = i + n
	}
	if end > i && text[end-1] == '\r' {
		end--
	}
	return end
}

// oddLineBreak matches what YAML, or an editor, counts as the end of a
// line and lineStarts does not.
var oddLineBreak = regexp.MustCompile(`\r(?:[^\n]|$)|[\x{85}\x{2028}\x{2029}]`)

// valueSpan finds the source text of s's value, its tag, anchor and quotes
// included, as byte offsets. The yaml package reports where a node starts
// but not where it ends, so the end is found by reading the text the way
// YAML does for each style. ok is false when the text there is not what
// the node says it is, or something before it makes the position
// doubtful: the caller must not cut there.
func valueSpan(text string, lines []int, s secretSite) (start, end int, ok bool) {
	v := s.value
	start, ok = offsetOf(text, lines, v.Line, v.Column)
	if !ok {
		return 0, 0, false
	}
	end, ok = valueEnd(text, lines, start, s)
	if !ok {
		return 0, 0, false
	}
	last := lineEnd(text, end)
	if oddLineBreak.MatchString(text[:last]) || strings.Contains(text[lines[v.Line-1]:last], "\ufeff") {
		return 0, 0, false
	}
	return start, end, true
}

// offsetOf turns a node's 1-based line and column (in characters) into a
// byte offset.
func offsetOf(text string, lines []int, line, column int) (int, bool) {
	if line < 1 || line > len(lines) {
		return 0, false
	}
	i := lines[line-1]
	for c := 1; c < column; c++ {
		if i >= len(text) || text[i] == '\n' {
			return 0, false
		}
		_, size := utf8.DecodeRuneInString(text[i:])
		i += size
	}
	return i, i < len(text)
}

func valueEnd(text string, lines []int, i int, s secretSite) (int, bool) {
	v := s.value
	end := i
	tag, anchor := explicitTag(v), v.Anchor != ""
	for i < len(text) && (tag && text[i] == '!' || anchor && text[i] == '&') {
		if text[i] == '&' {
			anchor = false
			if !strings.HasPrefix(text[i+1:], v.Anchor) {
				return 0, false
			}
			end = i + 1 + len(v.Anchor)
		} else {
			tag = false
			end = tagEnd(text, i)
		}
		i = skipBlank(text, end)
	}
	if tag || anchor {
		return 0, false
	}

	const quotedOrBlock = yaml.DoubleQuotedStyle | yaml.SingleQuotedStyle | yaml.LiteralStyle | yaml.FoldedStyle
	if v.Value == "" && v.Style&quotedOrBlock == 0 {
		return end, true // nothing but a tag or an anchor
	}
	if i >= len(text) {
		return 0, false
	}
	switch {
	case v.Style&yaml.DoubleQuotedStyle != 0:
		if text[i] != '"' {
			return 0, false
		}
		for j := i + 1; j < len(text); j++ {
			switch text[j] {
			case '\\':
				j++
			case '"':
				return j + 1, true
			}
		}
		return 0, false
	case v.Style&yaml.SingleQuotedStyle != 0:
		if text[i] != '\'' {
			return 0, false
		}
		for j := i + 1; j < len(text); j++ {
			if text[j] != '\'' {
				continue
			}
			if j+1 < len(text) && text[j+1] == '\'' {
				j++
				continue
			}
			return j + 1, true
		}
		return 0, false
	case v.Style&(yaml.LiteralStyle|yaml.FoldedStyle) != 0:
		return blockEnd(text, lines, i, s.name)
	default:
		return plainEnd(text, i, v.Value)
	}
}

// tagEnd is the end of the tag starting at i.
func tagEnd(text string, i int) int {
	stop := " \t\r\n,[]{}"
	if strings.HasPrefix(text[i:], "!<") {
		stop = "> \t\r\n"
	}
	n := strings.IndexAny(text[i:], stop)
	if n < 0 {
		return len(text)
	}
	if text[i+n] == '>' {
		n++
	}
	return i + n
}

// skipBlank passes over spaces, line breaks and comments from i.
func skipBlank(text string, i int) int {
	for i < len(text) {
		switch {
		case strings.IndexByte(" \t\r\n", text[i]) >= 0:
			i++
		case text[i] == '#' && strings.IndexByte(" \t\r\n", text[i-1]) >= 0:
			i = lineEnd(text, i)
		default:
			return i
		}
	}
	return i
}

// blockEnd is the end of the block value ("|" or ">") whose indicator is
// at i: every following line indented deeper than its key belongs to it,
// blank lines between them included. Not ok for a key that does not start
// its own line ("? password"), where the key's column is not the indent.
func blockEnd(text string, lines []int, i int, name *yaml.Node) (int, bool) {
	at, ok := offsetOf(text, lines, name.Line, name.Column)
	if !ok || strings.Trim(text[lines[name.Line-1]:at], " ") != "" || (text[i] != '|' && text[i] != '>') {
		return 0, false
	}
	end := lineEnd(text, i)
	for next := end; ; {
		n := strings.IndexByte(text[next:], '\n')
		if n < 0 {
			return end, true
		}
		next += n + 1
		line := text[next:lineEnd(text, next)]
		if strings.Trim(line, " \t") == "" {
			continue
		}
		if len(line)-len(strings.TrimLeft(line, " ")) < name.Column {
			return end, true
		}
		end = next + len(line)
	}
}

// plainEnd is the end of the unquoted value starting at i. It reads value
// off the source: a line break there is one space in value, and each
// further one a newline.
func plainEnd(text string, i int, value string) (int, bool) {
	for v := 0; v < len(value); {
		if value[v] == ' ' || value[v] == '\n' {
			j := i
			for j < len(text) && strings.IndexByte(" \t\r\n", text[j]) >= 0 {
				j++
			}
			if breaks := strings.Count(text[i:j], "\n"); breaks > 0 {
				want := " "
				if breaks > 1 {
					want = strings.Repeat("\n", breaks-1)
				}
				if !strings.HasPrefix(value[v:], want) {
					return 0, false
				}
				i, v = j, v+len(want)
				continue
			}
		}
		if i >= len(text) || text[i] != value[v] {
			return 0, false
		}
		i++
		v++
	}
	return i, true
}
