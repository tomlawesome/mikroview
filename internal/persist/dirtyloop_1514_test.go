// SPDX-License-Identifier: AGPL-3.0-only

package persist_test

import (
	"context"
	"errors"
	"strconv"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/persist"
	"github.com/tomlawesome/mikroview/internal/persist/persisttest"
)

// #1514: one write-behind "dirty loop" in internal/persist in place of the
// four byte-identical copies in hosts, seen, baseline and device. Each
// test below pins one rule of the contract; the clock is fake wherever the
// rule is about spacing, and every real wait uses a generous deadline.

const dl1514Wait = 10 * time.Second // upper bound for any "eventually" below

// dl1514Clock is a persist.Clock driven by hand: time moves only when the
// test advances it, and advance fires every timer whose deadline it
// reaches. Same shape as the fake clocks in flags/stall_test.go.
type dl1514Clock struct {
	mu      sync.Mutex
	now     time.Time
	waiting []*dl1514Timer
}

type dl1514Timer struct {
	clock    *dl1514Clock
	deadline time.Time
	c        chan time.Time
	fired    bool
	stopped  bool
}

func newDL1514Clock() *dl1514Clock { return &dl1514Clock{now: time.Unix(1_700_000_000, 0)} }

func (c *dl1514Clock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *dl1514Clock) NewTimer(d time.Duration) persist.ClockTimer {
	c.mu.Lock()
	defer c.mu.Unlock()
	t := &dl1514Timer{clock: c, deadline: c.now.Add(d), c: make(chan time.Time, 1)}
	c.waiting = append(c.waiting, t)
	return t
}

func (c *dl1514Clock) advance(d time.Duration) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
	var remaining []*dl1514Timer
	for _, t := range c.waiting {
		if t.stopped || t.fired {
			continue
		}
		if !t.deadline.After(c.now) {
			t.fired = true
			t.c <- c.now
			continue
		}
		remaining = append(remaining, t)
	}
	c.waiting = remaining
}

// pending counts timers neither fired nor stopped: the loop is parked on
// one of them exactly when this is non-zero.
func (c *dl1514Clock) pending() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	n := 0
	for _, t := range c.waiting {
		if !t.stopped && !t.fired {
			n++
		}
	}
	return n
}

func (t *dl1514Timer) C() <-chan time.Time { return t.c }

func (t *dl1514Timer) Stop() bool {
	t.clock.mu.Lock()
	defer t.clock.mu.Unlock()
	already := t.fired
	t.stopped = true
	return !already
}

// dl1514Rig is a DirtyLoop over a real WriteBehind over a counting
// backend, with an encode func the test can script.
type dl1514Rig struct {
	t       *testing.T
	clock   *dl1514Clock
	backend *persisttest.CountingBackend
	wb      *persist.WriteBehind
	loop    *persist.DirtyLoop

	encodes atomic.Int64
	state   atomic.Int64 // the "owner state": bumped by the test, read by encode
	// failFirst makes the first failFirst encode calls return an error.
	failFirst atomic.Int64
	// hook, if set, runs inside encode after the counter is bumped.
	hook func(n int64)
}

func newDL1514Rig(t *testing.T, flush time.Duration, clk persist.Clock) *dl1514Rig {
	t.Helper()
	r := &dl1514Rig{t: t, backend: persisttest.NewCountingBackend()}
	if fc, ok := clk.(*dl1514Clock); ok {
		r.clock = fc
	}
	// The write-behind's own MinInterval is an hour: it must not be what
	// spaces the encodes (and persisttest.Flush forces a save when a test
	// wants the bytes on the backend).
	wb, _, err := persist.OpenWriteBehind(context.Background(), r.backend, "test store",
		persist.WriteBehindOptions{MinInterval: time.Hour}, func([]byte) error { return nil })
	if err != nil {
		t.Fatalf("OpenWriteBehind: %v", err)
	}
	r.wb = wb
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), dl1514Wait)
		defer cancel()
		wb.Close(ctx)
	})
	r.loop = persist.NewDirtyLoop(wb, persist.DirtyLoopOptions{FlushInterval: flush, Clock: clk}, func() ([]byte, error) {
		n := r.encodes.Add(1)
		if r.failFirst.Load() >= n {
			return nil, errors.New("encode failed")
		}
		if r.hook != nil {
			r.hook(n)
		}
		return []byte(strconv.FormatInt(r.state.Load(), 10)), nil
	})
	t.Cleanup(r.loop.Close)
	return r
}

