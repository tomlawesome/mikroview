// SPDX-License-Identifier: AGPL-3.0-only

package config

import (
	"errors"
	"fmt"
	"io"
	"io/fs"
	"maps"
	"net"
	"net/netip"
	"net/url"
	"os"
	"regexp"
	"slices"
	"strings"
	"syscall"

	goidc "github.com/tomlawesome/gauntlet/oidc"

	"github.com/tomlawesome/mikroview/internal/baseline"
	"github.com/tomlawesome/mikroview/internal/decommission"
	"github.com/tomlawesome/mikroview/internal/ipscope"
	"github.com/tomlawesome/mikroview/internal/retention"
)

// Validate checks a loaded configuration and reports everything wrong
// with it, split into problems that stop startup and problems that don't.
//
// It is deliberately pure: no network calls, no filesystem writes, no
// directory creation, nothing that changes the thing being checked.
// -validate-config is expected to run in CI, and a checker that dials a
// production SMTP server or an OIDC discovery endpoint from a build
// agent is both a surprise and a finding in its own right. Anything
// needing the network belongs behind a separate explicit flag.
//
// For warnings it also applies the safe default in place, so the caller
// gets a configuration it can actually run with. Substituting a value
// the operator chose is only defensible because Problem.Applied reports
// exactly what was substituted and the admin UI surfaces it -- if that
// reporting is ever dropped, these rules must become fatal instead.
func (c *Config) Validate() Result {
	var r Result
	fatal := func(code, key, msg, fix string) {
		r.Fatal = append(r.Fatal, Problem{Code: code, Severity: SeverityFatal, Key: key, Message: msg,
			Remediation: fix, Example: examplesByCode[code], Docs: docsAnchor(code)})
	}
	warn := func(code, key, msg, applied, fix string) {
		r.Warnings = append(r.Warnings, Problem{Code: code, Severity: SeverityWarn, Key: key, Message: msg,
			Applied: applied, Remediation: fix, Example: examplesByCode[code], Docs: docsAnchor(code)})
	}

	c.validateListen(fatal)
	c.validateUI(fatal)
	c.validateNetworks(fatal)
	c.validateStore(fatal, warn)
	c.validateWatchlist(warn)
	c.validateBaseline(warn)
	c.validateEngine(warn)
	c.validateSnapshot(warn)
	c.validateHistory(warn)
	c.validateAuth(fatal)
	c.validateDevices(fatal)
	c.validateNotify(warn)
	c.validateOIDC(warn)
	c.validatePublicURL(warn)
	// After validatePublicURL, which may clear or strip publicUrl: the
	// admin passkey rule is judged on the address passkeys will
	// actually be offered at.
	c.validateAdminPasskey(fatal)

	return r
}

// readSecretsAndValidate is Validate with the secrets that are given as
// files read in first, so everything after sees them in the same field a
// plain value lands in. open false leaves the files alone; see
// LoadWithoutSecretFiles.
func (c *Config) readSecretsAndValidate(open bool) Result {
	fatal, advice := c.readSecretFiles(open)
	r := c.Validate()
	r.Fatal = append(fatal, r.Fatal...)
	r.Advice = advice
	return r
}

// credentialHeader matches the name of a webhook header that suggests its
// value is a credential. Others, such as Content-Type, are fine as values.
var credentialHeader = regexp.MustCompile(`(?i)^cookie$|auth|token|secret|password|key`)

// readSecretFiles puts the content of each secret's file in the field for
// its value (#1809). It refuses a secret given both ways and a file that
// cannot be used, and advises on every secret given as a plain value. No
// message holds a secret. With open false no file is opened or refused.
func (c *Config) readSecretFiles(open bool) (fatal, advice []Problem) {
	refuse := func(code, key, msg, fix string) {
		fatal = append(fatal, Problem{Code: code, Severity: SeverityFatal, Key: key, Message: msg,
			Remediation: fix, Example: examplesByCode[code], Docs: docsAnchor(code)})
	}
	advise := func(key, fileKey string) {
		// Without the example: this can be said once per header.
		advice = append(advice, Problem{Code: "CFG-0112", Severity: SeverityAdvice, Key: key,
			Message: "is given as a plain value, which every copy of the config file or environment also holds; " +
				"put it in a file and give the file's path in " + fileKey,
			Docs: docsAnchor("CFG-0112")})
	}
	both := func(key, fileKey, what string) {
		refuse("CFG-0110", fileKey, what+" is set twice, by "+key+" and "+fileKey,
			"keep the file and remove the other, from the config file or the environment")
	}
	read := func(fileKey, path string, header bool) string {
		if !open {
			return ""
		}
		secret, err := readSecretFile(path, header)
		if err != nil {
			refuse("CFG-0111", fileKey, err.Error(),
				"give the path of a regular file that MikroView's account can read and other accounts cannot: mode 0600, or 0440 with the right group")
		}
		return secret
	}

	for _, s := range []struct {
		key   string
		value *string
		path  string
	}{
		{"notify.smtp.password", &c.Notify.SMTP.Password, c.Notify.SMTP.PasswordFile},
		{"notify.pushover.token", &c.Notify.Pushover.Token, c.Notify.Pushover.TokenFile},
		{"oidc.clientSecret", &c.OIDC.ClientSecret, c.OIDC.ClientSecretFile},
	} {
		fileKey := s.key + "File"
		switch {
		case s.path != "" && *s.value != "":
			both(s.key, fileKey, "the secret")
		case s.path != "":
			*s.value = read(fileKey, s.path, false)
		case *s.value != "":
			advise(s.key, fileKey)
		}
	}

	const headers, headerFiles = "notify.webhook.headers", "notify.webhook.headerFiles"
	w := &c.Notify.Webhook
	for _, name := range slices.Sorted(maps.Keys(w.Headers)) {
		if w.Headers[name] != "" && credentialHeader.MatchString(name) {
			advise(headers+"."+name, headerFiles)
		}
	}
	// HTTP does not tell header names apart by case.
	filed := map[string]bool{}
	for _, name := range slices.Sorted(maps.Keys(w.HeaderFiles)) {
		path := w.HeaderFiles[name]
		if path == "" {
			continue
		}
		if filed[strings.ToLower(name)] {
			refuse("CFG-0110", headerFiles+"."+name,
				fmt.Sprintf("header %q is in %s twice, in different capitals", name, headerFiles),
				"keep one of the two entries")
			continue
		}
		filed[strings.ToLower(name)] = true
		// An empty value is not set, and must not be sent beside the file's.
		clash := false
		maps.DeleteFunc(w.Headers, func(other, value string) bool {
			same := strings.EqualFold(other, name)
			clash = clash || same && value != ""
			return same && value == ""
		})
		if clash {
			both(headers, headerFiles, fmt.Sprintf("header %q", name))
			continue
		}
		if w.Headers == nil {
			w.Headers = map[string]string{}
		}
		w.Headers[name] = read(headerFiles+"."+name, path, true)
	}
	return fatal, advice
}

