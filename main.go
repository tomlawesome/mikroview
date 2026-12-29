// SPDX-License-Identifier: AGPL-3.0-only

package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"crypto/tls"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	// Jitter only -- spreading instances' daily blocklist fetches so they
	// do not all arrive at 00:00 UTC. Nothing drawn from this is a
	// secret, a token or an identifier, and an observer who predicts when
	// an instance fetches a public list learns nothing worth having.
	// nosemgrep: go.lang.security.audit.crypto.math_random.math-random-used
	"math/rand/v2"
	"net"
	"net/http"
	"net/netip"
	"os"
	"os/signal"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"syscall"
	"time"
	// The IANA zone database, compiled in as a fallback (#680). A watch
	// window is stored as a zone name, and Go only falls back to this copy
	// when the host has no zoneinfo of its own -- so where tzdata exists
	// (including the distroless image this ships in) nothing changes.
	//
	// It is here because of what the alternative failure looks like: a
	// window whose zone will not load records no nights at all, silently.
	// The watch would keep saying "watching" while its nightly memory
	// quietly stopped filling, which is precisely the shape of failure
	// this project refuses -- an absence of ours that reads as calm.
	_ "time/tzdata"

	"github.com/tomlawesome/gauntlet"
	goidc "github.com/tomlawesome/gauntlet/oidc"

	"github.com/tomlawesome/mikroview/internal/acctimage"
	"github.com/tomlawesome/mikroview/internal/api"
	"github.com/tomlawesome/mikroview/internal/audit"
	"github.com/tomlawesome/mikroview/internal/backupslice"
	"github.com/tomlawesome/mikroview/internal/baseline"
	"github.com/tomlawesome/mikroview/internal/blocklist"
	"github.com/tomlawesome/mikroview/internal/config"
	"github.com/tomlawesome/mikroview/internal/coverage"
	"github.com/tomlawesome/mikroview/internal/decommission"
	"github.com/tomlawesome/mikroview/internal/device"
	"github.com/tomlawesome/mikroview/internal/dossier"
	"github.com/tomlawesome/mikroview/internal/droplist"
	"github.com/tomlawesome/mikroview/internal/engine"
	"github.com/tomlawesome/mikroview/internal/entities"
	"github.com/tomlawesome/mikroview/internal/flags"
	"github.com/tomlawesome/mikroview/internal/geoip"
	"github.com/tomlawesome/mikroview/internal/hosts"
	"github.com/tomlawesome/mikroview/internal/hub"
	"github.com/tomlawesome/mikroview/internal/ipscope"
	"github.com/tomlawesome/mikroview/internal/logging"
	"github.com/tomlawesome/mikroview/internal/matchlog"
	"github.com/tomlawesome/mikroview/internal/naming"
	"github.com/tomlawesome/mikroview/internal/netclass"
	"github.com/tomlawesome/mikroview/internal/notify"
	"github.com/tomlawesome/mikroview/internal/oui"
	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/prefs"
	"github.com/tomlawesome/mikroview/internal/recoverykeys"
	"github.com/tomlawesome/mikroview/internal/reputation"
	"github.com/tomlawesome/mikroview/internal/retention"
	"github.com/tomlawesome/mikroview/internal/routeros"
	"github.com/tomlawesome/mikroview/internal/routerstate"
	"github.com/tomlawesome/mikroview/internal/rules"
	"github.com/tomlawesome/mikroview/internal/seen"
	"github.com/tomlawesome/mikroview/internal/servertls"
	"github.com/tomlawesome/mikroview/internal/setup"
	"github.com/tomlawesome/mikroview/internal/snapshot"
	"github.com/tomlawesome/mikroview/internal/store"
	"github.com/tomlawesome/mikroview/internal/suggest"
	"github.com/tomlawesome/mikroview/internal/syslog"
	"github.com/tomlawesome/mikroview/internal/tlssniff"
	"github.com/tomlawesome/mikroview/web"
	"golang.org/x/term"
)

// engineTickInterval is how often the engine's tick driver runs (issue
// #405). Not itself a detector cadence: it is the granularity at which
// Engine.Tick asks "is anything due", and each Ticked definition still
// runs at its own declared TickInterval. Set to the finest cadence any
// shipped definition declares (global_spike's 10s, above) so nothing
// ever waits longer than its own interval for the driver to come round.
const engineTickInterval = 10 * time.Second

// deviceSilenceCheckInterval moved onto the definition that owns it
// (issue #405, internal/engine/shipped_device_silence.go): a cadence is
// part of what a definition means, so it is declared by the definition
// through Ticked.TickInterval rather than chosen by whatever drives it.

// suggestSyncInterval is how often internal/suggest re-scans routerState
// for new/changed candidates (#243 slice 5). Coarser than either check
// above on purpose: routerState itself only changes when RouterOS's own
// push script runs, which docs/routeros-setup.md's own example scheduler
// entry sets to every 20 minutes -- syncing more often than that finds
// nothing new, so this just needs to be well inside that window rather
// than tracking it exactly.
const suggestSyncInterval = 5 * time.Minute

// matchLogPurgeInterval is how often internal/matchlog.PostgresStore
// deletes matches older than watchlist.matchLogRetention (#243 slice
// 6). Coarser than suggestSyncInterval on purpose: retention is
// measured in days by default, so purging every few minutes buys
// nothing an hourly pass wouldn't -- this only needs to keep the table
// from growing meaningfully past its retention window between runs,
// not to enforce that window to the minute.
const matchLogPurgeInterval = 1 * time.Hour

// loginLimiter{Threshold,Window}: brute-force protection on
// POST /api/auth/login (gauntlet's LoginLimiter, which adds account
// lockout on top) -- an internal hardening constant, not exposed via
// config, same tier as ws.go's wsPongTimeout/wsPingInterval.
const (
	loginLimiterThreshold = 5
	loginLimiterWindow    = 5 * time.Minute
)

// ingestLimiter{Threshold,Window}: rate-limits POST /api/ingest/routeros
// per ingest token (issue #186 step 3) -- see internal/api/ingest.go's
// handleIngestRouterOS doc comment for the reasoning behind these
// specific numbers. Same internal-hardening-constant tier as
// loginLimiterThreshold/Window above.
const (
	ingestLimiterThreshold = 120
	ingestLimiterWindow    = 15 * time.Minute
)

// version is stamped at build time via -ldflags "-X main.version=..."
// (see Dockerfile and .gitlab-ci.yml's build:image).
//
// It carries the lane as well as the commit, because "which build is
// this" and "how much should I trust it" are the same question:
//
//	dev:<short-sha>      a local or dev-branch build; nothing published
//	preview:<short-sha>  the published release candidate
//	v1.2.3               a build from a release tag
//
// The commit, not a registry digest: an image digest is computed from
// the pushed image *after* the build, so a binary cannot know its own.
// The commit it was built from is the achievable stand-in, and is what
// the signing provenance binds to anyway.
//
// "dev:local" is the fallback for a plain `go build .` with no ldflags,
// so local development never shows a blank or misleading value.
var version = "dev:local"

// versionMarkerPath persists the last-seen version so a restart can
// tell a routine restart (same version) apart from a real upgrade (the
// image changed) -- worth telling the operator about, since "did my
// `docker compose pull` actually pick up the new image" is a common
// point of confusion otherwise.
var versionMarkerPath = config.DefaultDataDir + "/version"

// versionBootMessage returns the one line to log for this boot's
// version check, given the version string previously persisted (""
// if none, or unreadable) and the current build version -- a single
// line either way, not a routine "no upgrade" line on every ordinary
// restart plus a separate upgrade line, since only one of those is
// ever useful on a given boot.
func versionBootMessage(prev, current string) string {
	prev = strings.TrimSpace(prev)
	if prev != "" && prev != current {
		return fmt.Sprintf("upgraded from %s to %s", prev, current)
	}
	return fmt.Sprintf("version %s", current)
}

// logVersionAndMigration logs versionBootMessage's result, updates the
// persisted marker for next time, and returns the version that marker
// held ("" on a first install, or when it could not be read).
//
// It returns it rather than only logging it because the marker is the
// only record of what this data directory last ran, and it is gone the
// moment this function overwrites it -- so the upgrade notice (#1240)
// has to be handed the previous version from here or not at all. The
// caller passes it to the setup ledger, which is where the crossing and
// its acknowledgement are persisted; see setup.Store.NoteUpgrade.
//
// Like every other optional
// persistence in this codebase (see flags.Open's doc comment), a
// read/write failure is never fatal -- it just means upgrade detection
// silently doesn't work until the underlying path issue is fixed.
//
// newSettingsCount is #1218's other half: how many settings this build
// understands that the running config does not set (config.MissingSettings,
// computed once by the caller). It only ever gets a line of its own on
// the boot that actually crosses a version -- not a routine restart,
// and not repeated on every later boot at the same version -- because a
// log line cannot be dismissed the way Settings ▸ Upgrade can, and one
// operators cannot make stop is one they learn to ignore.
func logVersionAndMigration(logger *slog.Logger, newSettingsCount int) string {
	prev, err := os.ReadFile(versionMarkerPath)
	if err != nil && !os.IsNotExist(err) {
		logger.Warn(fmt.Sprintf("reading version marker: %v", err))
	}
	prevVersion := strings.TrimSpace(string(prev))
	logger.Info(versionBootMessage(prevVersion, version))
	if prevVersion != "" && prevVersion != version && newSettingsCount > 0 {
		logger.Info(fmt.Sprintf("%d new setting(s) are available -- see Settings ▸ Upgrade to review and copy them in", newSettingsCount))
	}
	if err := os.WriteFile(versionMarkerPath, []byte(version), 0o600); err != nil {
		logger.Warn(fmt.Sprintf("writing version marker: %v (upgrade detection won't work on the next restart)", err))
	}
	return prevVersion
}

// readRawConfigYAML reads the operator's config file bytes for
// config.MissingSettings, treating no path or an unreadable one as "no
// keys set" rather than fatal -- config.LoadWithProblems has already
// read and validated this same file moments before any caller reaches
// this, so a failure here only means the "new settings available"
// notice cannot be computed this boot, not that anything is actually
// wrong.
func readRawConfigYAML(path string) []byte {
	if path == "" {
		return nil
	}
	// #nosec G703 -- this deployment's own config path, from
	// MIKROVIEW_CONFIG or -config, and already opened and parsed by
	// config.LoadWithProblems before any caller reaches here. It never
	// comes from a request.
	b, err := os.ReadFile(path)
	if err != nil {
		return nil
	}
	return b
}

// securityHeaders wraps next, setting baseline defense-in-depth headers
// on every response -- absent entirely before this fix. The frontend
// doesn't use {@html}/innerHTML anywhere (Svelte's default auto-
// escaping is intact), so there's no known current XSS path this CSP
// closes, but its absence removed a layer against any future
// regression; X-Frame-Options is independently load-bearing today,
// closing a real clickjacking gap -- without it, mikroview's UI could
// be iframed by any third-party page, and every mutating action a
// signed-in user's own browser performs (add user, clear a flag,
// toggle a detector, log out) correctly carries the session cookie and
// CSRF header regardless, since it's the *real* page's own JS issuing
// the request -- clickjacking tricks the user into clicking through an
// invisible overlay, it doesn't need to bypass either check. hsts is a
// separate opt-in -- see its call site's doc comment.
func securityHeaders(next http.Handler, hsts bool) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		h := w.Header()
		h.Set("X-Content-Type-Options", "nosniff")
		h.Set("X-Frame-Options", "DENY")
		h.Set("Content-Security-Policy", "default-src 'self'")
		if hsts {
			h.Set("Strict-Transport-Security", "max-age=15552000; includeSubDomains")
		}
		next.ServeHTTP(w, r)
	})
}

// staticCacheHeaders wraps the embedded frontend's file server, telling
// browsers how long each kind of file may be reused (#347).
//
// Two shapes, because the build produces two:
//
//   - /assets/* is content-hashed by Vite -- index-BShEGKey.js changes
//     its *name* whenever its contents change, so a copy can never go
//     stale and is safe to keep for as long as the browser likes.
//   - Everything else (index.html, sw.js, the manifest,
//     the icons) keeps a fixed name across builds, so it gets no-cache:
//     store it, but check with the server before using it again.
//
// sw.js is the one that makes this load-bearing rather than tidy.
// mikroview is a PWA whose service worker precaches the whole app shell,
// so after an upgrade the first load is served the OLD shell from that
// precache. registerType: 'autoUpdate' is meant to make that transient
// -- the browser refetches sw.js, sees it changed, activates the new
// worker and reloads. But with no Cache-Control at all, a browser may
// reuse its cached sw.js for up to 24 hours before revalidating, and
// then the update is never noticed: an upgraded server keeps serving a
// days-old UI while /api/healthz correctly reports the new version.
// That is not hypothetical -- it cost an operator an hour of chasing an
// image tag that was never wrong.
//
// Files come from an embed.FS, whose entries have a zero modification
// time, so http.FileServer sends no Last-Modified and there are no
// conditional requests to answer with a 304. no-cache therefore means
// re-sending the body each time; at ~1.5KB for index.html and a few KB
// for sw.js that is not worth optimising. If it ever is, the answer is
// an ETag over the embedded bytes -- not a longer max-age, which is the
// thing that caused this.
func staticCacheHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if strings.HasPrefix(r.URL.Path, "/assets/") {
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
		} else {
			w.Header().Set("Cache-Control", "no-cache")
		}
		next.ServeHTTP(w, r)
	})
}

// httpsRedirectTarget builds the Location for redirecting a plain-HTTP
// request to HTTPS -- strips any port off the request's Host header and
// assumes HTTPS is reachable on the browser-default 443 (see
// config.Listen.HTTPRedirect's doc comment for when that assumption
// doesn't hold), preserving the original path/query/method-relevant
// URI otherwise.
//
// A normal browser navigation's Host header always names wherever the
// user actually typed/clicked, so echoing it back is fine -- but a
// client connecting directly (curl -H "Host: evil.example.com" ...)
// controls it completely, turning an unvalidated echo into an open
// redirect. allowedHosts (cfg.TLS.Hosts, the operator-declared SAN
// list -- exactly the hostnames this deployment is meant to be reached
// as) is the known-good set to check against: a Host outside it falls
// back to allowedHosts[0], a real configured target, instead of
// whatever the request claimed. If allowedHosts is empty (TLS.Hosts
// left unconfigured, so servertls auto-detects instead -- see
// internal/servertls's own defaultHosts), there's no explicit ground
// truth available here to validate against, so this falls back to the
// prior echo-Host behavior.
func httpsRedirectTarget(r *http.Request, allowedHosts []string) string {
	if len(allowedHosts) == 0 {
		allowedHosts = localRedirectHosts()
	}
	host := r.Host
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	if len(allowedHosts) > 0 && !slices.Contains(allowedHosts, host) {
		host = allowedHosts[0]
	}
	return "https://" + bracketIPv6Host(host) + r.URL.RequestURI()
}

// bracketIPv6Host wraps an IPv6 literal in brackets for use in a URL
// authority component with no port attached -- net.JoinHostPort does the
// same bracketing, but only when given a port to join it with, and this
// call site (unlike samePortRedirectHost's) never has one: the plain-HTTP
// redirect always targets the browser-default 443 implicitly. Without
// this, "https://" + host for an IPv6 literal produces a URL no client
// can parse, because the address's own colons are indistinguishable from
// a host:port separator (issue #380 item 5).
func bracketIPv6Host(host string) string {
	if strings.Contains(host, ":") {
		return "[" + host + "]"
	}
	return host
}

// samePortRedirectHost is the host policy for the plaintext-on-the-TLS-
// port redirect (#325). Same allowlist reasoning as
// httpsRedirectTarget above -- never echo an arbitrary Host header back
// in a Location -- with one difference: the port is kept. That listener
// bounces to the browser default 443 because it lives on port 80; this
// one is the HTTPS listener, so https is reachable on exactly the
// address and port the client already dialled.
func samePortRedirectHost(requested string, allowedHosts []string, localAddr string) string {
	host, port, err := net.SplitHostPort(requested)
	if err != nil {
		host, port = requested, ""
	}
	if port == "" {
		if _, p, err := net.SplitHostPort(localAddr); err == nil {
			port = p
		}
	}
	allowed := allowedHosts
	if len(allowed) == 0 {
		allowed = localRedirectHosts()
	}
	if len(allowed) > 0 && !slices.Contains(allowed, host) {
		host = allowed[0]
	}
	if host == "" {
		return ""
	}
	if port == "" {
		return host
	}
	return net.JoinHostPort(host, port)
}

// localRedirectHosts is the fallback known-good set when cfg.TLS.Hosts
// is unset: this machine's own hostname and the addresses it holds.
//
// It exists because "unset" is the shipped default -- defaults() sets
// TLS.Enabled and Listen.HTTPRedirect but never TLS.Hosts, and
// deploy/docker-compose.yml maps host port 80 to the redirect listener.
// So the allowlist above was empty out of the box and the function fell
// back to echoing r.Host into a 308 Location: an unauthenticated
// Host-header reflection (CWE-601) in the default configuration, in a
// function whose own doc comment says it closes "a known vulnerability
// class".
//
// Exploitability is genuinely weak, and #272's two reviewers who found
// it disagreed about how weak -- a browser cannot be made to send a Host
// differing from the URL it is navigating to, so this needs someone able
// to put raw HTTP at the listener, which is mostly self-directed. That
// is why the fix is to make the guard work by default rather than to
// make TLS.Hosts mandatory: nobody has to configure anything, and
// reaching mikroview by bare IP keeps working. Owner decision on #283
// finding 2.
//
// Loopback is included last rather than first so a machine with a real
// address prefers it -- allowedHosts[0] is what an unrecognised Host is
// rewritten to, and redirecting a LAN client to https://127.0.0.1 would
// be useless. If nothing can be enumerated at all, this returns empty
// and the caller keeps the previous echo behaviour, which is strictly
// better than redirecting everyone to an address that does not work.
func localRedirectHosts() []string {
	var hosts []string
	seen := make(map[string]bool)
	add := func(h string) {
		if h != "" && !seen[h] {
			seen[h] = true
			hosts = append(hosts, h)
		}
	}

	if name, err := os.Hostname(); err == nil {
		add(name)
	}
	for _, addr := range boundInterfaceAddrs() {
		add(addr.String())
	}
	add("localhost")
	add("127.0.0.1")
	return hosts
}

// boundInterfaceAddrs is the "real address" enumeration localRedirectHosts
// and setupAddressCandidates below both need -- every address this host
// holds on any interface, minus loopback, link-local and unspecified,
// which are never an address a router elsewhere on the network could
// reach it on. Pulled out so the two lists cannot silently disagree
// about what counts as real.
func boundInterfaceAddrs() []netip.Addr {
	addrs, err := net.InterfaceAddrs()
	if err != nil {
		return nil
	}
	var out []netip.Addr
	for _, a := range addrs {
		ipNet, ok := a.(*net.IPNet)
		if !ok {
			continue
		}
		addr, ok := netip.AddrFromSlice(ipNet.IP)
		if !ok {
			continue
		}
		addr = addr.Unmap()
		if addr.IsLoopback() || addr.IsLinkLocalUnicast() || addr.IsUnspecified() {
			continue
		}
		out = append(out, addr)
	}
	return out
}

// setupAddressCandidates is the wizard header field's server-known
// defaults (#1213): every real address this instance is bound to, on
// the configured HTTPS port, so the field the operator answers ("what
// address can your router reach mikroview on?") starts from something
// mikroview actually knows about itself rather than only the browser's
// own host (that fallback stays in
// frontend/src/lib/wizard.svelte.ts). This is not a new discovery
// mechanism -- it reads net.InterfaceAddrs, the same source
// localRedirectHosts already trusts, and the configured listen address,
// nothing polled from a router.
//
// A container with no real interface enumerates nothing (host
// networking not in use, or every address filtered as loopback/
// link-local); in that case this falls back to whatever host
// cfg.Listen.HTTP itself names, since that is the one address
// configuration actually states, rather than guessing further.
func setupAddressCandidates(listenHTTP string) []string {
	host, port, err := net.SplitHostPort(listenHTTP)
	if err != nil || port == "" {
		return nil
	}
	var out []string
	for _, addr := range boundInterfaceAddrs() {
		out = append(out, net.JoinHostPort(addr.String(), port))
	}
	if len(out) == 0 && host != "" {
		out = append(out, net.JoinHostPort(host, port))
	}
	return out
}

// joinOnShutdown registers a goroutine with wg that waits for ctx to be
// cancelled and then calls shutdown with a context bounded by a 5s
// deadline -- and, critically, does not report itself Done until
// shutdown returns. Every server (and anything else with an equivalent
// drain-then-finish shutdown call) that must be allowed to finish before
// main proceeds has to be registered through this rather than a bare `go
// func() { <-ctx.Done(); shutdown(...) }()`, or nothing observes when
// the drain actually completes and the graceful window is a no-op
// (issue #380 item 2: main previously fired httpServer.Shutdown and the
// redirect server's Shutdown this way, and ServeTLS/ListenAndServe
// unblocking as soon as Shutdown was *called* let main fall straight
// through -- including into closeStoreOnShutdown below, whose own
// comment wrongly assumed Shutdown had already returned by then).
func joinOnShutdown(wg *sync.WaitGroup, ctx context.Context, shutdown func(context.Context) error) {
	wg.Add(1)
	go func() {
		defer wg.Done()
		<-ctx.Done()
		shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = shutdown(shutdownCtx)
	}()
}

// reportListenerFailure is what a listener dying on its own -- a bind
// failure, or Serve returning a real error -- calls instead of
// os.Exit(1) directly (R7, v0.6.0 audit, #1304). Exiting on the spot
// used to skip closeStoreOnShutdown, writeFinalSnapshot and
// hist.Close() entirely: the same "a change made right before shutdown
// is silently dropped" failure issue #400 exists to prevent, just
// reached from a listener dying instead of an operator's signal.
//
// Marking failed and calling stop routes the failure through the exact
// path a real signal takes: stop cancels the context every
// joinOnShutdown registration is waiting on, so main falls through to
// the shared drain sequence exactly as it would for SIGTERM, and only
// exits nonzero once that has actually run (see the end of main).
func reportListenerFailure(log *slog.Logger, err error, failed *atomic.Bool, stop func()) {
	log.Error(err.Error())
	failed.Store(true)
	stop()
}

