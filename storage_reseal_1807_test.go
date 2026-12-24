// SPDX-License-Identifier: AGPL-3.0-only

package main

// #1807: the parts of resealSignInRows a start of the real binary cannot
// be made to reach (internal/authe2e covers the rest): a row damaged after
// its store opened, two servers at once, and a crash between two rows.

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"
	"sync"
	"testing"

	gpersist "github.com/tomlawesome/gauntlet/persist"

	"github.com/tomlawesome/mikroview/internal/retention"
)

var resealTestRows = []string{authStoreAccounts, authStoreTokens, authStoreSignIns, authStoreRecoveryKeys}

// resealWorld is the four rows, each a version 1 document of its own name.
type resealWorld struct {
	key  *retention.Key
	rows map[string]*gpersist.Memory
}

func newResealWorld(t *testing.T) *resealWorld {
	t.Helper()
	w := &resealWorld{key: mountRestoreKey(t), rows: map[string]*gpersist.Memory{}}
	for _, name := range resealTestRows {
		sealed, err := w.key.Seal(retention.StateStoreKeyInfo, []byte(name), []byte(`{"doc":"`+name+`"}`))
		if err != nil {
			t.Fatal(err)
		}
		w.rows[name] = gpersist.NewMemory()
		w.put(t, name, sealed)
	}
	return w
}

func (w *resealWorld) load(t *testing.T, name string) gpersist.Snapshot {
	t.Helper()
	snap, err := w.rows[name].Load(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return snap
}

func (w *resealWorld) sealed(t *testing.T, name string) []byte {
	t.Helper()
	var env struct {
		Sealed []byte `json:"sealed"`
	}
	if err := json.Unmarshal(w.load(t, name).Payload, &env); err != nil {
		t.Fatal(err)
	}
	return env.Sealed
}

func (w *resealWorld) put(t *testing.T, name string, sealed []byte) {
	t.Helper()
	raw, err := json.Marshal(map[string][]byte{"sealed": sealed})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.rows[name].Save(context.Background(), raw, w.load(t, name).Version); err != nil {
		t.Fatal(err)
	}
}

// server is a storage with the four rows open, as a start leaves it; wrap,
// if not nil, stands between it and each row.
func (w *resealWorld) server(t *testing.T, wrap func(string, gpersist.Backend) gpersist.Backend) *storage {
	t.Helper()
	s := &storage{log: slog.New(slog.DiscardHandler)}
	for _, name := range resealTestRows {
		var inner gpersist.Backend = w.rows[name]
		if wrap != nil {
			inner = wrap(name, inner)
		}
		b, err := gpersist.Encrypt(inner, w.key.Material(), gpersist.EncryptOptions{Label: name})
		if err != nil {
			t.Fatal(err)
		}
		s.sealedRows = append(s.sealedRows, sealedRow{name: name, b: b})
	}
	return s
}

// wantMoved wants each row on version 2, moved by one write, and holding
// its document.
func (w *resealWorld) wantMoved(t *testing.T) {
	t.Helper()
	for _, r := range w.server(t, nil).sealedRows {
		snap, err := r.b.Load(context.Background())
		if err != nil || string(snap.Payload) != `{"doc":"`+r.name+`"}` {
			t.Errorf("%s: reads %q, %v", r.name, snap.Payload, err)
		}
		if v := w.sealed(t, r.name)[4]; v != 2 || snap.Version != 2 {
			t.Errorf("%s: seal version %d at row version %d, want 2 at 2", r.name, v, snap.Version)
		}
	}
}

func TestResealSignInRowsWritesNothingWhenAnyRowIsDamaged(t *testing.T) {
	for _, damaged := range resealTestRows {
		t.Run(damaged, func(t *testing.T) {
			w := newResealWorld(t)
			s := w.server(t, nil)
			broken := w.sealed(t, damaged)
			broken[len(broken)-1] ^= 1
			w.put(t, damaged, broken)
			before := map[string]string{}
			for _, name := range resealTestRows {
				before[name] = string(w.load(t, name).Payload)
			}
			err := s.resealSignInRows(context.Background())
			if err == nil || !strings.Contains(err.Error(), "the "+damaged+" store") {
				t.Errorf("error %v, want one naming the %s store", err, damaged)
			}
			for _, name := range resealTestRows {
				if string(w.load(t, name).Payload) != before[name] {
					t.Errorf("the %s row was written", name)
				}
			}
		})
	}
}

// meetingRow holds the first save of each of two servers until both have
// read the row, so that one of them must lose the race.
type meetingRow struct {
	gpersist.Backend
	once sync.Once
	both *sync.WaitGroup
}

func (r *meetingRow) Save(ctx context.Context, p []byte, expect int64) (int64, error) {
	r.once.Do(func() { r.both.Done(); r.both.Wait() })
	return r.Backend.Save(ctx, p, expect)
}

func TestResealSignInRowsByTwoServersAtOnce(t *testing.T) {
	w := newResealWorld(t)
	meet := map[string]*sync.WaitGroup{}
	for _, name := range resealTestRows {
		meet[name] = &sync.WaitGroup{}
		meet[name].Add(2)
	}
	wrap := func(name string, b gpersist.Backend) gpersist.Backend {
		return &meetingRow{Backend: b, both: meet[name]}
	}
	errs := make(chan error, 2)
	for range 2 {
		s := w.server(t, wrap)
		go func() { errs <- s.resealSignInRows(context.Background()) }()
	}
	for range 2 {
		if err := <-errs; err != nil {
			t.Errorf("a server starting beside another: %v", err)
		}
	}
	w.wantMoved(t)
}

// failingRow is a row whose save never happens.
type failingRow struct{ gpersist.Backend }

func (failingRow) Save(context.Context, []byte, int64) (int64, error) {
	return 0, errors.New("the connection is gone")
}

func TestResealSignInRowsStoppedPartWayIsFinishedByTheNextStart(t *testing.T) {
	w := newResealWorld(t)
	stopped := w.server(t, func(name string, b gpersist.Backend) gpersist.Backend {
		if name == authStoreSignIns {
			return failingRow{b}
		}
		return b
	})
	if err := stopped.resealSignInRows(context.Background()); err == nil || !strings.Contains(err.Error(), "the signins store") {
		t.Errorf("error %v, want one naming the signins store", err)
	}
	if a, s := w.sealed(t, authStoreAccounts)[4], w.sealed(t, authStoreSignIns)[4]; a != 2 || s != 1 {
		t.Fatalf("test setup: accounts at seal version %d and signins at %d, want 2 and 1", a, s)
	}
	if err := w.server(t, nil).resealSignInRows(context.Background()); err != nil {
		t.Fatalf("the next start: %v", err)
	}
	w.wantMoved(t)
}
