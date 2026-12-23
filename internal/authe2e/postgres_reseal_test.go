// SPDX-License-Identifier: AGPL-3.0-only

package authe2e

// #1807, through the real binary: a server start on Postgres re-seals the
// four sign-in rows (accounts, tokens, sign-ins, recovery keys) in
// gauntlet's version 2 format, once, and only when nothing is left that
// could refuse the start. Written from the issue before the code exists.
//
// Version 1 rows. Gauntlet no longer writes them, so each is made by
// retention.Key.Seal, the code whose format version 1 is, from the
// document a real install saved, and put in the {"sealed": ...} form a row
// holds. v1Payload has gauntlet open every one before a test relies on it.
//
// The Postgres tests skip without MIKROVIEW_TEST_POSTGRES. Their names
// contain "Postgres", which is how CI's test:postgres job picks them.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	gpersist "github.com/tomlawesome/gauntlet/persist"

	"github.com/tomlawesome/mikroview/internal/retention"
)

// signInStores are the four rows, by row name, with the words a log line
// may name each by.
var signInStores = []struct {
	name  string
	named *regexp.Regexp
}{
	{"auth", regexp.MustCompile(`(?i)\bauth\b|\baccounts?\b`)},
	{"tokens", regexp.MustCompile(`(?i)\btokens?\b`)},
	{"signins", regexp.MustCompile(`(?i)\bsign-?ins\b|\bsign-in history\b`)},
	{"recovery_keys", regexp.MustCompile(`(?i)\brecovery[-_ ]keys?\b`)},
}

// rowState is one row as Postgres holds it. xmin is the transaction that
// last wrote the row, so it shows a write even of the same bytes.
type rowState struct {
	payload              string
	version              int64
	updatedAt, writtenBy string
}

// signInRows reads the four rows; one that does not exist is left out.
func (p *pgEnv) signInRows(t *testing.T) map[string]rowState {
	t.Helper()
	out := map[string]rowState{}
	for _, s := range signInStores {
		var r rowState
		err := p.conn.QueryRow(context.Background(),
			`SELECT payload, version, updated_at::text, xmin::text FROM store_blob WHERE name = $1`, s.name).
			Scan(&r.payload, &r.version, &r.updatedAt, &r.writtenBy)
		if errors.Is(err, pgx.ErrNoRows) {
			continue
		}
		if err != nil {
			t.Fatalf("reading the %q row: %v", s.name, err)
		}
		out[s.name] = r
	}
	return out
}

func (p *pgEnv) setPayload(t *testing.T, name, payload string) {
	t.Helper()
	tag, err := p.conn.Exec(context.Background(), `UPDATE store_blob SET payload = $2 WHERE name = $1`, name, payload)
	if err != nil || tag.RowsAffected() != 1 {
		t.Fatalf("writing the %q row: %v (%d rows)", name, err, tag.RowsAffected())
	}
}

// wantRowsUntouched fails for every row written, made or removed between
// before and after.
func wantRowsUntouched(t *testing.T, what string, before, after map[string]rowState) {
	t.Helper()
	for _, s := range signInStores {
		if before[s.name] != after[s.name] {
			t.Errorf("%s: the %q row was written: seal version %d, row version %d, before; seal version %d, row version %d, after",
				what, s.name, sealVersionOf(t, before[s.name].payload), before[s.name].version,
				sealVersionOf(t, after[s.name].payload), after[s.name].version)
		}
	}
}

// envelope is the sealed bytes inside a row's {"sealed": ...}.
func envelope(t *testing.T, payload string) []byte {
	t.Helper()
	var env struct {
		Sealed []byte `json:"sealed"`
	}
	if err := json.Unmarshal([]byte(payload), &env); err != nil || len(env.Sealed) < 5 || string(env.Sealed[:4]) != "MVS1" {
		t.Fatalf("not a sealed row (%v): %.80s", err, payload)
	}
	return env.Sealed
}

// sealVersionOf is the version byte of a row's envelope, or 0 for no row.
func sealVersionOf(t *testing.T, payload string) int {
	t.Helper()
	if payload == "" {
		return 0
	}
	return int(envelope(t, payload)[4])
}

func rowOf(t *testing.T, envelope []byte) string {
	t.Helper()
	raw, err := json.Marshal(map[string][]byte{"sealed": envelope})
	must(t, err)
	return string(raw)
}

