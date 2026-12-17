// SPDX-License-Identifier: AGPL-3.0-only

package device

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/netip"
	"regexp"
	"sort"
	"strings"
	"time"
)

// ErrNoPendingEnrolment is returned by BurnEnrolment for a device that
// exists but has no pending token.
var ErrNoPendingEnrolment = errors.New("device: no pending enrolment token for that device")

// ErrExpectedAddressRequired and ErrExpectedAddressInvalid are returned
// by MintEnrolment when the caller gives no expected sender address, or
// one that is not an IP address (issue #1291). The address is what the
// enrolment window binds to, so there is no meaningful token without
// one.
//
// RebindEnrolment returns them too, through the same
// validateExpectedAddress, and rebinding mints nothing -- so the text
// names the window rather than minting, or the rebind endpoint echoes
// an explanation of an act it did not perform.
var (
	ErrExpectedAddressRequired = errors.New("device: an expected sender address is required -- it is what the enrolment window opens for")
	ErrExpectedAddressInvalid  = errors.New("device: the expected sender address is not a valid IP address")
)

// enrolTokenLen/enrolTokenAlphabet/enrolTokenTTL are issue #1281's
// enrolment-token shape: 20 lowercase letters/digits, valid for 15
// minutes, single use. Short enough to type by hand if the paste ever
// fails, long enough (36^20, comfortably over 100 bits) that guessing
// one inside its TTL is not a practical attack -- and it never needs to
// be, since the listener gate refuses every line from an address that
// is not already sourceIp/acceptedIp until one of these actually
// arrives.
const (
	enrolTokenLen      = 20
	enrolTokenAlphabet = "abcdefghijklmnopqrstuvwxyz0123456789"
	enrolTokenTTL      = 15 * time.Minute
)

// maxRefusedAddresses bounds the refused-senders list the same way
// maxUnattributedSources bounds Source: an address costs nothing to add
// to this list (no credential needed, same reasoning as
// maxUnattributedSources' own doc comment), so without a cap it grows
// with whatever reaches the listener.
//
// Once full, pruneRefusedLocked does not simply drop the oldest
// last-seen address: a one-shot entry (Lines == 1, one bare connect and
// nothing since) is shed before a repeat sender, even one that has been
// quiet for longer, because a sender still trying is the operator's own
// misrouted router until proven otherwise, and a one-shot is more
// likely a stranger's single probe. maxRefusedPerPrefix is the other
// half of the same issue -- what caps a single range's share of this
// list in the first place, before this cap is ever reached.
const maxRefusedAddresses = 256

// maxRefusedPerPrefix bounds how many of maxRefusedAddresses' entries
// may come from one IPv4 /24 or IPv6 /64 -- issue #1289. A refused
// entry costs a sender nothing but a bare TCP connect, so a range of
// addresses cycling through connects can otherwise churn every genuine
// refusal out of a 256-entry list long before Lines ever tells one
// sender from another: the operator would see a wall of strangers
// rather than the one address their own router is mistakenly sending
// from. 16 is generous enough for a legitimately noisy network's own
// share while keeping any one range from ever approaching the whole
// list. Within a prefix, one-shot entries go before repeat senders and the
// newcomer is always kept (issue #1393).
const maxRefusedPerPrefix = 16

// enrolLineRE matches issue #1281's enrolment marker anywhere in a raw
// syslog message: "mikroview-enrol <token>". The token itself is
// re-validated by hash lookup (TryEnrol), not by this pattern alone, so
// a malformed or already-used token is simply refused rather than
// trusted because it matched the shape.
var enrolLineRE = regexp.MustCompile(`mikroview-enrol ([a-z0-9]{20})`)

// pendingToken is one device's live enrolment token, hash only -- the
// raw value is returned once, from MintEnrolment, and never stored.
type pendingToken struct {
	hash      string
	expiresAt time.Time
	// expected is the one source address this token may be redeemed
	// from, normalised (issue #1291). A token is minted for a router the
	// operator can already name an address for, so the enrolment window
	// opens for that address alone rather than for everyone: before
	// #1291 a single pending token anywhere left the syslog port
	// reachable by any unknown address at all, which is a far wider door
	// than the one enrolment actually needs.
	expected string
}