// passkeyStartupRefusal is the owner's ruling on booting with passkeys
// that publicUrl cannot support: status is the relying party's own
// PasskeyStatus (PasskeyStatusReady never reaches this -- main's own
// switch only calls this from the non-ready branches), and
// anyPasskeysExist is authStore.AnyPasskeysExist().
// Returns the message to log before os.Exit(1), or "" to boot normally
// -- an install that has never registered a passkey is unaffected by
// whatever publicUrl says, on any status.
//
// A pure function rather than inlined in main so the combinations
// (each non-ready status x passkeys-exist or not) are each one direct
// call in main_test.go, without driving the whole of main() -- including
// the both-remedies wording, since a caller who only sees "passkeys are
// off" from the log line above this has no way to know a CLI command is
// the way out for accounts already holding one.
func passkeyStartupRefusal(status gauntlet.PasskeyStatus, anyPasskeysExist bool) string {
	if status == gauntlet.PasskeyStatusReady || !anyPasskeysExist {
		return ""
	}
	return fmt.Sprintf(
		"passkeys are off (%s) but at least one account already holds a passkey -- "+
			"set publicUrl in the configuration to %s, "+
			"or run `mikroview -clear-second-factor <username>` for each affected account to remove them",
		status, publicURLAdvice(status))
}

// publicURLAdvice says what publicUrl must be for passkeys to work.
func publicURLAdvice(status gauntlet.PasskeyStatus) string {
	if status == gauntlet.PasskeyStatusHostRefused {
		return "an https address with a full domain name, such as https://mikroview.example.com"
	}
	return "the https address people reach MikroView on"
}

// passkeysOffLine is the start-up line for passkeys being off: the
// status, gauntlet's sentence saying why, and what to set.
func passkeysOffLine(status gauntlet.PasskeyStatus, reason string) string {
	return fmt.Sprintf("passkeys off: %s (%s) -- set publicUrl to %s", status, reason, publicURLAdvice(status))
}

// installHomeScope builds the networks.home scope and hands it to the
// package-level consumers (engine, hosts, dossier). The instance-held ones
// (reputation, geoip, store) take the returned scope where they are built.
func installHomeScope(home []string) (*ipscope.Scope, error) {
	sc, err := ipscope.New(home)
	if err != nil {
		return nil, err
	}
	engine.SetHomeScope(sc)
	hosts.SetHomeScope(sc)
	dossier.SetHomeScope(sc)
	return sc, nil
}