// maxSecretFileBytes is far above any password, token or header a server
// accepts, and stops a wrong path from being read into memory whole.
const maxSecretFileBytes = 64 << 10

// readSecretFile is the secret in the file at path: its content less one
// final newline. The file is opened once and checked through that handle,
// so it cannot be swapped between the check and the read, and without
// blocking, so a named pipe cannot hang the start. No error holds any of
// the content.
func readSecretFile(path string, header bool) (string, error) {
	unreadable := func(err error) (string, error) {
		var pe *fs.PathError
		if errors.As(err, &pe) {
			err = pe.Err // the path is said once, below
		}
		return "", fmt.Errorf("file %q cannot be read: %w", path, err)
	}
	f, err := os.OpenFile(path, os.O_RDONLY|syscall.O_NONBLOCK, 0)
	if err != nil {
		return unreadable(err)
	}
	defer func() { _ = f.Close() }()
	info, err := f.Stat()
	if err != nil {
		return unreadable(err)
	}
	if !info.Mode().IsRegular() {
		return "", fmt.Errorf("%q is not a regular file", path)
	}
	if perm := info.Mode().Perm(); perm&0o007 != 0 {
		return "", fmt.Errorf("file %q is open to every account on the machine (mode %04o)", path, perm)
	}
	raw, err := io.ReadAll(io.LimitReader(f, maxSecretFileBytes+1))
	if err != nil {
		return unreadable(err)
	}
	if len(raw) > maxSecretFileBytes {
		return "", fmt.Errorf("file %q is larger than %d KiB, too large for a secret", path, maxSecretFileBytes>>10)
	}
	secret, cut := strings.CutSuffix(string(raw), "\n")
	if cut {
		secret = strings.TrimSuffix(secret, "\r")
	}
	if secret == "" {
		return "", fmt.Errorf("file %q is empty", path)
	}
	if header && strings.ContainsFunc(secret, func(r rune) bool { return r < ' ' && r != '\t' || r == 0x7f }) {
		return "", fmt.Errorf("file %q holds a line break or another control character, which a header cannot carry", path)
	}
	return secret, nil
}

type problemFunc func(code, key, msg, fix string)
type warnFunc func(code, key, msg, applied, fix string)

// docsAnchor deep-links a code into the configuration reference. The
// anchor is the lower-cased code, which is what GitHub generates for a
// heading of the form "### CFG-0021: ...".
func docsAnchor(code string) string {
	return DocsURL + "#" + strings.ToLower(code)
}

// examplesByCode holds a ready-to-paste snippet per problem code.
//
// Kept here, in one block, rather than passed at each call site. Two
// reasons: the call sites already carry four arguments and a fifth
// multi-line string would bury them, and having every snippet in one
// place is what makes it practical to keep them in step with the
// matching section of docs/configuration.md.
//
// Each shows the *corrected* setting with its full nesting, because the
// question an operator actually has is "where does this key go", and
// prose like "set a positive duration" does not answer it.
var examplesByCode = map[string]string{
	"CFG-0001": `listen:
  http: ":8080"`,

	"CFG-0002": `listen:
  http: ":8080"              # every interface, port 8080
  # http: "192.168.1.10:8080"  # one interface only
  httpRedirect: ""           # "" disables the redirect listener`,

	"CFG-0003": `listen:
  # each proxy as an IP or CIDR ...
  trustedProxies: ["192.168.1.5", "10.0.0.0/8"]
  # ... or the shorthand for a proxy on your LAN or docker network
  # trustedProxies: ["private"]`,

	"CFG-0004": `ui:
  # only these may reach the web UI ...
  allow: ["192.168.1.20", "10.0.0.0/24"]
  # ... or leave the list out entirely, which admits every address
  # allow: []`,

	"CFG-0010": `store:
  retention: 24h`,

	"CFG-0011": `store:
  maxMemory: 120MiB`,

	"CFG-0012": `store:
  maxMemory: 120MiB  # lower this, or confirm the machine has the larger amount to spare`,

	"CFG-0040": `watchlist:
  matchLogPath: /var/lib/mikroview/matchlog.jsonl`,

	"CFG-0041": `watchlist:
  matchLogCapacity: 200000`,

	"CFG-0042": `watchlist:
  matchLogRetention: 168h  # 7 days`,

	"CFG-0090": `baseline:
  days: 3
  of: 14`,

	"CFG-0091": `baseline:
  days: 3
  of: 14  # at most 32: the per-line recurrence bitmap is 32 bits wide`,

	"CFG-0092": `baseline:
  hostQuietAfter: 24h`,

	"CFG-0093": `engine:
  decommissionCleanWindow: 6h`,

	"CFG-0020": `auth:
  sessionTTL: 1h`,

	"CFG-0021": `# Serving TLS yourself -- the usual case:
tls:
  enabled: true
auth:
  secureCookie: true

# Or, only if a reverse proxy terminates TLS and MikroView's own
# listener is never reachable from the LAN:
# tls:
#   enabled: false
# auth:
#   secureCookie: false`,

	"CFG-0030": `devices:
  - sourceIp: "192.168.1.1"   # the address the router sends syslog from
    name: "edge-router"`,

	"CFG-0031": `devices:
  - sourceIp: "192.168.1.1"
    name: "edge-router"
  - sourceIp: "192.168.2.1"   # must differ from every other sourceIp
    name: "branch-router"`,

	"CFG-0032": `devices:
  - sourceIp: "192.168.1.1"
    id: "edge-router"       # the device's identity: events, pushed
    name: "Edge"            # router state, and ingest-token scope
  - sourceIp: "192.168.2.1"
    id: "branch-router"     # must differ from every other id
    name: "Branch"`,

	"CFG-0033": `devices:
  - sourceIp: "192.168.1.1"
    id: "edge-router"       # a name, or this device's own sourceIp --
    name: "Edge"            # another router's address would merge the two`,

	"CFG-0050": `notify:
  webhook:
    url: "https://ntfy.example.com/mikroview"   # https, so the header below is not sent in the clear
    headerFiles:
      Authorization: /run/secrets/mikroview-webhook   # the file holds: Bearer <token>`,

	"CFG-0051": `notify:
  webhook:
    url: "https://ntfy.example.com/mikroview"`,
	"CFG-0060": `oidc:
  issuerUrl: "https://id.example.com"
  publicBaseUrl: "https://mikroview.example.com"`,
	"CFG-0061": `oidc:
  clientId: "mikroview"
  clientSecretFile: /run/secrets/mikroview-oidc   # holds the secret from your provider`,
	"CFG-0062": `oidc:
  # a self-hosted provider, not a multi-tenant one
  issuerUrl: "https://id.example.com"`,
	"CFG-0070": `snapshot:
  interval: 5m   # 30s or longer`,
	"CFG-0071": `snapshot:
  keep: 6`,
	"CFG-0080": `history:
  enabled: true
  keyFile: /run/secrets/mikroview-retention.key   # outside the data directory`,
	"CFG-0081": `history:
  days: 30`,
	"CFG-0082": `history:
  maxBytes: 1073741824   # 1 GiB`,
	"CFG-0083": `history:
  keyFile: /etc/mikroview/keys/history.key   # outside the data directory
# made once, only if no key exists yet, with: (umask 077; set -C; head -c 32 /dev/urandom | base64 > mikroview/keys/history.key) && sudo chown 1000:1000 mikroview/keys/history.key`,
	"CFG-0084": `history:
  days: 365   # the most Settings can set; a larger figure is kept as written`,

	"CFG-0022": `auth:
  adminPasskey: required   # or optional`,
	"CFG-0023": `publicUrl: "https://mikroview.example.com:8443"
auth:
  adminPasskey: required   # or optional, while MikroView has no such address`,

	"CFG-0100": `publicUrl: "https://mikroview.example.com:8443"`,
	"CFG-0101": `publicUrl: "https://mikroview.example.com:8443"  # a hostname, not an IP address`,
	"CFG-0102": `publicUrl: "https://mikroview.example.com:8443"  # https, not http`,
	"CFG-0103": `publicUrl: "https://mikroview.example.com:8443"  # scheme, host and port only -- no path, query or fragment`,
	"CFG-0104": `publicUrl: "https://mikroview.example.com:8443"  # match oidc.publicBaseUrl, unless they genuinely differ`,
	"CFG-0105": "networks:\n  home:\n    - 198.51.100.0/24  # each inside network as a CIDR prefix, never /0",
	"CFG-0110": secretFilesExample,
	"CFG-0111": secretFilesExample,
	"CFG-0112": secretFilesExample,
}