// change simulates the owner mutating its state and marking it dirty.
func (r *dl1514Rig) change() {
	r.state.Add(1)
	r.loop.MarkDirty()
}

func (r *dl1514Rig) waitEncodes(n int64) {
	r.t.Helper()
	waitUntil1514(r.t, "encode count to reach "+strconv.FormatInt(n, 10), func() bool { return r.encodes.Load() >= n })
}

// waitParked waits until the loop is parked on exactly one timer.
func (r *dl1514Rig) waitParked() {
	r.t.Helper()
	waitUntil1514(r.t, "the loop to park on its spacing timer", func() bool { return r.clock.pending() == 1 })
}

// settle gives the loop a moment to do anything it wrongly would. It is
// only ever used to back a "nothing more happened" assertion, which can
// fail late but never spuriously.
func settle1514() { time.Sleep(60 * time.Millisecond) }

// waitPayload forces the write-behind to the backend until its stored
// document equals want.
func (r *dl1514Rig) waitPayload(want string) {
	r.t.Helper()
	waitUntil1514(r.t, "backend to hold "+strconv.Quote(want), func() bool {
		persisttest.Flush(r.t, r.wb)
		snap, err := r.backend.Load(context.Background())
		return err == nil && string(snap.Payload) == want
	})
}

func (r *dl1514Rig) stored() string {
	r.t.Helper()
	persisttest.Flush(r.t, r.wb)
	snap, err := r.backend.Load(context.Background())
	if err != nil {
		r.t.Fatalf("Load: %v", err)
	}
	return string(snap.Payload)
}