// openRow is what gauntlet reads from a row of the named store.
func openRow(t *testing.T, key *retention.Key, name, payload string) string {
	t.Helper()
	mem := gpersist.NewMemory()
	_, err := mem.Save(context.Background(), []byte(payload), 0)
	must(t, err)
	b, err := gpersist.Encrypt(mem, key.Material(), gpersist.EncryptOptions{Label: name})
	must(t, err)
	snap, err := b.Load(context.Background())
	if err != nil {
		t.Fatalf("gauntlet does not open the %q row: %v", name, err)
	}
	return string(snap.Payload)
}

// v1Payload is doc as a version 1 row of the named store, checked: it says
// version 1 and gauntlet opens it to doc.
func v1Payload(t *testing.T, key *retention.Key, name, doc string) string {
	t.Helper()
	sealed, err := key.Seal(retention.StateStoreKeyInfo, []byte(name), []byte(doc))
	must(t, err)
	payload := rowOf(t, sealed)
	if v := sealVersionOf(t, payload); v != 1 {
		t.Fatalf("test setup: the row made for %q is version %d, want 1", name, v)
	}
	if got := openRow(t, key, name, payload); got != doc {
		t.Fatalf("test setup: gauntlet reads the version 1 %q row as something else", name)
	}
	return payload
}

// v1Install is a stopped install on Postgres whose four rows are version 1.
type v1Install struct {
	p     *pgEnv
	w     *world
	key   *retention.Key
	token string            // an api token
	keys  []string          // the recovery keys
	docs  map[string]string // each row's document
	v1    map[string]string // each row, sealed as version 1
	v2    map[string]string // each row as the install saved it
}

func (in *v1Install) opts() Opts { return Opts{Root: in.w.a.root, PostgresDSN: in.p.dsn} }

// signInData gives a new install something in each of the four stores, and
// stops it. heir is an account besides the admin.
func signInData(t *testing.T, w *world, o Opts) (token string, keys []string) {
	t.Helper()
	w.newUser(t, "heir", "user")
	r := w.c.post("/api/tokens", map[string]any{"name": "grafana", "password": w.admin.pass})
	wantStatus(t, "mint a token", r, 201)
	var minted mintedToken
	r.json(t, &minted)
	if minted.Value == "" {
		t.Fatalf("test setup: no token in %s", r.Body)
	}
	_, r = w.signIn(t, w.admin, w.admin.recovery(t))
	wantStatus(t, "sign-in", r, 200)
	w.a.stop() // saves the sign-in history
	o.Root = w.a.root
	code, out, _ := cli(t, o, "saved\n", "-generate-recovery-keys")
	if code != 0 {
		t.Fatalf("-generate-recovery-keys: exit %d\n%s", code, out)
	}
	return minted.Value, recoveryKeys(t, out)
}

func newV1Install(t *testing.T) *v1Install {
	t.Helper()
	p := newPG(t)
	in := &v1Install{p: p, w: bootstrap(t, Opts{PostgresDSN: p.dsn}),
		docs: map[string]string{}, v1: map[string]string{}, v2: map[string]string{}}
	in.token, in.keys = signInData(t, in.w, Opts{PostgresDSN: p.dsn})
	key, err := retention.LoadKey(in.w.a.key)
	must(t, err)
	in.key = key
	rows := p.signInRows(t)
	for _, s := range signInStores {
		row, ok := rows[s.name]
		if !ok {
			t.Fatalf("test setup: the install has no %q row", s.name)
		}
		in.v2[s.name] = row.payload
		in.docs[s.name] = openRow(t, key, s.name, row.payload)
		in.v1[s.name] = v1Payload(t, key, s.name, in.docs[s.name])
	}
	in.plantV1(t)
	return in
}

func (in *v1Install) plantV1(t *testing.T) {
	t.Helper()
	for _, s := range signInStores {
		in.p.setPayload(t, s.name, in.v1[s.name])
	}
}

var (
	resealRe  = regexp.MustCompile(`(?i)\bre-?seal`)
	logLineRe = regexp.MustCompile(`^\S+\s+(?:DEBUG|INFO|WARN|ERROR)\s+(\S+)\s+(.*)$`)
)

// resealLines are the log's lines about re-sealing.
func resealLines(log string) []string {
	var out []string
	for _, l := range strings.Split(log, "\n") {
		if resealRe.MatchString(l) {
			out = append(out, l)
		}
	}
	return out
}