const secretFilesExample = `# the settings that take a secret from a file; use the ones you need
notify:
  smtp:
    passwordFile: /run/secrets/mikroview-smtp
  pushover:
    tokenFile: /run/secrets/mikroview-pushover
  webhook:
    headerFiles:
      Authorization: /run/secrets/mikroview-webhook
oidc:
  clientSecretFile: /run/secrets/mikroview-oidc`

// validateUI checks ui.allow (issue #1287).
//
// Fatal, the same stance validateListen takes for trustedProxies and
// for the same reason: an entry MikroView skipped would leave the
// operator believing an address is admitted (or kept out) when it is
// neither. It matters more here, because this setting is only editable
// in the file -- a list that quietly dropped an entry is either a wall
// that is not there or a lockout nobody can fix from the screen.
func (c *Config) validateUI(fatal problemFunc) {
	if _, err := ParseUIAllow(c.UI.Allow); err != nil {
		fatal("CFG-0004", "ui.allow", err.Error(),
			"list each address as an IP or CIDR, or leave the list empty to let every address reach the web UI")
	}
}

// validateNetworks checks networks.home (#1481). Fatal, as for ui.allow:
// a skipped entry would leave inside hosts reading as outside (and sent
// to reputation lookups), and a /0 would silently switch off every
// outside-facing detection.
func (c *Config) validateNetworks(fatal problemFunc) {
	for i, s := range c.Networks.Home {
		if _, err := ipscope.Parse(s); err != nil {
			fatal("CFG-0105", fmt.Sprintf("networks.home[%d]", i), err.Error(),
				"list each inside network as a CIDR prefix such as 198.51.100.0/24; a /0 is refused")
		}
	}
}

func (c *Config) validateListen(fatal problemFunc) {
	// An unparseable listen address means the server cannot bind and
	// would fail moments later anyway -- catching it here turns a
	// confusing runtime bind error into a named config key.
	checkListenAddr(fatal, "listen.http", c.Listen.HTTP, false,
		"set an address such as \":8080\" or \"192.168.1.10:8080\"",
		"use host:port, or :port to listen on every interface")
	// httpRedirect is optional -- empty disables it entirely, which is a
	// documented, supported choice, not a mistake.
	checkListenAddr(fatal, "listen.httpRedirect", c.Listen.HTTPRedirect, true, "",
		"use host:port, or set it to \"\" to disable the redirect listener")

	// Already fatal at startup (see main.go), repeated here so
	// -validate-config catches it before a deploy rather than after.
	if _, err := ParseTrustedProxies(c.Listen.TrustedProxies); err != nil {
		fatal("CFG-0003", "listen.trustedProxies", err.Error(),
			"list each proxy as an IP or CIDR, or use \"private\" for a proxy on your LAN or docker network")
	}

	// backup.listen is validated unconditionally (#1361): the router-
	// backup drop box's switch lives in the settings store now, moved
	// from this file, so this address can be live at any moment an admin
	// chooses -- not only while a config-file flag says so -- and a bad
	// one has to be caught before that, not discovered as a startup
	// failure the moment somebody opens it from Settings.
	checkListenAddr(fatal, "backup.listen", c.Backup.Listen, false,
		"set an address such as \":47022\"",
		"use host:port, or :port to listen on every interface")
}

