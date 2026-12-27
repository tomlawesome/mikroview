// SPDX-License-Identifier: AGPL-3.0-only

package notify

import (
	"context"
	"fmt"
	"sync"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/flags"
)

// fakeNotifier records every batch it's asked to send -- lets tests
// assert both "what was sent" and "how many separate sends happened"
// without a real destination.
type fakeNotifier struct {
	mu      sync.Mutex
	batches [][]flags.Flag
}

func (f *fakeNotifier) Send(batch []flags.Flag) error {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.batches = append(f.batches, batch)
	return nil
}

func (f *fakeNotifier) snapshot() [][]flags.Flag {
	f.mu.Lock()
	defer f.mu.Unlock()
	out := make([][]flags.Flag, len(f.batches))
	copy(out, f.batches)
	return out
}

func waitForBatches(t *testing.T, n *fakeNotifier, want int) [][]flags.Flag {
	t.Helper()
	// Hang guard only: 30 s costs nothing on a pass.
	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		if b := n.snapshot(); len(b) >= want {
			return b
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("timed out waiting for %d batch(es), got %d", want, len(n.snapshot()))
	return nil
}

// waitUntilTaken waits until Run has received every queued flag into its
// batch: the queue is empty. Run appends to its batch before it looks at
// its channels again, so once the queue reads empty, a flag cannot be
// missed by a cancellation flush or by the next tick (#1739). The 30 s
// limit only guards against a hang.
func waitUntilTaken(t *testing.T, d *Dispatcher) {
	t.Helper()
	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		if len(d.pending) == 0 {
			return
		}
		time.Sleep(time.Millisecond)
	}
	t.Fatalf("timed out waiting for Run to take %d queued flag(s)", len(d.pending))
}

func TestDispatcherBatchesWithinWindow(t *testing.T) {
	fake := &fakeNotifier{}
	// Both flags are queued before Run starts and Run is then waited on
	// to take them, so the test does not depend on two Enqueue calls
	// landing inside a few milliseconds (#1739). The window only has to
	// outlast Run taking two already-queued values.
	d := NewDispatcher(500*time.Millisecond, []Notifier{fake})
	d.Enqueue(flags.Flag{Detail: "one"})
	d.Enqueue(flags.Flag{Detail: "two"})

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go d.Run(ctx)
	waitUntilTaken(t, d)

	batches := waitForBatches(t, fake, 1)
	if len(batches[0]) != 2 {
		t.Fatalf("expected both flags to land in a single batch, got %+v", batches)
	}
}

func TestDispatcherFlushesOnCancel(t *testing.T) {
	fake := &fakeNotifier{}
	// A window far longer than the test itself -- the only way a batch
	// can land is via the cancellation flush, not the ticker.
	d := NewDispatcher(time.Hour, []Notifier{fake})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		d.Run(ctx)
		close(done)
	}()

	d.Enqueue(flags.Flag{Detail: "shutdown flush"})
	// Wait for Run to have taken the flag, rather than sleeping and
	// hoping.
	waitUntilTaken(t, d)
	cancel()

	select {
	case <-done:
	case <-time.After(30 * time.Second): // hang guard only
		t.Fatal("timed out waiting for Run to return after cancel")
	}

	batches := fake.snapshot()
	if len(batches) != 1 || len(batches[0]) != 1 || batches[0][0].Detail != "shutdown flush" {
		t.Fatalf("expected one flushed batch containing the pending flag, got %+v", batches)
	}
}