// Refused is one syslog source address the listener gate has refused a
// line from: not yet sourceIp/acceptedIp, and the line carried no valid
// enrolment marker either. Issue #1281's GET /api/devices/refused.
type Refused struct {
	Address   string    `json:"ip"`
	FirstSeen time.Time `json:"firstSeen"`
	LastSeen  time.Time `json:"lastSeen"`
	Lines     uint64    `json:"lines"`
}

// Enrolment is one device's pending-token state, as GET /api/devices
// reports it.
type Enrolment struct {
	Pending   bool      `json:"pending"`
	ExpiresAt time.Time `json:"expiresAt,omitzero"`
}

// hashEnrolToken is the one place a raw enrolment token is ever hashed
// -- used identically by MintEnrolment (to compute what gets stored)
// and TryEnrol (to compute what gets looked up), so the two can never
// drift apart. Mirrors gauntlet's hashTokenValue.
func hashEnrolToken(raw string) string {
	sum := sha256.Sum256([]byte(raw))
	return hex.EncodeToString(sum[:])
}

// randomEnrolToken returns enrolTokenLen characters drawn uniformly
// from enrolTokenAlphabet via crypto/rand, using rejection sampling so
// 256 not being a multiple of the alphabet's length introduces no bias.
func randomEnrolToken() string {
	const alphabet = enrolTokenAlphabet
	limit := (256 / len(alphabet)) * len(alphabet)
	out := make([]byte, enrolTokenLen)
	buf := make([]byte, 1)
	for i := range out {
		for {
			if _, err := rand.Read(buf); err != nil {
				// crypto/rand.Read failing means the OS's CSPRNG is
				// unavailable -- not a condition worth degrading
				// gracefully from for a token that grants a router
				// syslog-source identity. Same convention as
				// gauntlet's newID.
				panic("device: crypto/rand unavailable: " + err.Error())
			}
			if int(buf[0]) < limit {
				out[i] = alphabet[int(buf[0])%len(alphabet)]
				break
			}
		}
	}
	return string(out)
}

// validateExpectedAddress normalises and validates raw as the one
// address issue #1291's enrolment window may bind to -- shared by
// MintEnrolment (binding a fresh token) and RebindEnrolment (pointing an
// existing one elsewhere). Audit finding 26b: this used to be two
// copies of the same three lines, one per caller, so a future change to
// what counts as a valid expected address could make minting and
// rebinding quietly disagree about it. One helper, both callers, so
// they cannot drift apart.
func validateExpectedAddress(raw string) (key string, err error) {
	key = normalizeIP(strings.TrimSpace(raw))
	if key == "" {
		return "", ErrExpectedAddressRequired
	}
	if _, parseErr := netip.ParseAddr(key); parseErr != nil {
		return "", ErrExpectedAddressInvalid
	}
	return key, nil
}

// MintEnrolment mints a fresh enrolment token for device, replacing any
// pending one -- this is also the "Reroll" affordance: minting again on
// an already-pending device simply invalidates the old token and hands
// back a new one. Returns the raw token (shown exactly once -- only its
// hash is ever stored) and its expiry.
func (r *Registry) MintEnrolment(device, expected string, now time.Time) (token string, expiresAt time.Time, err error) {
	// The expected address is required (issue #1291): it is what the
	// enrolment window binds to, and a token minted without one would be
	// the old global gate again under a new name.
	key, err := validateExpectedAddress(expected)
	if err != nil {
		return "", time.Time{}, err
	}

	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.byID[device]; !ok {
		return "", time.Time{}, ErrDeviceNotFound
	}
	r.burnPendingLocked(device)

	token = randomEnrolToken()
	expiresAt = now.Add(enrolTokenTTL)
	hash := hashEnrolToken(token)
	r.pendingByDevice[device] = pendingToken{hash: hash, expiresAt: expiresAt, expected: key}
	r.pendingByHash[hash] = device
	return token, expiresAt, nil
}