// highMaxMemoryWarnThreshold is where store.maxMemory stops being a
// routine tuning choice and starts being worth a second look: the ring
// is reserved in full at startup (store.New's make([]Event, capacity)),
// so a value this large fails immediately on a machine that cannot
// spare it rather than degrading gradually. Not clamped -- a
// deliberately large budget on a machine that genuinely has the memory
// is a legitimate choice the operator gets to make, per the discussion
// on #244; this only makes sure they are making it with the actual cost
// in front of them, since the failure mode otherwise is silent right up
// until the process fails to start.
const highMaxMemoryWarnThreshold ByteSize = 1 << 30 // 1GiB

func (c *Config) validateStore(fatal problemFunc, warn warnFunc) {
	// Retention and maxMemory both being positive is what makes
	// mikroview retain anything at all. Zero or negative isn't a tuning
	// choice, it's an empty dashboard the operator will read as "no
	// traffic" -- the exact silent failure this whole feature exists to
	// prevent. Clamped rather than refused so a typo doesn't cost the
	// operator their monitoring entirely.
	if c.Store.Retention <= 0 {
		was := c.Store.Retention
		c.Store.Retention = defaultRetention
		warn("CFG-0010", "store.retention",
			fmt.Sprintf("%s is not a usable retention window -- nothing would be kept", was),
			c.Store.Retention.String(),
			"set a positive duration such as 24h")
	}
	if c.Store.MaxMemory <= 0 {
		was := c.Store.MaxMemory
		c.Store.MaxMemory = defaultMaxMemory
		warn("CFG-0011", "store.maxMemory",
			fmt.Sprintf("%s is not a usable memory budget -- nothing would be kept", was),
			c.Store.MaxMemory.String(),
			"set a positive amount such as 120MiB")
	} else if c.Store.MaxMemory > highMaxMemoryWarnThreshold {
		// No Applied -- nothing is substituted, this only surfaces the
		// cost. See highMaxMemoryWarnThreshold's doc comment for why a
		// warning rather than a clamp.
		resident := ByteSize(float64(c.Store.MaxMemory) * ResidentPerRingByte) // measured ring-to-resident overhead, see #244
		warn("CFG-0012", "store.maxMemory",
			fmt.Sprintf("%s reserves up to %d events at startup (~%s resident once the Go runtime and process overhead are counted, not just the ring itself) -- confirm this machine has it to spare",
				c.Store.MaxMemory, c.Store.Capacity(), resident),
			"", "lower store.maxMemory if this wasn't a deliberate choice")
	}
	_ = fatal
}

func (c *Config) validateWatchlist(warn warnFunc) {
	// Unlike every other store's StorePath in this file,
	// watchlist.matchLogPath has no in-memory-only mode -- durability is
	// the entire reason internal/matchlog exists (#243 section 3's "a
	// match must survive a restart" requirement), so an empty path is
	// treated the same as an unusable value, not an opt-out.
	if c.Watchlist.MatchLogPath == "" {
		c.Watchlist.MatchLogPath = defaultMatchLogPath
		warn("CFG-0040", "watchlist.matchLogPath",
			"is empty, which internal/matchlog has no in-memory-only mode for -- matches would have nowhere to be recorded",
			c.Watchlist.MatchLogPath,
			"set a path, or leave this unset to use the default")
	}
	if c.Watchlist.MatchLogCapacity <= 0 {
		was := c.Watchlist.MatchLogCapacity
		c.Watchlist.MatchLogCapacity = defaultMatchLogCapacity
		warn("CFG-0041", "watchlist.matchLogCapacity",
			fmt.Sprintf("%d is not a usable match log capacity -- nothing would be kept", was),
			fmt.Sprintf("%d", c.Watchlist.MatchLogCapacity),
			"set a positive number of matches to hold, e.g. 200000")
	}
	// MatchLogRetention only takes effect on the Postgres backend (#243
	// section 3: "pragmatically unlimited" record count there, bounded by
	// age instead) -- validated unconditionally anyway, the same way
	// MatchLogCapacity above is validated even though only the file
	// backend enforces it, so a config that later adopts Postgres doesn't
	// discover a bad value for the first time at that point.
	if c.Watchlist.MatchLogRetention <= 0 {
		was := c.Watchlist.MatchLogRetention
		c.Watchlist.MatchLogRetention = defaultMatchLogRetention
		warn("CFG-0042", "watchlist.matchLogRetention",
			fmt.Sprintf("%s is not a usable retention window -- on Postgres, nothing would be kept", was),
			c.Watchlist.MatchLogRetention.String(),
			"set a positive duration such as 168h (7 days)")
	}
}

// validateSnapshot clamps the warm-restart cadence and retention rather
// than refusing them. A bad value here costs a warm restart, not
// monitoring, so refusing to start over it would trade a small loss for
// a total one -- the same reasoning validateStore gives for clamping
// retention.
//
// snapshot.dir is not checked here: whether a directory can be created
// and written is a filesystem question, and Validate is deliberately
// pure (see its doc comment). main answers it at startup instead, with
// one log line and no snapshots if the answer is no.
func (c *Config) validateSnapshot(warn warnFunc) {
	if c.Snapshot.Interval < MinSnapshotInterval {
		was := c.Snapshot.Interval
		c.Snapshot.Interval = defaultSnapshotInterval
		warn("CFG-0070", "snapshot.interval",
			fmt.Sprintf("%s is shorter than the %s minimum -- snapshotting that often costs more evaluation than the counters it saves are worth", was, MinSnapshotInterval),
			c.Snapshot.Interval.String(),
			fmt.Sprintf("set a duration of %s or longer, such as 5m", MinSnapshotInterval))
	}
	if c.Snapshot.Keep < 1 {
		was := c.Snapshot.Keep
		c.Snapshot.Keep = defaultSnapshotKeep
		warn("CFG-0071", "snapshot.keep",
			fmt.Sprintf("%d generations is not a usable retention -- keeping none would delete the snapshot just written, silently turning warm restart off", was),
			fmt.Sprintf("%d", c.Snapshot.Keep),
			"set a positive number of generations to keep, e.g. 6")
	}
}