func waitUntil1514(t *testing.T, what string, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(dl1514Wait)
	for time.Now().Before(deadline) {
		if cond() {
			return
		}
		time.Sleep(2 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %s", what)
}

func TestDirtyLoopDefaultsAre2sAnd1s1514(t *testing.T) {
	if persist.DefaultFlushInterval != 2*time.Second {
		t.Errorf("DefaultFlushInterval = %v, want 2s", persist.DefaultFlushInterval)
	}
	if persist.DefaultMinInterval != time.Second {
		t.Errorf("DefaultMinInterval = %v, want 1s", persist.DefaultMinInterval)
	}
}

// A zero FlushInterval means DefaultFlushInterval.
func TestDirtyLoopZeroFlushIntervalMeansDefault1514(t *testing.T) {
	clk := newDL1514Clock()
	r := newDL1514Rig(t, 0, clk)
	r.change()
	r.waitEncodes(1)
	r.change()
	r.waitParked()
	clk.advance(persist.DefaultFlushInterval - time.Nanosecond)
	settle1514()
	if got := r.encodes.Load(); got != 1 {
		t.Fatalf("encodes just before DefaultFlushInterval = %d, want 1", got)
	}
	clk.advance(time.Nanosecond)
	r.waitEncodes(2)
}

// A nil Clock means the real clock: with a tiny interval, two separated
// changes are both encoded without anyone touching a fake.
func TestDirtyLoopNilClockUsesRealClock1514(t *testing.T) {
	r := newDL1514Rig(t, 5*time.Millisecond, nil)
	r.change()
	r.waitEncodes(1)
	r.change()
	r.waitEncodes(2)
	r.waitPayload("2")
}

// Rule: the first change after idle is encoded straight away, with no
// wait for FlushInterval and no timer.
func TestDirtyLoopFirstChangeEncodedAtOnce1514(t *testing.T) {
	clk := newDL1514Clock()
	r := newDL1514Rig(t, 2*time.Second, clk)
	r.change()
	r.waitEncodes(1) // the fake clock is never advanced
	r.waitPayload("1")
	if got := r.encodes.Load(); got != 1 {
		t.Errorf("encodes = %d, want 1", got)
	}
}

// Rule: after an encode the next waits at least FlushInterval, however
// many MarkDirty calls land in between, and they collapse into one.
func TestDirtyLoopSpacesEncodesByFlushInterval1514(t *testing.T) {
	clk := newDL1514Clock()
	const interval = 2 * time.Second
	r := newDL1514Rig(t, interval, clk)
	r.change()
	r.waitEncodes(1)

	r.change()
	r.change()
	r.waitParked()
	clk.advance(interval - time.Nanosecond)
	settle1514()
	if got := r.encodes.Load(); got != 1 {
		t.Fatalf("encodes one nanosecond before FlushInterval = %d, want 1", got)
	}
	clk.advance(time.Nanosecond)
	r.waitEncodes(2)
	settle1514()
	if got := r.encodes.Load(); got != 2 {
		t.Errorf("two changes inside one interval cost %d further encodes, want exactly 1", got-1)
	}
	r.waitPayload("3")
}

// Rule: N MarkDirty calls inside one FlushInterval cost at most two
// encodes (the immediate one, and one after the interval).
func TestDirtyLoopManyMarksCostAtMostTwoEncodes1514(t *testing.T) {
	clk := newDL1514Clock()
	const interval = 2 * time.Second
	r := newDL1514Rig(t, interval, clk)
	for i := 0; i < 1000; i++ {
		r.change()
	}
	r.waitEncodes(1)
	settle1514()
	if got := r.encodes.Load(); got > 1 {
		t.Fatalf("1000 marks inside one interval produced %d encodes before the interval passed, want at most 1", got)
	}
	clk.advance(interval)
	settle1514()
	clk.advance(interval)
	settle1514()
	if got := r.encodes.Load(); got > 2 {
		t.Errorf("1000 marks inside one interval produced %d encodes, want at most 2", got)
	}
	r.waitPayload("1000")
}

// Rule: a successful encode hands its bytes to wb.MarkDirty.
func TestDirtyLoopHandsEncodedBytesToWriteBehind1514(t *testing.T) {
	clk := newDL1514Clock()
	r := newDL1514Rig(t, 2*time.Second, clk)
	r.change()
	r.waitPayload("1")
	if saves := r.backend.Saves(); saves < 1 {
		t.Errorf("backend saves = %d, want at least 1", saves)
	}
}

// Rule: the loop clears its own dirty flag before calling encode, so a
// MarkDirty that lands while encode runs is encoded on the next round.
// Also: MarkDirty returns promptly while encode is blocked.
func TestDirtyLoopChangeDuringEncodeIsNotLost1514(t *testing.T) {
	clk := newDL1514Clock()
	const interval = 2 * time.Second
	r := newDL1514Rig(t, interval, clk)
	entered := make(chan struct{})
	release := make(chan struct{})
	r.hook = func(n int64) {
		if n == 1 {
			close(entered)
			<-release
		}
	}
	r.change() // state 1: encode 1 starts and blocks, holding the state it read before the next change
	select {
	case <-entered:
	case <-time.After(dl1514Wait):
		t.Fatal("encode never started")
	}

	done := make(chan struct{})
	go func() {
		r.change() // state 2, marked while encode 1 is running
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(dl1514Wait):
		close(release)
		t.Fatal("MarkDirty blocked while encode was running")
	}
	close(release)

	r.waitParked()
	clk.advance(interval)
	r.waitEncodes(2)
	r.waitPayload("2")
}

// MarkDirty never blocks on encode, however long encode takes, and never
// runs it on the caller's goroutine.
func TestDirtyLoopMarkDirtyNeverBlocksOnBlockedEncode1514(t *testing.T) {
	clk := newDL1514Clock()
	r := newDL1514Rig(t, 2*time.Second, clk)
	entered := make(chan struct{})
	release := make(chan struct{})
	var once sync.Once
	r.hook = func(int64) {
		once.Do(func() { close(entered) })
		<-release
	}
	r.change()
	select {
	case <-entered:
	case <-time.After(dl1514Wait):
		t.Fatal("encode never started")
	}
	done := make(chan struct{})
	go func() {
		for i := 0; i < 1000; i++ {
			r.loop.MarkDirty()
		}
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(dl1514Wait):
		close(release)
		t.Fatal("MarkDirty blocked behind a blocked encode")
	}
	if got := r.encodes.Load(); got != 1 {
		t.Errorf("encodes = %d while the first is still blocked, want 1 (MarkDirty must not encode)", got)
	}
	close(release)
}

// Rule: an encode error hands nothing to wb and puts the dirty flag back;
// the next round retries.
func TestDirtyLoopEncodeErrorHandsNothingAndRetries1514(t *testing.T) {
	clk := newDL1514Clock()
	const interval = 2 * time.Second
	r := newDL1514Rig(t, interval, clk)
	r.failFirst.Store(1)
	r.change()
	r.waitEncodes(1)
	settle1514()
	// Nothing reached the write-behind: a forced flush saves nothing.
	persisttest.Flush(t, r.wb)
	if saves := r.backend.Saves(); saves != 0 {
		t.Fatalf("backend saves after a failed encode = %d, want 0", saves)
	}

	// No new MarkDirty: the loop itself retries on its next round.
	r.waitParked()
	clk.advance(interval)
	r.waitEncodes(2)
	r.waitPayload("1")
}

// Rule: a failed encode leaves the change dirty for Flush too.
func TestDirtyLoopFlushRetriesAfterEncodeError1514(t *testing.T) {
	clk := newDL1514Clock()
	r := newDL1514Rig(t, 2*time.Second, clk)
	r.failFirst.Store(1)
	r.change()
	r.waitEncodes(1)
	r.waitParked() // dirty was put back and the loop is waiting out the interval
	r.loop.Flush()
	if got := r.encodes.Load(); got != 2 {
		t.Fatalf("encodes after Flush = %d, want 2 (the failed one, then the retry)", got)
	}
	r.waitPayload("1")
}

// Flush encodes now, on the caller's goroutine, if dirty: when Flush
// returns the encode has run and the bytes are with the write-behind.
func TestDirtyLoopFlushEncodesNowWhenDirty1514(t *testing.T) {
	clk := newDL1514Clock()
	r := newDL1514Rig(t, 2*time.Second, clk)
	r.change()
	r.waitEncodes(1)
	r.change() // the loop is now (or soon) parked on its timer; the clock never moves
	r.loop.Flush()
	if got := r.encodes.Load(); got != 2 {
		t.Fatalf("encodes after Flush = %d, want 2", got)
	}
	r.waitPayload("2")

	// The change is clean now: when the loop's timer later fires there is
	// nothing left to encode.
	clk.advance(10 * time.Second)
	settle1514()
	if got := r.encodes.Load(); got != 2 {
		t.Errorf("encodes after the timer fired = %d, want still 2", got)
	}
}

// Flush with nothing dirty does not call encode.
func TestDirtyLoopFlushWithNothingDirtyDoesNotEncode1514(t *testing.T) {
	clk := newDL1514Clock()
	r := newDL1514Rig(t, 2*time.Second, clk)
	r.loop.Flush()
	if got := r.encodes.Load(); got != 0 {
		t.Fatalf("Flush on a fresh loop called encode %d times, want 0", got)
	}
	r.change()
	r.waitEncodes(1)
	settle1514()
	r.loop.Flush()
	r.loop.Flush()
	if got := r.encodes.Load(); got != 1 {
		t.Errorf("Flush on a clean loop called encode: encodes = %d, want 1", got)
	}
}

// Rule: Flush and the loop never encode at the same time.
func TestDirtyLoopNeverEncodesConcurrently1514(t *testing.T) {
	r := newDL1514Rig(t, time.Millisecond, nil)
	var inFlight, maxInFlight atomic.Int64
	r.hook = func(int64) {
		n := inFlight.Add(1)
		for {
			m := maxInFlight.Load()
			if n <= m || maxInFlight.CompareAndSwap(m, n) {
				break
			}
		}
		time.Sleep(time.Millisecond)
		inFlight.Add(-1)
	}
	var wg sync.WaitGroup
	for g := 0; g < 4; g++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := 0; i < 50; i++ {
				r.change()
				r.loop.Flush()
			}
		}()
	}
	wg.Wait()
	r.loop.Close()
	if got := maxInFlight.Load(); got != 1 {
		t.Errorf("max concurrent encodes = %d, want 1", got)
	}
	if r.encodes.Load() == 0 {
		t.Error("no encode ran")
	}
}