// storesNamed is which of the four stores a log line names: in its message,
// or, if the message names none, by the component that logged it.
func storesNamed(line string) []string {
	component, message := "", line
	if m := logLineRe.FindStringSubmatch(line); m != nil {
		component, message = m[1], m[2]
	}
	for _, text := range []string{message, component} {
		var out []string
		for _, s := range signInStores {
			if s.named.MatchString(text) {
				out = append(out, s.name)
			}
		}
		if len(out) > 0 {
			return out
		}
	}
	return nil
}

// wantResealLines wants exactly one re-seal line for each of the named
// stores and no other.
func wantResealLines(t *testing.T, what, log string, stores ...string) {
	t.Helper()
	lines := resealLines(log)
	count := map[string]int{}
	for _, l := range lines {
		for _, name := range storesNamed(l) {
			count[name]++
		}
	}
	for _, name := range stores {
		if count[name] != 1 {
			t.Errorf("%s: %d log lines say the %q store was re-sealed, want 1", what, count[name], name)
		}
	}
	if len(lines) != len(stores) {
		t.Errorf("%s: %d log lines about re-sealing, want %d:\n%s", what, len(lines), len(stores), strings.Join(lines, "\n"))
	}
}

// wantResealed wants the named row re-sealed by one write since before:
// version 2, holding the same document.
func (in *v1Install) wantResealed(t *testing.T, name string, before, after map[string]rowState) {
	t.Helper()
	if v := sealVersionOf(t, after[name].payload); v != 2 {
		t.Errorf("the %q row is in seal version %d after a start, want 2", name, v)
		return
	}
	if got := openRow(t, in.key, name, after[name].payload); got != in.docs[name] {
		t.Errorf("the %q row holds a different document after the re-seal", name)
	}
	if got, want := after[name].version, before[name].version+1; got != want {
		t.Errorf("the %q row is at row version %d, want %d: it is re-sealed once", name, got, want)
	}
}

// #1807: one start moves four version 1 rows to version 2 with the same
// contents and one log line each, and the running server still reads and
// saves all of them. A second start writes nothing and logs nothing of it.
func TestPostgresStartResealsTheFourSignInRowsOnce(t *testing.T) {
	in := newV1Install(t)
	before := in.p.signInRows(t)

	a := mustStart(t, in.opts())
	after := in.p.signInRows(t)
	for _, s := range signInStores {
		in.wantResealed(t, s.name, before, after)
	}
	wantResealLines(t, "first start", a.log(), "auth", "tokens", "signins", "recovery_keys")
	if t.Failed() {
		t.FailNow() // a second start proves nothing about rows never moved
	}

	// The stores this process opened before the re-seal still work, saves
	// included: the re-seal moved each row's version on under them.
	w := &world{a: a, admin: in.w.admin}
	wantStatus(t, "the old api token", a.client().bearer(in.token, "GET", "/api/stats"), 200)
	c, r := w.signIn(t, w.admin, w.admin.recovery(t))
	wantStatus(t, "sign-in", r, 200)
	r = c.post("/api/tokens", map[string]any{"name": "after-reseal", "password": w.admin.pass})
	wantStatus(t, "mint a token after the re-seal", r, 201)
	var minted mintedToken
	r.json(t, &minted)
	a.stop()

	settled := in.p.signInRows(t)
	if doc := openRow(t, in.key, "signins", settled["signins"].payload); len(doc) <= len(in.docs["signins"]) {
		t.Error("the sign-in made after the re-seal was not added to the sign-ins row")
	}

	b := mustStart(t, in.opts())
	wantRowsUntouched(t, "second start", settled, in.p.signInRows(t))
	wantStatus(t, "the token minted after the re-seal, after a restart", b.client().bearer(minted.Value, "GET", "/api/stats"), 200)
	wantResealLines(t, "second start", b.log())
}

// #1807: a row already on version 2 is left alone, a row never written is
// not made, and neither is logged; the version 1 row beside them moves.
func TestPostgresStartResealsOnlyRowsThatNeedIt(t *testing.T) {
	in := newV1Install(t)
	in.p.setPayload(t, "tokens", in.v2["tokens"])
	if v := sealVersionOf(t, in.v2["tokens"]); v != 2 {
		t.Fatalf("test setup: the install saved its tokens row in seal version %d, want 2", v)
	}
	for _, name := range []string{"signins", "recovery_keys"} {
		if _, err := in.p.conn.Exec(context.Background(), `DELETE FROM store_blob WHERE name = $1`, name); err != nil {
			t.Fatal(err)
		}
	}
	before := in.p.signInRows(t)

	a := mustStart(t, in.opts())
	a.stop()
	after := in.p.signInRows(t)
	in.wantResealed(t, "auth", before, after)
	for _, name := range []string{"tokens", "signins", "recovery_keys"} {
		if before[name] != after[name] {
			t.Errorf("the %q row was written; it had nothing to re-seal", name)
		}
	}
	wantResealLines(t, "start", a.log(), "auth")
}