func main() {
	// -version: prints the build-time-stamped commit SHA (see the
	// `version` var above) and exits -- no config load, no network,
	// nothing else needed, so it's checked before every other mode
	// below. The intended use is `docker exec <container> mikroview
	// -version` against a running deployment, so the output is the bare
	// string only (no "version:" prefix, no trailing punctuation) --
	// easy to capture in a script without trimming anything first.
	if len(os.Args) > 1 && os.Args[1] == "-version" {
		os.Exit(runVersion())
	}
	// A process test (#1202) puts config.yaml and keys/history.key in a
	// folder of its own and needs the binary to find them there by
	// itself, as it would at /etc/mikroview. Honoured only with the test
	// hooks on, and before any mode below loads its config.
	if os.Getenv("MV_TEST_HOOKS") == "1" {
		if dir := os.Getenv("MV_TEST_APP_FOLDER"); dir != "" {
			config.SetAppFolderForTest(dir)
		}
	}
	// The runtime image is distroless (no shell, no curl/wget), so Docker's
	// HEALTHCHECK -- and any orchestrator's readiness probe -- can't shell
	// out to check the app; the binary has to check itself instead. Config
	// is loaded from file/env only here (not os.Args) since this runs as a
	// standalone HEALTHCHECK CMD with no other flags to parse.
	if len(os.Args) > 1 && os.Args[1] == "-healthcheck" {
		os.Exit(runHealthcheck(healthcheckTimeout))
	}
	// -recover-admin-account: the account-recovery path (see
	// docs/configuration.md's "Authentication" section) -- container/
	// host access is the trust anchor for these, deliberately outside
	// the web UI/API entirely, so a locked-out admin isn't dependent on
	// the very system they're locked out of.
	if len(os.Args) > 1 && os.Args[1] == "-recover-admin-account" {
		os.Exit(runRecoverAdminAccount(os.Args[2:]))
	}
	// -validate-config: check a config before deploying it. Same rules
	// the server enforces at startup (one config.Validate, two entry
	// points) so this can never pass something startup would reject, or
	// vice versa.
	if len(os.Args) > 1 && os.Args[1] == "-validate-config" {
		os.Exit(runValidateConfig(os.Args[2:]))
	}
	// Recovery-key tooling: the second factor beyond host access on the
	// commands that change authentication state (issue #134).
	if len(os.Args) > 1 && os.Args[1] == "-generate-recovery-keys" {
		os.Exit(runGenerateRecoveryKeys(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "-backup" {
		os.Exit(runBackup(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "-restore" {
		os.Exit(runRestore(os.Args[2:]))
	}
	// -migrate-data: move the data directory between a bind mount and a
	// named volume, in either direction (#537). Run from inside the
	// container with both mounted, so every file is created by the uid
	// mikroview runs as and the ownership cannot come out wrong.
	if len(os.Args) > 1 && os.Args[1] == "-migrate-data" {
		os.Exit(runMigrateData(os.Args[2:]))
	}
	if len(os.Args) > 1 && os.Args[1] == "-transfer-admin" {
		os.Exit(runTransferAdmin(os.Args[2:]))
	}
	// -clear-second-factor: the way back in for an admin who has lost the
	// device holding their authenticator app (#1249). No web route clears
	// a user's own factor without their password -- the account-owner
	// DELETE route re-checks the password, and the admin-facing clear
	// route in the Users group explicitly refuses the caller's own
	// account, for the same reason a self-service "forgot my password"
	// web form does not exist either. This is the CLI equivalent of
	// -recover-admin-account for that lockout: host access plus a
	// recovery key, same as every other command in this block.
	if len(os.Args) > 1 && os.Args[1] == "-clear-second-factor" {
		os.Exit(runClearSecondFactor(os.Args[2:]))
	}
	// -forget-browsers: run after putting an older copy of the data back
	// by hand, so that nobody's first sign-in is held for it (#1832).
	if len(os.Args) > 1 && os.Args[1] == "-forget-browsers" {
		os.Exit(runForgetBrowsers(os.Args[2:]))
	}

	configLog := logging.New("config")
	cfg, configResult, err := config.LoadWithProblems(os.Getenv("MIKROVIEW_CONFIG"), os.Args[1:])
	if err != nil {
		// Asking for help is not a broken configuration. The usage --
		// the flags, then config.OtherCommands' block naming the modes
		// dispatched above -- has already been printed, so exit on it
		// rather than printing an ERROR line under the help (#1176).
		if config.HelpRequested(err) {
			os.Exit(0)
		}
		// The structured report rather than err.Error(): this is the
		// message that stops the server, so the line telling the
		// operator what to change should not be the tail of a long
		// sentence. Falls back to the error's own text when the failure
		// was reading or parsing the file, which produces no Problems to
		// render.
		if len(configResult.Fatal) > 0 {
			configLog.Error("invalid configuration:\n" + config.Report(configResult.Fatal) + config.CheckHint)
		} else {
			configLog.Error(err.Error() + "\n" + config.CheckHint)
		}
		// #1347: a config refused for what it says -- a problem in it,
		// or a file that would not read or parse -- starts setup-only
		// mode instead of exiting, so the admin can sign in and fix it
		// in the editor. A bad command-line flag or an app-folder
		// mix-up is not something the editor can fix, and still exits.
		if len(configResult.Fatal) > 0 || strings.HasPrefix(err.Error(), "loading config file") {
			problems := len(configResult.Fatal)
			if problems == 0 {
				// A file that would not load reports as one error;
				// the editor's own check counts what is in it.
				for _, p := range config.ValidateText(string(readRawConfigYAML(configResult.ConfigPath))) {
					if p.Severity == config.TextFatal {
						problems++
					}
				}
			}
			if problems == 0 {
				problems = 1
			}
			os.Exit(runSetupOnly(configResult, problems))
		}
		os.Exit(1)
	}
	// Every component logger created before this point (configLog above)
	// still picks up the level -- SetLevel adjusts the shared threshold
	// in place, not a per-logger setting fixed at New() time.
	logging.SetLevel(cfg.Log.Level)

	// One line per optional file the app folder was asked for, found or
	// not, naming the path (#1243). Said out loud at every boot because
	// the whole contract is "drop the file in and restart": an operator
	// who put the history key one directory too deep otherwise has
	// only a feature that stayed off and nothing to compare against.
	// Nothing is printed for a setting config or the environment
	// already named -- the folder was not consulted for it.
	for _, found := range configResult.AppFolder {
		configLog.Info("app folder -- " + found.String())
	}

	// #1218: every optional top-level setting this build understands
	// that config.yaml does not set, computed once here since neither
	// input (this binary, the running config) changes before the next
	// restart -- both the boot log line below and GET /api/config/upgrade
	// read the same slice rather than recomputing it. A failure just
	// means the notice can't be shown this boot; see readRawConfigYAML's
	// own comment for why that's never treated as fatal.
	missingSettings, err := config.MissingSettings(exampleConfigYAML, readRawConfigYAML(configResult.ConfigPath))
	if err != nil {
		configLog.Warn(fmt.Sprintf("checking for newly available settings: %v", err))
		missingSettings = nil
	}

	logging.PrintBanner()

	// A key is required (#1202, ruling 2): the account stores are sealed
	// under it and there is no unencrypted mode. Refused here, before
	// the schema stamp below writes anything, so a refused start leaves
	// the data directory exactly as it found it.
	if !requireKey(logging.New("storage"), cfg, "start") {
		os.Exit(1)
	}

	// #1238: bring the data directory up to the schema this build knows,
	// and refuse outright if a newer build wrote it. Before anything else
	// touches the data directory -- including the version marker below --
	// because the refusal's promise is that nothing was written.
	if err := upgradeDataDirSchema(cfg); err != nil {
		logging.New("schema").Error(err.Error())
		os.Exit(1)
	}

	previousVersion := logVersionAndMigration(logging.New("mikroview"), len(missingSettings))

	// Before checkStoresUsable below, which would otherwise see a
	// mid-restore data directory as merely "usable" -- every store in it
	// really is readable and writable, just not in a state that agrees
	// with itself (#1293).
	if err := checkNoRestoreInProgress(cfg); err != nil {
		logging.New("storage").Error(err.Error())
		os.Exit(1)
	}

	// Before anything is built on top of them (#536). Checked here
	// rather than at each store's first write so the operator gets one
	// refusal naming the path, instead of the app coming up and
	// discarding their work one change at a time.
	if err := checkStoresUsable(cfg); err != nil {
		storeLog := logging.New("storage")
		storeLog.Error(err.Error())
		var unusable *storeUnusable
		if errors.As(err, &unusable) {
			for _, line := range storeFailureAdvice(unusable) {
				storeLog.Error(line)
			}
		}
		os.Exit(1)
	}

	// Tell the syslog listener which sources are the operator's declared
	// routers, so a flood of undeclared ones cannot take every
	// connection slot and lock them out -- see syslog.reservedFraction.
	// Set here, before any listener starts, which is the contract
	// SetConfiguredSources documents. (The device registry itself --
	// device.OpenRegistry -- opens later, alongside every other
	// persisted store, since issue #1281 gave it a backend of its own;
	// nothing here needs it yet.)
	configuredSources := make([]string, 0, len(cfg.Devices))
	for _, d := range cfg.Devices {
		if d.SourceIP != "" {
			configuredSources = append(configuredSources, d.SourceIP)
		}
	}
	syslog.SetConfiguredSources(configuredSources)
	h := hub.New()
	// networks.home (#1481): one classifier for every inside/outside
	// decision. Validate has already refused a bad entry, so an error
	// here is a bug, not an operator mistake -- stop rather than run with
	// inside hosts reading as outside. Set on the engine before any
	// definition is built, since each compiles the scope in.
	homeScope, err := installHomeScope(cfg.Networks.Home)
	if err != nil {
		logging.New("config").Error("networks.home: " + err.Error())
		os.Exit(1)
	}
	// rep: always built (AbuseIPDBKey empty just means that one source
	// inside it stays inert; Shodan InternetDB is free/keyless and
	// always queried).
	rep := reputation.New(cfg.Reputation.AbuseIPDBKey)
	rep.SetHomeScope(homeScope)

	flagsLog := logging.New("flags")
	// Boot-time context: the signal-aware ctx below is created after
	// the stores exist, and connecting to the database has to happen
	// before any of them.
	bootCtx := context.Background()
	persistence, err := openStorage(bootCtx, cfg)
	if err != nil {
		logging.New("storage").Error(err.Error())
		os.Exit(1)
	}
	defer persistence.Close()

	// The event buffer is built here rather than before openStorage
	// because its size is not the config file's to decide on its own
	// (#796): if an admin has set a figure from inside the app, that one
	// applies, and reading it needs the storage backend. Allocating the
	// file's ring first and resizing afterwards would defeat the point
	// -- an operator whose file asks for more memory than the host has,
	// and who lowered it in the UI precisely because of that, would find
	// the instance still failing to start on the figure they replaced.
	storeMaxMemory, storeCapacity, settingsStore := openStoreSettings(bootCtx, persistence, cfg)

	// Country flags and network owners (#1352): three runtime-fetched
	// sources, IPinfo > MaxMind > DB-IP, with the two keyed ones' keys
	// sealed in the settings store under the same retention key the
	// router-backup vault uses. Built after the settings store because
	// it reads the stored keys; no network I/O here -- the refresh loop
	// below does that. Cached files are opened now, so flags are on
	// from the first event after a restart.
	geoLog := logging.New("geoip")
	geo := geoip.New(geoip.Options{
		CacheDir: cfg.GeoIP.CachePath,
		Keys:     settingsStore,
		Sealer:   persistence.key,
		Log:      geoLog,
		Home:     homeScope,
	})
	defer geo.Close()
	if src := geo.Source(); src != "" {
		geoLog.Info("country flags: serving " + src + " from the local cache until the first refresh")
	} else {
		geoLog.Info("country flags: no data cached yet -- DB-IP Lite is fetched shortly after start")
	}
	st := store.New(storeCapacity, cfg.Store.Retention)
	st.SetHomeScope(homeScope)

	flagsBackend, err := persistence.backendFor(bootCtx, "flags", cfg.Flags.StorePath)
	if err != nil {
		flagsLog.Warn(err.Error())
	}
	fs, err := flags.OpenWithBackend(flagsBackend)
	mustOpenStore(flagsLog, err)

	// devices is the one device registry every count reads (#1170), now
	// with its own optional persistence (issue #1281): an enrolled
	// device's acceptedIp/enrolledAt, and the identity of any device
	// this registry itself created (Create/Ensure) rather than
	// config.yaml, survive a restart -- see device.Registry's own doc
	// comment for what is and is not written back.
	deviceRegistryLog := logging.New("device")
	deviceRegistryBackend, err := persistence.backendFor(bootCtx, "device_registry", cfg.DeviceRegistry.StorePath)
	if err != nil {
		deviceRegistryLog.Warn(err.Error())
	}
	devices, err := device.OpenRegistryWithBackend(deviceRegistryBackend, cfg.Devices)
	mustOpenStore(deviceRegistryLog, err)

	// macRegistry backs the new-device/new-MAC detector (issue #103
	// phase 1) -- see internal/device.MACRegistry's doc comment for why
	// this needs its own persisted store distinct from devices above
	// (that one tracks router source IPs, not LAN client MACs).
	macLog := logging.New("device-mac")
	macBackend, err := persistence.backendFor(bootCtx, "mac_registry", cfg.DeviceMAC.StorePath)
	if err != nil {
		macLog.Warn(err.Error())
	}
	macRegistry, err := device.OpenMACRegistryWithBackend(macBackend)
	mustOpenStore(macLog, err)

	// RuleUsage (issue #102): a long-lived, persisted per-rule
	// FirstSeen/LastSeen/Count record backing the stale-rule detector --
	// see internal/rules' doc comment for why this can't just reuse
	// internal/store's totalByRule (in-memory, windowed to the store's
	// short retention period).
	rulesLog := logging.New("rules")
	rulesBackend, err := persistence.backendFor(bootCtx, "rule_usage", cfg.Flags.RuleUsageStorePath)
	if err != nil {
		rulesLog.Warn(err.Error())
	}
	ru, err := rules.OpenWithBackend(rulesBackend)
	mustOpenStore(rulesLog, err)

	// Storage is resolved before any store opens: it decides whether
	// this deployment persists to JSON files or Postgres, and performs
	// the one-time JSON adoption when Postgres is newly configured.
	// A configured-but-unreachable database is fatal -- see openStorage.
	//
	// Accounts are gauntlet's (#1202), sealed under the key on either
	// backend (authBackendFor). A document that exists and will not
	// open -- plaintext, which an earlier keyless release left and which
	// is never sealed in place (ruling 19), damaged, or sealed under
	// another key -- refuses start-up rather than reading as an empty store,
	// which would present the first-run screen on an instance that has
	// an admin (#378). The common-password list new passwords are
	// checked against is built first: the store holds it from the start.
	authLog := logging.New("auth")
	passwordList, err := newPasswordList(cfg)
	if err != nil {
		authLog.Error(fmt.Sprintf("the common-password list's directory %s: %v", passwordListDir(cfg), err))
		os.Exit(1)
	}
	authBackend, err := persistence.authBackendFor(bootCtx, authStoreAccounts, cfg.Auth.StorePath)
	if err != nil {
		authLog.Error(fmt.Sprintf("preparing the accounts store: %v -- refusing to start with authentication in an unknown state", err))
		os.Exit(1)
	}
	authStore, err := gauntlet.OpenStore(authBackend, serverStoreOptions(authLog, passwordList))
	mustOpenStore(authLog, err)
	switch {
	case authStore.Count() > 0:
		authLog.Info(fmt.Sprintf("%d account(s) registered -- authentication is active", authStore.Count()))
	case authStore.Persisted():
		// The setup code itself is the Warn line OpenStore just logged
		// (#1415); this says what it is for.
		authLog.Info("no account yet -- MikroView is showing the create-account screen, which asks for the setup code logged above (see docs/configuration.md)")
	default:
		// auth.storePath is empty: an account would not outlive this
		// process, so no setup code is issued and none can be created.
		authLog.Warn("auth.storePath is empty, so accounts are not kept and no account can be created -- nobody can sign in until auth.storePath names a file (see docs/configuration.md)")
	}

	// Tokens (issues #101, #186, #1224): API, ingest and droplist-pull
	// bearer tokens, gauntlet's token store sealed like the accounts. A
	// document that exists and cannot be loaded refuses start-up; see
	// mustOpenStore. Opened straight after the accounts store and before
	// anything else that can refuse the start (#1202, ruling 20): on
	// Postgres this writes the sealed tokens row, which must be there
	// once the accounts row is sealed -- it is what stops a v0.6.x build
	// reading those accounts as none -- and must not be written by a
	// start refused over the accounts themselves.
	tokensLog := logging.New("tokens")
	tokenStore, err := openTokens(bootCtx, persistence, cfg, tokensLog)
	mustOpenStore(tokensLog, err)

	// The sign-in history (#1202, ruling 8): every sign-in attempt, for
	// an admin to page through (the page is #1442). Sealed like the
	// accounts; closed at shutdown, which saves its last rows.
	signInsLog := logging.New("signins")
	signIns, err := openSignIns(bootCtx, persistence, cfg, signInsLog)
	mustOpenStore(signInsLog, err)

	// entities (issue #107): the persisted, admin-manageable (type, key)
	// -> label/tags store backing GET/POST/DELETE /api/entities -- the
	// shared foundation a future mail-sender allowlist and UI-managed
	// IP/port/rule aliasing both build on. Seed is the one-time upgrade
	// path: an existing deployment's YAML-only cfg.RuleNames/HostNames
	// become UI-editable Entity records the first time it boots against
	// an empty store, and never re-import again afterward (even if a
	// user later deletes every one of them) -- see Store.Seed's own doc
	// comment.
	entitiesLog := logging.New("entities")
	entityBackend, err := persistence.backendFor(bootCtx, "entities", cfg.Entities.StorePath)
	if err != nil {
		entitiesLog.Warn(err.Error())
	}
	entityStore, err := entities.OpenWithBackend(entityBackend)
	mustOpenStore(entitiesLog, err)
	// A failed seed write is logged, not fatal (unlike mustOpenStore's
	// other callers): the store itself opened fine, and refusing to boot
	// over a one-time migration step that can simply retry on the next
	// restart would be a disproportionate response -- see Store.Seed's
	// own doc comment on why it must not mark itself seeded when this
	// happens (R6).
	if n, err := entityStore.Seed(cfg.RuleNames, cfg.HostNames); err != nil {
		entitiesLog.Error(fmt.Sprintf("importing config.yaml's ruleNames/hostNames failed: %v -- will retry on the next restart", err))
	} else if n > 0 {
		entitiesLog.Info(fmt.Sprintf("imported %d entries from config.yaml's ruleNames/hostNames (now UI-editable)", n))
	}

	// Coverage-gap declarations (issue #630/#392): an admin's on-record
	// statement that a given boundary-direction pair is intentionally,
	// not accidentally, quiet -- backing GET/PUT/DELETE
	// /api/coverage/declarations. Same optional-persistence contract as
	// entities above.
	coverageLog := logging.New("coverage")
	coverageBackend, err := persistence.backendFor(bootCtx, "coverage", cfg.Coverage.StorePath)
	if err != nil {
		coverageLog.Warn(err.Error())
	}
	coverageStore, err := coverage.OpenWithBackend(coverageBackend)
	mustOpenStore(coverageLog, err)

	// The host presence register (issue #1016): every host the feed has
	// shown, so a host that stops talking goes quiet on the map instead
	// of silently disappearing, plus whatever an operator has said about
	// a quiet one -- backing GET /api/hosts and the mark endpoints.
	// Same optional-persistence contract as coverage above, but written
	// behind rather than synchronously: this is updated on every
	// ingested event (see ingestOneRecovered).
	hostsLog := logging.New("hosts")
	hostsBackend, err := persistence.backendFor(bootCtx, "hosts", cfg.Hosts.StorePath)
	if err != nil {
		hostsLog.Warn(err.Error())
	}
	hostRegister, err := hosts.OpenWithBackend(hostsBackend)
	mustOpenStore(hostsLog, err)

	// The seen-values register (issue #1226): which protocols and which
	// interface names this instance has actually observed, so the
	// stream's Proto and Interface filters can be pickers over a real
	// list instead of free-text boxes the operator has to guess into.
	// Sits beside the two registers above because it is fed from the
	// same place on the same terms -- one map update per ingested event,
	// a rate-limited encode, never a disk write on that path. Retention
	// (90 days, 200 values a field) is internal/seen's own, applied at
	// write time, so nothing here schedules anything.
	seenLog := logging.New("seen")
	seenBackend, err := persistence.backendFor(bootCtx, "seen_values", cfg.Seen.StorePath)
	if err != nil {
		seenLog.Warn(err.Error())
	}
	seenRegister, err := seen.OpenWithBackend(seenBackend)
	mustOpenStore(seenLog, err)

	// The baseline line register (issue #1016, round 49): which
	// source/destination/port/protocol lines the feed has shown and on
	// which of the last few days, so the map can draw a line off the
	// established pattern brightly and let every settled one recede --
	// backing GET /api/baseline/off and the expected endpoints. Sits
	// beside the host register above because it is fed from the same
	// place, on the same terms: one map update per ingested event, a
	// rate-limited encode, never a disk write on that path.
	//
	// Unlike the host register, an unpersisted one is genuinely lossy:
	// recurrence is time rather than volume, so a register that starts
	// empty reads every established line as new. See config.Baseline.
	baselineLog := logging.New("baseline")
	baselineBackend, err := persistence.backendFor(bootCtx, "baseline", cfg.Baseline.StorePath)
	if err != nil {
		baselineLog.Warn(err.Error())
	}
	baselineRegister, err := baseline.OpenWithBackend(baselineBackend, baseline.Config{
		Days: cfg.Baseline.Days,
		Of:   cfg.Baseline.Of,
	})
	mustOpenStore(baselineLog, err)

	// Router-backup vault (#394): the SFTP drop box (started further
	// below, once the listen address is finalised) writes into this,
	// and the admin API reads it back. Needs tokenStore above (a
	// login's password is checked against it) so it is opened here, not
	// earlier -- and it also needs both tokenStore and devices to try a
	// lost index's rebuild against every name it might recognise
	// (#1294's recoveryCandidates), so it stays below devices too.
	routerBackupVault, routerBackupKeyUnreadable := openRouterBackupVault(logging.New("backupvault"), cfg, tokenStore, devices)

	// Audit (issue #112): the persisted admin-action accountability log.
	// Persistence itself is optional -- a missing/unconfigured path just
	// means entries don't survive a restart -- but a document that
	// exists and can't be loaded is not that case; see mustOpenStore.
	auditLog := logging.New("audit")
	auditBackend, err := persistence.backendFor(bootCtx, "audit", cfg.Audit.StorePath)
	if err != nil {
		auditLog.Warn(err.Error())
	}
	auditStore, err := audit.OpenWithBackend(auditBackend)
	mustOpenStore(auditLog, err)

	// One-time sweep for ingest tokens a router removal orphaned before
	// #1385 taught handleDeviceDelete to revoke a device's tokens as
	// part of the same delete (#1399). Needs devices, tokenStore and
	// auditStore all loaded, so it runs here, after the last of the
	// three opens above; every later restart finds nothing left to do.
	api.RevokeOrphanedIngestTokens(devices, tokenStore, auditStore)

	// The suggestion candidate pool (#243 slice 5): watchlist entries
	// suggested from data RouterOS has already pushed. Persistence
	// itself is optional -- losing this on restart just means every
	// candidate regenerates at Off, which loses an operator's
	// Hide/accept-in-progress state but never anything RunPeriodicSync
	// (started below, once routerState exists) can't rebuild -- but a
	// document that exists and can't be loaded is not that case; see
	// mustOpenStore.
	suggestLog := logging.New("suggest")
	suggestBackend, err := persistence.backendFor(bootCtx, "suggestions", cfg.Watchlist.SuggestionsStorePath)
	if err != nil {
		suggestLog.Warn(err.Error())
	}
	suggestStore, err := suggest.OpenWithBackend(suggestBackend)
	mustOpenStore(suggestLog, err)

	// The droplist entry store (issue #1223, stage 1 of the design
	// ratified on #461): operator-authored ranges to block, distinct
	// from the fetched threat-intel feeds internal/blocklist.Blocklist
	// (bl, opened further down) matches against -- see internal/droplist's
	// own doc comment for how the two are unrelated. Persistence itself
	// is optional, same contract as Audit.StorePath above; SetOwnRanges
	// is wired once routerState exists below, and SetAuditor now, since
	// auditStore already does.
	//
	// Unlike the stores above, a drop-list file that cannot be moved
	// onto Postgres -- plaintext, sealed under another key, damaged --
	// refuses the start, in the words the file backend refuses the same
	// file with (#1202, rulings 19 and 21), rather than carrying on with
	// an empty, memory-only drop list.
	droplistLog := logging.New("droplist")
	droplistBackend, err := persistence.backendFor(bootCtx, "droplist", cfg.Droplist.StorePath)
	mustOpenStore(droplistLog, err)
	droplistStore, err := droplist.OpenWithBackend(droplistBackend)
	mustOpenStore(droplistLog, err)
	droplistStore.SetAuditor(auditStore)

	// The recovery-key digests are the fourth auth store. Only the
	// command-line tools use them, but they are opened here as well, so
	// that a start is refused over them as over the other three: a
	// plaintext file an earlier keyless release left is refused, never
	// sealed in place (#1202, ruling 19).
	mustOpenStore(logging.New("recovery-keys"), openRecoveryKeysSealed(bootCtx, persistence, cfg))

	// The per-user preferences store (issue #1283): one versioned JSON
	// record per account, read on sign-in and written on change,
	// replacing what used to live in the browser's localStorage.
	// Persistence itself is optional, same contract as Droplist.StorePath
	// above -- a deployment that hasn't mounted a key still has working
	// preferences for the running process, they just don't survive a
	// restart (see storage.go's backendFor and #853).
	prefsLog := logging.New("prefs")
	prefsBackend, err := persistence.backendFor(bootCtx, "prefs", cfg.Prefs.StorePath)
	if err != nil {
		prefsLog.Warn(err.Error())
	}
	prefsStore, err := prefs.OpenWithBackend(prefsBackend)
	mustOpenStore(prefsLog, err)

	// Each account's account background image (#1684): one record per
	// account (accountBackgroundsCollection), beside the preferences file or in
	// store_blob rows. Start-up reads no record, and a store that cannot
	// even be listed is logged once and left out -- the image routes then
	// answer 503 -- rather than stopping the server over a decoration
	// (the #1684 ruling, section 2). Not mustOpenStore, deliberately.
	backgroundLog := logging.New("acctimage")
	backgroundStore, err := acctimage.Open(persistence.accountBackgroundsCollection(bootCtx, cfg))
	if err != nil {
		backgroundLog.Error(fmt.Sprintf("the account background images could not be listed (%v); "+
			"they are unavailable until the next start, and everything else runs as normal", err))
		backgroundStore = nil
	}

	// The watchlist's match log has no in-memory-only mode (durability
	// is the entire point of it, see internal/matchlog's package doc
	// comment), so a failure here is handled differently from every
	// store above: not fatal (the rest of mikroview -- the event ring,
	// live view, flags, detectors -- is completely unaffected by this),
	// but not silently degraded either. matchLog stays nil and every
	// event skips watchlist evaluation entirely for this run, which
	// ingestOneRecovered's nil check makes an explicit, visible no-op
	// rather than a mysteriously empty watchlist page.
	//
	// On Postgres, this is a dedicated table (internal/matchlog.
	// PostgresStore), not a row in store_blob -- see
	// docs/decisions/postgres-backend.md §1a -- bounded by
	// MatchLogRetention (age) rather than MatchLogCapacity (count), and
	// already migrated by persistence.pool.Migrate above alongside every
	// other store's schema. The file backend is unaffected either way.
	var matchLog matchlog.Store
	// Nil unless the Postgres backend is in use -- RunPeriodicPurge is
	// started later, alongside every other periodic background task,
	// once the shutdown-aware ctx exists (see below).
	var matchLogPostgres *matchlog.PostgresStore
	if persistence.pool != nil {
		matchLogPostgres = matchlog.OpenPostgres(persistence.pool, cfg.Watchlist.MatchLogRetention)
		matchLog = matchLogPostgres
		// Unlike every other store, there is no adoption path from the
		// file backend's sealed log into the Postgres table -- every
		// other store's JSON blob round-trips byte-identically (see
		// persistence.backendFor/persist.AdoptFile), but the match log's
		// append-only framed format doesn't fit that migration, and a
		// backfill migrator was judged not worth building for what is,
		// by design, bounded evidence rather than durable account state.
		// Said plainly rather than left to be discovered as "why is my
		// match history gone", and in words that fit the file actually
		// there. A sealed log (written by a v0.7.0 file-backend install)
		// is untouched and readable again with the key if Postgres is
		// reverted. A plaintext one (written before v0.7.0) is not read
		// and not refused -- on Postgres a leftover plaintext file of the
		// other non-account stores is warned about, not refused, and the
		// match log follows them -- but it still holds matched events in
		// the clear, so the warning names it and says how to move it.
		mlPath := cfg.Watchlist.MatchLogPath
		if fi, err := os.Stat(mlPath); err == nil && fi.Size() > 0 {
			mlLog := logging.New("matchlog")
			switch err := matchlog.Check(mlPath); {
			case errors.Is(err, persist.ErrPlaintextDocument):
				mlLog.Warn(fmt.Sprintf("%s (%d bytes) is a plaintext match log written before v0.7.0. This deployment "+
					"runs on Postgres, so it is not read and not migrated, but it still holds matched events in the clear "+
					"on the data volume. Move it off the volume or delete it, for example: mv %s %s.pre-0.7",
					mlPath, fi.Size(), mlPath, mlPath))
			case err != nil:
				mlLog.Warn(fmt.Sprintf("%s (%d bytes) is not a match log this build can read (%v). This deployment runs "+
					"on Postgres, so it is not read and not migrated", mlPath, fi.Size(), err))
			default:
				mlLog.Warn(fmt.Sprintf("an existing match log at %s (%d bytes) will NOT be migrated into Postgres -- "+
					"unlike every other store, the match log has no file-to-Postgres adoption path. It starts empty on Postgres; "+
					"the old file is untouched, sealed, and readable by this build with history.keyFile if you revert postgres.dsnFile",
					mlPath, fi.Size()))
			}
		}
	} else if persistence.key == nil {
		// Rule 2 of the #853 amendment (docs/decisions/event-retention.md):
		// no key, no storage. The match log is sealed (#1470) and has no
		// unsealed mode. Since #1202 ruling 2 the server does not start
		// without a key, so this is unreachable in a running server; it
		// is kept so the rule is visible here.
		logging.New("matchlog").Info("no history.keyFile, so no match log: it is sealed under the key and nothing is written in the clear")
	} else if ml, err := openMatchLog(cfg.Watchlist.MatchLogPath, cfg.Watchlist.MatchLogCapacity, persistence.key); err != nil {
		// A plaintext log from an earlier release, a sealed one with a
		// frame that does not open, or a file that is not a match log at
		// all (overwritten, #1533) is refused like any other store that
		// fails to open (#378, #1202 ruling 19): running on would leave
		// the plaintext on disk, or pass over an altered file. All three
		// leave through mustOpenStore (log, os.Exit(1)), the same refusal
		// as a persist.StartupError (#1478).
		var se *persist.StartupError
		if errors.Is(err, persist.ErrPlaintextDocument) || errors.Is(err, retention.ErrFrameDidNotOpen) || errors.As(err, &se) {
			mustOpenStore(logging.New("matchlog"), err)
		}
		logging.New("matchlog").Error(fmt.Sprintf("opening the match log at %s failed: %v -- watchlist entries will not record any matches until this is fixed and MikroView is restarted", cfg.Watchlist.MatchLogPath, err))
	} else {
		matchLog = ml
		defer func() { _ = ml.Close() }()
	}
	// eng is the evaluation chassis (issue #398, part of the v0.3.0
	// unification -- see docs/decisions/evaluation-engine.md): one
	// lifecycle, one panic boundary, and one cursor over the ring store.
	// internal/detect collapsed onto it and was deleted (issue #405);
	// internal/watchlist's evaluator followed (issue #406), so this is
	// now the only thing in the process that evaluates an ingested
	// event at all.
	//
	// It reads what it evaluates from st, the same ring the API and the
	// live view read from (issue #1109): the events are already there, so
	// a second bounded copy of the stream could only add a way to lose
	// them under a burst that the store itself would have survived.
	eng := engine.New(st)

	// engineState (#399/#400) persists every definition's per-key
	// Baseline state -- opened here, under the same fail-closed
	// persist.Open contract every other store uses, even though nothing
	// registers a definition against it yet (#401/#405's job). Opening
	// it now, rather than waiting for the first real definition, means
	// mikroview refuses to start on a corrupted engine-state document
	// from day one instead of only once something actually depends on
	// reading it correctly.
	engineStateLog := logging.New("engine-state")
	engineStateBackend, err := persistence.backendFor(bootCtx, "engine_state", cfg.Engine.StorePath)
	if err != nil {
		engineStateLog.Warn(err.Error())
	}
	engineState, err := engine.OpenStateStoreWithBackend(engineStateBackend)
	mustOpenStore(engineStateLog, err)

	// definitions (#404) is the one document holding every definition --
	// shipped detectors, watchlist expectations, and eventually
	// builder-authored custom ones. Anything it does not already hold is
	// seeded below, from this binary's own shipped catalogue.
	definitionsLog := logging.New("definitions")
	definitionsBackend, err := persistence.backendFor(bootCtx, "definitions", cfg.Engine.DefinitionsStorePath)
	if err != nil {
		definitionsLog.Warn(err.Error())
	}
	definitions, err := engine.OpenDefinitionsStoreWithBackend(definitionsBackend)
	mustOpenStore(definitionsLog, err)

	// decommissions (#460) holds every retiring network segment: the
	// range, its clean-window clock, and the names the router last knew
	// inside it. Its own document rather than a corner of the definitions
	// one, because a decommission watch is not a stored Definition --
	// provenance=custom implies kind=declarative, and this state machine
	// is Go (see engine.DecommissionWatches).
	decommissionLog := logging.New("decommission")
	decommissionBackend, err := persistence.backendFor(bootCtx, "decommission", cfg.Engine.DecommissionStorePath)
	if err != nil {
		decommissionLog.Warn(err.Error())
	}
	decommissions, err := decommission.OpenWithBackend(decommissionBackend)
	mustOpenStore(decommissionLog, err)

	detectorDefaults := engine.DetectorDefaults{
		PortScanThreshold:        cfg.Flags.PortScanThreshold,
		PortScanWindow:           cfg.Flags.PortScanWindow,
		ActivitySpikeThreshold:   cfg.Flags.ActivitySpikeThreshold,
		ActivitySpikeWindow:      cfg.Flags.ActivitySpikeWindow,
		CriticalPorts:            cfg.Flags.CriticalPorts,
		CriticalPortThreshold:    cfg.Flags.CriticalPortThreshold,
		CriticalPortWindow:       cfg.Flags.CriticalPortWindow,
		GlobalSpikeMultiplier:    cfg.Flags.GlobalSpikeMultiplier,
		GlobalSpikeMinEPS:        cfg.Flags.GlobalSpikeMinEPS,
		GlobalSpikeWarmupSamples: cfg.Flags.GlobalSpikeWarmupSamples,

		DistributedBruteForceThreshold: cfg.Flags.DistributedBruteForceThreshold,
		DistributedBruteForceWindow:    cfg.Flags.DistributedBruteForceWindow,

		OutboundAnomalyThreshold: cfg.Flags.OutboundAnomalyThreshold,
		OutboundAnomalyWindow:    cfg.Flags.OutboundAnomalyWindow,

		InternalReconThreshold: cfg.Flags.InternalReconThreshold,
		InternalReconWindow:    cfg.Flags.InternalReconWindow,

		RuleSpikeMultiplier:    cfg.Flags.RuleSpikeMultiplier,
		RuleSpikeMinRate:       cfg.Flags.RuleSpikeMinRate,
		RuleSpikeWindow:        cfg.Flags.RuleSpikeWindow,
		RuleSpikeWarmupSamples: cfg.Flags.RuleSpikeWarmupSamples,

		RepeatedDropsThreshold: cfg.Flags.RepeatedDropsThreshold,
		RepeatedDropsWindow:    cfg.Flags.RepeatedDropsWindow,

		HostActivityMultiplier:    cfg.Flags.HostActivityMultiplier,
		HostActivityWarmupSamples: cfg.Flags.HostActivityWarmupSamples,

		LowSlowScanWindow:             cfg.Flags.LowSlowScanWindow,
		LowSlowScanPortThreshold:      cfg.Flags.LowSlowScanPortThreshold,
		LowSlowScanHostThreshold:      cfg.Flags.LowSlowScanHostThreshold,
		LowSlowScanMinObservation:     cfg.Flags.LowSlowScanMinObservation,
		LowSlowScanDropRatio:          cfg.Flags.LowSlowScanDropRatio,
		LowSlowScanBaselineMultiplier: cfg.Flags.LowSlowScanBaselineMultiplier,

		OffHoursStartHour:     cfg.Flags.OffHoursStartHour,
		OffHoursEndHour:       cfg.Flags.OffHoursEndHour,
		OffHoursMinSampleDays: cfg.Flags.OffHoursMinSampleDays,
		OffHoursMinCount:      cfg.Flags.OffHoursMinCount,

		DeviceStaleAfter: cfg.Flags.DeviceStaleAfter,

		VPNInterfaces:           cfg.Flags.VPNInterfaces,
		VPNConfidenceMultiplier: cfg.Flags.VPNConfidenceMultiplier,
	}
	// detectorSeed is the enabled/scope a shipped definition is seeded
	// with when it does not yet exist in the definitions store: the
	// catalogue's own defaults (everything on, unscoped), then
	// config.yaml's flags.detectors entries over the top.
	//
	// Only a definition the store does not already hold reads this. An
	// operator's toggle lands on the definition itself (see internal/api's
	// detector handlers), which is what keeps config.yaml from being a
	// second source of truth for something the UI also writes.
	detectorsLog := logging.New("detectors")
	detectorSeed := engine.DefaultDetectorSettings()
	for name, ds := range cfg.Flags.Detectors {
		detectorSeed[name] = engine.DetectorSettings{
			Enabled: ds.Enabled,
			Scope: engine.Scope{
				Hosts:          ds.Scope.Hosts,
				HostsMode:      engine.ListMode(ds.Scope.HostsMode),
				Ports:          ds.Scope.Ports,
				PortsMode:      engine.ListMode(ds.Scope.PortsMode),
				Classification: store.Scope(ds.Scope.Classification),
				Rules:          ds.Scope.Rules,
				RulesMode:      engine.ListMode(ds.Scope.RulesMode),
			},
		}
	}
	// Every shipped definition this binary evaluates has to actually
	// exist, whatever the persistence situation -- see
	// engine.SeedShippedDefinitions' own doc comment for why this runs on
	// every boot. Anything already in the store (an operator's edits) is
	// left untouched; only genuinely missing definitions are added.
	shippedDefaults := engine.ShippedDefaults{
		DetectorDefaults:       detectorDefaults,
		StaleRuleMaxAge:        time.Duration(cfg.Flags.StaleRuleDays) * 24 * time.Hour,
		StaleRuleCheckInterval: cfg.Flags.StaleRuleCheckInterval,
	}
	if err := engine.SeedShippedDefinitions(definitions, detectorSeed, shippedDefaults); err != nil {
		definitionsLog.Warn(err.Error())
	}
	// bl (issue #113 Part B): always constructed, even with zero enabled
	// sources (cfg.Blocklist.Sources == []) -- Match/Refresh are both
	// harmless no-ops in that case (see internal/blocklist.Blocklist's
	// doc comment), same "always non-nil, off means inert" convention
	// Reputation/Auth/Entities already use elsewhere in this file. Only
	// the refresh goroutines below are actually skipped when disabled
	// (see bl.HasFeeds()), so a fully-disabled deployment starts zero
	// extra goroutines for this feature.
	blocklistLog := logging.New("blocklist")
	bl := blocklist.New(cfg.Blocklist.Sources, blocklistLog)

	// netclass (issue #114): local IP attribution for the manual lookup
	// popover -- Tor exit / VPN / datacenter / privacy relay. The
	// netclass package itself stays display-only by design (see its own
	// doc comment) and is attached to the API server for that. It is
	// also handed to the engine's netclass definition below, but narrowly:
	// only that definition ever reads it, and only to reinforce confidence
	// on an already-active flag for the two high-precision categories
	// (Tor, VPN), direction-gated to inbound traffic only -- never to
	// raise a flag on its own. Nil-safe when no sources are enabled, same
	// as bl.
	netclassLog := logging.New("netclass")
	nc := netclass.New(cfg.NetClass.Sources, netclassLog)

	// oui (issue #410): the IEEE MA-L registry behind MAC vendor
	// lookups in the device dossier. Same runtime-fetch contract as the
	// two feeds above -- no registry data ships in the binary -- with an
	// on-disk cache, so an operator opening a dossier straight after a
	// restart sees vendor names rather than waiting on a 4MB download.
	// Nil-safe throughout: a disabled feed answers every lookup with
	// "no vendor data", never with a wrong name.
	ouiLog := logging.New("oui")
	var ouiRegistry *oui.Registry
	if cfg.OUI.Enabled {
		ouiRegistry = oui.New(cfg.OUI.CachePath, ouiLog)
	}

	// routerState (issue #186 step 4): each device's most recent pushed
	// state, in-memory only by that package's design. Constructed here,
	// before the definitions are registered, because an expectation
	// scoped to a router's address list resolves membership live against
	// it (#274 item 2). Wired into the naming resolver below (RouterOS
	// always wins on host names -- the owner's 4c decision) and into the
	// API server for the ingest endpoint to write and the table endpoints
	// to read.
	routerState := routerstate.New()
	// droplistStore.Add can refuse a range that is one of mikroview's
	// own enrolled/declared addresses (issue #1223's ErrRouterOwn) --
	// see internal/droplist.OwnRanges and device.Registry.OwnPrefixes.
	// Issue #1281's audit moved this off routerState's pushed
	// /ip/address tables (a router's own claim about itself) onto the
	// registry's actual evidence -- config.yaml's sourceIp and a
	// redeemed enrolment token's acceptedIp -- the same narrowing
	// Resolve's own attribution went through.
	droplistStore.SetOwnRanges(devices)
	// Issue #1281's listener gate: a syslog source is allowed onto the
	// ingest pipeline only once it is sourceIp or acceptedIp; anything
	// else is checked for the enrolment marker and refused otherwise.
	// device.Registry satisfies syslog.EnrolmentGate structurally --
	// see that interface's own doc comment for why syslog declares it
	// rather than importing this package.
	syslog.SetEnrolmentGate(devices)

	// Everything the engine evaluates, registered from the one
	// definitions document and kept in step with it (issues #405/#406/
	// #407): shipped declarative definitions behind their own dispatch
	// pre-index, shipped programmatic ones registered individually so
	// each keeps its own panic boundary and fault report, the operator's
	// non-inverted expectations behind a second index, and the single
	// inverted-expectation state machine.
	//
	// Registry.Sync is called once here and again on every definition
	// change (definitions.SetOnChange, below) -- which is what makes an
	// operator's edit take effect on the very next ingested event rather
	// than on the next restart. It rebuilds only the definitions whose
	// stored bytes actually changed, so one edit does not reset every
	// other definition's half-full window; see engine.Registry's own doc
	// comment.
	//
	// An empty definitions store is a valid state and simply means the
	// sets start out evaluating nothing.
	//
	// Each shipped definition's sink raises into fs and, for a
	// newly-raised episode, kicks off the same best-effort async
	// reputation lookup internal/detect's WithReputation-configured
	// detectors have always had -- single-address or group-sampling,
	// chosen per definition by engine.ShippedDeclarativeSink. The lookup
	// policy (pool size, timeout, group sampling) comes from the shipped
	// reputation definition's own params rather than from a literal here,
	// so it is re-read on every Sync along with everything else.
	//
	// Everything a programmatic definition may need beyond the event
	// stream arrives through ShippedDeps as a narrow interface, so the
	// concrete stores stay behind adapters this file owns (see
	// blocklistLookup and friends at the bottom of this file). Every
	// field is optional: a deployment with no blocklist sources, no
	// netclass sources and no entity store still builds the whole
	// catalogue, with the definitions that need those simply never
	// firing.
	registry := engine.NewRegistry(eng, definitions, engine.RegistrationDeps{
		Shipped: engine.ShippedDeps{
			Flags:    engine.FlagsConfidenceFloorRaiser(fs),
			Entities: entityTagLookup{es: entityStore},
			KnownBad: blocklistLookup{bl: bl},
			NetClass: netClassLookup{nc: nc},
			Devices:  deviceLister{reg: devices},
			Rules:    staleRuleLister{ru: ru},
			Rate:     eventRateSource{st: st},
			State:    engineState,
		},
		Expectations: engine.ExpectationDeps{
			Members: routerState,
			// The night recorder is the definitions store itself: a
			// match that reaches the log marks the watch night it landed
			// in as kept, on the entry (#680).
			Sink:         engine.MatchlogSinkWithNights(matchLog, definitions),
			Observations: definitions,
		},
		Flags:        fs,
		Reputation:   rep,
		Decommission: decommissions,
	})
	syncDefinitions := func() {
		for _, problem := range registry.Sync() {
			// Never fatal: one unbuildable definition must not take the
			// whole set (or the process) down. Logged loudly because the
			// consequence is a coverage hole -- the set an operator sees
			// on the settings pages and the set actually being evaluated
			// have diverged, which is precisely the kind of silence
			// #380's first item is about.
			detectorsLog.Error(fmt.Sprintf("a definition could not be registered: %v -- it is not being evaluated", problem))
		}
	}
	syncDefinitions()
	// SetOnChange rather than a call in each API write handler: this is
	// the one funnel every definition change already goes through,
	// whichever door it came in by, so a future door cannot forget to
	// tell the screens. The notice itself only says "definitions", never
	// what they now are -- the client refetches (see hub.Change).
	definitions.SetOnChange(func() {
		syncDefinitions()
		h.Notify(hub.ChangeDefinitions)
	})
	// A watch accepted, force-removed or retired has to reach the engine
	// on the next event, not the next restart -- the same next-event
	// contract #407 gave definition edits. Sync rebuilds the whole
	// decommission set from the store, so one hook covers all three.
	decommissions.SetOnChange(syncDefinitions)

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	// listenFailed is reportListenerFailure's flag -- see that function.
	// Set from more than one goroutine (the syslog TLS listener runs on
	// its own), so this is an atomic rather than a plain bool.
	var listenFailed atomic.Bool

	// shutdownWG tracks every goroutine that has to finish before main
	// proceeds past the blocking Serve call below, so the process
	// actually waits out the graceful window instead of exiting the
	// instant Shutdown is *called* rather than when it *returns* (issue
	// #380 item 2). Without this, ServeTLS/ListenAndServe unblocks as
	// soon as the listener closes, main falls straight through, and the
	// configured 5s drain -- along with the notify dispatcher's
	// documented shutdown-time flush below -- never gets a chance to
	// run.
	var shutdownWG sync.WaitGroup

	// Notify (issues #30/#31/#96): alerting on newly-raised flags outside the
	// UI, through whichever channels are configured -- each independently
	// enabled by its own identifying field being set (same "empty means
	// off" convention as Reputation.AbuseIPDBKey), sharing
	// one Dispatcher/BatchWindow. No dispatcher goroutine is started at
	// all if nothing is configured.
	var notifiers []notify.Notifier
	// routerBackupSMTP is the same SMTP relay, held separately from
	// notifiers above (#1361): the router-backup switch's "every change"
	// email goes out the moment the switch moves, through
	// api.Server.RouterBackupNotifier, never through Dispatcher's
	// BatchWindow -- a security-relevant switch flip is not a flag to
	// hold for a batching window.
	var routerBackupSMTP *notify.SMTPNotifier
	if cfg.Notify.SMTP.Host != "" {
		routerBackupSMTP = notify.NewSMTPNotifier(notify.SMTPConfig{
			Host:     cfg.Notify.SMTP.Host,
			Port:     cfg.Notify.SMTP.Port,
			Username: cfg.Notify.SMTP.Username,
			Password: cfg.Notify.SMTP.Password,
			TLSMode:  notify.TLSMode(cfg.Notify.SMTP.TLSMode),
			From:     cfg.Notify.SMTP.From,
			To:       cfg.Notify.SMTP.To,
		})
		notifiers = append(notifiers, routerBackupSMTP)
	}
	// A nil *notify.SMTPNotifier assigned straight into an api.Server
	// field typed as the RouterBackupNotifier interface would be a
	// non-nil interface wrapping a nil pointer -- the classic Go trap --
	// so this is left as the api.RouterBackupNotifier interface's own
	// nil unless routerBackupSMTP actually exists.
	var routerBackupNotifier api.RouterBackupNotifier
	if routerBackupSMTP != nil {
		routerBackupNotifier = routerBackupSMTP
	}
	if cfg.Notify.Pushover.Token != "" {
		notifiers = append(notifiers, notify.NewPushoverNotifier(notify.PushoverConfig{
			Token: cfg.Notify.Pushover.Token,
			User:  cfg.Notify.Pushover.User,
		}))
	}
	if cfg.Notify.Webhook.URL != "" {
		notifiers = append(notifiers, notify.NewWebhookNotifier(notify.WebhookConfig{
			URL:     cfg.Notify.Webhook.URL,
			Headers: cfg.Notify.Webhook.Headers,
		}))
	}
	if len(notifiers) > 0 {
		dispatcher := notify.NewDispatcher(cfg.Notify.BatchWindow, notifiers)
		shutdownWG.Add(1)
		go func() {
			defer shutdownWG.Done()
			dispatcher.Run(ctx)
		}()
		fs.WithOnRaise(dispatcher.Enqueue)
	}

	raw := make(chan syslog.RawMessage, 4096)

	// Entities takes precedence over Rules/Hosts for any key it has a
	// label for -- see naming.Resolver's doc comment and issue #107's
	// migration/precedence design.
	// What the guided setup wizard (#320) has actually observed of each
	// router's setup, and the ledger decisions an operator recorded
	// against it (#487). Hooked into the syslog accept path here rather
	// than inside internal/syslog, which has no business knowing what a
	// wizard is.
	//
	// Only the decisions are persisted -- the observations are re-made
	// from arriving traffic every run. Persistence itself is optional (a
	// missing/unconfigured path just means a skipped or forced-past step
	// stops explaining anything after a restart), but a document that
	// exists and cannot be loaded is not that case; see mustOpenStore.
	setupLog := logging.New("setup")
	setupBackend, err := persistence.backendFor(bootCtx, "setup", cfg.Setup.StorePath)
	if err != nil {
		setupLog.Warn(err.Error())
	}
	setupStore, err := setup.OpenWithBackend(setupBackend)
	mustOpenStore(setupLog, err)

	// Every store has now opened -- the auth stores and the drop list
	// sealed -- so the schema can move to 4, the downgrade guard. Not
	// before: a start refused above leaves the schema where it was, so
	// the release the data came from can still open it. Nor on a start
	// where a store failed to move onto Postgres (finishSchemaUpgrade).
	// A stamp that cannot be written refuses start-up (#1202 review R20).
	if err := persistence.finishSchemaUpgrade(bootCtx, cfg); err != nil {
		logging.New("schema").Error(err.Error())
		os.Exit(1)
	}

	// The last store has opened, so a first move onto Postgres is done
	// -- unless one of them failed to move, in which case the marker is
	// not written and the next start tries again (#1202 review R22).
	if err := persistence.recordPostgresAdoption(); err != nil {
		logging.New("storage").Error(err.Error())
		os.Exit(1)
	}

	// Preferences and account background images left behind by a deleted
	// account. Only once every store has opened, so a refused start
	// changes nothing, and before the listener opens, so no request races
	// it.
	api.SweepOrphanedAccountData(authStore, prefsStore, backgroundStore)

	syslog.SetOnConnection(func(host string) { setupStore.NoteSyslogConnection(host, time.Now()) })

	// #1240: the build this data directory last ran, read out of the
	// version marker by logVersionAndMigration above before it was
	// overwritten. A first install and an ordinary restart both record
	// nothing; a crossing is recorded once and stays until an admin
	// presses done, so the notice survives restarts rather than being
	// re-raised by them.
	setupStore.NoteUpgrade(previousVersion, version, time.Now())

	names := naming.Resolver{Rules: cfg.RuleNames, Hosts: cfg.HostNames, Devices: device.ConfigNames(cfg.Devices), Entities: entityStore, RouterHosts: routerState}
	// #600: the registry answers device display names through the same
	// resolver, so a rename stored by one operator is what every
	// /api/devices reader sees. Wired here rather than at NewRegistry
	// because the resolver needs the entity store, which opens later.
	devices.SetNames(names)

	// Warm restart (#795): put back the derived state a restart would
	// otherwise throw away -- the hourline's per-minute counters, each
	// device's first and last seen, and every detector's rolling window.
	//
	// This is the last thing that happens before ingest and evaluation
	// start, and it has to be. store.Import refuses a store that has
	// already counted an event, and engine.ImportState refuses an engine
	// that has already evaluated one: restoring over live state adds a
	// snapshot's tallies to traffic this process has already counted,
	// and nothing downstream could tell that had happened. It is also
	// the earliest it can be, since the engine routes a snapshot by
	// definition ID and the definitions are only registered above.
	//
	// The event ring is deliberately not among the parts. It holds raw
	// log lines and addresses, and #795 settled that writing those to
	// disk would change the data-custody promise in SECURITY.md -- so a
	// warm-started store has its counters back and holds no events, and
	// says so (see store.Stats' RestoredTo/LiveSince).
	snapshotLog := logging.New("snapshot")
	snapshotDir := usableSnapshotDir(snapshotLog, snapshotDirectory(cfg))
	snapshotParts := []snapshot.Part{st.SnapshotPart(), devices.SnapshotPart(), engineSnapshotPart{eng: eng}}
	// #853: same key as the state store and the event history. No key
	// means no warm restart, exactly like no key means no state store --
	// see storage.go's backendFor and docs/decisions/event-retention.md's
	// amendment. usableSnapshotDir above already explains an unusable
	// directory; this is the parallel explanation for the other way
	// snapshots can be off.
	switch {
	case snapshotDir == "":
		// Already explained above.
	case !snapshotKeyState(snapshotLog, persistence.key != nil, persistence.keyErr):
		// Already explained by snapshotKeyState, which also distinguishes
		// "not configured" from "configured but unusable" (#1211).
	default:
		restoreSnapshot(snapshotLog, snapshotDir, persistence.key, time.Now(), snapshotParts...)
	}
	var snapshotWriter *snapshot.Writer
	if snapshotDir != "" && persistence.key != nil {
		snapshotWriter = snapshot.New(snapshotDir, cfg.Snapshot.Keep, persistence.key, snapshotParts...)
	}

	// On-disk event history (#856). Unlike a snapshot this holds custody
	// data -- the log lines and addresses the note above says a snapshot
	// deliberately excludes -- which is why it is encrypted, why it needs
	// a key the operator mounts, and why it is off unless they ask for
	// it. See docs/decisions/event-retention.md.
	// The runtime owner rather than the store itself (#910): the switch
	// and its two caps are settings an admin moves from inside the app,
	// so something has to own opening, purging and re-capping while the
	// process runs. See history_runtime.go.
	hist := newHistoryRuntime(logging.New("history"), cfg, settingsStore, st)

	// The router-backup SFTP drop box's own runtime (#1361): the switch
	// beside history's above, moved into the settings store and off the
	// config file. Built here, once settingsStore, routerBackupVault and
	// tokenStore all exist, and tied to ctx so an ordinary shutdown closes
	// it exactly like syslog.ServeTLS below -- see backups.go.
	backups := newBackupRuntime(ctx, logging.New("backupsftp"), cfg, settingsStore, routerBackupVault, tokenStore)

	go ingest(ctx, raw, st, devices, macRegistry, fs, h, geo, ru, names, eng, setupStore, hist, hostRegister, baselineRegister, seenRegister)
	go eng.Run(ctx)
	// One driver for every Ticked definition (issue #405). Deliberately
	// one goroutine at the finest cadence any shipped definition
	// declares, not one goroutine per definition: Engine.Tick honours
	// each definition's own TickInterval, so internal/detect's three
	// separate tickers (10s global spike, 1m device silence, an
	// operator-configured stale-rule sweep) keep their individual rates
	// while sharing one timer and one ordering.
	go func() {
		ticker := time.NewTicker(engineTickInterval)
		defer ticker.Stop()
		for {
			select {
			case <-ctx.Done():
				return
			case <-ticker.C:
				eng.Tick(time.Now())
			}
		}
	}()
	// The snapshot writer's own driver (#795), same ticker/select/recover
	// shape as the engine tick driver above and the blocklist refresher
	// below. Started after ingest deliberately: until events are
	// arriving there is nothing new to write, and the first tick is a
	// whole interval away in any case.
	go runSnapshotWriter(ctx, snapshotLog, snapshotWriter, cfg.Snapshot.Interval)
	go suggestStore.RunPeriodicSync(ctx, routerState, suggestSyncInterval)
	// Low-space mode (#1125) is a vault-internal state change with no
	// request behind it, so the vault reports it through a callback and the
	// audit trail records it as the system's own action, against the vault
	// like every other router_backup.* entry.
	routerBackupVault.OnLowSpaceChange(func(low bool, detail string) {
		action := "router_backup.low_space"
		if !low {
			action = "router_backup.low_space_cleared"
		}
		auditStore.Record("system", action, "vault", detail)
	})
	routerBackupSlices := backupslice.New(routerBackupVault)
	// The HTTPS backup-push receiver's own sweeper (#1121), same
	// ticker-owned-by-the-package shape as the sync above. A router that
	// aborts its push loop mid-file leaves a buffer behind, and the
	// ingest handler only reclaims it when some router pushes again --
	// which on a quiet install is the next night.
	go routerBackupSlices.RunPeriodicSweep(ctx)
	if matchLogPostgres != nil {
		go matchLogPostgres.RunPeriodicPurge(ctx, matchLogPurgeInterval)
	}

	// The global-spike ticker moved onto the engine (issue #405): it is a
	// shipped programmatic definition now, driven by Engine.Tick at its
	// own declared TickInterval alongside every other Ticked definition.

	// The device-silence ticker moved onto the engine with the
	// global-spike one (issue #405): device_silence is a shipped
	// programmatic definition now, driven by Engine.Tick at its own
	// declared TickInterval.

	// The stale-rule sweep moved onto the engine with the global-spike and
	// device-silence tickers (issue #102/#405): stale_rule is a shipped
	// programmatic definition now, and its cadence -- which was always
	// operator-set, config.Flags.StaleRuleCheckInterval -- is a param it
	// declares through Ticked.TickInterval.

	// Local blocklist refresh (issue #113 Part B): a fixed daily cycle
	// (blocklist.RefreshInterval, not configurable -- see that const's
	// doc comment), same ticker/select/recover shape as the stale-rule
	// sweep just above. Skipped entirely if no source is enabled
	// (bl.HasFeeds() false), so a deployment that's disabled this
	// feature via `blocklist.sources: []` starts zero extra goroutines
	// for it. The first Refresh runs immediately, in its own goroutine,
	// rather than blocking startup on Spamhaus/ET's reachability --
	// same "never block startup on an optional external integration"
	// contract GeoIP/Auth/Rules above already have; until it completes,
	// Blocklist.Match just reports no matches (see that method's own
	// doc comment), not an error.
	if bl.HasFeeds() {
		go func() {
			defer logging.Recover(blocklistLog)
			bl.Refresh(ctx)
		}()
		go func() {
			ticker := time.NewTicker(blocklist.RefreshInterval)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					func() {
						defer logging.Recover(blocklistLog)
						bl.Refresh(ctx)
					}()
				}
			}
		}()
	}

	// netclass refresh (issue #114): same shape as the blocklist sweep
	// above, with one addition -- a per-install random jitter before the
	// first fetch. Thousands of self-hosted instances all refreshing at
	// 00:00 UTC would be a thundering herd against raw.githubusercontent.
	// com and would get collectively rate-limited; a random offset up to
	// an hour spreads them out. The daily ticker then keeps that offset.
	if nc.HasSources() {
		go func() {
			defer logging.Recover(netclassLog)
			jitter := time.Duration(rand.Int64N(int64(time.Hour)))
			select {
			case <-ctx.Done():
				return
			case <-time.After(jitter):
			}
			nc.Refresh(ctx)
			ticker := time.NewTicker(netclass.RefreshInterval)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					func() {
						defer logging.Recover(netclassLog)
						nc.Refresh(ctx)
					}()
				}
			}
		}()
	}

	// Country data refresh (#1352): same jitter reasoning as the OUI refresh below,
	// but a cold start (nothing cached) waits at most a minute rather
	// than an hour -- flags are meant to work with no setup, and an
	// hour of blank flags on a fresh install reads as broken. The loop
	// also runs straight away whenever a key is set in the Engine Room.
	go func() {
		defer logging.Recover(geoLog)
		jitter := time.Duration(rand.Int64N(int64(time.Hour)))
		if !geo.Available() {
			jitter = time.Duration(rand.Int64N(int64(time.Minute)))
		}
		geo.Run(ctx, jitter)
	}()

	// OUI registry refresh (issue #410): same shape as the two sweeps
	// above, jittered for the same thundering-herd reason netclass
	// gives -- IEEE serves this file to everyone who asks, and it
	// should not be asked by every instance at once. The first fetch
	// runs after the jitter rather than at start, because a cached
	// registry is already serving lookups by then; a cold start with no
	// cache reports "no vendor data yet" until it lands, which is the
	// honest state and not an error.
	if ouiRegistry.Enabled() {
		go func() {
			defer logging.Recover(ouiLog)
			jitter := time.Duration(rand.Int64N(int64(time.Hour)))
			select {
			case <-ctx.Done():
				return
			case <-time.After(jitter):
			}
			ouiRegistry.Refresh(ctx)
			ticker := time.NewTicker(oui.RefreshInterval)
			defer ticker.Stop()
			for {
				select {
				case <-ctx.Done():
					return
				case <-ticker.C:
					func() {
						defer logging.Recover(ouiLog)
						ouiRegistry.Refresh(ctx)
					}()
				}
			}
		}()
	}

	// SSO (issue #43): additive on top of local auth, never a
	// replacement -- see gauntlet/oidc and gauntlet's Store.
	// FindOrCreateOIDCUser. A misconfigured or unreachable provider must
	// never take down local login, so every failure path here just
	// leaves the gate without SSO (unavailable, 404 on its routes) rather
	// than exiting -- the same degrade-not-crash contract GeoIP/Flags/
	// Auth/Definitions already have above for their own optional
	// persistence/integrations.
	oidcClient, oidcState, oidcPolicy := startOIDC(ctx, cfg, authStore)

	// A bad trusted-proxy entry is a security-relevant misconfiguration,
	// not a typo to paper over: silently ignoring it would leave the
	// operator believing forwarded addresses are being honoured when they
	// aren't. Refusing to start is the same stance the TLS and OIDC
	// blocks already take for their own required values.
	proxyLog := logging.New("proxy")
	trustedProxies, err := config.ParseTrustedProxies(cfg.Listen.TrustedProxies)
	if err != nil {
		proxyLog.Error(fmt.Sprintf("listen.trustedProxies: %v", err))
		os.Exit(1)
	}
	if len(trustedProxies) > 0 {
		header := cfg.Listen.ClientIPHeader
		if header == "" {
			header = "X-Forwarded-For"
		}
		proxyLog.Info(fmt.Sprintf("trusting %s from %d proxy range(s) for login rate limiting", header, len(trustedProxies)))
	}

	// ui.allow (issue #1287) -- config-file only, and refusing to start
	// on a bad entry for the same reason trustedProxies does, only more
	// so: an entry silently skipped here is either a lockout or a wall
	// that is not there, and neither is visible from the screen.
	uiLog := logging.New("ui")
	uiAllow, err := config.ParseUIAllow(cfg.UI.Allow)
	if err != nil {
		uiLog.Error(fmt.Sprintf("ui.allow: %v", err))
		os.Exit(1)
	}
	if len(uiAllow) > 0 {
		uiLog.Info(fmt.Sprintf("web UI limited to %d address range(s) from ui.allow -- edit config.yaml and restart to change it, it is not settable from the UI", len(uiAllow)))
	}

	// Logged here and surfaced in the admin UI (see api.Server.
	// ConfigProblems). The log line alone is not enough: it is seen once,
	// by whoever ran `docker compose up`, and never again -- which is not
	// good enough for a value the operator believes is in effect.
	var configProblems []api.ConfigProblem
	for _, p := range configResult.Warnings {
		msg := fmt.Sprintf("%s: %s", p.Key, p.Message)
		if p.Applied != "" {
			msg += fmt.Sprintf(" -- using %s instead", p.Applied)
		}
		configLog.Warn(msg)
		configProblems = append(configProblems, api.ConfigProblem{
			Code: p.Code, Key: p.Key, Message: p.Message,
			Applied: p.Applied, Remediation: p.Remediation,
		})
	}

	// Advice is not a problem, so it is logged and kept out of that list.
	for _, p := range configResult.Advice {
		configLog.Warn(fmt.Sprintf("%s: %s", p.Key, p.Message))
	}

	// persistenceInfo (issue #677's settings persistence row) states
	// which backend the storage decision above (persistence.pool) actually
	// resolved to, rather than re-deriving a guess from cfg.Postgres.DSNFile
	// independently. Dir is the accounts store's configured directory.
	//
	// #853's third state, "memory" (no history.keyFile, so nothing on the
	// JSON path persists), is no longer reachable here: start-up refuses
	// without a key (#1202). It stays for completeness, not as a mode.
	persistenceInfo := api.PersistenceInfo{Backend: "postgres"}
	switch {
	case persistence.pool != nil:
		// Backend stays "postgres" -- #853 leaves that backend as-is; see
		// docs/decisions/event-retention.md's amendment for why.
	case persistence.key != nil:
		persistenceInfo.Backend = "file"
		if cfg.Auth.StorePath != "" {
			persistenceInfo.Dir = filepath.Dir(cfg.Auth.StorePath)
		}
	default:
		persistenceInfo.Backend = "memory"
		if cfg.Auth.StorePath != "" {
			persistenceInfo.Dir = filepath.Dir(cfg.Auth.StorePath)
		}
	}

	// Passkeys (#1250), gauntlet/passkey's relying party since #1202.
	// passkey.New turns the validated publicUrl setting into either a
	// usable WebAuthn relying party or the reason there isn't one;
	// internal/config has already warned the operator about the setting
	// itself (CFG-0100..CFG-0103), so an unusable value is not a startup
	// failure here -- passkeys simply report why they are off, which is
	// the design's "MikroView always boots" stance. An error return is a
	// different thing: it means the WebAuthn library rejected a
	// configuration this code believed was well-formed, which is a bug
	// rather than a bad setting, and booting past it would ship a
	// deployment whose passkeys are missing with nothing said.
	passkeyLog := logging.New("passkeys")
	relyingParty, err := newRelyingParty(cfg)
	if err != nil {
		passkeyLog.Error(fmt.Sprintf("building the WebAuthn relying party from publicUrl: %v", err))
		os.Exit(1)
	}
	switch relyingParty.Status() {
	case gauntlet.PasskeyStatusReady:
		passkeyLog.Info(fmt.Sprintf("passkeys on for %s (relying party %q)", relyingParty.Origin(), relyingParty.RPID()))
	default:
		// Said once, at boot, because the alternative is an operator
		// discovering it from an empty panel in the account menu.
		passkeyLog.Info(passkeysOffLine(relyingParty.Status(), relyingParty.StatusReason()))

		// Owner ruling: booting past this point with a passkey already
		// registered would be worse than saying nothing -- that account
		// has a credential sitting in its account menu that can never
		// complete a login while publicUrl stays in this state, and
		// nothing else would ever tell its owner that. Refused here,
		// naming both ways out, rather than left for someone to discover
		// as an unexplained sign-in failure.
		//
		// Only reachable from ordinary server start-up: -clear-second-
		// factor (runClearSecondFactor, above) os.Exits before this
		// function is even entered, and never constructs a relying party
		// itself, so the command this message points an operator at is
		// never caught by the refusal it exists to resolve.
		if msg := passkeyStartupRefusal(relyingParty.Status(), authStore.AnyPasskeysExist()); msg != "" {
			passkeyLog.Error(msg)
			os.Exit(1)
		}
	}

	loginLimiter, err := gauntlet.NewLoginLimiter(loginLimiterThreshold, loginLimiterWindow)
	if err != nil {
		authLog.Error(fmt.Sprintf("the login limiter: %v", err))
		os.Exit(1)
	}
	// Without a log the limiter drops what it has to report: a lockout
	// it could not save, and pressure on its capped map (#1202 review R4).
	loginLimiter.SetLog(authLog)
	ingestLimiter, err := gauntlet.NewLoginLimiter(ingestLimiterThreshold, ingestLimiterWindow)
	if err != nil {
		authLog.Error(fmt.Sprintf("the ingest limiter: %v", err))
		os.Exit(1)
	}
	sessionIdle, sessionCeiling := sessionLimits(cfg.Auth)

	srv := &api.Server{
		HomeNetworks:            cfg.Networks.Home,
		Store:                   st,
		History:                 hist,
		HistoryControl:          hist,
		Devices:                 devices,
		MACRegistry:             macRegistry,
		Setup:                   setupStore,
		Settings:                settingsStore,
		Hub:                     h,
		Reputation:              rep,
		NetClass:                nc,
		OUI:                     ouiRegistry,
		Flags:                   fs,
		Definitions:             definitions,
		Decommissions:           decommissions,
		DecommissionCleanWindow: cfg.Engine.DecommissionCleanWindow,
		Entities:                entityStore,
		Coverage:                coverageStore,
		Hosts:                   hostRegister,
		Baseline:                baselineRegister,
		SeenValues:              seenRegister,
		HostQuietAfter:          cfg.Baseline.HostQuietAfter,
		Naming:                  names,
		Rules:                   ru,
		Audit:                   auditStore,
		Droplist:                droplistStore,
		Prefs:                   prefsStore,
		AccountBackgrounds:      backgroundStore,
		Suggest:                 suggestStore,
		DefaultWatchPorts:       cfg.Flags.CriticalPorts,
		MatchLog:                matchLog,
		Learning:                eng,
		Evaluation:              eng,
		DeviceStaleAfter:        cfg.Flags.DeviceStaleAfter,
		Auth:                    authStore,
		Sessions:                gauntlet.NewSessionStore(sessionIdle, sessionCeiling),
		LoginLimiter:            loginLimiter,
		TrustedProxies:          trustedProxies,
		ClientIPHeader:          cfg.Listen.ClientIPHeader,
		UIAllow:                 uiAllow,
		Tokens:                  tokenStore,
		IngestLimiter:           ingestLimiter,
		RouterState:             routerState,
		Vault:                   routerBackupVault,
		BackupSlices:            routerBackupSlices,
		RouterBackupSwitch:      backups,
		RouterBackupNotifier:    routerBackupNotifier,
		SetupInstance: api.SetupInstance{
			TLSEnabled: cfg.TLS.Enabled,
			Hosts:      cfg.TLS.Hosts,
			SyslogPort: cfg.Listen.SyslogTLS,
			BackupPort: func() string {
				_, port := backups.State()
				return port
			},
			BackupKeyUnreadable: routerBackupKeyUnreadable,
			Candidates:          setupAddressCandidates(cfg.Listen.HTTP),
		},
		StartTime:             time.Now(),
		Version:               version,
		Geo:                   geo,
		ThirdPartyNotices:     thirdPartyNotices,
		ConfigProblems:        configProblems,
		Persistence:           persistenceInfo,
		ConfigUpgradeSettings: missingSettings,
		ConfigEditor:          newConfigEditor(configLog, persistence, cfg, configResult.ConfigPath),
	}

	// The live-check harness's two test hooks (#1063, #1064): a watch
	// clock it can move forward, and a reset that puts the instance back
	// to having seen nothing between scenarios.
	//
	// Read straight from the environment rather than through
	// internal/config, and so absent from docs/configuration.md, because
	// this is not an operator setting: a documented option is one somebody
	// eventually turns on. With it unset the routes are never registered
	// at all -- see internal/api/testhooks.go for the rest of the
	// reasoning.
	if os.Getenv("MV_TEST_HOOKS") == "1" {
		srv.TestHooks = true
		// The reset empties the definitions store outright, shipped rows
		// included, so the catalogue has to be laid down again -- the same
		// call every boot makes above, with the same settings and
		// defaults.
		srv.Reseed = func() error {
			return engine.SeedShippedDefinitions(definitions, detectorSeed, shippedDefaults)
		}
		logging.New("test-hooks").Warn("MV_TEST_HOOKS=1: the test-only routes POST /api/test/clock and POST /api/test/reset are registered. An admin can move this instance's clock forward -- the watch clock, and the one sign-in, lockouts and token expiry are judged by -- and erase every event, flag, match, pushed router table and definition it holds. This exists for the live-check harness -- never set it on a real deployment.")
	}

	// The gate (#1202, design record decision 3): gauntlet's HTTP layer
	// in front of every /api/ route, over the stores opened above.
	// Unusual sign-ins are held (ruling 22, #1446); nobody is mailed;
	// passkey-alone sign-in is off (ruling 9). The country comes from
	// MikroView's own country data (ruling 6), which answers nothing
	// until a source is loaded.
	g, err := srv.NewGate(api.GateOptions{
		SecureCookie: cfg.Auth.SecureCookie,
		AdminPasskey: adminPasskeyRule(cfg, relyingParty),
		Passkeys:     passkeysFor(relyingParty),
		OIDC:         oidcClient,
		OIDCState:    oidcState,
		OIDCPolicy:   oidcPolicy,
		SignIns:      signIns,
		Country:      geo.Country,
		Log:          logging.New("gate"),
	})
	if err != nil {
		authLog.Error(fmt.Sprintf("building the sign-in layer: %v", err))
		os.Exit(1)
	}
	srv.Gate = g
	// The common-password list's refresh (ruling 7) and the daily token
	// sweep (ruling 5), both tied to ctx so a shutdown stops them.
	go passwordList.Run(ctx)
	go runTokenSweep(ctx, g, tokensLog)

	// The range the memory control may move within, read from this
	// host's cgroup or RAM once, here, and never again while the process
	// runs -- see config.MaxMemoryCeiling for the headroom rule. The
	// figure in effect is passed alongside it so a deployment already
	// running a deliberately large budget (#244) is never told its own
	// current value is out of range.
	memoryBounds := config.MaxMemoryCeiling(storeMaxMemory)
	logging.New("store").Info(fmt.Sprintf(
		"event buffer: adjustable from %s to %s from Settings (%s)",
		memoryBounds.Min, memoryBounds.Max, memoryBoundsBasis(memoryBounds)))
	srv.InitMemory(storeMaxMemory, memoryBounds)
	// The router-backup vault's idle unlock closes on its own (#1120).
	// Same ticker-and-context shape as the periodic work above; it lives
	// here because the unlock state belongs to the server this starts.
	go srv.RunVaultUnlockExpiry(ctx, 0)

	rootMux := http.NewServeMux()
	rootMux.Handle("/api/", srv.Routes())
	if ui := frontendHandler(); ui != nil {
		rootMux.Handle("/", ui)
	}

	httpServer := &http.Server{
		Addr: cfg.Listen.HTTP,
		// HSTS is opt-in, not tied to tls.enabled alone: it commits a
		// browser to HTTPS-only for this exact host for the whole
		// max-age, which is a worse failure mode than usual for a
		// self-hosted appliance if the operator later changes hostname
		// or drops back to plain HTTP -- only worth that trade-off once
		// they've supplied their own real certificate (cfg.TLS.CertFile
		// set), not for the self-generated default every fresh install
		// starts with.
		// RestrictToAllowList wraps the whole root mux, not just the API:
		// ui.allow (#1287) has to be able to refuse the static UI too,
		// because a refusal is a plain 403 rather than a login page, and
		// /ca.crt -- one of the paths it exempts -- is registered on this
		// mux below. With ui.allow unset it passes everything through.
		// Recovery-code routes hash with Argon2id and can outlast the 15 s
		// WriteTimeout below on a busy host: they get 60 s (#1552).
		Handler: slowAuthWriteDeadline(securityHeaders(srv.RestrictToAllowList(rootMux), cfg.TLS.Enabled && cfg.TLS.CertFile != ""), 60*time.Second),
		// Bounds a slow client trickling headers/body in to tie up a
		// connection indefinitely (the WS listener, syslog listeners, and
		// hub already have their own backpressure/deadline handling --
		// this was the one place in the request path without any). None
		// of these continue to apply once /api/ws hijacks a connection:
		// the WS handler manages its own read/write deadlines from that
		// point on (see internal/api/ws.go), and Go's server stops
		// enforcing these on a connection once it's been hijacked.
		ReadHeaderTimeout: 10 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       120 * time.Second,
		// Routes Go's own internal server diagnostics (TLS handshake
		// errors from misbehaving clients, etc.) through the same
		// formatted/leveled output as everything mikroview logs itself,
		// rather than the stdlib default logger's unformatted stderr
		// lines being the one exception.
		// Translated and de-duplicated rather than passed straight
		// through -- see logging.HTTPErrorLog (#321/#322).
		ErrorLog: logging.HTTPErrorLog(logging.New("http")),
	}

	// TLS (on by default -- see internal/config.TLS's doc comment for
	// why, and the one documented reason to disable it). /ca.crt is
	// registered directly on rootMux, not routed through api.Server,
	// since it's not an API concern -- and only when mikroview generated
	// its own CA, never for an operator-supplied cert.
	//
	// The certificate is loaded whenever *either* the HTTPS listener or
	// syslog TLS (issue #188) needs one, not only when cfg.TLS.Enabled --
	// a deployment that disables mikroview's own HTTP TLS because its
	// own reverse proxy terminates TLS for real clients would otherwise
	// lose syslog ingest entirely once #189 removed the plaintext
	// fallback: RouterOS connects to the syslog port directly, never
	// through that proxy, so it needs a certificate to trust either way.
	tlsLog := logging.New("tls")
	scheme := "http"
	var cert tls.Certificate
	var certReloader *servertls.Reloader
	if cfg.TLS.Enabled || cfg.Listen.SyslogTLS != "" {
		tlsCfg := servertls.Config{
			CertFile:  cfg.TLS.CertFile,
			KeyFile:   cfg.TLS.KeyFile,
			Hosts:     cfg.TLS.Hosts,
			StorePath: cfg.TLS.StorePath,
		}
		c, caCertPEM, reusedCA, err := servertls.Load(tlsCfg)
		if err != nil {
			tlsLog.Error(err.Error())
			os.Exit(1)
		}
		cert = c
		// Both listeners read through this, so a renewal reaches the
		// syslog port as well as HTTPS -- see servertls.Reloader.
		certReloader = servertls.NewReloader(tlsCfg, cert)
		go watchForCertificateReload(ctx, certReloader, tlsLog, cfg.TLS.CertFile != "")
		if caCertPEM != nil {
			fingerprint := sha256.Sum256(cert.Certificate[0])
			// Reused and generated are different events with the same
			// consequence for the operator only in one direction: a
			// generated CA has to be trusted again by everything,
			// including the router. Saying "generated" for both (#535)
			// meant a deployment that really was regenerating on every
			// restart read exactly like one that never had.
			verb := "generated a local CA"
			if reusedCA {
				verb = "reusing the stored local CA"
			}
			tlsLog.Info(fmt.Sprintf("%s (leaf fingerprint %x) -- served at /ca.crt for your browser, reverse proxy, or router to trust", verb, fingerprint))
			rootMux.HandleFunc("GET /ca.crt", func(w http.ResponseWriter, r *http.Request) {
				// Recorded so the wizard can confirm the router reached
				// mikroview and took the CA -- the first step whose
				// success is otherwise invisible from this side (#320).
				clientIP := srv.ClientIP(r)
				setupStore.NoteCAFetch(clientIP, time.Now())
				// #436 step 3: the router's push script already fetches
				// this URL with `?ros=$[/system/resource get version]`
				// appended, so mikroview can learn the version at the
				// wizard's very first step rather than waiting for the
				// first authenticated push. Untrusted, unauthenticated
				// text -- /ca.crt is deliberately public -- so it is
				// validated before being kept anywhere, and used for
				// nothing but a fallback hint keyed on the request's
				// source address (routerState.VersionHint); a real push
				// always overrides it.
				if hint, ok := validRouterOSHint(r.URL.Query().Get("ros")); ok {
					routerState.NoteVersionHint(clientIP, hint, time.Now())
				}
				w.Header().Set("Content-Type", "application/x-pem-file")
				_, _ = w.Write(caCertPEM)
			})
		}
	}
	if cfg.TLS.Enabled {
		scheme = "https"
		// MinVersion pinned rather than left to the Go release that
		// built this binary, matching internal/syslog's TLS listener and
		// its reasoning: the implicit server default has shifted across
		// Go versions before, and what this listener will accept should
		// not depend on which toolchain produced it. This is the
		// listener carrying login credentials and session cookies, so if
		// either listener deserves the pin it is this one.
		//
		// Not a live vulnerability: probed on this repo's Go 1.26.5, the
		// unpinned config refused TLS 1.0 and 1.1 identically to the
		// pinned one. Two of #272's phase 2 reviewers raised the
		// asymmetry independently and one tested it rather than assuming
		// -- recorded so the pin reads as consistency, not as a fix for
		// something that was exploitable. See #282, #284.
		httpServer.TLSConfig = &tls.Config{
			// GetCertificate rather than a fixed Certificates list, so
			// SIGHUP swaps what this serves without a restart (#294
			// item 5).
			GetCertificate: certReloader.GetCertificate,
			MinVersion:     tls.VersionTLS12,
		}
		if cfg.Listen.HTTPRedirect != "" {
			redirectLog := logging.New("http-redirect")
			redirectServer := &http.Server{
				Addr: cfg.Listen.HTTPRedirect,
				// The only job here is bouncing a client that guessed
				// plain HTTP over to the real HTTPS listener -- strips
				// any port off the request's Host header and assumes
				// HTTPS is reachable on the browser-default 443 (see
				// Listen.HTTPRedirect's doc comment for when that
				// assumption doesn't hold).
				Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
					http.Redirect(w, r, httpsRedirectTarget(r, cfg.TLS.Hosts), http.StatusPermanentRedirect)
				}),
				ReadHeaderTimeout: 10 * time.Second,
				ErrorLog:          slog.NewLogLogger(redirectLog.Handler(), slog.LevelWarn),
			}
			joinOnShutdown(&shutdownWG, ctx, redirectServer.Shutdown)
			go func() {
				redirectLog.Info(fmt.Sprintf("redirecting plain HTTP on %s -> https", cfg.Listen.HTTPRedirect))
				if err := redirectServer.ListenAndServe(); err != nil && err != http.ErrServerClosed {
					redirectLog.Error(err.Error())
				}
			}()
		}
	} else {
		tlsLog.Warn(fmt.Sprintf("disabled (tls.enabled=false) -- MikroView is serving plain HTTP on %s. Safe ONLY if this listener is unreachable except from your own reverse proxy over an isolated network -- never expose this port to a LAN or the internet in this mode.", cfg.Listen.HTTP))
	}

	// Router-backup SFTP drop box (#394, #1361): backups above already
	// started it, or not, as the stored switch position (or a seeded
	// legacy config value) left it -- see newBackupRuntime. Nothing left
	// to do here; it is not an HTTPS/syslog concern and was never tied to
	// this block.

	joinOnShutdown(&shutdownWG, ctx, httpServer.Shutdown)

	syslogSummary := "syslog disabled (listen.syslogTls is empty)"
	if cfg.Listen.SyslogTLS != "" {
		syslogSummary = fmt.Sprintf("syslog tls on %s", cfg.Listen.SyslogTLS)
	}
	// A port already taken refuses the start, so both are bound first; then
	// the sign-in rows are re-sealed (#1807), the last thing that can refuse
	// it; then both are served. In between, a router or browser that connects
	// waits in the kernel's queue, no longer than the re-seal takes.
	bind := func(component, addr string) net.Listener {
		ln, err := net.Listen("tcp", addr)
		if err != nil {
			reportListenerFailure(logging.New(component), err, &listenFailed, stop)
			return nil
		}
		return ln
	}
	var syslogLn net.Listener
	if cfg.Listen.SyslogTLS != "" {
		syslogLn = bind("syslog-tls", cfg.Listen.SyslogTLS)
	}
	webLn := bind("http", httpServer.Addr)
	if ctx.Err() == nil {
		// An error once ctx has ended is a shutdown signal cutting it short,
		// not a refusal: the next start finishes it.
		if err := persistence.resealSignInRows(ctx); err != nil && ctx.Err() == nil {
			reportListenerFailure(logging.New("storage"), err, &listenFailed, stop)
		}
	}
	var serveErr error
	if ctx.Err() != nil {
		for _, ln := range []net.Listener{syslogLn, webLn} {
			if ln != nil {
				_ = ln.Close()
			}
		}
	} else {
		logging.New("mikroview").Info(fmt.Sprintf("%s on %s, %s", scheme, cfg.Listen.HTTP, syslogSummary))
		if syslogLn != nil {
			// RouterOS's remote-protocol=tls (issue #188), presenting the
			// same certificate loaded above -- started independently of
			// cfg.TLS.Enabled, see that block's comment for why.
			go func() {
				if err := syslog.ServeTLS(ctx, syslogLn, certReloader, raw); err != nil && ctx.Err() == nil {
					reportListenerFailure(logging.New("syslog-tls"), err, &listenFailed, stop)
				}
			}()
		}
		if cfg.TLS.Enabled {
			// One published port has to answer both a TLS client and a
			// browser given "host:8080", which tries http:// first -- see
			// internal/tlssniff (#325).
			serveErr = httpServer.ServeTLS(
				tlssniff.Listener(webLn, logging.New("http"), func(requested string) string {
					return samePortRedirectHost(requested, cfg.TLS.Hosts, webLn.Addr().String())
				}),
				"", "")
		} else {
			serveErr = httpServer.Serve(webLn)
		}
	}
	if serveErr != nil && serveErr != http.ErrServerClosed {
		reportListenerFailure(logging.New("http"), serveErr, &listenFailed, stop)
	}

	// ServeTLS/ListenAndServe unblocks as soon as Shutdown is *called*
	// (the moment the listener closes), not once it has finished
	// draining in-flight requests -- this Wait is what actually makes
	// httpServer.Shutdown (and the redirect server's, and the notify
	// dispatcher's shutdown-time flush) have returned by the time
	// control reaches here, closing the gap a previous version of this
	// comment wrongly assumed was already closed (issue #380 item 2).
	shutdownWG.Wait()

	// httpServer.Shutdown has now genuinely returned, so ingest and
	// every evaluation goroutine downstream of it have stopped
	// submitting new mutations. Flush every write-behind-backed store's
	// final dirty state now, within a bounded deadline, so a change
	// made right before shutdown is not silently dropped the way an
	// ordinary MinInterval-debounced write could be (issue #400).
	// Best-effort: each store already logs its own save failures, so a
	// Close error here is just the shutdown-budget case, worth one
	// line, not fatal.
	closeStoreOnShutdown(fs, macRegistry, ru, engineState, definitions, decommissions, hostRegister, baselineRegister, seenRegister)

	// One last snapshot, for the same reason and under the same budget
	// (#795). Ingest and evaluation have both stopped by now, so this
	// captures the state as it actually was at shutdown rather than as
	// it was at the last tick -- which is what makes a planned restart
	// lose nothing at all instead of up to snapshot.interval.
	writeFinalSnapshot(snapshotLog, snapshotWriter, snapshotShutdownBudget)

	// The retained history's last batch, for the same reason: ingest has
	// stopped, so this is everything that arrived since the last flush.
	// Losing it would cost a few minutes of the copy on disk, never the
	// events themselves -- but a planned restart should lose nothing.
	if err := hist.Close(); err != nil {
		logging.New("history").Warn("could not flush the retained event history at shutdown", "err", err)
	}
	// The sign-in history saves a few seconds behind; its last rows are
	// saved here, with nothing left that could add one.
	if err := signIns.Close(); err != nil {
		signInsLog.Warn(fmt.Sprintf("could not save the sign-in history at shutdown: %v", err))
	}

	// Everything above has now run -- stores drained, snapshot and
	// history flushed -- exactly as it would for an operator's signal.
	// Only now does a listener failure actually end the process (R7,
	// #1304): the nonzero exit still has to happen, so systemd, Docker
	// and anyone else watching the exit code see a crash as a crash, not
	// a clean stop.
	if listenFailed.Load() {
		os.Exit(1)
	}
}