// Close stops the loop, encodes a pending change once more, and returns;
// it does not close the write-behind.
func TestDirtyLoopCloseEncodesPendingChange1514(t *testing.T) {
	clk := newDL1514Clock()
	r := newDL1514Rig(t, 2*time.Second, clk)
	r.change()
	r.waitEncodes(1)
	r.change()
	r.waitParked()

	closed := make(chan struct{})
	go func() { r.loop.Close(); close(closed) }()
	select {
	case <-closed:
	case <-time.After(dl1514Wait):
		t.Fatal("Close did not return")
	}
	if got := r.encodes.Load(); got != 2 {
		t.Fatalf("encodes after Close = %d, want 2 (Close encodes the pending change)", got)
	}
	r.waitPayload("2")

	// The write-behind is still open: a later MarkDirty on it still saves.
	r.wb.MarkDirty([]byte("after"))
	r.waitPayload("after")

	// And the loop is really stopped: it holds no timer, and the clock
	// moving encodes nothing.
	if n := clk.pending(); n != 0 {
		t.Errorf("timers still pending after Close = %d, want 0", n)
	}
	clk.advance(time.Hour)
	settle1514()
	if got := r.encodes.Load(); got != 2 {
		t.Errorf("encodes after Close and a clock advance = %d, want still 2", got)
	}
}

