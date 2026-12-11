// SPDX-License-Identifier: AGPL-3.0-only

package ingest

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"regexp"

	"github.com/tomlawesome/mikroview/internal/textcheck"
)

// maxFieldLen bounds every string field a record may carry. Mirrors
// internal/routeros.maxFieldLen's value and reasoning: this input is
// authenticated by an ingest token, but the token only proves which
// device sent it, not that the bytes are well-formed -- a compromised or
// simply buggy router-side script controls this content entirely, the
// same footing a syslog line is on. Kept at the same value so a rule or
// host label behaves identically wherever it ends up, whether it arrived
// via a log line or via this path.
const maxFieldLen = 256

// maxRecordsPerPage bounds how many records one page may carry, on top
// of the ~64KiB whole-body limit the endpoint enforces (the number
// RouterOS's own /tool fetch imposes -- see
// docs/decisions/routeros-ingest-spike.md). 500 rules measured at ~132
// bytes each is already close to what the byte cap alone limits this to;
// 1000 is headroom against a page that is small in bytes but pathological
// in record count (many records with near-empty fields), not a number
// meant to be reached in practice.
const maxRecordsPerPage = 1000

// maxListItems bounds how many entries one RouterOSList field may carry
// -- a WireGuard peer's allowed addresses, a rule's connection-state
// set. The whole-body limit already bounds this loosely, but a cap on
// the field itself is what this package does everywhere else, and the
// legitimate numbers are tiny: RouterOS has five connection states, and
// a peer routing 64 separate subnets is already far past any real
// deployment. Refused whole rather than truncated, like every other cap
// here.
const maxListItems = 64

// maxPages bounds Payload.Pages so a malformed or malicious value (a
// page claiming to be one of a billion) can't make a downstream
// page-tracking or staleness scheme allocate or iterate proportionally
// to an attacker-chosen number.
const maxPages = 1000

// maxWizardVersion bounds the wizard script version a push may claim
// (#1241). The real value is routeros.WizardVersion, bumped by hand
// when a pasted block changes; this only keeps a malformed or hostile
// number out of the comparison that decides whether a router's setup is
// behind.
const maxWizardVersion = 10000

var (
	// ErrUnknownKind is returned by DecodePayload for a Kind this build
	// does not recognise -- refused rather than accepted-and-ignored, so
	// a typo or a future kind pushed at an old build fails loudly instead
	// of silently applying nothing.
	ErrUnknownKind = errors.New("ingest: unrecognised kind")
	// ErrBadPage is returned for a page/pages combination outside
	// [1, pages] with pages capped at maxPages.
	ErrBadPage = errors.New("ingest: page/pages out of range")
	// ErrBadWizardVersion is returned for a wizardVersion outside
	// [0, maxWizardVersion] -- 0 being the "script predates the stamp"
	// case, which is legitimate.
	ErrBadWizardVersion = errors.New("ingest: wizardVersion out of range")
	// errTrailingData is returned when the body contains more than one
	// JSON value -- e.g. a second object concatenated after the first --
	// which a plain single Decode call would silently ignore.
	errTrailingData = errors.New("ingest: trailing data after the JSON payload")
)

// wireFormat is the envelope every payload arrives as. Records is
// deliberately raw: which concrete type it decodes into depends on Kind,
// decided after the envelope itself has been validated.
type wireFormat struct {
	Kind    Kind            `json:"kind"`
	Page    int             `json:"page"`
	Pages   int             `json:"pages"`
	Records json.RawMessage `json:"records"`
	// RouterOSVersion is what the pushing router reports as its own
	// software version ([/system/resource get version]) -- issue #436's
	// derived-version source, carried here rather than asked for, since a
	// router already pushing its tables can say what it runs for one more
	// key. It sits on the envelope rather than on a record because it
	// describes the router, not a row of any table, so every kind's push
	// carries it.
	//
	// Optional, like every field this schema has gained: a script that
	// omits it decodes fine and reports nothing, which is the documented
	// safe upgrade order (an older script against a newer mikroview
	// leaves new fields unset). Nothing warns on a mismatch yet -- that
	// half of #436 is not this issue.
	RouterOSVersion string `json:"routerosVersion"`
	// WizardVersion is which version of the wizard's pasted script wrote
	// the script doing the pushing (#1241, routeros.WizardVersion). Like
	// RouterOSVersion it describes the router's setup rather than a row
	// of any table, so it rides the envelope and every block carries it.
	//
	// Optional in exactly the same sense: a script pasted before this
	// existed sends nothing, which decodes as 0 -- "never said", not
	// "version zero". That absence is itself the first signal a router's
	// setup is behind (docs/decisions/upgrade-framework.md).
	WizardVersion int `json:"wizardVersion"`
}