// startOIDC builds the SSO client from cfg's oidc block, or leaves it off
// with the reason logged -- see the call site in main for the
// degrade-not-crash contract. Shared with setup-only mode (#1347), which
// turns SSO on only when the oidc block itself validated.
func startOIDC(ctx context.Context, cfg config.Config, authStore *gauntlet.Store) (*goidc.Client, *goidc.StateCodec, goidc.Policy) {
	var oidcClient *goidc.Client
	var oidcState *goidc.StateCodec
	oidcLog := logging.New("oidc")
	// Group-to-role mapping (RoleFromGroups) stays off: every SSO account
	// is provisioned as a user, as before (ruling 10, #1444).
	oidcPolicy := goidc.Policy{
		AllowedGroups:       cfg.OIDC.AllowedGroups,
		GroupsClaim:         cfg.OIDC.GroupsClaim,
		AllowedEmails:       cfg.OIDC.AllowedEmails,
		AllowedEmailDomains: cfg.OIDC.AllowedEmailDomains,
		RequiredClaims:      cfg.OIDC.RequiredClaims,
	}

	switch {
	case cfg.OIDC.IssuerURL == "":
		// Not configured -- no log line, same as every other disabled-
		// by-default optional integration (GeoIP, Reputation, Notify).
	case cfg.OIDC.PublicBaseURL == "":
		oidcLog.Error("oidc.issuerUrl is set but oidc.publicBaseUrl is not -- SSO login is unavailable until it's configured (see docs/configuration.md)")
	case cfg.OIDC.ClientID == "" || cfg.OIDC.ClientSecret == "":
		oidcLog.Error("oidc.issuerUrl is set but oidc.clientId, or the client secret (oidc.clientSecretFile or oidc.clientSecret), is not -- SSO login is unavailable until both are configured")
	case goidc.IsMultiTenantIssuer(cfg.OIDC.IssuerURL):
		// Refused outright, not warned about, and deliberately not
		// rescuable by configuration -- docs/decisions/multi-tenant-oidc.md
		// stands as it was before #1202: gauntlet would accept a shared
		// issuer once the policy pins its tenant, and MikroView does not
		// take that offer. Leaving SSO off is the fail-closed outcome;
		// local login is unaffected.
		oidcLog.Error(fmt.Sprintf(
			"%s is a multi-tenant provider and is not supported -- MikroView only supports self-hosted identity providers "+
				"(Authentik, Keycloak, Zitadel, or an Entra single-tenant issuer URL), where the issuer itself restricts who can "+
				"sign in. SSO login is unavailable; local login is unaffected. See docs/configuration.md",
			cfg.OIDC.IssuerURL))
	default:
		client, err := goidc.New(ctx, goidc.Config{
			IssuerURL:    cfg.OIDC.IssuerURL,
			ClientID:     cfg.OIDC.ClientID,
			ClientSecret: cfg.OIDC.ClientSecret,
			// PublicBaseURL, not a request's Host header -- see
			// config.OIDC.PublicBaseURL's doc comment for why deriving
			// this from client-influenced input would be a real
			// redirect_uri-confusion vulnerability.
			RedirectURL: strings.TrimRight(cfg.OIDC.PublicBaseURL, "/") + "/api/auth/oidc/callback",
			Scopes:      cfg.OIDC.Scopes,
			Policy:      oidcPolicy,
		})
		if err != nil {
			oidcLog.Error(fmt.Sprintf("%v (SSO login is unavailable)", err))
		} else if state, err := goidc.NewStateCodec(); err != nil {
			oidcLog.Error(fmt.Sprintf("%v (SSO login is unavailable)", err))
		} else {
			oidcClient, oidcState = client, state
			oidcLog.Info(ssoActiveLogLine(cfg.OIDC.IssuerURL, oidcPolicy))
			// "SSO is additive; keep a local admin" (#1252). Said out
			// loud at every start while it is untrue, because the day it
			// matters is the day the provider is down and nobody is
			// reading the docs. Not a refusal: turning SSO off here
			// would leave a deployment whose admin already signs in
			// through the provider with no way in at all, which is the
			// lock-out this rule exists to prevent.
			if authStore.Count() > 0 && !authStore.HasLocalAdmin() {
				oidcLog.Warn("no MikroView admin has a local password, so SSO is the only way in -- if the provider goes down, " +
					"signing in needs `mikroview -transfer-admin <username>` at the command line. See SECURITY.md, \"SSO is additive\"")
			}
		}
	}
	return oidcClient, oidcState, oidcPolicy
}

