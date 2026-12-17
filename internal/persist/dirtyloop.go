// SPDX-License-Identifier: AGPL-3.0-only

package persist

import (
	"sync"
	"time"
)

// DefaultFlushInterval is the spacing a DirtyLoop leaves between one
// encode finishing and the next starting, when DirtyLoopOptions leaves
// FlushInterval zero.
const DefaultFlushInterval = 2 * time.Second

// DefaultMinInterval is the WriteBehindOptions.MinInterval the
// registries in front of a DirtyLoop pass to OpenWriteBehind.
const DefaultMinInterval = time.Second

// DirtyLoopOptions configures NewDirtyLoop.
type DirtyLoopOptions struct {
	// FlushInterval is the least time between one encode finishing and
	// the next starting. Zero means DefaultFlushInterval.
	FlushInterval time.Duration
	// Clock is what the spacing wait reads and waits on. Nil means the
	// real clock.
	Clock Clock
}

// DirtyLoop keeps a store's JSON encode off the goroutine that changes
// the store (#1087, #1514). The store calls MarkDirty, under its own
// lock, after every change: that only sets a flag and nudges a channel.
// One background goroutine owns the encode: it encodes the first change
// after idle at once, then leaves at least FlushInterval before the next
// however many changes land in between, and hands each encoded snapshot
// to the WriteBehind, which owns the backend write.
//
// The flag is cleared before encode runs, so a change that lands while
// encode is running is encoded on the next round, never lost. An encode
// error puts the flag back and hands nothing to the WriteBehind; the next
// round retries. Flush and the loop share one encode mutex, so they never
// encode at the same time and a Flush that arrives mid-encode waits for
// those bytes to reach the WriteBehind.
//
// Idle, the loop blocks on a channel: no timer, no wake-ups.
//
// A nil *DirtyLoop is safe: every method does nothing. NewDirtyLoop
// returns nil for a nil WriteBehind, so a store with no backend holds nil.
type DirtyLoop struct {
	wb       *WriteBehind
	interval time.Duration
	clock    Clock
	encode   func() ([]byte, error)

	// encodeMu is held from taking the flag to handing the bytes to wb.
	encodeMu sync.Mutex

	mu     sync.Mutex
	dirty  bool
	closed bool

	wake  chan struct{}
	stopc chan struct{}
	donec chan struct{}
	once  sync.Once
}

// NewDirtyLoop starts the loop in front of wb. encode snapshots the
// owner's state under the owner's own lock and returns the bytes; it is
// never called with the owner's lock held by the loop, and never on the
// goroutine that called MarkDirty. A nil wb returns a nil *DirtyLoop.
func NewDirtyLoop(wb *WriteBehind, opts DirtyLoopOptions, encode func() ([]byte, error)) *DirtyLoop {
	if wb == nil {
		return nil
	}
	interval := opts.FlushInterval
	if interval == 0 {
		interval = DefaultFlushInterval
	}
	clk := opts.Clock
	if clk == nil {
		clk = realClock{}
	}
	l := &DirtyLoop{
		wb:       wb,
		interval: interval,
		clock:    clk,
		encode:   encode,
		wake:     make(chan struct{}, 1),
		stopc:    make(chan struct{}),
		donec:    make(chan struct{}),
	}
	go l.run()
	return l
}

// MarkDirty records that the owner's state has changed. It never blocks
// and never encodes, so it is safe with the owner's lock held. After
// Close it does nothing.
func (l *DirtyLoop) MarkDirty() {
	if l == nil {
		return
	}
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return
	}
	l.dirty = true
	l.mu.Unlock()
	l.nudge()
}

// Flush encodes now, on the caller's goroutine, if anything is dirty, and
// hands the bytes to the WriteBehind; otherwise it does nothing. It waits
// for an encode already in flight. It does not wait for the backend: call
// the WriteBehind's own Flush for that. Must not be called with the
// owner's lock held. After Close it does nothing.
func (l *DirtyLoop) Flush() {
	if l == nil {
		return
	}
	l.encodeIfDirty()
}

// Close stops the loop, waiting for an encode in flight, then encodes once
// more if anything is still dirty, and returns. It does not close the
// WriteBehind: the owner closes that after Close returns, so the final
// encode reaches it first. Safe to call twice. Must not be called with the
// owner's lock held.
func (l *DirtyLoop) Close() {
	if l == nil {
		return
	}
	l.once.Do(func() { close(l.stopc) })
	<-l.donec

	l.encodeMu.Lock()
	defer l.encodeMu.Unlock()
	l.mu.Lock()
	if l.closed {
		l.mu.Unlock()
		return
	}
	l.closed = true
	dirty := l.dirty
	l.dirty = false
	l.mu.Unlock()
	if !dirty {
		return
	}
	if data, err := l.encode(); err == nil {
		l.wb.MarkDirty(data)
	}
}

func (l *DirtyLoop) nudge() {
	select {
	case l.wake <- struct{}{}:
	default:
	}
}

func (l *DirtyLoop) isDirty() bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.dirty
}

// run is the loop's one goroutine. The spacing stamp is taken after an
// encode completes, the same "stamped after" rule WriteBehind's own
// MinInterval follows (#377). On stop it returns at once: Close does the
// final encode after joining.
func (l *DirtyLoop) run() {
	defer close(l.donec)
	var lastEncode time.Time
	for {
		if !l.isDirty() {
			select {
			case <-l.wake:
				continue
			case <-l.stopc:
				return
			}
		}

		if !lastEncode.IsZero() {
			if wait := l.interval - l.clock.Now().Sub(lastEncode); wait > 0 {
				timer := l.clock.NewTimer(wait)
				select {
				case <-timer.C():
				case <-l.stopc:
					timer.Stop()
					return
				}
			}
		}

		l.encodeIfDirty()
		lastEncode = l.clock.Now()
	}
}

// encodeIfDirty takes the flag, encodes and hands the bytes to wb. On an
// encode error it puts the flag back and nudges the loop, so the change is
// retried without waiting for another MarkDirty.
func (l *DirtyLoop) encodeIfDirty() {
	l.encodeMu.Lock()
	defer l.encodeMu.Unlock()
	l.mu.Lock()
	if !l.dirty || l.closed {
		l.mu.Unlock()
		return
	}
	l.dirty = false
	l.mu.Unlock()

	data, err := l.encode()
	if err != nil {
		l.mu.Lock()
		if !l.closed {
			l.dirty = true
		}
		l.mu.Unlock()
		l.nudge()
		return
	}
	l.wb.MarkDirty(data)
}