// ErrNotRefused is returned by RebindEnrolment for an address the
// listener has never turned away. The rebind may only point the
// enrolment window at an address that has actually reached this
// instance, which is what keeps it safe to offer as one click: it can
// open the window to somewhere that could already connect, and nowhere
// else.
var ErrNotRefused = errors.New("device: that address has not been refused by the listener, so there is nothing to rebind to")

// ErrEnrolmentExpired is returned by RebindEnrolment for a device whose
// pending token has lapsed. The window is what rebinding moves, and a
// lapsed token has no window: VerifyPendingToken, TryEnrol and
// AcceptsConnectionFrom all check the expiry, and this used not to, so
// the rebind reported success and the gate stayed shut with nothing
// anywhere saying why. A fresh mint is the way on, which is why this is
// distinct from ErrNoPendingEnrolment -- the operator needs to be told
// the token lapsed, not that there never was one.
var ErrEnrolmentExpired = errors.New("device: that enrolment token has expired, so there is no window to move -- mint a fresh one")

// RebindEnrolment points a device's pending enrolment window at a
// different address, keeping the token itself exactly as it is (issue
// #1291, ruling 23a).
//
// This is the wrong-address recovery. The operator names the router's
// address before minting, so the listener opens for that one address
// and nothing else; if they name the wrong one, their router's
// connection is turned away at accept and lands in the refused-senders
// list. They are standing at the router and know which address is
// theirs, so the wizard shows what was turned away and they rebind to
// it in one click.
//
// The token is untouched -- same value, same expiry, still unspent --
// so nothing has to be pasted into the router a second time. And
// rebinding grants nothing on its own: the window opens, but the token
// still has to arrive from that address before anything is accepted.
//
// addr must already be in the refused-senders list. That is what makes
// one click the right cost rather than another password prompt: the
// window can only be pointed at an address that already reached the
// listener under its own steam, so a caller who could do this gains no
// reach they did not already have.
func (r *Registry) RebindEnrolment(device, addr string) error {
	key, err := validateExpectedAddress(addr)
	if err != nil {
		return err
	}

	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.byID[device]; !ok {
		return ErrDeviceNotFound
	}
	p, ok := r.pendingByDevice[device]
	if !ok {
		return ErrNoPendingEnrolment
	}
	if !time.Now().Before(p.expiresAt) {
		return ErrEnrolmentExpired
	}
	if _, refused := r.refused[key]; !refused {
		return ErrNotRefused
	}
	p.expected = key
	r.pendingByDevice[device] = p
	deviceLog.Info("enrolment window for " + device + " rebound to " + key)
	return nil
}

// BurnEnrolment revokes device's pending enrolment token, if it has
// one. Reports ErrDeviceNotFound for an unknown device and
// ErrNoPendingEnrolment for a known one with nothing pending -- the two
// distinct 404s DELETE /api/devices/{id}/enrolment answers with.
func (r *Registry) BurnEnrolment(device string) error {
	r.mu.Lock()
	defer r.mu.Unlock()
	if _, ok := r.byID[device]; !ok {
		return ErrDeviceNotFound
	}
	if _, ok := r.pendingByDevice[device]; !ok {
		return ErrNoPendingEnrolment
	}
	r.burnPendingLocked(device)
	return nil
}

// burnPendingLocked removes device's pending token, if any, from both
// index maps. A no-op for a device with nothing pending. Must be called
// with r.mu held.
func (r *Registry) burnPendingLocked(device string) {
	p, ok := r.pendingByDevice[device]
	if !ok {
		return
	}
	delete(r.pendingByDevice, device)
	delete(r.pendingByHash, p.hash)
}

// PendingEnrolment reports device's current pending-token state for GET
// /api/devices' enrolment field. An unknown device or one with nothing
// pending both answer {false, zero} -- the caller does not need to tell
// those apart, since either way there is nothing to show.
func (r *Registry) PendingEnrolment(device string) Enrolment {
	r.mu.RLock()
	defer r.mu.RUnlock()
	p, ok := r.pendingByDevice[device]
	if !ok {
		return Enrolment{}
	}
	return Enrolment{Pending: true, ExpiresAt: p.expiresAt}
}