// frontendHandler is the embedded UI, served with staticCacheHeaders,
// or nil when the binary could not open it (logged). Shared with
// setup-only mode (#1347), which serves the same UI shell.
func frontendHandler() http.Handler {
	frontend, err := web.DistFS()
	if err != nil {
		logging.New("frontend").Warn(fmt.Sprintf("%v (serving API only)", err))
		return nil
	}
	// A binary can compile with an empty dist/ -- that is what the
	// committed .gitkeep is for -- and http.FileServer would then
	// answer / with a directory listing of that one placeholder,
	// which reads as a broken install rather than a build step that
	// was skipped. Say which it is, in the log and in the response
	// (#353). The API is mounted above and keeps working either way.
	//
	// Either way it goes out through staticCacheHeaders (#347), so
	// the "no frontend" page is itself revalidated rather than kept
	// by a browser after a proper build is deployed.
	ui := http.FileServer(http.FS(frontend))
	if !web.HasUI() {
		logging.New("frontend").Warn("no frontend was built into this binary (run `make build`) -- serving API only")
		ui = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "no frontend was built into this binary -- the API is available under /api/", http.StatusServiceUnavailable)
		})
	}
	return staticCacheHeaders(ui)
}

// closeStoreOnShutdown flushes every write-behind-backed store passed to
// it, in parallel (one slow backend must not delay the others) and
// under one shared deadline -- see persist.WriteBehind.Close. Each
// argument is a *T with a Close(context.Context) error method; a nil
// store (persistence never configured, or the caller has none to offer)
// is a safe no-op via that method's own nil-receiver contract.
func closeStoreOnShutdown(stores ...interface{ Close(context.Context) error }) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	log := logging.New("shutdown")
	var wg sync.WaitGroup
	for _, s := range stores {
		wg.Add(1)
		go func(s interface{ Close(context.Context) error }) {
			defer wg.Done()
			if err := s.Close(ctx); err != nil {
				log.Warn(fmt.Sprintf("flushing a store's final state on shutdown: %v", err))
			}
		}(s)
	}
	wg.Wait()
}