// Close with nothing dirty does not encode.
func TestDirtyLoopCloseWhenCleanDoesNotEncode1514(t *testing.T) {
	clk := newDL1514Clock()
	r := newDL1514Rig(t, 2*time.Second, clk)
	r.change()
	r.waitEncodes(1)
	settle1514()
	r.loop.Close()
	if got := r.encodes.Load(); got != 1 {
		t.Errorf("encodes = %d, want 1", got)
	}
}

// Close twice is safe, including with a pending change the first Close
// already encoded (the second must not encode again).
func TestDirtyLoopCloseTwiceIsSafe1514(t *testing.T) {
	clk := newDL1514Clock()
	r := newDL1514Rig(t, 2*time.Second, clk)
	r.change()
	r.waitEncodes(1)
	r.change()
	r.waitParked()
	done := make(chan struct{})
	go func() {
		r.loop.Close()
		r.loop.Close()
		close(done)
	}()
	select {
	case <-done:
	case <-time.After(dl1514Wait):
		t.Fatal("Close twice did not return")
	}
	if got := r.encodes.Load(); got != 2 {
		t.Errorf("encodes = %d, want 2", got)
	}
}

// A nil *DirtyLoop is safe: a registry with no backend holds nil.
func TestDirtyLoopNilIsANoop1514(t *testing.T) {
	var l *persist.DirtyLoop
	l.MarkDirty()
	l.Flush()
	l.Close()
	l.Close()
}

// Rule: the loop idles on a channel: no timer while nothing is dirty.
func TestDirtyLoopIdlesWithoutATimer1514(t *testing.T) {
	clk := newDL1514Clock()
	r := newDL1514Rig(t, 2*time.Second, clk)
	settle1514()
	if n := clk.pending(); n != 0 {
		t.Fatalf("fresh loop holds %d timers, want 0", n)
	}
	r.change()
	r.waitEncodes(1)
	settle1514()
	if n := clk.pending(); n != 0 {
		t.Errorf("loop holds %d timers after encoding its only change, want 0 (it should idle on a channel)", n)
	}
	// And a change after a long idle is again encoded at once.
	clk.advance(time.Hour)
	r.change()
	r.waitEncodes(2)
}

// The persisttest Flush (used by every registry test) is exercised with a
// loop in front of the write-behind: marks -> loop -> wb -> backend.
func TestDirtyLoopPayloadIsLatestState1514(t *testing.T) {
	r := newDL1514Rig(t, time.Millisecond, nil)
	for i := 0; i < 20; i++ {
		r.change()
	}
	r.loop.Flush()
	if got := r.stored(); got != "20" {
		t.Errorf("stored payload = %q, want %q", got, "20")
	}
}