// #1807: the first start on an empty database has nothing to re-seal: it
// writes the empty tokens row it always wrote (#1202 ruling 20), no other,
// and logs nothing about re-sealing.
func TestPostgresFirstStartOnAnEmptyDatabaseResealsNothing(t *testing.T) {
	p := newPG(t)
	a := mustStart(t, Opts{PostgresDSN: p.dsn})
	a.stop()
	rows := p.signInRows(t)
	for _, name := range []string{"auth", "signins", "recovery_keys"} {
		if _, ok := rows[name]; ok {
			t.Errorf("a start with no accounts wrote the %q row", name)
		}
	}
	if rows["tokens"].version != 1 {
		t.Errorf("the empty tokens row is at row version %d, want 1: written once", rows["tokens"].version)
	}
	wantResealLines(t, "start", a.log())
}

// #1807: whichever row is damaged, the start is refused, the message names
// that store, and none of the four rows is written. Paired: with the row
// put back the install starts and re-seals all four.
func TestPostgresADamagedSignInRowRefusesTheStartAndNoRowIsWritten(t *testing.T) {
	in := newV1Install(t)
	for _, s := range signInStores {
		t.Run(s.name, func(t *testing.T) {
			in.plantV1(t)
			broken := bytes.Clone(envelope(t, in.v1[s.name]))
			broken[len(broken)-1] ^= 0x01
			in.p.setPayload(t, s.name, rowOf(t, broken))
			before := in.p.signInRows(t)

			code, out, _ := refused(t, in.opts())
			if code == 0 {
				t.Errorf("exit status 0 with a damaged %q row\n%s", s.name, out)
			}
			named := false
			for _, l := range strings.Split(out, "\n") {
				if m := logLineRe.FindStringSubmatch(l); m != nil && strings.Contains(l, " ERROR ") && s.named.MatchString(m[2]) {
					named = true
				}
			}
			if !named {
				t.Errorf("no error in the log names the %q store:\n%s", s.name, out)
			}
			wantRowsUntouched(t, "a start refused over the "+s.name+" row", before, in.p.signInRows(t))
			wantResealLines(t, "refused start", out)
		})
	}
	t.Run("all rows whole again", in.wantAGoodStartReseals)
}

// wantAGoodStartReseals starts the install on four version 1 rows and wants
// them all on version 2.
func (in *v1Install) wantAGoodStartReseals(t *testing.T) {
	in.plantV1(t)
	before := in.p.signInRows(t)
	a := mustStart(t, in.opts())
	a.stop()
	after := in.p.signInRows(t)
	for _, s := range signInStores {
		in.wantResealed(t, s.name, before, after)
	}
}

// #1807: a start refused after every store has opened changes none of the
// four rows, so the release they came from can still open them. These are
// the last things main can refuse a start over, in order: the TLS
// certificate, then the listeners' ports. A port already taken is what a
// second copy started beside a running one meets. Paired: with nothing in
// the way the install starts and re-seals all four.
func TestPostgresAStartRefusedLateResealsNothing(t *testing.T) {
	in := newV1Install(t)

	t.Run("unusable TLS certificate store", func(t *testing.T) {
		before := in.p.signInRows(t)
		dir := filepath.Join(in.w.a.data, "tls")
		must(t, os.MkdirAll(dir, 0o700))
		ca := filepath.Join(dir, "ca.crt")
		must(t, os.WriteFile(ca, []byte("not a certificate\n"), 0o600))
		defer func() { must(t, os.Remove(ca)) }()

		o := in.opts()
		o.TLS = true
		code, out, _ := refused(t, o)
		in.wantLateRefusal(t, before, code, out, "servertls:")
	})

	taken := func(t *testing.T, addr string) (string, func()) {
		t.Helper()
		l, err := net.Listen("tcp", addr)
		must(t, err)
		return l.Addr().String(), func() { _ = l.Close() }
	}
	t.Run("syslog port taken", func(t *testing.T) {
		before := in.p.signInRows(t)
		addr, free := taken(t, "127.0.0.1:0")
		defer free()
		o := in.opts()
		o.Env = map[string]string{"MIKROVIEW_LISTEN_SYSLOG_TLS": addr}
		a, env := prepare(t, o)
		code, out := a.runOnce(t, env, "")
		in.wantLateRefusal(t, before, code, out, addr+": bind: address already in use")
	})
	t.Run("web port taken", func(t *testing.T) {
		before := in.p.signInRows(t)
		a, env := prepare(t, in.opts())
		addr, free := taken(t, strings.TrimPrefix(a.base, "http://"))
		defer free()
		code, out := a.runOnce(t, env, "")
		in.wantLateRefusal(t, before, code, out, addr+": bind: address already in use")
	})

	t.Run("nothing in the way", in.wantAGoodStartReseals)
}