// runVersion backs the `-version` mode -- prints the build-time-stamped
// commit SHA (the `version` var above, "dev" for a plain local build)
// and nothing else, so `docker exec <container> mikroview -version`
// output is directly usable in a script without trimming a prefix.
func runVersion() int {
	fmt.Println(version)
	return 0
}

// runHealthcheck backs the `-healthcheck` mode used by the container's
// HEALTHCHECK (see Dockerfile). It hits the app's own /api/healthz over
// loopback and returns a process exit code, rather than opening any
// listeners itself.
// validateConfigExit* are the exit codes -validate-config reports.
// Distinct rather than a plain 0/1 because CI needs to tell "your config
// is imperfect" apart from "I couldn't read your config at all" -- the
// second is a broken pipeline, not a broken config.
const (
	validateConfigExitOK       = 0
	validateConfigExitProblems = 1
	validateConfigExitUnusable = 2
)

// runValidateConfig backs `mikroview -validate-config [-strict]`.
//
// Exits non-zero for warnings as well as fatals, which makes the checker
// deliberately stricter than the server: the server starts on a clamped
// default because losing all monitoring over a bad retention value would
// be worse, but a pipeline has no such excuse and should be told.
// -strict exists for the opposite preference and is currently a no-op
// flag reserved for it; see the issue.
//
// Deliberately offline. Nothing here dials the OIDC issuer, the SMTP
// host, or anything else -- a checker that reaches out to production
// from a build agent is a surprise, and an egress finding in its own
// right. Network checks belong behind their own explicit flag.
func runValidateConfig(args []string) int {
	path := os.Getenv("MIKROVIEW_CONFIG")

	cfg, result, err := config.LoadWithProblems(path, nil)
	if err != nil {
		// Either the file is unreadable/unparseable, or validation found
		// something fatal. Only the exit code distinguishes them, and
		// only when we can tell -- but a fatal gets the same block
		// treatment warnings do below, rather than one dense line with
		// the fix on the end.
		if len(result.Fatal) > 0 {
			fmt.Fprint(os.Stderr, config.Report(result.Fatal))
			fmt.Fprintf(os.Stderr, "\n%d problem(s). MikroView would refuse to start.\n", len(result.Fatal))
			return validateConfigExitProblems
		}
		fmt.Fprintf(os.Stderr, "%v\n", err)
		if strings.Contains(err.Error(), "invalid configuration") {
			return validateConfigExitProblems
		}
		return validateConfigExitUnusable
	}
	_ = args

	// A key is required to start (#1202, ruling 2), so a missing or
	// unusable one is a problem this command reports like any other
	// fatal, with the same CFG-0083 the server refuses with (#1202
	// review R14) -- not a clean bill of health for a config that will
	// not start.
	if _, err := retention.LoadKey(cfg.History.KeyFile); err != nil {
		fmt.Fprint(os.Stderr, config.Report([]config.Problem{config.KeyRequired(cfg.History.KeyFile, errors.Is(err, retention.ErrNoKey), err)}))
		fmt.Fprintf(os.Stderr, "\n1 problem(s). MikroView would refuse to start.\n")
		return validateConfigExitProblems
	}

	// #1218's item 4: the same "N new settings are available" list the
	// server itself would log on its next restart if this were an
	// upgrade, so it can be checked before one. Informational only --
	// never itself a reason for a non-zero exit, since every setting
	// here is optional by definition.
	if missing, mErr := config.MissingSettings(exampleConfigYAML, readRawConfigYAML(result.ConfigPath)); mErr != nil {
		fmt.Fprintf(os.Stderr, "checking for newly available settings: %v\n", mErr)
	} else if len(missing) > 0 {
		fmt.Printf("%d new setting(s) understood by this build are not set:\n", len(missing))
		for _, m := range missing {
			fmt.Printf("  %s\n", m.Key)
		}
		fmt.Println("  (see deploy/config.example.yaml, or Settings ▸ Upgrade once running, for the exact YAML to paste)")
	}

	fmt.Print(config.Report(result.Advice)) // never a reason to fail either

	if !result.HasProblems() {
		if result.ConfigPath == "" {
			// Names the path it looked at, not just the env var: with
			// #1243's app-folder default there are now two ways to
			// have no config file, and an operator who mounted the
			// folder needs to see which name MikroView expected.
			fmt.Printf("No config file (MIKROVIEW_CONFIG is empty and there is no %s) -- built-in defaults are valid.\n", config.DefaultConfigPath())
		} else {
			fmt.Printf("%s: no problems found.\n", result.ConfigPath)
		}
		return validateConfigExitOK
	}

	for _, p := range result.Warnings {
		fmt.Printf("warning  %s  %s: %s\n", p.Code, p.Key, p.Message)
		if p.Applied != "" {
			fmt.Printf("         using %s instead\n", p.Applied)
		}
		if p.Remediation != "" {
			fmt.Printf("         %s\n", p.Remediation)
		}
	}
	fmt.Printf("\n%d warning(s). MikroView would start, using the values shown above.\n", len(result.Warnings))
	return validateConfigExitProblems
}

// openRecoveryStoreForCLI opens the recovery-key store the gated CLI
// commands verify against.
// openRecoveryStoreForCLI resolves the same backend the server would, so
// the digests follow the accounts into Postgres (issue #172).
//
// The pepper stays a local file in both cases. That is the whole design:
// a database dump yields digests nothing can test, and this host yields a
// pepper with no digests to apply it to.
func openRecoveryStoreForCLI() (*recoverykeys.RecoveryStore, func(), error) {
	cfg, err := config.LoadWithoutSecretFiles(os.Getenv("MIKROVIEW_CONFIG"))
	if err != nil {
		return nil, nil, fmt.Errorf("config: %w", err)
	}
	if cfg.Auth.RecoveryKeysPath == "" && cfg.Postgres.DSNFile == "" {
		return nil, nil, fmt.Errorf("auth.recoveryKeysPath is not configured")
	}

	st, err := openStorageForCLI(cfg)
	if err != nil {
		return nil, nil, err
	}
	// Sealed under the key like the other auth stores (#1202, ruling 2):
	// a plaintext file an earlier keyless release wrote is refused, never
	// sealed in place (ruling 19). Every caller has already refused a
	// missing key (cliRequireKey).
	backend, err := st.authBackendFor(context.Background(), authStoreRecoveryKeys, cfg.Auth.RecoveryKeysPath)
	if err != nil {
		st.Close()
		return nil, nil, err
	}
	// A nil backend here means the path itself is unset (already checked
	// above). Checked anyway, loudly, because silently proceeding would
	// hand this recovery command an empty in-memory store, which looks
	// like a successful recovery while touching nothing on disk.
	if backend == nil && cfg.Auth.RecoveryKeysPath != "" {
		st.Close()
		return nil, nil, fmt.Errorf("the recovery-key store has no working backend -- check auth.recoveryKeysPath and the Postgres configuration")
	}
	store, err := recoverykeys.OpenRecoveryWithBackend(backend, cfg.Auth.RecoveryPepperPath)
	if err != nil {
		st.Close()
		return nil, nil, err
	}
	return store, st.Close, nil
}

// isContainerMainProcess reports whether this process is the container's
// entrypoint, whose stdout the log driver captures.
//
// PID 1 is the discriminator: `docker run` starts mikroview as PID 1 and
// logs its output, while `docker exec` starts it as an ordinary child and
// does not (measured against a real daemon, not assumed). On a host
// install PID 1 is the system's init, so this is false and printing is
// allowed, which is the behaviour we want there.
//
// It is a heuristic in one direction only: a container that wrapped
// mikroview in an init shim like tini would make this false while stdout
// is still logged. This project's image has no such shim, so the case
// cannot arise for the image we ship.
func isContainerMainProcess(pid int) bool { return pid == 1 }

// refuseIfContainerMainProcess stops a key-printing command before it
// does any work.
//
// Checked up front rather than at the point of printing: -transfer-admin
// and -recover-admin-account both change state before they have keys to
// show, and refusing halfway leaves the operator having done the
// dangerous half of an operation they were told they could not do.
func refuseIfContainerMainProcess(cmd string) error {
	if !isContainerMainProcess(os.Getpid()) {
		return nil
	}
	return containerMainProcessRefusal(cmd)
}

// containerMainProcessRefusal is split out so the wording can be tested
// without forking a PID-1 process. The wording is the load-bearing part:
// an operator told "no" and not told what to run instead reaches for
// whatever works, which is the thing that was just refused.
func containerMainProcessRefusal(cmd string) error {
	return fmt.Errorf("refusing to run %s as the container's main process, because everything it "+
		"prints -- including your recovery keys -- goes into the container log, which is kept on "+
		"disk and is usually shipped off the host. Run it with 'docker compose exec', not "+
		"'docker compose run': exec output is not captured by the log driver", cmd)
}

// printRecoveryKeys shows a freshly generated set, once.
//
// Straight to stdout, with no file in between. Writing them to a file
// first was tried and was worse: the operator has to read the file to
// use it, so the keys end up on a terminal regardless, and the file adds
// an exposure the terminal does not have -- plaintext keys sitting on
// the data volume, included in any backup taken during that window, and
// left behind entirely if the process is killed before it can clean up.
// It moved the problem and charged a disk copy for it.
//
// What actually matters is which stream this is. In a container, stdout
// is the container log; under `docker exec` it is the operator's own
// terminal and nothing else. refuseIfContainerMainProcess enforces that
// distinction before any of this runs.
func printRecoveryKeys(keys []string) {
	fmt.Println()
	fmt.Println("Recovery keys -- shown once, and never again:")
	fmt.Println()
	for _, k := range keys {
		fmt.Printf("    %s\n", k)
	}
	fmt.Println()
	fmt.Println("Store these somewhere safe, such as a password manager. Any one of")
	fmt.Println("them works; using one replaces all three.")
	fmt.Println()
}

// confirmSaved is the acknowledgement gate. Nothing rotates until the
// operator says they have the new keys -- otherwise a successful
// recovery whose output was lost leaves zero valid keys behind.
func confirmSaved() bool {
	fmt.Print("Type 'saved' once you have stored them: ")
	var answer string
	if _, err := fmt.Scanln(&answer); err != nil {
		return false
	}
	return strings.EqualFold(strings.TrimSpace(answer), "saved")
}

// forceFlag reports whether args carry the mode option -force. It is
// parsed with the flag package, so -force, --force and -force=true all
// work; other arguments (the path) are left to firstNonFlag.
func forceFlag(args []string) bool {
	for _, a := range args {
		if a == "" || a[0] != '-' {
			continue
		}
		fs := flag.NewFlagSet("mode", flag.ContinueOnError)
		fs.SetOutput(io.Discard)
		force := fs.Bool("force", false, "")
		if fs.Parse([]string{a}) == nil && *force {
			return true
		}
	}
	return false
}

// runGenerateRecoveryKeys backs `-generate-recovery-keys`.
//
// A one-time backfill for deployments predating recovery keys, not a
// regeneration tool. It refuses once keys exist: otherwise anyone with
// host access mints a fresh set and satisfies the very gate they were
// meant to be stopped by. Rotation happens automatically after each use.
func runGenerateRecoveryKeys(args []string) int {
	logger := logging.New("recovery-keys")
	if err := refuseIfContainerMainProcess("-generate-recovery-keys"); err != nil {
		logger.Error(err.Error())
		return 1
	}
	if !cliRequireKey(logger, "-generate-recovery-keys") {
		return 1
	}
	store, closeStorage, err := openRecoveryStoreForCLI()
	if err != nil {
		logger.Error(err.Error())
		return 1
	}
	defer closeStorage()

	keys, err := store.Generate()
	if err != nil {
		logger.Error(err.Error())
		return 1
	}
	printRecoveryKeys(keys)
	if !confirmSaved() {
		logger.Error("not confirmed -- no keys were stored, nothing has changed")
		return 1
	}
	if err := store.Commit(); err != nil {
		logger.Error(fmt.Sprintf("storing recovery keys: %v", err))
		return 1
	}
	logger.Info("recovery keys stored")
	return 0
}

// runTransferAdmin backs `-transfer-admin <username>`.
//
// CLI-only and recovery-key gated on purpose. If an authenticated admin
// could transfer the role from the web UI, anyone reaching that session
// -- a compromised identity-provider account, a stolen cookie -- could
// grant themselves durable ownership and demote the real admin out of
// their own deployment. Requiring host access plus a recovery key means
// an IdP compromise buys the ability to log in, and nothing more.
func runTransferAdmin(args []string) int {
	logger := logging.New("transfer-admin")
	if err := refuseIfContainerMainProcess("-transfer-admin"); err != nil {
		logger.Error(err.Error())
		return 1
	}
	if !cliRequireKey(logger, "-transfer-admin") {
		return 1
	}

	// The username is optional. Someone locked out of the UI often can't
	// look up the exact spelling of a colleague's account, and guessing
	// at 3am is a bad place to be -- so with no argument this offers a
	// list to pick from. Supplying one keeps the flow scriptable.
	var target string
	if len(args) > 0 && !strings.HasPrefix(args[0], "-") {
		target = args[0]
	}

	recovery, closeStorage, err := openRecoveryStoreForCLI()
	if err != nil {
		logger.Error(err.Error())
		return 1
	}
	defer closeStorage()
	store, closeAuth, err := openAuthStoreForCLI("-transfer-admin")
	if err != nil {
		logger.Error(err.Error())
		return 1
	}
	defer closeAuth()

	current := store.Admin()
	if current == nil {
		logger.Error("this deployment has no admin account -- nothing to transfer")
		return 1
	}
	// The key is asked for BEFORE any account is named or listed, so
	// nothing about who holds an account is disclosed to someone without
	// one. That reordering is only affordable because Redeem below
	// prepares a rotation without persisting it -- see its call.
	//
	// This comment described the intent and the code did the opposite:
	// the current admin's username was printed here, above this line,
	// before the key was ever asked for. So anyone able to run the
	// binary learned who the admin is by starting the command and
	// pressing Ctrl-C. Flagged as an Uncertain lead on #267 and passed
	// to the security track as out of that audit's scope, where it was
	// not picked up -- it fell between the two.
	key, err := readRecoveryKey()
	if err != nil {
		logger.Error(err.Error())
		return 1
	}

	// Redeem verifies the key and prepares a replacement set, but does
	// not persist the rotation -- that waits for Commit at the end. So
	// abandoning this command after seeing the list below costs nothing:
	// the existing keys stay valid, and no key has been spent.
	fresh, err := recovery.Redeem(key)
	if err != nil {
		// Deliberately one message for a wrong key and a corrupt store:
		// the distinction is only useful to someone probing.
		logger.Error(err.Error())
		return 1
	}

	// Several admins: there is no one admin to hand over from, and
	// gauntlet refuses rather than demote one nobody named
	// (ErrSeveralAdmins). Its advice -- change each account's role --
	// is a web UI action, so say how to reach it from here (#1202
	// review R15). After the key, like everything else that describes
	// the accounts.
	if admins := store.Admins(); len(admins) > 1 {
		logger.Error(severalAdminsAdvice(len(admins), current.Username))
		fmt.Println("\nNothing was changed, and your recovery keys are unchanged.")
		return 1
	}

	// Now that the key has been proven, naming the account is fine --
	// and still useful, since the operator is about to choose what to
	// transfer it to.
	fmt.Printf("Admin is currently %q.\n", current.Username)

	next, code := resolveTransferTarget(store, current, target)
	if next == nil {
		// Nothing was written, and no key was consumed -- Commit never
		// ran. Said out loud so an operator who backed out isn't left
		// wondering whether they just burned a key.
		fmt.Println("\nNothing was changed, and your recovery keys are unchanged.")
		return code
	}
	target = next.Username

	// Stated before the transfer, not after: an SSO-only admin cannot be
	// recovered by -recover-admin-account, by design, so the operator
	// needs this while they can still back out.
	if !next.LocalPassword() {
		fmt.Println()
		fmt.Printf("WARNING: %q signs in through your identity provider and has no local\n", next.Username)
		fmt.Println("password. After this transfer, admin recovery goes through your identity")
		fmt.Println("provider -- MikroView will not be able to recover that account itself.")
		fmt.Println()
		if !confirmYes(fmt.Sprintf("Transfer admin to %q anyway?", next.Username)) {
			fmt.Println("Nothing was changed, and your recovery keys are unchanged.")
			return 1
		}
	}

	from, to, err := store.TransferAdmin(target, time.Now())
	if errors.Is(err, gauntlet.ErrSeveralAdmins) {
		// Another admin appeared since the check above.
		logger.Error("transfer failed, no keys were consumed: " + severalAdminsAdvice(len(store.Admins()), current.Username))
		return 1
	}
	if err != nil {
		logger.Error(fmt.Sprintf("transfer failed, no keys were consumed: %v", err))
		return 1
	}

	printRecoveryKeys(fresh)
	if !confirmSaved() {
		// The transfer stands; only the rotation is abandoned, leaving
		// the previous keys valid. Better than rotating into a set the
		// operator never captured.
		logger.Warn(fmt.Sprintf("admin transferred from %s to %s, but the new keys were not confirmed -- "+
			"your previous recovery keys remain valid", logging.Printable(from.Username), logging.Printable(to.Username)))
		return 1
	}
	if err := recovery.Commit(); err != nil {
		logger.Warn(fmt.Sprintf("admin transferred from %s to %s, but storing the new keys failed: %v -- "+
			"your previous recovery keys remain valid", logging.Printable(from.Username), logging.Printable(to.Username), err))
		return 1
	}
	logger.Info(fmt.Sprintf("admin transferred from %s to %s", logging.Printable(from.Username), logging.Printable(to.Username)))
	return 0
}