// validateHistory clamps the two caps and catches the one
// configuration that asks for something impossible: retention on with
// no key.
//
// Whether the key file can actually be read is not checked here.
// Validate is pure (see its doc comment), and a readable path is a
// filesystem question; main answers it at startup, and refuses to
// retain if the answer is no. What can be caught here is the operator
// who turned the switch on and never named a key, which is otherwise a
// deployment that believes it is keeping thirty days and is keeping
// none.
func (c *Config) validateHistory(warn warnFunc) {
	if c.History.Enabled && c.History.KeyFile == "" {
		c.History.Enabled = false
		warn("CFG-0080", "history.keyFile",
			"retention is on but no key file is set -- there is no unencrypted mode, so nothing would be retained",
			"false",
			"set retention.keyFile to a key mounted outside the data directory, or leave retention off")
	}
	if c.History.Days < retention.MinDays {
		was := c.History.Days
		c.History.Days = retention.DefaultDays
		warn("CFG-0081", "history.days",
			fmt.Sprintf("%d days is not a usable history -- the day just written would be dropped on the next flush, leaving retention on and holding nothing", was),
			fmt.Sprintf("%d", c.History.Days),
			"set a positive number of days to keep, e.g. 30")
	} else if c.History.Days > retention.MaxDays {
		// No Applied -- the figure is kept as written (#1512, owner
		// 2026-11-27). Clamping it would delete the older history an
		// install asked to keep, on nothing more than an upgrade; the
		// warning only says Settings cannot draw it or set it again.
		warn("CFG-0084", "history.days",
			fmt.Sprintf("%d days is more than the %d days Settings can set -- it is kept as written and no history is deleted, but the Settings slider only reaches %d", c.History.Days, retention.MaxDays, retention.MaxDays),
			"",
			fmt.Sprintf("leave it to keep %d days, or set %d or fewer to manage it from Settings", c.History.Days, retention.MaxDays))
	}
	if c.History.MaxBytes < retention.MinBytes {
		was := c.History.MaxBytes
		c.History.MaxBytes = retention.DefaultMaxBytes
		warn("CFG-0082", "history.maxBytes",
			fmt.Sprintf("%d bytes is smaller than a single day at any realistic rate, so every flush would drop all but the open day", was),
			fmt.Sprintf("%d", c.History.MaxBytes),
			fmt.Sprintf("set a cap of at least %d bytes, e.g. 1073741824 for 1 GiB", retention.MinBytes))
	}
}

func (c *Config) validateAuth(fatal problemFunc) {
	// A session that never idles out is a credential that never expires.
	if c.Auth.SessionTTL <= 0 {
		fatal("CFG-0020", "auth.sessionTTL",
			fmt.Sprintf("%s means sessions never expire", c.Auth.SessionTTL),
			"set a positive duration such as 1h")
	}
	// Serving TLS while issuing cookies without the Secure flag is a
	// contradiction, and a downgrade: the cookie becomes sendable over a
	// plain connection that this deployment has otherwise ruled out.
	if c.TLS.Enabled && !c.Auth.SecureCookie {
		fatal("CFG-0021", "auth.secureCookie",
			"is false while tls.enabled is true, so session cookies would be issued without the Secure flag",
			"set auth.secureCookie: true, or set tls.enabled: false if you really terminate TLS elsewhere")
	}
	switch c.Auth.AdminPasskey {
	case "", AdminPasskeyRequired, AdminPasskeyOptional:
	default:
		fatal("CFG-0022", "auth.adminPasskey",
			fmt.Sprintf("%q is not a known value", c.Auth.AdminPasskey),
			"set required or optional, or leave it unset to let publicUrl decide")
	}
}

// The two values auth.adminPasskey takes (#1202, ruling 1). Unset is a
// third state of its own: publicUrl decides (see main's
// adminPasskeyRule).
const (
	AdminPasskeyRequired = "required"
	AdminPasskeyOptional = "optional"
)

// validateAdminPasskey refuses auth.adminPasskey: required where no
// passkey can ever be made (#1202, ruling 1). Fatal rather than a
// warning with a substitute: quietly running admins without a rule the
// operator asked for is the silent failure gauntlet's own refusal exists
// to prevent (gate.New refuses the same combination), and the operator
// gets this code and key instead of that library's error.
func (c *Config) validateAdminPasskey(fatal problemFunc) {
	if c.Auth.AdminPasskey != AdminPasskeyRequired || PasskeysPossible(c.PublicURL) {
		return
	}
	fatal("CFG-0023", "auth.adminPasskey",
		"is required, but publicUrl is not an https address on a domain name, so no admin could ever register the passkey the rule holds them to",
		"set publicUrl to the https address people reach MikroView on, or set auth.adminPasskey: optional")
}

// PasskeysPossible reports whether a browser can make a passkey for
// publicURL: an absolute URL whose host is a name rather than an IP
// address, over https -- or plain http on localhost, which browsers
// count as a secure context. Written out here so a config can be judged
// without building gauntlet's relying party, which also refuses some
// host names, such as the single word "nas"; gate.New refuses to start
// on one of those when auth.adminPasskey is required.
func PasskeysPossible(publicURL string) bool {
	u, err := url.Parse(strings.TrimSpace(publicURL))
	if err != nil || !u.IsAbs() || u.Host == "" {
		return false
	}
	if net.ParseIP(u.Hostname()) != nil {
		return false
	}
	return u.Scheme == "https" || (u.Scheme == "http" && u.Hostname() == "localhost")
}