// Payload is one fully decoded and validated page of RouterOS state.
// Exactly one of the record slices below is populated, matching Kind --
// a caller switches on Kind and reads the matching field. This shape
// (rather than a caller-invoked accessor per Kind) means a Payload
// returned by DecodePayload has already had its records strictly decoded
// and validated; there is no second step a caller could forget.
type Payload struct {
	Kind  Kind
	Page  int
	Pages int

	// RouterOSVersion is what the router said it was running when it sent
	// this page, or "" when its script does not send it. See
	// wireFormat.RouterOSVersion.
	RouterOSVersion string

	// WizardVersion is the wizard script version the router stamped this
	// push with, or 0 when its script predates the stamp. See
	// wireFormat.WizardVersion.
	WizardVersion int

	// CommentsAltered is how many records on this page had an unsafe
	// character in their comment replaced (#1632), for the caller's one
	// log line per page. Never the comments themselves.
	CommentsAltered int

	AddressList         []AddressListEntry
	FilterRules         []FilterRule
	NATRules            []NATRule
	DNSStatic           []DNSStaticEntry
	DHCPLeases          []DHCPLease
	ARP                 []ARPEntry
	WireguardInterfaces []WireguardInterface
	WireguardPeers      []WireguardPeer
	IPAddresses         []IPAddressEntry
	PPPActive           []PPPActiveSession
	Logging             []LoggingEntry
	IPServices          []IPServiceEntry
	RawRules            []RawRule
	AddressListCounts   []AddressListCount

	InterfaceListMembers []InterfaceListMember
}

// RecordCount returns how many records are in whichever slice matches
// Kind -- a small convenience for a caller that wants to log or report
// "how much arrived" (e.g. an audit entry) without a type switch over
// every kind of its own.
func (p Payload) RecordCount() int {
	switch p.Kind {
	case KindAddressList:
		return len(p.AddressList)
	case KindFilterRule:
		return len(p.FilterRules)
	case KindNATRule:
		return len(p.NATRules)
	case KindDNSStatic:
		return len(p.DNSStatic)
	case KindDHCPLease:
		return len(p.DHCPLeases)
	case KindARP:
		return len(p.ARP)
	case KindWireguardInterface:
		return len(p.WireguardInterfaces)
	case KindWireguardPeer:
		return len(p.WireguardPeers)
	case KindIPAddress:
		return len(p.IPAddresses)
	case KindPPPActive:
		return len(p.PPPActive)
	case KindLogging:
		return len(p.Logging)
	case KindIPService:
		return len(p.IPServices)
	case KindRawRule:
		return len(p.RawRules)
	case KindAddressListCount:
		return len(p.AddressListCounts)
	case KindInterfaceListMember:
		return len(p.InterfaceListMembers)
	default:
		return 0
	}
}