// #1786: an alert still queued when the process shuts down must not be
// lost, whether or not Run had taken it into its batch yet.
func TestDispatcherCancellationSendsEveryQueuedFlagInOneBatchInOrder(t *testing.T) {
	const n = 20
	// Run's select picks at random between a ready queue and a cancelled
	// context, so one run could pass by luck on a broken Run (chance
	// 2^-n per dispatcher); repeating with fresh dispatchers makes a
	// broken Run fail reliably.
	for round := 0; round < 10; round++ {
		fake := &fakeNotifier{}
		d := NewDispatcher(time.Hour, []Notifier{fake})
		for i := 0; i < n; i++ {
			d.Enqueue(flags.Flag{Detail: fmt.Sprintf("f%02d", i)})
		}
		ctx, cancel := context.WithCancel(context.Background())
		cancel() // cancelled before Run starts: every flag is still queued

		done := make(chan struct{})
		go func() {
			d.Run(ctx)
			close(done)
		}()
		select {
		case <-done:
		case <-time.After(30 * time.Second): // hang guard only
			t.Fatal("timed out waiting for Run to return after cancel")
		}

		batches := fake.snapshot()
		if len(batches) != 1 || len(batches[0]) != n {
			t.Fatalf("round %d: want exactly one batch of all %d queued flags, got %d batch(es) %v", round, n, len(batches), batchSizes(batches))
		}
		for i, f := range batches[0] {
			if want := fmt.Sprintf("f%02d", i); f.Detail != want {
				t.Fatalf("round %d: flag %d is %q, want %q (order must be kept)", round, i, f.Detail, want)
			}
		}
	}
}

func batchSizes(b [][]flags.Flag) []int {
	out := make([]int, len(b))
	for i := range b {
		out[i] = len(b[i])
	}
	return out
}

func TestDispatcherCancellationWithAnEmptyQueueSendsNothing(t *testing.T) {
	fake := &fakeNotifier{}
	d := NewDispatcher(time.Hour, []Notifier{fake})
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		d.Run(ctx)
		close(done)
	}()
	cancel()
	select {
	case <-done:
	case <-time.After(30 * time.Second): // hang guard only
		t.Fatal("timed out waiting for Run to return after cancel")
	}
	if b := fake.snapshot(); len(b) != 0 {
		t.Fatalf("an empty queue must send nothing on cancel, got %v", batchSizes(b))
	}
}

// TestFlagsStoreOnRaiseStillWiresDispatcherEnqueue is a regression test
// for issue #100: flags.Store grew a second piece of per-Add bookkeeping
// (a rolling per-minute bucket counter for FlagsChart, see
// flags.Store.TimeSeries) implemented as store-internal logic inside
// add() itself, specifically so it would never need to touch the
// pluggable onRaise hook that main.go wires up exactly as done here --
// fs.WithOnRaise(dispatcher.Enqueue). onRaise is a single-slot callback
// (flags.Store.WithOnRaise's doc comment): a second WithOnRaise call, or
// any implementation that takes over that slot for the new bucket
// counter, would silently stop every SMTP/Pushover/webhook notification
// with no compile error and no runtime signal. This proves the real
// wiring main.go uses -- a real flags.Store, WithOnRaise(dispatcher.
// Enqueue), a real Dispatcher.Run -- still delivers a newly-raised flag
// to a Notifier end to end.
func TestFlagsStoreOnRaiseStillWiresDispatcherEnqueue(t *testing.T) {
	fake := &fakeNotifier{}
	d := NewDispatcher(30*time.Millisecond, []Notifier{fake})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go d.Run(ctx)

	fs, err := flags.Open("")
	if err != nil {
		t.Fatalf("flags.Open(\"\") returned an error: %v", err)
	}
	fs.WithOnRaise(d.Enqueue) // exactly main.go's fs.WithOnRaise(dispatcher.Enqueue)

	fs.Add(flags.TypePortScan, "203.0.113.9", "20 distinct ports in 60s", time.Now())

	batches := waitForBatches(t, fake, 1)
	if len(batches[0]) != 1 || batches[0][0].Target != "203.0.113.9" {
		t.Fatalf("expected the newly-raised flag to reach the notifier, got %+v", batches)
	}
}

func TestDispatcherDropsWhenQueueFull(t *testing.T) {
	fake := &fakeNotifier{}
	// Never runs Run -- pending is never drained, so it fills up.
	d := NewDispatcher(time.Hour, []Notifier{fake})
	for i := 0; i < queueSize+10; i++ {
		d.Enqueue(flags.Flag{Detail: "x"})
	}
	if len(d.pending) != queueSize {
		t.Errorf("expected the queue to stay capped at %d, got %d", queueSize, len(d.pending))
	}
}