// severalAdminsAdvice is -transfer-admin's answer on a deployment with
// more than one admin, in steps an operator at the command line can
// follow: roles are changed in the web UI by any admin, and if none can
// sign in, -recover-admin-account gets one back in first. firstAdmin is
// the account that command resets (gauntlet's Store.Admin, the first
// admin by username).
func severalAdminsAdvice(n int, firstAdmin string) string {
	return fmt.Sprintf("this deployment has %d admin accounts, so there is no single admin to hand over from -- "+
		"-transfer-admin is for a deployment with one. Sign in to the web UI as any admin and change the roles in "+
		"the Users group of Settings instead. If no admin can sign in, run -recover-admin-account first: it resets the password "+
		"of %q, who can then sign in and change them", n, logging.Printable(firstAdmin))
}

// runClearSecondFactor backs `-clear-second-factor <username>` -- the way
// back in for an admin who has lost every second factor on the account
// (phone holding the authenticator app, passkeys, or both), mirroring
// what -recover-admin-account is for a lost password (issue #1249,
// widened to passkeys by #1250). It is the "I lost everything" command:
// one recovery-key-gated clear of whatever the account has, not a
// per-factor tool, so there is no passkey-only variant of it.
//
// No web route can do this job. DELETE /api/auth/totp and the passkey
// delete route require the caller's current password, which is exactly
// what a session that also lost its second factor cannot always be
// assumed to have handy, and DELETE /api/auth/users/{id}/totp -- the
// admin's own "clear someone else's factor" button in the Users group --
// explicitly refuses the caller's own account, which keeps a lone admin
// out of that route entirely. Between them there is no route back in for an admin locked
// out of their own factors, which is what this command is for.
//
// Unlike -recover-admin-account, this is not limited to the admin
// account. Losing a second factor is not a privilege escalation the way
// a lost admin password is -- clearing an ordinary user's factors grants
// nothing beyond what their password already does -- so there is no
// equivalent reason to narrow the target, and narrowing it would leave
// every non-admin user with a lost phone or passkey and no way back in
// at all (the admin-clear route needs the admin to still be signed in to
// use it; a user locked out of their own account has no session to reach
// it from).
//
// Follows -recover-admin-account's shape in every other respect: CLI
// only, host access plus a recovery key, every use rotates the keys
// (openRecoveryStoreForCLI/Redeem/Commit), and stdout is refused as the
// container's main process before anything runs, because that stream is
// where the rotated keys are about to be printed.
func runClearSecondFactor(args []string) int {
	logger := logging.New("clear-second-factor")
	if err := refuseIfContainerMainProcess("-clear-second-factor"); err != nil {
		logger.Error(err.Error())
		return 1
	}
	if !cliRequireKey(logger, "-clear-second-factor") {
		return 1
	}

	// The username is required, unlike -transfer-admin's optional
	// numbered list: there is no small, well-known set of accounts to
	// offer a choice from here (transfer only ever chooses among the
	// handful of accounts that could plausibly become admin), and an
	// operator reaching for this command already knows whose factors are
	// lost. Exit code 2 for a usage mistake, matching -backup, -restore
	// and -migrate-data -- distinct from 1, which is everything that got
	// as far as actually trying and failed.
	target, ok := firstNonFlag(args)
	if !ok {
		logger.Error("usage: mikroview -clear-second-factor <username>")
		return 2
	}

	recovery, closeStorage, err := openRecoveryStoreForCLI()
	if err != nil {
		logger.Error(err.Error())
		return 1
	}
	defer closeStorage()
	store, closeAuth, err := openAuthStoreForCLI("-clear-second-factor")
	if err != nil {
		logger.Error(err.Error())
		return 1
	}
	defer closeAuth()

	// The key is asked for before the username is looked up -- the same
	// ordering -transfer-admin had to be fixed into (#267): resolving the
	// account first would let anyone able to run the binary learn
	// whether a given username exists before proving they hold a key.
	key, err := readRecoveryKey()
	if err != nil {
		logger.Error(err.Error())
		return 1
	}

	// Redeem verifies the key and prepares a replacement set without
	// persisting the rotation -- Commit below does that, once the
	// operator confirms they captured the new keys. So an unknown
	// username below costs nothing: the previous keys stay valid because
	// Commit never runs.
	fresh, err := recovery.Redeem(key)
	if err != nil {
		// One message for a wrong key and for a corrupt store: the
		// difference is only useful to someone probing.
		logger.Error(err.Error())
		return 1
	}

	user, ok := store.ByUsername(target)
	if !ok {
		logger.Error(fmt.Sprintf("no such account: %s -- nothing was changed, and your recovery keys are unchanged",
			logging.Printable(target)))
		return 1
	}

	// A factor that is already off, or was never carried past enrolment,
	// is reported rather than treated as a failure the operator has to
	// interpret. Whoever is running this because their phone is lost has
	// no way to know in advance which case they are in, and finding out
	// here is not a mistake on their part. The key was already redeemed
	// above, so the rest of this command -- printing and confirming the
	// rotated keys -- proceeds exactly as it would if there had been
	// something to clear.
	//
	// #1250: an account can hold an authenticator app, passkeys, both or
	// neither, so there are four honest shapes for outcome rather than
	// two -- read off user, the pre-clear record ByUsername returned
	// above (unlike List, it does not blank Passkeys, so this is real
	// state, not a zeroed copy). ClearAllSecondFactors clears both kinds
	// and the shared recovery codes in one write regardless of which
	// kind was actually present, so a "nothing to clear" account never
	// reaches the store call at all -- there is nothing for it to do.
	//
	// outcome is what actually happened, in prose -- built once and
	// reused across the terminal message and every log line below it, so
	// the "nothing was there" case reads honestly everywhere instead of
	// only on stdout. Written as a past-tense clause with no leading
	// subject, so it composes into "<outcome>, but ..." and "<outcome>,
	// recovery keys rotated" without repeating itself.
	hadTOTP := user.HasActiveTOTP()
	hadPasskeys := len(user.Passkeys) > 0

	var outcome string
	switch {
	case hadTOTP && hadPasskeys:
		if err := store.ClearAllSecondFactors(user.ID); err != nil {
			logger.Error(fmt.Sprintf("clearing the factors failed, no keys were consumed: %v", err))
			return 1
		}
		outcome = fmt.Sprintf("authenticator-app factor and passkeys for %s cleared, along with their recovery codes", logging.Printable(user.Username))
	case hadTOTP:
		if err := store.ClearAllSecondFactors(user.ID); err != nil {
			logger.Error(fmt.Sprintf("clearing the factor failed, no keys were consumed: %v", err))
			return 1
		}
		outcome = fmt.Sprintf("authenticator-app factor for %s cleared, along with its recovery codes", logging.Printable(user.Username))
	case hadPasskeys:
		if err := store.ClearAllSecondFactors(user.ID); err != nil {
			logger.Error(fmt.Sprintf("clearing the passkeys failed, no keys were consumed: %v", err))
			return 1
		}
		outcome = fmt.Sprintf("passkeys for %s cleared, along with their recovery codes", logging.Printable(user.Username))
	default:
		outcome = fmt.Sprintf("%s had no active second factor -- nothing to clear", logging.Printable(user.Username))
	}
	fmt.Println(outcome + ".")
	// Whatever there was to clear: an account that signs in with a
	// password alone, or through the identity provider alone, is held from
	// an unknown browser too, and this command is its way back in (#1446).
	if err := forgetKnownBrowsers(store, user); err != nil {
		logger.Error(fmt.Sprintf("%s, but %v -- no key was consumed; run this command again", outcome, err))
		return 1
	}

	// Past this point the outcome above already stands, cleared or not.
	// Every remaining failure leaves the previous keys valid and says
	// so -- rotating into a set the operator never captured is the one
	// outcome worse than not rotating at all.
	printRecoveryKeys(fresh)
	if !confirmSaved() {
		logger.Warn(fmt.Sprintf("%s, but the new keys were not confirmed -- your previous recovery keys remain valid", outcome))
		return 1
	}
	if err := recovery.Commit(); err != nil {
		logger.Warn(fmt.Sprintf("%s, but storing the new keys failed: %v -- your previous recovery keys remain valid", outcome, err))
		return 1
	}
	logger.Info(fmt.Sprintf("%s, recovery keys rotated", outcome))
	return 0
}

// healthcheckTimeout is how long the container's healthcheck waits for an
// answer. It has to stay under the 5 s the Dockerfile's HEALTHCHECK allows,
// so that a slow server is reported here rather than killed by Docker.
const healthcheckTimeout = 3 * time.Second

func runHealthcheck(timeout time.Duration) int {
	logger := logging.New("healthcheck")
	cfg, err := config.LoadWithoutSecretFiles(os.Getenv("MIKROVIEW_CONFIG"))
	if err != nil {
		logger.Error(fmt.Sprintf("loading config: %v", err))
		return 1
	}
	addr := cfg.Listen.HTTP
	if strings.HasPrefix(addr, ":") {
		addr = "127.0.0.1" + addr
	}
	scheme := "http"
	client := http.Client{Timeout: timeout}
	if cfg.TLS.Enabled {
		scheme = "https"
		// Checking itself, from inside the same container -- there's no
		// trust boundary being crossed by skipping verification of its
		// own (possibly self-signed) certificate here.
		//
		// Trusting the certificate properly instead was considered and
		// rejected: it would make the container's health depend on the
		// cert naming the loopback address it is reached on, and a
		// mismatch would fail the healthcheck and have Docker restart a
		// process that is actually fine.
		// #nosec G402 -- loopback to this same process, over a certificate it generated itself.
		client.Transport = &http.Transport{TLSClientConfig: &tls.Config{InsecureSkipVerify: true, MinVersion: tls.VersionTLS12}}
	}
	resp, err := client.Get(scheme + "://" + addr + "/api/healthz")
	if err != nil {
		logger.Error(err.Error())
		return 1
	}
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusOK {
		logger.Error(fmt.Sprintf("unexpected status %d", resp.StatusCode))
		return 1
	}
	return 0
}

// openAuthStoreForCLI is shared by the account-management CLI commands.
// They need a real, persisted gauntlet.Store -- an ephemeral one would let
// -recover-admin-account report success over a password that vanishes on
// the next restart.
//
// It resolves the same backend the server would, so these work against
// Postgres as well as the JSON files. They used to refuse outright on a
// Postgres deployment, which left it with no way to transfer or recover
// admin at all: those two operations cannot go through the web UI (a
// compromised session must not be able to grant itself admin) and cannot
// go through an identity provider (an IdP account is a login, not an
// authorisation to escalate). CLI is the only route, so it has to work
// in every deployment shape.
func openAuthStoreForCLI(cmd string) (*gauntlet.Store, func(), error) {
	cfg, err := config.LoadWithoutSecretFiles(os.Getenv("MIKROVIEW_CONFIG"))
	if err != nil {
		return nil, nil, fmt.Errorf("config: %w", err)
	}
	if cfg.Auth.StorePath == "" && cfg.Postgres.DSNFile == "" {
		return nil, nil, fmt.Errorf("auth.storePath is not configured -- %s has nothing persisted to work with", cmd)
	}

	st, err := openStorageForCLI(cfg)
	if err != nil {
		return nil, nil, err
	}
	// The same sealed backend the server opens (authBackendFor), so a
	// plaintext or damaged document refuses here too, rather than
	// reading as empty.
	backend, err := st.authBackendFor(context.Background(), authStoreAccounts, cfg.Auth.StorePath)
	if err != nil {
		st.Close()
		return nil, nil, err
	}
	// A nil backend means auth.storePath is empty (already checked
	// above). Checked anyway, loudly: silent proceeding would hand this
	// command an empty in-memory accounts store, which looks like a
	// working recovery/transfer while touching nothing that survives the
	// next restart.
	if backend == nil {
		st.Close()
		return nil, nil, fmt.Errorf("the accounts store has no working backend -- check auth.storePath and the Postgres configuration for %s", cmd)
	}
	// quietStoreOptions: on an empty store this process would otherwise
	// announce a setup code of its own, which the running server does
	// not know and would refuse (#1415, gauntlet ADR-0003 decision 6).
	store, err := gauntlet.OpenStore(backend, quietStoreOptionsFor(cfg))
	if err != nil {
		st.Close()
		return nil, nil, err
	}
	return store, st.Close, nil
}

// openMatchLog is the start-up seam for opening the file-backed match log
// (#1533). A file that is not a match log comes back as a
// *persist.StartupError wrapping matchlog.ErrNotAMatchLog.
var openMatchLog = func(path string, capacity int, key *retention.Key) (*matchlog.FileStore, error) {
	ml, err := matchlog.Open(path, capacity, key)
	if errors.Is(err, matchlog.ErrNotAMatchLog) {
		return nil, &persist.StartupError{Store: "the match log", Location: "file " + path, Err: err}
	}
	return ml, err
}

// mustOpenStore is main()'s boot-sequence policy for every persisted
// store's OpenWithBackend/OpenSettingsStoreWithBackend call (issue
// #378): err is nil for both "persistence not configured" and "no
// document written yet" (a real fresh install), and non-nil exactly
// when a document exists but could not be loaded or parsed -- see
// internal/persist.Open, which every one of those constructors now
// funnels through.
//
// That second case is refused outright rather than logged and
// continued. The store returned on that path used to keep its live
// backend attached (see #378): the process ran with near-empty
// in-memory state and a warning claiming "in-memory-only," and the next
// persist call silently overwrote the operator's actual on-disk
// document with that near-empty state. Every OpenWithBackend now
// returns (nil, err) instead, so there is no half-built store left to
// fall through with -- refusing to start is the only option left, and
// the error's own message (built by persist.StartupError) already names
// the store, its location, the cause, and the remedy: restore from a
// backup, or deliberately move the document aside to start fresh.
// log is the exact logger the call site already built for this store,
// so the message keeps that store's own component tag.
func mustOpenStore(log *slog.Logger, err error) {
	if err == nil {
		return
	}
	log.Error(err.Error())
	os.Exit(1)
}

// runRecoverAdminAccount backs `-recover-admin-account` -- the way back
// in when the admin cannot sign in.
//
// Two deliberate narrowings from the `-recover-admin-account` it replaces.
//
// It recovers the admin account only. The old command could rewrite any
// account's password from host access alone, which made every user
// account a route to a working login; other accounts are the admin's to
// manage from the UI, where the action is authenticated and logged.
//
// It requires a recovery key. Host access alone is no longer sufficient,
// so a lower-privileged local account or a container exec that can run
// the binary but cannot read the key file gets nowhere -- and neither
// does someone holding a stolen backup, since the pepper is not in it.
//
// The new password is prompted for twice, without echo, rather than
// taken as an argument or env var, so it never reaches shell history,
// process args, or `docker inspect`. SetPassword records
// PasswordChangedAt, which invalidates every session issued before the
// recovery -- a stolen cookie must not survive it.
func runRecoverAdminAccount(args []string) int {
	logger := logging.New("recover-admin-account")
	if err := refuseIfContainerMainProcess("-recover-admin-account"); err != nil {
		logger.Error(err.Error())
		return 1
	}
	if !cliRequireKey(logger, "-recover-admin-account") {
		return 1
	}

	recovery, closeStorage, err := openRecoveryStoreForCLI()
	if err != nil {
		logger.Error(err.Error())
		return 1
	}
	defer closeStorage()
	store, closeAuth, err := openAuthStoreForCLI("-recover-admin-account")
	if err != nil {
		logger.Error(err.Error())
		return 1
	}
	defer closeAuth()

	admin := store.Admin()
	if admin == nil {
		logger.Error("this deployment has no admin account -- nothing to recover")
		return 1
	}
	// Checked before anything is prompted for. mikroview does not hold
	// the credential for an SSO-only admin, so there is nothing here to
	// reset; sending the operator to their identity provider immediately
	// beats letting them type a recovery key and a new password first
	// and only then learning it was never going to work.
	if !admin.LocalPassword() {
		logger.Error(fmt.Sprintf("%q signs in through your identity provider and has no local password "+
			"-- MikroView cannot recover it. Reset it at your identity provider, or use "+
			"-transfer-admin to move admin to an account that does have one", logging.Printable(admin.Username)))
		return 1
	}

	// Named before the key is asked for, unlike -transfer-admin, and
	// deliberately so rather than by oversight: the SSO-only check just
	// above already has to name the account to explain why this command
	// cannot help, so withholding it here would buy nothing. The
	// operator also needs to know which account they are about to reset
	// before typing a key and a new password for it.
	fmt.Printf("Recover the admin account %q.\n", admin.Username)
	key, err := readRecoveryKey()
	if err != nil {
		logger.Error(err.Error())
		return 1
	}

	// Redeem verifies the key and prepares a replacement set without
	// persisting the rotation -- Commit below does that, once the
	// operator confirms they captured the new keys.
	fresh, err := recovery.Redeem(key)
	if err != nil {
		// One message for a wrong key and for a corrupt store: the
		// difference is only useful to someone probing.
		logger.Error(err.Error())
		return 1
	}

	password, err := readPasswordTwice()
	if err != nil {
		logger.Error(fmt.Sprintf("%v -- no key was consumed, nothing has changed", err))
		return 1
	}
	if err := store.SetPassword(admin.Username, password, time.Now()); err != nil {
		logger.Error(fmt.Sprintf("%v -- no key was consumed, nothing has changed", err))
		return 1
	}
	fmt.Printf("Password for %q updated. Existing sessions for that account are now invalid.\n", admin.Username)
	// A recovered admin signs in straight away: a sign-in disabled by
	// failed attempts -- quite likely what brought the operator here --
	// is lifted, with the lockout and its count (#1202 review R3). This
	// process holds no limiter, so the store's own UnlockLogin is the
	// one to call; the running server's limiter forgets its in-memory
	// count at its next restart.
	if err := store.UnlockLogin(admin.ID); err != nil {
		logger.Error(fmt.Sprintf("the password was changed, but lifting the disabled sign-in failed: %v -- "+
			"no key was consumed; the disable lifts itself %s after it began, or run this command again", err, gauntlet.LoginDisableDuration))
		return 1
	}
	// Nor is the recovered admin held for an unknown browser: with no
	// usable passkey and another admin on the books there would be no
	// escape code either (#1446).
	if err := forgetKnownBrowsers(store, admin); err != nil {
		logger.Error(fmt.Sprintf("the password was changed, but %v -- no key was consumed; run this command again", err))
		return 1
	}

	// Past this point the recovery itself has succeeded. Every remaining
	// failure leaves the previous keys valid and says so -- rotating
	// into a set the operator never captured is the one outcome worse
	// than not rotating at all.
	printRecoveryKeys(fresh)
	if !confirmSaved() {
		logger.Warn("admin account recovered, but the new keys were not confirmed -- " +
			"your previous recovery keys remain valid")
		return 1
	}
	if err := recovery.Commit(); err != nil {
		logger.Warn(fmt.Sprintf("admin account recovered, but storing the new keys failed: %v -- "+
			"your previous recovery keys remain valid", err))
		return 1
	}
	logger.Info("admin account recovered, recovery keys rotated")
	return 0
}

// forgetKnownBrowsers forgets the browsers and countries user signs in
// from, with any held sign-in and allowance, so that the next sign-in is
// not held, and says so on stdout. Both recovery commands end with it.
func forgetKnownBrowsers(store *gauntlet.Store, user *gauntlet.User) error {
	if err := store.ClearKnownBrowsers(user.ID); err != nil {
		return fmt.Errorf("forgetting the remembered browsers failed: %w", err)
	}
	fmt.Printf("Remembered browsers for %q forgotten: the next sign-in from any browser is not held.\n", user.Username)
	return nil
}

// forgetAllKnownBrowsers is forgetKnownBrowsers for every account in store,
// without a line for each (#1832). done is how many of total were covered,
// whether or not they remembered anything. Each account is saved on its own,
// so an error leaves whole accounts done and whole accounts not, and running
// it again finishes the job.
func forgetAllKnownBrowsers(store *gauntlet.Store) (done, total int, err error) {
	users := store.List()
	for _, u := range users {
		// An account a running server deleted meanwhile has nothing left
		// to forget.
		if err := store.ClearKnownBrowsers(u.ID); err != nil && !errors.Is(err, gauntlet.ErrUserNotFound) {
			return done, len(users), fmt.Errorf("forgetting the remembered browsers failed: %w", err)
		}
		done++
	}
	return done, len(users), nil
}