// DecodePayload strictly decodes and validates a RouterOS ingest payload
// from r. Strict in the sense the project's security standards ask of anything parsing
// attacker-shaped input: unknown fields are refused rather than silently
// ignored, every bound in this file is enforced before a Payload is ever
// returned, and a payload that fails any check is refused whole rather
// than partially applied -- this package has no concept of "apply what
// parsed and skip the rest." The one relaxation is a record's comment:
// an unsafe character there is replaced, not refused, and the record
// marked (#1632, commentCleaner).
func DecodePayload(r io.Reader) (Payload, error) {
	var wire wireFormat
	dec := json.NewDecoder(r)
	dec.DisallowUnknownFields()
	if err := dec.Decode(&wire); err != nil {
		return Payload{}, fmt.Errorf("ingest: decoding payload: %w", err)
	}
	// A second Decode call succeeding (rather than returning io.EOF)
	// means the body held more than one JSON value -- e.g. an object
	// concatenated after the real one. A plain single Decode call would
	// silently accept the first and ignore the rest, which is not
	// "strict" by this package's own definition.
	if err := dec.Decode(new(json.RawMessage)); err != io.EOF {
		return Payload{}, errTrailingData
	}

	if wire.Pages < 1 || wire.Pages > maxPages || wire.Page < 1 || wire.Page > wire.Pages {
		return Payload{}, ErrBadPage
	}

	// The version string is router-controlled text like every field in a
	// record, so it is held to the same length bound and the same
	// control/format-character refusal rather than trusted for sitting on
	// the envelope.
	if err := validateFieldText("routerosVersion", wire.RouterOSVersion); err != nil {
		return Payload{}, err
	}

	// A version number is not text, so it gets the bound its own shape
	// asks for: a negative or absurd value is refused rather than stored
	// and compared against routeros.WizardVersion later. maxWizardVersion
	// is a ceiling on a counter bumped by hand a few times a year, not a
	// number any real script approaches.
	if wire.WizardVersion < 0 || wire.WizardVersion > maxWizardVersion {
		return Payload{}, ErrBadWizardVersion
	}

	out := Payload{
		Kind:            wire.Kind,
		Page:            wire.Page,
		Pages:           wire.Pages,
		RouterOSVersion: wire.RouterOSVersion,
		WizardVersion:   wire.WizardVersion,
	}

	var err error
	switch wire.Kind {
	case KindAddressList:
		out.AddressList, out.CommentsAltered, err = decodeRecords[AddressListEntry](wire.Records)
	case KindFilterRule:
		out.FilterRules, out.CommentsAltered, err = decodeRecords[FilterRule](wire.Records)
	case KindNATRule:
		out.NATRules, out.CommentsAltered, err = decodeRecords[NATRule](wire.Records)
	case KindDNSStatic:
		out.DNSStatic, out.CommentsAltered, err = decodeRecords[DNSStaticEntry](wire.Records)
	case KindDHCPLease:
		out.DHCPLeases, out.CommentsAltered, err = decodeRecords[DHCPLease](wire.Records)
	case KindARP:
		out.ARP, out.CommentsAltered, err = decodeRecords[ARPEntry](wire.Records)
	case KindWireguardInterface:
		out.WireguardInterfaces, out.CommentsAltered, err = decodeRecords[WireguardInterface](wire.Records)
	case KindWireguardPeer:
		out.WireguardPeers, out.CommentsAltered, err = decodeRecords[WireguardPeer](wire.Records)
	case KindIPAddress:
		out.IPAddresses, out.CommentsAltered, err = decodeRecords[IPAddressEntry](wire.Records)
	case KindPPPActive:
		out.PPPActive, out.CommentsAltered, err = decodeRecords[PPPActiveSession](wire.Records)
	case KindLogging:
		out.Logging, out.CommentsAltered, err = decodeRecords[LoggingEntry](wire.Records)
	case KindIPService:
		out.IPServices, out.CommentsAltered, err = decodeRecords[IPServiceEntry](wire.Records)
	case KindRawRule:
		out.RawRules, out.CommentsAltered, err = decodeRecords[RawRule](wire.Records)
	case KindAddressListCount:
		out.AddressListCounts, out.CommentsAltered, err = decodeRecords[AddressListCount](wire.Records)
	case KindInterfaceListMember:
		out.InterfaceListMembers, out.CommentsAltered, err = decodeRecords[InterfaceListMember](wire.Records)
	default:
		return Payload{}, ErrUnknownKind
	}
	if err != nil {
		return Payload{}, err
	}
	return out, nil
}