// KeyRequired is the refusal every start-up path gives when no key is
// mounted (#1202, rulings 2 and 12): the server, setup-only mode, and
// the five command-line tools that open the account stores. One function
// so the code and the words cannot drift between them -- an operator who
// meets it from a recovery command must read what the server says.
//
// keyErr is retention.LoadKey's error: ErrNoKey when nothing is
// configured (noKey true), or why a configured key could not be used.
// Either way there is nothing to seal the account stores under, and
// gauntlet will not hold them in the clear, so nothing starts.
//
// A configured key that could not be used is never answered with the
// make-a-key command: the file may be the live key with a permission or
// mount mistake, and `>` would truncate it (v0.7.0 audit O1-S1).
func KeyRequired(keyFile string, noKey bool, keyErr error) Problem {
	msg := "no key is mounted, and from v0.7.0 MikroView keeps its accounts, API tokens, recovery keys and sign-in history sealed under one -- there is no unencrypted mode, so nothing has been started or written"
	remediation := "if no key exists yet, make one with `(umask 077; set -C; head -c 32 /dev/urandom | base64 > mikroview/keys/history.key) && sudo chown 1000:1000 mikroview/keys/history.key` (the app folder's keys/history.key, " +
		"read from /etc/mikroview in the container), or point history.keyFile -- or MIKROVIEW_HISTORY_KEY_FILE -- at a key file kept outside " +
		"the data directory, then start again. Never write a new key over one that exists: anything sealed under it can only be opened with it. " +
		"Keep a copy of the key somewhere safe: without it the sealed data cannot be read"
	example := examplesByCode["CFG-0083"]
	if !noKey {
		msg = fmt.Sprintf("is set to %s but could not be used (%v), and from v0.7.0 MikroView keeps its accounts, API tokens, recovery keys and sign-in history sealed under it -- there is no unencrypted mode, so nothing has been started or written", keyFile, keyErr)
		remediation = fmt.Sprintf("check the file at %s rather than making a new key: anything sealed under an existing key can only be opened with that key, "+
			"and writing a fresh one over it loses the accounts, API tokens, recovery keys and retained history for good. If the file is there but "+
			"MikroView cannot read it, make it readable by the account MikroView runs as (uid 1000 in the container: on the host, `sudo chown 1000:1000` "+
			"then `chmod 600` on the file -- mikroview/keys/history.key in the Compose layout); if the setting points at the wrong place, point "+
			"history.keyFile -- or MIKROVIEW_HISTORY_KEY_FILE -- at the right key file; then start again. A file holding fewer than 32 bytes never "+
			"sealed anything and can be replaced with a fresh key. Keep a copy of the key somewhere safe: without it the sealed data cannot be read", keyFile)
		example = "history:\n  keyFile: /etc/mikroview/keys/history.key   # the existing key, unchanged"
	}
	return Problem{
		Code: "CFG-0083", Severity: SeverityFatal, Key: "history.keyFile", Message: msg,
		Remediation: remediation,
		Example:     example,
		Docs:        docsAnchor("CFG-0083"),
	}
}

// KeyRequiredHistoryUnreadable is KeyRequired for setup-only mode when
// the config file's history section -- where history.keyFile lives --
// could not be read (#1202 review R13). "No key is mounted" would be
// wrong there: a key may well be named in the part that failed. So it
// says what happened and names the two places a key is found without
// that section: MIKROVIEW_HISTORY_KEY_FILE, and the app folder's
// keys/history.key at appFolderKey. Same code as KeyRequired.
func KeyRequiredHistoryUnreadable(appFolderKey string) Problem {
	return Problem{
		Code: "CFG-0083", Severity: SeverityFatal, Key: "history.keyFile",
		Message: "cannot be found: the config file's history section could not be read, so any key it names is unknown, " +
			"and none was found anywhere else -- the account stores are sealed under that key, so nothing has been started or written",
		Remediation: fmt.Sprintf("set MIKROVIEW_HISTORY_KEY_FILE to the key file's path, or put the key at %s, and start again; "+
			"then fix the history section in the config editor", appFolderKey),
		Example: examplesByCode["CFG-0083"],
		Docs:    docsAnchor("CFG-0083"),
	}
}

// validateNotify warns about a webhook that would ship this
// deployment's flag data, and whatever credential is configured to reach
// the receiver, in cleartext.
//
// A warning rather than a fatal: notify.webhook.url legitimately points
// at something on the operator's own LAN (a self-hosted ntfy, Home
// Assistant), where plain HTTP is a considered choice rather than a
// mistake. What it must not be is an unnoticed one -- notify.webhook.
// headers exists precisely to carry a credential, and config.go's own
// documentation steers operators towards putting one there. See #285.
func (c *Config) validateNotify(warn warnFunc) {
	url := strings.TrimSpace(c.Notify.Webhook.URL)
	if url == "" || !strings.HasPrefix(strings.ToLower(url), "http://") {
		return
	}
	if len(c.Notify.Webhook.Headers) > 0 {
		warn("CFG-0050", "notify.webhook.url",
			"is a plain http:// URL while notify.webhook.headers or notify.webhook.headerFiles is set, so the credential in those headers and every flag's contents cross the network in cleartext",
			"sending anyway",
			"use an https:// URL, or accept this deliberately if the receiver is on a network you control end to end")
		return
	}
	warn("CFG-0051", "notify.webhook.url",
		"is a plain http:// URL, so every flag's contents -- source addresses, rule labels and detector detail -- cross the network in cleartext",
		"sending anyway",
		"use an https:// URL, or accept this deliberately if the receiver is on a network you control end to end")
}

// validateOIDC mirrors, at config-check time, the four conditions
// main.go checks at startup before wiring SSO.
//
// -validate-config is documented as deliberately stricter than the
// server, and it performed no OIDC validation at all (#267 finding 14):
// a block missing publicBaseUrl, or clientId/clientSecret, or pointed at
// a provider mikroview refuses outright, passed cleanly. The server then
// logs an error and leaves SSO off -- so the operator's first sign that
// their config is wrong is that the SSO button is not there.
//
// Warnings, not fatals, and that is the point of the split. The server
// deliberately fails soft here -- a half-configured SSO block leaves SSO
// off and local login working, because taking a running deployment down
// over an optional integration would be the worse outcome. Making these
// fatal would do exactly that. -validate-config exits non-zero on
// warnings too (see runValidateConfig), so a pipeline still fails, which
// is where "stricter than the server" actually lives.
//
// Applied says what the operator gets rather than naming a substituted
// value: nothing is filled in on their behalf, and pretending otherwise
// would be worse than saying so.
//
// The multi-tenant issuer check calls gauntlet/oidc's
// IsMultiTenantIssuer rather than keeping its own copy of the list. This package is otherwise a
// dependency-free leaf, and the one exception is deliberate: the
// alternative is a second copy of a security allowlist that would drift
// from the first, which is worse than the import.
func (c *Config) validateOIDC(warn warnFunc) {
	if c.OIDC.IssuerURL == "" {
		// Not configured, which is the default and entirely fine.
		return
	}
	if c.OIDC.PublicBaseURL == "" {
		warn("CFG-0060", "oidc.publicBaseUrl",
			"is empty while oidc.issuerUrl is set, so MikroView cannot build the redirect URI",
			"SSO login disabled; local login unaffected",
			"set oidc.publicBaseUrl to the URL your users reach MikroView on, exactly as registered with the provider")
	}
	// A file that could not be used has its own refusal (CFG-0111).
	if c.OIDC.ClientID == "" || (c.OIDC.ClientSecret == "" && c.OIDC.ClientSecretFile == "") {
		warn("CFG-0061", "oidc.clientId",
			"oidc.clientId is empty, or neither oidc.clientSecretFile nor oidc.clientSecret is set, while oidc.issuerUrl is set",
			"SSO login disabled; local login unaffected",
			"set the ID and the secret from the client your provider issued, or remove oidc.issuerUrl to turn SSO off deliberately")
	}
	if goidc.IsMultiTenantIssuer(c.OIDC.IssuerURL) {
		warn("CFG-0062", "oidc.issuerUrl",
			"names a multi-tenant provider, which MikroView does not support",
			"SSO login disabled; local login unaffected",
			"use a self-hosted provider (Authentik, Keycloak, Zitadel) or a single-tenant Entra issuer URL, where the issuer itself restricts who can sign in")
	}
}