// runForgetBrowsers backs `-forget-browsers`, for an older copy of the data
// put back by hand: the files, or a pg_dump (#1832). Such a copy does not
// know the browser cookies issued after it was made, so every admin's next
// sign-in could be held, with nobody able to let another in. -restore does
// the same by itself; MikroView cannot tell when a copy was put back by hand.
//
// Host access is the only gate. A recovery key is not asked for, because the
// command lets nobody in: passwords and second factors are still checked.
// What is lost is the new-browser check on each account's next sign-in.
//
// Unlike its neighbours it may run as the container's main process
// (refuseIfContainerMainProcess): it prints a count and no secret, so the
// container log may hold its output, and `docker compose run` is how it is
// run before the restored server has started.
func runForgetBrowsers(args []string) int {
	logger := logging.New("forget-browsers")
	// Any argument at all: someone who names an account expects only that
	// account to be covered.
	if len(args) > 0 {
		logger.Error("usage: mikroview -forget-browsers (it takes no arguments and covers every account)")
		return 2
	}
	if !cliRequireKey(logger, "-forget-browsers") {
		return 1
	}
	store, closeAuth, err := openAuthStoreForCLI("-forget-browsers")
	if err != nil {
		logger.Error(err.Error())
		return 1
	}
	defer closeAuth()

	done, total, err := forgetAllKnownBrowsers(store)
	if err != nil {
		logger.Error(fmt.Sprintf("%v -- %d of %d account(s) were done; run this command again to finish", err, done, total))
		return 1
	}
	fmt.Printf("Remembered browsers and countries forgotten for %d account(s): the next sign-in to each is not held.\n", done)
	logger.Info(fmt.Sprintf("remembered browsers and countries forgotten for %d account(s)", done))
	return 0
}

// readPasswordTwice prompts for a password without echoing it to the
// terminal, and again to confirm -- a mistyped new password on a
// recovery tool is nearly as bad as staying locked out.
func readPasswordTwice() (string, error) {
	fmt.Print("New password: ")
	first, err := term.ReadPassword(int(os.Stdin.Fd()))
	fmt.Println()
	if err != nil {
		return "", fmt.Errorf("read password: %w", err)
	}

	fmt.Print("Confirm new password: ")
	second, err := term.ReadPassword(int(os.Stdin.Fd()))
	fmt.Println()
	if err != nil {
		return "", fmt.Errorf("read password confirmation: %w", err)
	}

	if !bytes.Equal(first, second) {
		return "", fmt.Errorf("passwords did not match")
	}
	if len(first) == 0 {
		return "", fmt.Errorf("password cannot be empty")
	}
	return string(first), nil
}

// ingest is the single store-writer goroutine: it parses each raw syslog
// message, resolves device identity, inserts the resulting Event into the
// store, and hands the stored (ID-assigned) event to the hub for
// broadcast. Keeping this on one goroutine means Store and the device
// Registry never need to arbitrate concurrent writers. Detection is
// handed off via detector.Enqueue rather than run inline here -- a slow
// or backed-up detection pass must never delay store insertion or
// WebSocket broadcast (see engine.Engine.Enqueue/Run, and the
// dedicated detection-worker goroutine main() starts alongside this
// one).
func ingest(ctx context.Context, raw <-chan syslog.RawMessage, st *store.Store, devices *device.Registry, macRegistry *device.MACRegistry, fs *flags.Store, h *hub.Hub, geo *geoip.Manager, ru *rules.Store, names naming.Resolver, eng *engine.Engine, setupStore *setup.Store, hist *historyRuntime, hostRegister *hosts.Register, baselineRegister *baseline.Register, seenRegister *seen.Register) {
	ingestLog := logging.New("ingest")
	for {
		select {
		case <-ctx.Done():
			return
		case rm := <-raw:
			ingestOneRecovered(ingestLog, rm, st, devices, macRegistry, fs, h, geo, ru, names, eng, setupStore, hist, hostRegister, baselineRegister, seenRegister)
		}
	}
}

// ingestOneRecovered isolates panic recovery to a single message
// rather than ingest's whole lifetime -- recover only unwinds as far as
// the nearest deferring function, so a defer in ingest itself would
// still end the entire ingest goroutine for good on the first bad
// message (silently stopping all future event processing) rather than
// just dropping that one message. See logging.Recover's doc comment.
func ingestOneRecovered(logger *slog.Logger, rm syslog.RawMessage, st *store.Store, devices *device.Registry, macRegistry *device.MACRegistry, fs *flags.Store, h *hub.Hub, geo *geoip.Manager, ru *rules.Store, names naming.Resolver, eng *engine.Engine, setupStore *setup.Store, hist *historyRuntime, hostRegister *hosts.Register, baselineRegister *baseline.Register, seenRegister *seen.Register) {
	defer logging.Recover(logger)

	env := syslog.ParseEnvelope(rm.Data, rm.RecvTime)
	parsed := routeros.Parse(env.Message)
	deviceID := devices.Resolve(rm.SourceIP, rm.RecvTime)
	// Whether the rule's log-prefix decoded (#320 step 3): a router
	// logging without the <A|D|R|L|M|N>|slug| convention sends events
	// that look healthy on every other measure and carry no action at
	// all.
	//
	// ActionFromPrefix rather than "action != unknown": since #437 the
	// parser classifies some untagged lines on its own (a NAT chain
	// carrying a translation), and counting those would tell an operator
	// their prefixes were working when none are configured.
	if setupStore != nil {
		setupStore.NoteEvent(deviceID, parsed.ActionFromPrefix, rm.RecvTime)
	}
	srcCountry, _ := geo.Country(parsed.SrcIP)
	dstCountry, _ := geo.Country(parsed.DstIP)

	// New-device/new-MAC detection (issue #103 phase 1): a deterministic,
	// once-per-MAC check, so it's raised directly here rather than
	// through the engine's async worker like every other flag type
	// -- there's no rolling-window state to maintain, just a "seen
	// before" lookup against macRegistry's persisted history. Skips
	// events with no SrcMAC (MACRegistry.Seen already no-ops for those,
	// but checking here first avoids taking its lock at all on the
	// common WAN-side-rule case where SrcMAC is never present). No
	// confidence score attached (plain Add, not AddWithDetail/
	// AddWithConfidence): "is this MAC new" is a deterministic yes/no,
	// but that's a different question from "is this a threat" -- a truly
	// new device is very often entirely benign (a phone joining the
	// Wi-Fi), so fabricating a numeric confidence here would misleadingly
	// imply a threat judgment this detector doesn't make. Same "not
	// scored" contract as Flag.Confidence's nil case. The target is a
	// MAC, not an IP, so -- same as TypeRuleSpike's rule-label target --
	// there's no meaningful Country to attach either.
	if parsed.SrcMAC != "" {
		if macRegistry.Seen(parsed.SrcMAC, rm.RecvTime) {
			detail := fmt.Sprintf("first traffic seen from MAC %s", parsed.SrcMAC)
			if parsed.SrcIP != "" {
				detail = fmt.Sprintf("first traffic seen from MAC %s (source IP %s)", parsed.SrcMAC, parsed.SrcIP)
			}
			fs.Add(flags.TypeNewDevice, parsed.SrcMAC, detail, rm.RecvTime)
		}
		// Pairs this MAC with the IP it's currently answering to (issue
		// #675) -- orthogonal to the new-device check above, so it runs
		// on every event carrying a MAC, not just the first one ever seen.
		if parsed.SrcIP != "" {
			macRegistry.NoteIP(parsed.SrcMAC, parsed.SrcIP)
		}
	}

	e := store.Event{
		Time:         env.Timestamp,
		DeviceID:     deviceID,
		SourceIP:     rm.SourceIP,
		Action:       parsed.Action,
		RuleLabel:    parsed.RuleLabel,
		RuleName:     names.Rule(parsed.RuleLabel),
		Chain:        parsed.Chain,
		InInterface:  parsed.InInterface,
		OutInterface: parsed.OutInterface,
		ConnState:    parsed.ConnState,
		Protocol:     parsed.Protocol,
		SrcMAC:       parsed.SrcMAC,
		SrcIP:        parsed.SrcIP,
		SrcPort:      parsed.SrcPort,
		DstIP:        parsed.DstIP,
		DstPort:      parsed.DstPort,
		SrcHostName:  names.Host(deviceID, parsed.SrcIP),
		DstHostName:  names.Host(deviceID, parsed.DstIP),
		SrcPortName:  names.Port(parsed.SrcPort),
		DstPortName:  names.Port(parsed.DstPort),
		SrcCountry:   srcCountry,
		DstCountry:   dstCountry,
		NatIP:        parsed.NatIP,
		NatPort:      parsed.NatPort,
		NatRaw:       parsed.NatRaw,
		Length:       parsed.Length,
		Flags:        parsed.Flags,
	}
	// Applied here rather than in the parser: internal/routeros deals in
	// one line at a time and has no view of the ring's memory budget,
	// which is what this bounds. See store.MaxRawBytes.
	e.Raw, e.RawTruncated = store.ClampRaw(parsed.Raw)

	stored := st.Insert(e)
	// Retention takes the event as stored, so the copy on disk carries
	// the same ID and ReceivedAt the ring assigned -- a replay reading
	// disk then memory is then reading one series, not two. A nil hist
	// is the ordinary memory-only default and costs a nil check.
	hist.Append(stored)
	h.Broadcast(stored)
	// Every definition, of either intent, evaluates off this one doorbell
	// (issues #405, #406 and #1109): internal/detect's queue, worker and
	// drop-log gate, internal/watchlist's own duplicate of all three, and
	// the chassis's own queue that replaced them, are all gone. The event
	// is already in st above; this only tells the engine to look, and
	// never blocks ingest for it.
	eng.Nudge()
	// Keeps internal/rules' long-lived per-rule usage record in sync with
	// internal/store/ring.go's own totalByRule bump inside Insert above --
	// same per-event trigger, so RuleUsage never drifts out of step with
	// what the store itself just counted (see internal/rules.Store.Touch's
	// doc comment for why this lives here rather than as a separate pass).
	ru.Touch(stored.RuleLabel, stored.ReceivedAt)
	// The host presence register (issue #1016): the map used to derive
	// its hosts from the browser's own event buffer alone, so a host
	// that stopped talking scrolled out of the buffer and vanished. This
	// is the record that it was there, kept off the hot path the same
	// way ru.Touch above is -- one mutex-protected map update, and a
	// rate-limited encode handed to a write-behind writer, never a disk
	// write here. hosts.Registers decides what counts as a host, and
	// mirrors the browser's own rule exactly.
	hostRegister.Observe(stored.InInterface, stored.SrcIP, stored.SrcHostName, stored.ReceivedAt)
	// The baseline line register (issue #1016 round 49), fed from this
	// same hand-off and on the same terms as the host register above:
	// one mutex-protected map update and a rate-limited encode, never a
	// disk write here. baseline.Registers decides what counts as a line,
	// and defers to hosts.Registers for the source half so the two
	// cannot disagree about what a host is.
	//
	// Only accept and drop are verdicts, so everything that is not a
	// refusal is recorded as an accept -- see baseline.Outcome. Reject
	// counts as a drop: the traffic was refused, and which way the
	// router said no is the rule's business, not the baseline's.
	outcome := baseline.OutcomeAccept
	if stored.Action == store.ActionDrop || stored.Action == store.ActionReject {
		outcome = baseline.OutcomeDrop
	}
	baselineRegister.Observe(stored.InInterface, stored.SrcIP, stored.DstIP, stored.DstPort, stored.Protocol, outcome, stored.ReceivedAt)
	// The seen-values register (issue #1226), on the same terms as the
	// two registers above: one mutex-protected map update, never a disk
	// write here. Both interface names go in, because the stream's
	// interface filter matches an event on either (store.Query.Interface)
	// -- one filter, one list.
	seenRegister.Observe(stored.Protocol, stored.InInterface, stored.OutInterface, stored.ReceivedAt)
}

// resolveTransferTarget works out which account admin is moving to,
// either from the username supplied on the command line or by offering
// a numbered list.
//
// The list is what replaces the old `-list-users` command. That command
// existed almost entirely to answer "what is my colleague's username
// again?" while locked out, and answering it here means the disclosure
// sits behind the recovery key that transfer already requires, instead
// of behind nothing.
//
// Gating a standalone list on a key was considered and rejected: it
// would teach the operator to type a recovery key for a routine read.
// The key is echo-suppressed (see readRecoveryKey), so this is not
// about shell history -- it is that every use is a chance for the key
// to reach a screen share, a support call, or a recorded session, and
// a key used routinely stops being treated as precious.
//
// Returns (nil, exitCode) when there is nothing to transfer to or the
// operator backs out. Callers must treat that as "change nothing".
func resolveTransferTarget(store *gauntlet.Store, current *gauntlet.User, target string) (*gauntlet.User, int) {
	logger := logging.New("transfer-admin")

	if target != "" {
		next, ok := store.ByUsername(target)
		if !ok {
			logger.Error(fmt.Sprintf("no such account: %s", logging.Printable(target)))
			return nil, 1
		}
		if next.ID == current.ID {
			logger.Error("that account is already the admin")
			return nil, 1
		}
		return next, 0
	}

	candidates := make([]gauntlet.User, 0)
	for _, u := range store.List() {
		if u.ID != current.ID {
			candidates = append(candidates, u)
		}
	}
	if len(candidates) == 0 {
		logger.Error("there is no other account to transfer admin to -- create one from the web UI first")
		return nil, 1
	}

	fmt.Println("\nTransfer admin to:")
	fmt.Println()
	for i, u := range candidates {
		note := ""
		if !u.LocalPassword() {
			// Flagged in the list, not only after choosing, so the
			// consequence is visible while choosing rather than as a
			// surprise afterwards.
			note = "   (signs in via SSO -- MikroView cannot recover this account)"
		}
		fmt.Printf("  %2d) %s%s\n", i+1, logging.Printable(u.Username), note)
	}
	fmt.Println()
	fmt.Printf("Choose 1-%d, or anything else to cancel: ", len(candidates))

	var answer string
	if _, err := fmt.Scanln(&answer); err != nil {
		return nil, 1
	}
	choice, err := strconv.Atoi(strings.TrimSpace(answer))
	if err != nil || choice < 1 || choice > len(candidates) {
		return nil, 1
	}
	picked := candidates[choice-1]
	return &picked, 0
}

// confirmYes asks a yes/no question, defaulting to no on anything that
// isn't an explicit yes -- including a read error, so a closed stdin
// can never be mistaken for consent.
func confirmYes(question string) bool {
	fmt.Printf("%s [y/N]: ", question)
	var answer string
	if _, err := fmt.Scanln(&answer); err != nil {
		return false
	}
	a := strings.ToLower(strings.TrimSpace(answer))
	return a == "y" || a == "yes"
}

// readRecoveryKey prompts for a recovery key without echoing it.
//
// Passwords have always been read this way; recovery keys were not, and
// that was an inconsistency rather than a decision. A recovery key is at
// least as sensitive as the password -- it is the second factor on admin
// transfer and account recovery -- and echoing it put it in terminal
// scrollback, and in anything capturing the session (tmux logging,
// `script`, screen sharing, a support call). Measured before the fix:
// the key appeared verbatim in a captured session.
//
// Note this was never a *shell* history exposure for interactive use --
// the shell never sees it, because the prompt belongs to this process.
// It reaches shell history only in the piped form
// (`echo KEY | mikroview -transfer-admin`), which is the caller's
// choice and their exposure to manage.
//
// A non-terminal stdin falls back to a plain read rather than refusing:
// automation that pipes a key has already exposed it by whatever put it
// in the pipe, so refusing here protects nothing and breaks a
// legitimate workflow.
func readRecoveryKey() (string, error) {
	fmt.Print("Recovery key: ")

	if !term.IsTerminal(int(os.Stdin.Fd())) {
		var key string
		if _, err := fmt.Scanln(&key); err != nil {
			return "", fmt.Errorf("no recovery key supplied")
		}
		return key, nil
	}

	raw, err := term.ReadPassword(int(os.Stdin.Fd()))
	fmt.Println()
	if err != nil {
		return "", fmt.Errorf("no recovery key supplied")
	}
	if len(raw) == 0 {
		return "", fmt.Errorf("no recovery key supplied")
	}
	return string(raw), nil
}

// validRouterOSHint reports whether v is safe to remember as a
// RouterOS-version hint from the public, unauthenticated /ca.crt?ros=
// query parameter (#436 step 3): capped at 32 bytes and printable ASCII
// only, the same shape internal/ingest.validateFieldText holds a pushed
// routerosVersion to, tightened for a value that should only ever be a
// handful of characters like "7.23.3".
//
// A value outside that shape is dropped silently rather than truncated
// or sanitised -- there is nothing worth keeping in a malformed hint,
// and this handler has nothing to report failure to anyway (the router
// is fetching a certificate, not submitting a form).
func validRouterOSHint(v string) (string, bool) {
	if v == "" || len(v) > 32 {
		return "", false
	}
	for i := 0; i < len(v); i++ {
		if v[i] < 0x20 || v[i] > 0x7e {
			return "", false
		}
	}
	return v, true
}

// watchForCertificateReload swaps in a renewed certificate on SIGHUP,
// for both the HTTPS and syslog listeners at once (#294 item 5).
//
// SIGHUP rather than watching the files: mikroview cannot tell a
// finished renewal from a half-written one, and serving half a
// certificate is worse than serving an old one. The signal is the
// operator (or certbot's --deploy-hook, or a cert-manager reloader)
// saying the new files are complete. That is also the convention every
// other long-running server uses for this, so it needs no explaining.
//
// operatorSupplied only affects the log line. The reload works either
// way, but for mikroview's own generated certificate there is normally
// nothing new on disk to pick up, so saying so avoids an operator
// concluding the signal did nothing when it did exactly what it should.
func watchForCertificateReload(ctx context.Context, reloader *servertls.Reloader, log *slog.Logger, operatorSupplied bool) {
	hup := make(chan os.Signal, 1)
	signal.Notify(hup, syscall.SIGHUP)
	defer signal.Stop(hup)

	for {
		select {
		case <-ctx.Done():
			return
		case <-hup:
			cert, err := reloader.Reload()
			if err != nil {
				// Deliberately not fatal, and the previous certificate
				// stays in service: an operator who sent this expecting
				// an improvement must not get an outage out of it, and
				// would have little reason to connect the two.
				log.Error(fmt.Sprintf("reloading the certificate failed, continuing with the one already loaded: %v", err))
				continue
			}
			fingerprint := sha256.Sum256(cert.Certificate[0])
			if operatorSupplied {
				log.Info(fmt.Sprintf("certificate reloaded (leaf fingerprint %x) -- new connections to both the https and syslog listeners use it from now on", fingerprint))
			} else {
				log.Info(fmt.Sprintf("certificate reloaded (leaf fingerprint %x) -- this deployment uses MikroView's own generated certificate, so this only re-reads what is already on disk", fingerprint))
			}
		}
	}
}

// --- ShippedDeps adapters (issue #405) -------------------------------
//
// internal/engine deliberately depends on narrow interfaces rather than
// on internal/blocklist, internal/netclass, internal/entities,
// internal/device or internal/rules -- so a definition's test can supply
// a fake without standing up a real blocklist download or device
// registry, and so the chassis does not accumulate a dependency on every
// package a detector happens to consult. These adapters are where the
// concrete stores meet those interfaces, and process wiring is exactly
// what this file is for.

type entityTagLookup struct{ es *entities.Store }

func (a entityTagLookup) HasTag(entityType, id, tag string) bool {
	if a.es == nil {
		return false
	}
	return a.es.HasTag(entityType, id, tag)
}

type blocklistLookup struct{ bl *blocklist.Blocklist }

func (a blocklistLookup) MatchIP(ip string) (label, cidr string, ok bool) {
	if a.bl == nil {
		return "", "", false
	}
	m, matched := a.bl.Match(ip)
	if !matched {
		return "", "", false
	}
	return m.Label, m.Range, true
}

type netClassLookup struct{ nc *netclass.Classifier }

func (a netClassLookup) LookupClass(ip string) (matched bool, category, label string) {
	if a.nc == nil {
		return false, "", ""
	}
	c := a.nc.Lookup(ip)
	if !c.Matched {
		return false, "", ""
	}
	return true, string(c.Category), c.Label
}

type deviceLister struct{ reg *device.Registry }

func (a deviceLister) ListDevices() []engine.DeviceInfo {
	if a.reg == nil {
		return nil
	}
	list := a.reg.List()
	out := make([]engine.DeviceInfo, 0, len(list))
	for _, d := range list {
		out = append(out, engine.DeviceInfo{ID: d.ID, Name: d.Name, LastSeen: d.LastSeen, Configured: d.Configured})
	}
	return out
}

// staleRuleLister adapts a *rules.Store. It honours the maxAge the
// definition passes rather than carrying its own copy: the staleness
// threshold is stale_rule's own maxAge param now (issue #405), seeded
// from cfg.Flags.StaleRuleDays, so this adapter's job is purely the
// type conversion internal/rules and internal/engine need between them.
type staleRuleLister struct {
	ru *rules.Store
}

func (a staleRuleLister) StaleRules(maxAge time.Duration, now time.Time) []engine.RuleUsage {
	if a.ru == nil {
		return nil
	}
	stale := a.ru.Stale(maxAge, now)
	out := make([]engine.RuleUsage, 0, len(stale))
	for _, u := range stale {
		out = append(out, engine.RuleUsage{Rule: u.Rule, FirstSeen: u.FirstSeen, LastSeen: u.LastSeen, Count: int(u.Count)})
	}
	return out
}

type eventRateSource struct{ st *store.Store }

func (a eventRateSource) EventsPerSecond() float64 {
	if a.st == nil {
		return 0
	}
	return a.st.EventsPerSecond()
}

// ssoActiveLogLine is the start-up line for working SSO. It says
// "restricted" only when gauntlet's own rule, AllowIssuerWithPolicy,
// says strangers are kept out at a shared issuer (the tenant is pinned).
// A group or email allow-list alone does not do that there, so it is
// described as a check, not as a closed door (#1480).
func ssoActiveLogLine(issuer string, p goidc.Policy) string {
	if goidc.IsMultiTenantIssuer(issuer) && goidc.AllowIssuerWithPolicy(issuer, p) == nil {
		return fmt.Sprintf("SSO login active against %s, restricted to the configured tenant", issuer)
	}
	line := fmt.Sprintf("SSO login active against %s for any account that issuer vouches for", issuer)
	if len(p.AllowedGroups) > 0 || len(p.AllowedEmails) > 0 || len(p.AllowedEmailDomains) > 0 || len(p.RequiredClaims) > 0 {
		line += ", then checked against the configured allow-list"
	}
	return line
}