// recordValidator is implemented by every record type -- see each type's
// validate method below, all of which just bound their own string
// fields via validateFieldText. RouterOSInt fields validate themselves
// during UnmarshalJSON, so there is nothing left for validate to check
// on those.
type recordValidator interface {
	validate() error
}

// decodeRecords strictly decodes raw into a []T (T a record type) and
// validates every element, refusing the whole page on the first failure
// -- see DecodePayload's doc comment on why partial application isn't a
// path this package offers. A comment is cleaned first (commentCleaner),
// and altered counts the records whose comment was.
func decodeRecords[T recordValidator](raw json.RawMessage) (records []T, altered int, err error) {
	if len(raw) == 0 {
		return nil, 0, errors.New("ingest: records is required")
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&records); err != nil {
		return nil, 0, fmt.Errorf("ingest: decoding records: %w", err)
	}
	if len(records) > maxRecordsPerPage {
		return nil, 0, fmt.Errorf("ingest: %d records exceeds the %d-per-page limit", len(records), maxRecordsPerPage)
	}
	for i := range records {
		if c, ok := any(&records[i]).(commentCleaner); ok && c.cleanComment() {
			altered++
		}
		if err := records[i].validate(); err != nil {
			return nil, 0, fmt.Errorf("ingest: record %d: %w", i, err)
		}
	}
	return records, altered, nil
}

// commentCleaner is implemented (on the pointer) by every record type
// with a comment. A comment is the one free-text field a person types on
// the router, so an unsafe character in it is replaced rather than
// refusing the page (#1632); every other field keeps validate's refusal.
type commentCleaner interface {
	cleanComment() bool
}

// cleanComment replaces each unsafe character in *comment with U+FFFD
// (textcheck.Replace) and sets *altered to whether any was, whatever the
// router sent for it. It runs before validate, so the comment still meets
// validate's other checks (length, UTF-8) afterwards; a replacement is one
// character for one, so it never changes the length.
func cleanComment(comment *string, altered *bool) bool {
	*comment, *altered = textcheck.Replace(*comment)
	return *altered
}

func (e *AddressListEntry) cleanComment() bool   { return cleanComment(&e.Comment, &e.CommentAltered) }
func (r *FilterRule) cleanComment() bool         { return cleanComment(&r.Comment, &r.CommentAltered) }
func (r *NATRule) cleanComment() bool            { return cleanComment(&r.Comment, &r.CommentAltered) }
func (w *WireguardInterface) cleanComment() bool { return cleanComment(&w.Comment, &w.CommentAltered) }
func (p *WireguardPeer) cleanComment() bool      { return cleanComment(&p.Comment, &p.CommentAltered) }
func (a *IPAddressEntry) cleanComment() bool     { return cleanComment(&a.Comment, &a.CommentAltered) }
func (r *RawRule) cleanComment() bool            { return cleanComment(&r.Comment, &r.CommentAltered) }

// validateFieldText holds text a router pushed to internal/textcheck's
// rule, the one admin-typed text is held to: this data ends up in the
// same places admin-typed labels do -- the UI, the audit trail, exported
// CSVs. Empty is allowed (most fields are optional); the error names the
// field and says which part of the rule it broke.
func validateFieldText(field, s string) error {
	if why := textcheck.Reason(s, maxFieldLen, true); why != "" {
		return fmt.Errorf("ingest: %s %s", field, why)
	}
	return nil
}

// validateFieldList applies validateFieldText to every element of a
// list-shaped field, and bounds how many there may be -- a field that
// holds a set is still router-controlled text, one bound short of the
// scalar case.
func validateFieldList(field string, l RouterOSList) error {
	if len(l) > maxListItems {
		return fmt.Errorf("ingest: %s carries %d entries, over the %d limit", field, len(l), maxListItems)
	}
	for _, v := range l {
		if err := validateFieldText(field, v); err != nil {
			return err
		}
	}
	return nil
}

func (e AddressListEntry) validate() error {
	if err := validateFieldText("list", e.List); err != nil {
		return err
	}
	if err := validateFieldText("address", e.Address); err != nil {
		return err
	}
	return validateFieldText("comment", e.Comment)
}