// wantLateRefusal wants a start stopped by the reason given, with no row
// written since before, and puts the version 1 rows back.
func (in *v1Install) wantLateRefusal(t *testing.T, before map[string]rowState, code int, out, reason string) {
	t.Helper()
	if code == 0 {
		t.Errorf("exit status 0\n%s", out)
	}
	if !strings.Contains(out, reason) {
		t.Fatalf("the start was not refused for the reason under test (%q):\n%s", reason, out)
	}
	wantRowsUntouched(t, "a refused start", before, in.p.signInRows(t))
	wantResealLines(t, "refused start", out)
	in.plantV1(t)
}

// #1807: the command-line tools open these stores but do not re-seal them.
// A command that is refused writes no row; one that succeeds saves the rows
// it changes (-transfer-admin: accounts and recovery keys) and leaves the
// other two on version 1.
func TestPostgresCommandsDoNotResealTheSignInRows(t *testing.T) {
	in := newV1Install(t)
	for _, args := range [][]string{
		{"-generate-recovery-keys"}, // keys exist, so it refuses
		{"-recover-admin-account"},
		{"-transfer-admin", "heir"},
		{"-clear-second-factor", "heir"},
	} {
		t.Run(args[0]+" refused", func(t *testing.T) {
			in.plantV1(t)
			before := in.p.signInRows(t)
			code, out, _ := cli(t, in.opts(), "WRONGKEYWRONGKEYWRONGKEYWRONGKEY\nsaved\n", args...)
			if code == 0 {
				t.Errorf("%v exited 0 with a wrong recovery key:\n%s", args, out)
			}
			wantRowsUntouched(t, args[0], before, in.p.signInRows(t))
			wantResealLines(t, args[0], out)
		})
	}
	t.Run("-transfer-admin done", func(t *testing.T) {
		before := in.p.signInRows(t)
		code, out, _ := cli(t, in.opts(), in.keys[0]+"\nsaved\n", "-transfer-admin", "heir")
		if code != 0 {
			t.Fatalf("-transfer-admin exit %d:\n%s", code, out)
		}
		after := in.p.signInRows(t)
		if before["auth"] == after["auth"] {
			t.Error("test setup: the transfer did not write the accounts row, so it did not reach the stores")
		}
		for _, name := range []string{"tokens", "signins"} {
			if before[name] != after[name] {
				t.Errorf("-transfer-admin wrote the %q row, which it does not change", name)
			}
		}
		wantResealLines(t, "-transfer-admin", out)
	})
}

// #1807: on the file backend nothing changes: MikroView's own sealing of
// its files stays as it is, so a start leaves the four sign-in files byte
// for byte and says nothing about re-sealing.
func TestFileBackendStartLeavesTheSignInFilesAlone(t *testing.T) {
	t.Parallel()
	w := bootstrap(t, Opts{})
	signInData(t, w, Opts{})
	files := []string{"users.json", "tokens.json", "signins.json", "recovery.json"}
	before := map[string][]byte{}
	for _, name := range files {
		before[name] = readBytes(t, w.a.file(name))
		if !bytes.HasPrefix(before[name], []byte("MVS1\x01")) {
			t.Fatalf("test setup: %s is not one of MikroView's sealed files: %.8q", name, before[name])
		}
	}
	a := mustStart(t, Opts{Root: w.a.root})
	a.stop()
	for _, name := range files {
		if !bytes.Equal(readBytes(t, w.a.file(name)), before[name]) {
			t.Errorf("a start on the file backend rewrote %s", name)
		}
	}
	wantResealLines(t, "start on files", a.log())
}