// VerifyPendingToken reports whether raw is device's current pending
// enrolment token and has not expired -- POST /api/setup/commands'
// check before rendering the "mikroview-enrol <raw>" line, so a stale
// or unrelated value the caller echoes back can never be embedded in a
// command the operator is told to paste. Never mutates: unlike TryEnrol
// this does not consume the token, since rendering a command must be
// safe to repeat.
func (r *Registry) VerifyPendingToken(device, raw string, now time.Time) bool {
	if raw == "" {
		return false
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	p, ok := r.pendingByDevice[device]
	if !ok || now.After(p.expiresAt) {
		return false
	}
	return p.hash == hashEnrolToken(raw)
}

// AcceptsConnectionFrom reports whether host is the address some
// unexpired pending enrolment token was minted for -- the connection
// gate, narrowed by issue #1291.
//
// It replaces #1281's AcceptsUnknown, which asked only whether any
// token was pending anywhere and so left the syslog port reachable by
// every unknown address on the network for the whole life of any
// enrolment. The window enrolment actually needs is one address: the
// router the operator is enrolling, which they already named when they
// minted the token. Everyone else is refused at accept, before TLS and
// before a byte is read, exactly as an unknown address was before a
// token existed.
//
// Once every pending token is burned (TryEnrol) or expires, this
// reports false for every host and the port is closed to unknown
// addresses again. Called once per accepted TCP connection, not per
// line, so a full walk of pendingByDevice is cheap enough here even
// though Allowed's map lookups are preferred on the hotter per-line
// path.
func (r *Registry) AcceptsConnectionFrom(host string) bool {
	key := normalizeIP(host)
	if key == "" {
		return false
	}
	r.mu.RLock()
	defer r.mu.RUnlock()
	now := time.Now()
	for _, p := range r.pendingByDevice {
		if now.Before(p.expiresAt) && p.expected == key {
			return true
		}
	}
	return false
}

// Allowed reports whether host is already some device's sourceIp or
// acceptedIp -- the listener gate's fast path (internal/syslog.
// EnrolmentGate), one map lookup each. Registry satisfies
// syslog.EnrolmentGate structurally; that package declares the
// interface so it need not import this one.
func (r *Registry) Allowed(host string) bool {
	key := normalizeIP(host)
	r.mu.RLock()
	defer r.mu.RUnlock()
	if _, ok := r.byIP[key]; ok {
		return true
	}
	_, ok := r.byAcceptedIP[key]
	return ok
}

// IsEnrolledAt reports whether device's own sourceIp or acceptedIp
// equals host -- issue #1281's ingest-side check: a push carries a
// valid token naming device, but the token itself carries no address
// (Ingest tokens carry no address by design), so the connection it
// arrives on has to be checked against the device it claims to be
// separately from Allowed, which only asks "is host anyone's".
func (r *Registry) IsEnrolledAt(device, host string) bool {
	key := normalizeIP(host)
	r.mu.RLock()
	defer r.mu.RUnlock()
	info, ok := r.byID[device]
	if !ok {
		return false
	}
	return (info.SourceIP != "" && normalizeIP(info.SourceIP) == key) ||
		(info.AcceptedIP != "" && normalizeIP(info.AcceptedIP) == key)
}

// addressHeldByAnotherDevice reports whether key is already some device
// other than device's -- declared in config.yaml (byIP) or enrolled
// earlier (byAcceptedIP) -- and, if so, which one and through which of
// those two. Used by TryEnrol to enforce the "an address belongs to one
// router" rule: a collision is refused and logged into the
// refused-senders list the wizard renders, rather than skipped in
// silence. Must be called with r.mu held.
func (r *Registry) addressHeldByAnotherDevice(key, device string) (heldBy string, configured, ok bool) {
	if held, taken := r.byIP[key]; taken && held.ID != device {
		return held.ID, true, true
	}
	if held, taken := r.byAcceptedIP[key]; taken && held.ID != device {
		return held.ID, false, true
	}
	return "", false, false
}

// collisionReason renders addressHeldByAnotherDevice's answer as the
// tail of a refusal log line. The two cases read differently to an
// operator: a config.yaml declaration is fixed by editing that file, but
// an earlier enrolment is state this instance itself created and can
// itself let go of. Stage 6 finding 1 of the #1291 audit: the "already
// enrolled as" case used to stop at naming the other device, which
// leaves an operator whose router was simply replaced with new hardware
// no way to learn that re-enrolling the old id at a different address,
// or deleting its device record outright, is what frees this one for the
// replacement.
func collisionReason(heldBy string, configured bool) string {
	if configured {
		return "declared as " + heldBy
	}
	return "already enrolled as " + heldBy +
		" -- free this address by re-enrolling " + heldBy + " at a different one, or by deleting " + heldBy + "'s device record"
}

// TryEnrol inspects one line for the enrolment marker; if it names a
// device's current, unexpired, unused pending token, that device is
// enrolled at host (AcceptedIP/EnrolledAt set, the token burned) and
// TryEnrol reports true. Any other line -- no marker, an expired token,
// one that names no device, or one already burned -- reports false and
// changes nothing, leaving the caller to count it against host via
// Refuse.
//
// Re-enrolling an already-enrolled device (minting again, then a line
// arriving from a new address) replaces its AcceptedIP: the old address
// is removed from byAcceptedIP and the new one takes its place, exactly
// once, under this same lock.
func (r *Registry) TryEnrol(host string, line []byte) bool {
	m := enrolLineRE.FindSubmatch(line)
	if m == nil {
		return false
	}
	token := string(m[1])
	hash := hashEnrolToken(token)

	r.mu.Lock()
	defer r.mu.Unlock()

	device, ok := r.pendingByHash[hash]
	if !ok {
		return false
	}
	p := r.pendingByDevice[device]
	now := time.Now()
	if now.After(p.expiresAt) {
		return false
	}
	// The token is redeemable from the one address it was minted for and
	// nowhere else (issue #1291). The connection gate
	// (AcceptsConnectionFrom) already refuses every other address before
	// a byte is read, so reaching here from the wrong one means the
	// address was allowed for some other reason -- it is another
	// device's declared or enrolled address. Checking again here keeps
	// the rule true of the redemption itself rather than only of the
	// door in front of it, so no future change to the accept path can
	// quietly widen what a token accepts.
	if normalizeIP(host) != p.expected {
		r.refuseLocked(normalizeIP(host))
		deviceLog.Info("refused enrolling " + device + " at " + normalizeIP(host) + ": the token was minted for " + p.expected)
		return false
	}
	info, ok := r.byID[device]
	if !ok {
		// The device was deleted after the token was minted -- burn the
		// now-orphaned token rather than leave it redeemable forever.
		r.burnPendingLocked(device)
		return false
	}

	key := normalizeIP(host)
	// An address belongs to one router. Taking one another device
	// already holds -- declared in config.yaml, or enrolled earlier --
	// would leave both rows claiming it while Resolve's own order gave
	// every line to just one of them: the loser reads "Enrolled at
	// <address>" on its card and receives nothing, with nothing
	// anywhere saying why. Refuse instead, and leave the token unspent
	// so the operator can redeem it from the right address without
	// rerolling. The address is counted as refused, so the wizard's
	// warning box shows that something arrived and was not accepted.
	if heldBy, configured, taken := r.addressHeldByAnotherDevice(key, device); taken {
		r.refuseLocked(key)
		deviceLog.Info("refused enrolling " + device + " at " + key + ": " + collisionReason(heldBy, configured))
		return false
	}

	prevAcceptedIP := info.AcceptedIP
	prevEnrolledAt := info.EnrolledAt
	prevRegisteredAt := info.RegisteredAt
	prevRefused, wasRefused := r.refused[key]

	if info.AcceptedIP != "" {
		delete(r.byAcceptedIP, normalizeIP(info.AcceptedIP))
	}
	info.AcceptedIP = key
	info.EnrolledAt = now
	// Registration is acceptance (#1493): the operator confirmed this
	// router when they minted its token with their password, so there is
	// no second step to wait for.
	info.RegisteredAt = now
	r.byAcceptedIP[key] = info
	// The router logged its own logging-action change before this line
	// reached us, so its address is already in the refused list; leaving
	// it there would show the router just enrolled as a wrong sender.
	r.removeRefusedLocked(key)
	r.burnPendingLocked(device)

	if err := r.tryPersistLocked(); err != nil {
		// Put every field this touched back, and leave the token spendable
		// again -- an enrolment that cannot be saved must not read as
		// enrolled in memory, or a restart before the next good write
		// would silently un-enrol a router this call just told the caller
		// succeeded.
		delete(r.byAcceptedIP, key)
		info.AcceptedIP = prevAcceptedIP
		info.EnrolledAt = prevEnrolledAt
		info.RegisteredAt = prevRegisteredAt
		if prevAcceptedIP != "" {
			r.byAcceptedIP[normalizeIP(prevAcceptedIP)] = info
		}
		if wasRefused {
			r.addRefusedLocked(key, prevRefused)
		}
		r.pendingByDevice[device] = p
		r.pendingByHash[hash] = device
		deviceLog.Error(fmt.Sprintf("saving the device registry after enrolling %s at %s failed: %v -- this enrolment exists only in memory and will be lost on restart", device, key, err))
		return false
	}
	deviceLog.Info("enrolled " + device + " at " + key)
	return true
}

// refuseLocked records one refusal against host, whether it came from a
// rejected line (Refuse) or a rejected connection (RefuseConnection) --
// the two count identically into the one refused-senders list, since
// issue #1281's ruling is that a connection refused at accept time must
// show up in the wizard's warning box exactly like a refused line does.
// Must be called with r.mu held.
func (r *Registry) refuseLocked(host string) {
	key := normalizeIP(host)
	now := time.Now()
	ref, ok := r.refused[key]
	if !ok {
		ref = &Refused{Address: key, FirstSeen: now, LastSeen: now}
		r.addRefusedLocked(key, ref)
		// Only a newly added key can push its prefix over its share
		// (issue #1289) -- a repeat refusal from an already-known
		// address never changes prefix membership, so this only runs
		// on the genuinely rare event, not on every refusal.
		r.prunePrefixLocked(key)
	} else {
		ref.LastSeen = now
	}
	ref.Lines++
	r.pruneRefusedLocked()
}

// Refuse records that a line from host was neither already allowed nor
// a valid enrolment line -- the other half of the listener gate
// (internal/syslog.EnrolmentGate), feeding GET /api/devices/refused.
// The line's content is not retained, only that one arrived: this is a
// count against an unauthenticated address, not evidence to display.
func (r *Registry) Refuse(host string, line []byte) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.refuseLocked(host)
}

// EnrolLine reports whether line carries the enrolment marker, whatever
// the token's state -- the syslog gate's cheap test for "give this to
// TryEnrol even from an allowed address".
func (r *Registry) EnrolLine(line []byte) bool {
	return enrolLineRE.Match(line)
}

// RefuseConnection records that host's TCP connection was refused at
// accept time -- before any line, and before the TLS handshake, ever
// had a chance to run -- because host is neither Allowed nor is any
// enrolment token currently pending anywhere (see AcceptsUnknown).
// Counts into the same refused-senders list as Refuse, via the same
// Lines field, so the wizard's warning box shows a refused connection
// the same way it shows a refused line.
func (r *Registry) RefuseConnection(host string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.refuseLocked(host)
}

// Refused returns every refused source address, in address order.
func (r *Registry) Refused() []Refused {
	r.mu.RLock()
	defer r.mu.RUnlock()
	out := make([]Refused, 0, len(r.refused))
	for _, ref := range r.refused {
		out = append(out, *ref)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Address < out[j].Address })
	return out
}