// ruleIDPattern is RouterOS's .id for a rule. The bound is 64 bits of hex.
var ruleIDPattern = regexp.MustCompile(`^\*[0-9A-Fa-f]{1,16}$`)

func (r FilterRule) validate() error {
	if r.ID != "" && !ruleIDPattern.MatchString(r.ID) {
		return errors.New("ingest: id is not a RouterOS rule id")
	}
	if err := validateFieldText("comment", r.Comment); err != nil {
		return err
	}
	if err := validateFieldText("chain", r.Chain); err != nil {
		return err
	}
	if err := validateFieldText("action", r.Action); err != nil {
		return err
	}
	if err := validateFieldText("srcAddressList", r.SrcAddressList); err != nil {
		return err
	}
	if err := validateFieldText("logPrefix", r.LogPrefix); err != nil {
		return err
	}
	if err := validateFieldText("dstPort", string(r.DstPort)); err != nil {
		return err
	}
	if err := validateFieldText("protocol", r.Protocol); err != nil {
		return err
	}
	// dstAddress/srcAddress arrived with #274 without a line here, so
	// they were the two record fields in this package reaching the UI,
	// the exports and the audit trail unbounded and unscreened for the
	// control and bidi-override characters every other field is screened
	// for. Noticed while adding the #408 fields beside them.
	if err := validateFieldText("dstAddress", r.DstAddress); err != nil {
		return err
	}
	if err := validateFieldText("srcAddress", r.SrcAddress); err != nil {
		return err
	}
	if err := validateFieldList("connectionState", r.ConnectionState); err != nil {
		return err
	}
	if err := validateFieldText("inInterface", r.InInterface); err != nil {
		return err
	}
	if err := validateFieldText("inInterfaceList", r.InInterfaceList); err != nil {
		return err
	}
	return validateFieldText("outInterface", r.OutInterface)
}

func (r NATRule) validate() error {
	if err := validateFieldText("comment", r.Comment); err != nil {
		return err
	}
	if err := validateFieldText("chain", r.Chain); err != nil {
		return err
	}
	if err := validateFieldText("action", r.Action); err != nil {
		return err
	}
	if err := validateFieldText("toAddresses", r.ToAddresses); err != nil {
		return err
	}
	if err := validateFieldText("toPorts", string(r.ToPorts)); err != nil {
		return err
	}
	if err := validateFieldText("dstPort", string(r.DstPort)); err != nil {
		return err
	}
	if err := validateFieldText("protocol", r.Protocol); err != nil {
		return err
	}
	if err := validateFieldText("inInterface", r.InInterface); err != nil {
		return err
	}
	if err := validateFieldText("inInterfaceList", r.InInterfaceList); err != nil {
		return err
	}
	if err := validateFieldText("outInterface", r.OutInterface); err != nil {
		return err
	}
	if err := validateFieldText("srcAddress", r.SrcAddress); err != nil {
		return err
	}
	return validateFieldText("dstAddress", r.DstAddress)
}

func (e DNSStaticEntry) validate() error {
	if err := validateFieldText("name", e.Name); err != nil {
		return err
	}
	return validateFieldText("address", e.Address)
}

func (l DHCPLease) validate() error {
	if err := validateFieldText("hostname", l.Hostname); err != nil {
		return err
	}
	if err := validateFieldText("mac", l.MAC); err != nil {
		return err
	}
	return validateFieldText("address", l.Address)
}

func (a ARPEntry) validate() error {
	if err := validateFieldText("address", a.Address); err != nil {
		return err
	}
	return validateFieldText("mac", a.MAC)
}

func (w WireguardInterface) validate() error {
	if err := validateFieldText("name", w.Name); err != nil {
		return err
	}
	if err := validateFieldText("comment", w.Comment); err != nil {
		return err
	}
	return validateFieldText("publicKey", w.PublicKey)
}