// validatePublicURL checks publicUrl (issue #1250): the address
// WebAuthn needs to bind a passkey to, since it refuses outright to
// register one against a bare IP address, and MikroView never infers
// this address from a request's Host header (same redirect_uri-confusion
// reasoning validateOIDC's doc comment gives for oidc.publicBaseUrl).
//
// Warn-and-degrade throughout, never fatal -- see docs/plans/
// passkeys-second-factor.md's "public URL setting" section. An install
// reached only by IP address, or with this unset entirely, keeps working
// exactly as it does today; it simply cannot offer passkeys, in the
// specific way each check below names. internal/api computes the actual
// ready/unset/ip/insecure/host-refused status a boot-time RP construction needs from
// the value this leaves behind -- this function's job stops at warning
// the operator and leaving publicUrl in a state that value can trust.
func (c *Config) validatePublicURL(warn warnFunc) {
	raw := strings.TrimSpace(c.PublicURL)
	if raw != "" {
		u, err := url.Parse(raw)
		if err != nil || !u.IsAbs() || u.Host == "" {
			// Not recoverable -- there's no host to extract a status
			// from, so this is treated as though the setting were never
			// made rather than left in place for a later check to trip
			// over.
			c.PublicURL = ""
			warn("CFG-0100", "publicUrl",
				fmt.Sprintf("%q does not parse as an absolute URL (a scheme and a host are both required)", raw),
				"ignored; passkeys unavailable",
				"set the https address people reach MikroView on, e.g. https://mikroview.example.com:8443")
		} else {
			// IP-literal and insecure-scheme are independent problems --
			// a value can trip either, both, or neither -- so each gets
			// its own check rather than an early return.
			if _, err := netip.ParseAddr(u.Hostname()); err == nil {
				warn("CFG-0101", "publicUrl",
					fmt.Sprintf("host %q is an IP address -- WebAuthn refuses to bind a passkey to one", u.Hostname()),
					`passkeys unavailable (status "ip")`,
					"set a hostname you actually use to reach MikroView, e.g. https://mikroview.home.lan:8443, or leave publicUrl unset")
			}
			// Any scheme that is not https, rather than http alone.
			// CFG-0102 names http because that is what an operator
			// actually mistypes, but the runtime side (gauntlet/passkey's
			// New, see main's newRelyingParty) treats every non-https scheme as
			// insecure, and the two have to agree: a setting that
			// switches passkeys off while this check stays silent is
			// the silent failure the design rules out. http on
			// localhost is the one exemption, because a browser counts
			// it as a secure context.
			if u.Scheme != "https" && (u.Scheme != "http" || u.Hostname() != "localhost") {
				warn("CFG-0102", "publicUrl",
					fmt.Sprintf("scheme is %q, and browsers only offer passkeys over https", u.Scheme),
					`passkeys unavailable (status "insecure")`,
					"use an https:// URL, or a reverse proxy that terminates TLS at that address")
			}
			// A path, query or fragment is not wrong the way the above
			// two are -- WebAuthn only cares about the origin -- so this
			// warns and strips rather than degrading availability.
			if (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
				u.Path, u.RawPath = "", ""
				u.RawQuery = ""
				u.Fragment, u.RawFragment = "", ""
				stripped := u.String()
				warn("CFG-0103", "publicUrl",
					fmt.Sprintf("%q carries a path, query or fragment -- only the origin matters to WebAuthn", raw),
					stripped,
					"set only the scheme, host and port, e.g. https://mikroview.example.com:8443")
				c.PublicURL = stripped
			}
		}
	}

	// oidc.publicBaseUrl and publicUrl usually name the same address,
	// but neither falls back to the other (see PublicURL's doc comment
	// for why) -- this is the whole of what closes that gap: a nudge,
	// never a substitution.
	if strings.TrimSpace(c.OIDC.PublicBaseURL) != "" && strings.TrimSpace(c.PublicURL) == "" {
		warn("CFG-0104", "publicUrl",
			"oidc.publicBaseUrl is set but publicUrl is not -- they usually name the same address",
			"passkeys unavailable",
			"set publicUrl to the same address as oidc.publicBaseUrl, unless they genuinely differ")
	}
}

func (c *Config) validateDevices(fatal problemFunc) {
	seen := make(map[string]int, len(c.Devices))
	seenID := make(map[string]int, len(c.Devices))
	for i, d := range c.Devices {
		key := fmt.Sprintf("devices[%d].sourceIp", i)
		ip := strings.TrimSpace(d.SourceIP)
		if ip == "" {
			continue // unconfigured devices are discovered by their raw IP
		}
		if _, err := netip.ParseAddr(ip); err != nil {
			fatal("CFG-0030", key, fmt.Sprintf("%q is not an IP address", d.SourceIP),
				"use the address the router sends syslog from, e.g. 192.168.1.1")
			continue
		}
		canonical := ipscope.Canonical(ip)
		if prev, dup := seen[canonical]; dup {
			// A duplicate silently shadows the earlier device: events
			// land under whichever entry wins, and the other never
			// appears. Worse than a typo because everything looks fine.
			fatal("CFG-0031", key,
				fmt.Sprintf("%s is already used by devices[%d] (%q)", canonical, prev, c.Devices[prev].Name),
				"give each device a distinct sourceIp, or remove the duplicate entry")
			continue
		}
		seen[canonical] = i

		// id is the device's identity everywhere downstream -- it keys
		// pushed router state and scopes an ingest token (see
		// gauntlet.Token.Device), so two devices sharing one is two
		// routers wearing one identity: either can then supply host
		// names for the other's traffic, defeating the per-device
		// scoping issue #285 added. Left unset it defaults to sourceIp
		// (see Config.normaliseDevices), so a collision here is always
		// an explicit one.
		id := strings.TrimSpace(d.ID)
		if id == "" {
			id = canonical
		}
		if prev, dup := seenID[id]; dup {
			fatal("CFG-0032", fmt.Sprintf("devices[%d].id", i),
				fmt.Sprintf("%q is already used by devices[%d]", id, prev),
				"give each device a distinct id -- it is what pushed router state and ingest tokens are keyed by")
			continue
		}
		seenID[id] = i

		// An id that is some *other* device's address is the same
		// collision by a longer route: a router discovered from that
		// address takes it as its own id (internal/device.Registry.
		// Resolve), and the two merge.
		if _, err := netip.ParseAddr(id); err == nil && ipscope.Canonical(id) != canonical {
			fatal("CFG-0033", fmt.Sprintf("devices[%d].id", i),
				fmt.Sprintf("%q is an IP address that is not this device's sourceIp (%s)", id, canonical),
				"use a name (e.g. \"edge-router\"), or this device's own sourceIp -- an address belonging to another router would merge the two")
		}
	}
}

