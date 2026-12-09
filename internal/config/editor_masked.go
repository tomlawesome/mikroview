// SPDX-License-Identifier: AGPL-3.0-only

package config

import (
	"errors"
	"regexp"
	"strconv"
	"strings"

	"go.yaml.in/yaml/v4"
)

// The checks and the rewrite for a text whose secrets are masked (#1547):
// the real values are used to judge the text, and never come back in what
// is said about it.

// hiddenFileProblem heads the problems of a file hidden as a whole.
var hiddenFileProblem = TextProblem{
	Line: 1, Severity: SeverityWarn.String(),
	Message: "MikroView cannot tell where the secrets are in this file, so all of it is hidden. Press Show secrets to see it and fix it.",
}

// ValidateMasked is ValidateText for a text holding placeholders: the
// values they stand for are put back for the check, each problem is placed
// on its line in text as given, and no message holds any part of a value.
// For a whole hidden file the lines are the file's own.
func ValidateMasked(text string, values map[string]string) []TextProblem {
	if file, ok := hiddenFile(text, values); ok {
		// What an empty file is told as well cannot come from this one.
		harmless := messagesOf(ValidateText(""))
		out := []TextProblem{hiddenFileProblem}
		for _, p := range ValidateText(file) {
			if !harmless[p.Message] {
				p.Message = scrubMessage(p.Message, nil)
			}
			out = append(out, p)
		}
		return out
	}

	real, back := unmask(text, values)
	problems := ValidateText(real)

	// A message the text also gets with its secrets hidden holds none of
	// them. Any other is about a secret, and loses what it quotes.
	hidden, typed := MaskSecrets(real)
	if _, whole := hiddenFile(hidden, typed); whole {
		hidden = text
	}
	harmless := messagesOf(ValidateText(hidden))

	known := map[string]string{}
	var sites []secretSite
	if doc, _, err := parseDocument(real); err == nil {
		sites, _ = secretSites(&doc)
	}
	for _, s := range sites {
		known[s.value.Value] = SecretPlaceholder(s.key)
	}

	out := make([]TextProblem, 0, len(problems))
	for _, p := range problems {
		said := p.Message
		p.Line = givenLine(p.Line, back)
		if isYAMLError(said) {
			p.Message = messageLine.ReplaceAllStringFunc(said, func(m string) string {
				n, _ := strconv.Atoi(strings.TrimPrefix(m, "line "))
				return "line " + strconv.Itoa(givenLine(n, back))
			})
		}
		if !harmless[withoutLines(said)] {
			p.Message = scrubMessage(p.Message, known)
			if p.Line == 0 {
				p.Line = givenLine(lineOfBadValue(sites, said), back)
			}
		}
		out = append(out, p)
	}
	return out
}

// lineOfBadValue finds the value a decode error that names no line is
// about: the one that gives the same error by itself. 0 when none does.
func lineOfBadValue(sites []secretSite, message string) int {
	for _, s := range sites {
		var v string
		var loadErr *yaml.LoadError
		if errors.As(s.value.Decode(&v), &loadErr) && message == "yaml: "+loadErr.Message {
			return s.value.Line
		}
	}
	return 0
}

// givenLine turns a line of a text with its values put back into the line
// of the text as it was given. A line inside a value is its placeholder's.
func givenLine(line int, back []putBack) int {
	shift := 0
	for _, b := range back {
		if line <= b.line+shift {
			break
		}
		if line <= b.line+shift+b.added {
			return b.line
		}
		shift += b.added
	}
	return line - shift
}

var (
	messageLine = regexp.MustCompile(`\bline \d+`)
	// goQuoted matches what %q writes.
	goQuoted = regexp.MustCompile(` ?"(?:[^"\\]|\\.)*"`)
	// constructError splits the yaml package's type error around the part
	// it takes from the file: a tag, and the value or the start of it.
	constructError = regexp.MustCompile(`(?s)^(.*?cannot construct )(.*)( into \S+(?: \(TextUnmarshaler\))?| as a \S+)$`)
	constructPart  = regexp.MustCompile("(?s)^(!!(?:str|int|float|bool|null|binary|timestamp|merge|seq|map))(?: `(.*)`)?$")
)

// withoutLines is message with its line numbers taken out, to compare the
// problems of two texts whose lines differ.
func withoutLines(message string) string { return messageLine.ReplaceAllString(message, "line") }

func messagesOf(problems []TextProblem) map[string]bool {
	out := map[string]bool{}
	for _, p := range problems {
		out[withoutLines(p.Message)] = true
	}
	return out
}

// isYAMLError reports whether message is the yaml package's own wording,
// not one of MikroView's.
func isYAMLError(message string) bool {
	return strings.HasPrefix(message, "yaml: ") || strings.HasPrefix(message, "line ")
}

// scrubMessage takes out of message everything it quotes from the file.
// A quote that is exactly a value in known is replaced by the placeholder
// given there, so the message still says which setting it is about.
func scrubMessage(message string, known map[string]string) string {
	if !isYAMLError(message) {
		return goQuoted.ReplaceAllString(message, "")
	}
	if m := constructError.FindStringSubmatch(message); m != nil {
		what := "a value"
		if part := constructPart.FindStringSubmatch(m[2]); part != nil {
			what = part[1]
			if placeholder, ok := known[part[2]]; ok {
				what += " `" + placeholder + "`"
			}
		}
		return m[1] + what + m[3]
	}
	// The yaml package quotes one thing in a message, and the file's text
	// may itself hold quotes: everything from the first to the last goes.
	first := strings.IndexAny(message, "`'\"")
	if first < 0 {
		return message
	}
	rest := message[strings.LastIndexByte(message, message[first])+1:]
	return strings.TrimRight(message[:first], " ") + rest
}

// Carried is what CarryForwardMasked made of a text.
type Carried struct {
	// Text is the rewritten text, every secret in it masked: a placeholder
	// that came in as it was, and one typed in the clear behind a new one.
	// A text whose secrets cannot be masked one by one comes back with them
	// as they were sent.
	Text string
	// Typed is the values behind Text's new placeholders, by REF.
	Typed map[string]string
	// Rewritten reports whether the rewrite changed anything, masking apart.
	Rewritten bool
	Changes   []Change
	Problems  []TextProblem
}

// CarryForwardMasked is CarryForward for a text holding placeholders. The
// text is rewritten as given, placeholders in place, so what comes back
// cannot hold a value that was not sent in the clear; values is only used
// for the problems. The placeholder of a whole hidden file comes back
// unchanged.
func CarryForwardMasked(text, writtenBy string, values map[string]string) Carried {
	if _, ok := hiddenFile(text, values); ok {
		return Carried{Text: text, Problems: ValidateMasked(text, values)}
	}
	out, changes, own := rewriteForward(text, writtenBy)
	masked, typed := MaskSecrets(out)
	if _, whole := hiddenFile(masked, typed); whole {
		masked, typed = out, nil
	}
	all := map[string]string{}
	for _, m := range []map[string]string{values, typed} {
		for ref, v := range m {
			all[ref] = v
		}
	}
	return Carried{
		Text: masked, Typed: typed, Rewritten: out != text, Changes: changes,
		Problems: append(placeByKey(own, masked), ValidateMasked(masked, all)...),
	}
}