func (p WireguardPeer) validate() error {
	if err := validateFieldText("publicKey", p.PublicKey); err != nil {
		return err
	}
	if err := validateFieldList("allowedAddress", p.AllowedAddress); err != nil {
		return err
	}
	if err := validateFieldText("endpointAddress", p.EndpointAddress); err != nil {
		return err
	}
	if err := validateFieldText("comment", p.Comment); err != nil {
		return err
	}
	if err := validateFieldText("lastHandshake", p.LastHandshake); err != nil {
		return err
	}
	if err := validateFieldText("currentEndpointAddress", p.CurrentEndpointAddress); err != nil {
		return err
	}
	return validateFieldText("interface", p.Interface)
}

func (a PPPActiveSession) validate() error {
	if err := validateFieldText("name", a.Name); err != nil {
		return err
	}
	if err := validateFieldText("service", a.Service); err != nil {
		return err
	}
	if err := validateFieldText("address", a.Address); err != nil {
		return err
	}
	if err := validateFieldText("callerId", a.CallerID); err != nil {
		return err
	}
	return validateFieldText("uptime", a.Uptime)
}

func (a IPAddressEntry) validate() error {
	if err := validateFieldText("address", a.Address); err != nil {
		return err
	}
	if err := validateFieldText("network", a.Network); err != nil {
		return err
	}
	if err := validateFieldText("interface", a.Interface); err != nil {
		return err
	}
	return validateFieldText("comment", a.Comment)
}

func (e LoggingEntry) validate() error {
	if err := validateFieldText("type", e.Type); err != nil {
		return err
	}
	if err := validateFieldText("name", e.Name); err != nil {
		return err
	}
	if err := validateFieldText("target", e.Target); err != nil {
		return err
	}
	if err := validateFieldText("remote", e.Remote); err != nil {
		return err
	}
	if err := validateFieldText("remotePort", string(e.RemotePort)); err != nil {
		return err
	}
	if err := validateFieldText("remoteProtocol", e.RemoteProtocol); err != nil {
		return err
	}
	if err := validateFieldText("remoteLogFormat", e.RemoteLogFormat); err != nil {
		return err
	}
	if err := validateFieldText("srcAddress", e.SrcAddress); err != nil {
		return err
	}
	if err := validateFieldText("checkCertificate", string(e.CheckCertificate)); err != nil {
		return err
	}
	if err := validateFieldList("topics", e.Topics); err != nil {
		return err
	}
	if err := validateFieldText("action", e.Action); err != nil {
		return err
	}
	return validateFieldText("disabled", string(e.Disabled))
}

func (e IPServiceEntry) validate() error {
	if err := validateFieldText("name", e.Name); err != nil {
		return err
	}
	if err := validateFieldList("address", e.Address); err != nil {
		return err
	}
	return validateFieldText("certificate", e.Certificate)
}

// validateFamily refuses any family but the two menu roots the push
// script reads. The value is the script's own literal, never router
// data, so anything else is a script MikroView did not write.
func validateFamily(f string) error {
	if f != FamilyIP && f != FamilyIPv6 {
		return fmt.Errorf("ingest: family %q is neither %q nor %q", f, FamilyIP, FamilyIPv6)
	}
	return nil
}

func (r RawRule) validate() error {
	if err := validateFamily(r.Family); err != nil {
		return err
	}
	for _, f := range []struct{ name, v string }{
		{"comment", r.Comment},
		{"chain", r.Chain},
		{"action", r.Action},
		{"srcAddressList", r.SrcAddressList},
		{"dstAddressList", r.DstAddressList},
		{"logPrefix", r.LogPrefix},
	} {
		if err := validateFieldText(f.name, f.v); err != nil {
			return err
		}
	}
	return nil
}

func (c AddressListCount) validate() error {
	if err := validateFamily(c.Family); err != nil {
		return err
	}
	if c.Count < 0 {
		return fmt.Errorf("ingest: count %d is negative", c.Count)
	}
	if err := validateFieldText("list", c.List); err != nil {
		return err
	}
	return validateFieldText("loadedAt", c.LoadedAt)
}

func (m InterfaceListMember) validate() error {
	if err := validateFieldText("list", m.List); err != nil {
		return err
	}
	return validateFieldText("interface", m.Interface)
}