// defaultRetention/defaultMaxMemory are read from Default() rather than
// restated, so a clamp can never substitute something different from
// what a fresh install would have used. Restating them would be exactly
// the kind of quiet drift this whole feature exists to catch.
var (
	defaultRetention         = defaults().Store.Retention
	defaultMaxMemory         = defaults().Store.MaxMemory
	defaultMatchLogPath      = defaults().Watchlist.MatchLogPath
	defaultMatchLogCapacity  = defaults().Watchlist.MatchLogCapacity
	defaultMatchLogRetention = defaults().Watchlist.MatchLogRetention
	defaultBaselineDays      = defaults().Baseline.Days
	defaultBaselineOf        = defaults().Baseline.Of
	defaultHostQuietAfter    = defaults().Baseline.HostQuietAfter

	defaultDecommissionCleanWindow = defaults().Engine.DecommissionCleanWindow
)

// validateEngine clamps the decommission clean window (#460) to the
// hours-scale band the owner ruled for on 2026-08-17.
//
// Clamped rather than fatal, like every other threshold in this file: a
// bad number here should not stop the server serving. Both ends matter
// and for different reasons. Too short and a segment retires before the
// evidence that would have contradicted it could plausibly have arrived
// -- a router pushes its tables every 15-30 minutes, and a device that
// only speaks on an hourly timer would never get the chance to reveal
// itself, so the map would report a clean decommission it never
// observed. Too long and the ruling's own words stop being true: hours,
// not days.
func (c *Config) validateEngine(warn warnFunc) {
	if c.Engine.DecommissionCleanWindow < decommission.MinCleanWindow || c.Engine.DecommissionCleanWindow > decommission.MaxCleanWindow {
		was := c.Engine.DecommissionCleanWindow
		c.Engine.DecommissionCleanWindow = defaultDecommissionCleanWindow
		warn("CFG-0093", "engine.decommissionCleanWindow",
			fmt.Sprintf("%s is not a usable clean window for a retiring segment -- it must be between %s and %s, so a range cannot be declared quiet before a straggler could have spoken, and a decommission still finishes in hours rather than days", was, decommission.MinCleanWindow, decommission.MaxCleanWindow),
			c.Engine.DecommissionCleanWindow.String(),
			"set how long a retired range must stay silent before it leaves the map, e.g. 6h")
	}
}

// validateBaseline clamps the establishment threshold to something the
// register can actually answer (issue #1016).
//
// Order matters: Of is checked first, because Days is only meaningful
// relative to it -- asking for 20 days out of 14 is a different mistake
// depending on which of the two the operator got wrong, and clamping the
// window first means the second check compares against a sane number
// rather than compounding the first error.
func (c *Config) validateBaseline(warn warnFunc) {
	if c.Baseline.Of <= 0 || c.Baseline.Of > baseline.MaxDays {
		was := c.Baseline.Of
		c.Baseline.Of = defaultBaselineOf
		warn("CFG-0091", "baseline.of",
			fmt.Sprintf("%d is not a usable baseline window -- it must be between 1 and %d days, the width of the per-line recurrence bitmap", was, baseline.MaxDays),
			fmt.Sprintf("%d", c.Baseline.Of),
			fmt.Sprintf("set a window of 1 to %d days, e.g. 14", baseline.MaxDays))
	}
	if c.Baseline.Days <= 0 || c.Baseline.Days > c.Baseline.Of {
		was := c.Baseline.Days
		c.Baseline.Days = defaultBaselineDays
		if c.Baseline.Days > c.Baseline.Of {
			c.Baseline.Days = c.Baseline.Of
		}
		warn("CFG-0090", "baseline.days",
			fmt.Sprintf("%d is not a usable establishment threshold against a %d-day window -- a line cannot be seen on more days than the window holds, and a threshold of zero or less would make every line established the moment it appeared", was, c.Baseline.Of),
			fmt.Sprintf("%d", c.Baseline.Days),
			"set how many distinct days a line must be seen on before it counts as established, e.g. 3")
	}
	// A non-positive quiet window would call every host quiet the instant
	// it was heard, which is worse than useless: it would grey out a
	// working network. Clamped rather than fatal, same as every other
	// threshold in this file -- a bad number here should not stop the
	// server serving.
	if c.Baseline.HostQuietAfter <= 0 {
		was := c.Baseline.HostQuietAfter
		c.Baseline.HostQuietAfter = defaultHostQuietAfter
		warn("CFG-0092", "baseline.hostQuietAfter",
			fmt.Sprintf("%s is not a usable quiet window -- every host would be drawn quiet the moment it was heard from", was),
			c.Baseline.HostQuietAfter.String(),
			"set how long a host may be silent before the map greys it out, e.g. 24h")
	}
}

// checkListenAddr reports CFG-0001 for an empty address (unless allowEmpty)
// and CFG-0002 for one net.SplitHostPort rejects.
func checkListenAddr(fatal problemFunc, key, addr string, allowEmpty bool, emptyHint, badHint string) {
	if addr == "" {
		if !allowEmpty {
			fatal("CFG-0001", key, "is empty", emptyHint)
		}
		return
	}
	if _, _, err := net.SplitHostPort(addr); err != nil {
		fatal("CFG-0002", key, fmt.Sprintf("%q is not a valid listen address", addr), badHint)
	}
}
