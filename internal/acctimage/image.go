// SPDX-License-Identifier: AGPL-3.0-only

package acctimage

import (
	"bytes"
	"context"
	"errors"
	"image"
	"image/color"
	"image/draw"
	"image/jpeg"
	"image/png"
	"io"
	"time"
)

// The limits decision 8.3 sets. MaxBytes is enforced by the API handler
// (http.MaxBytesReader and the declared length); the rest here.
const (
	MaxBytes     = 4 << 20
	MaxDimension = 2560
	MinDimension = 16
	// Quality is the re-encode's JPEG quality, the standard library's
	// scale.
	Quality = 85
	// MaxScans bounds a JPEG's start-of-scan markers (#1684 ruling 3.1):
	// a progressive decode walks every block of the picture once per
	// scan, so thousands of tiny scans are a cheap upload and an
	// expensive decode. Ordinary progressive files have 10 to 14; the
	// browser's canvas sends baseline, 1 to 3.
	MaxScans = 32
	// SlotWait is the longest an upload waits for the decode slot before
	// it is told the server is busy (ruling 3.2). With DecodeBudget it
	// fits the server's 15 s write timeout; do not raise either without
	// redoing that sum.
	SlotWait = 6 * time.Second
	// MaxAdmitted is how many uploads the server takes in at once, one
	// decoding and one waiting (ruling 3.2); the rest are told to retry.
	MaxAdmitted = 2
)

// DecodeBudget is how long one decode may read its input (ruling 3.1). A
// variable so tests can shorten it.
var DecodeBudget = 3 * time.Second

// Void is the colour transparency is flattened onto: the void's --bg
// (frontend/src/app.css, [data-void]), the ground every theme's door
// shows.
var Void = color.RGBA{R: 0x06, G: 0x08, B: 0x0e, A: 0xff}

// The refusals Reencode answers, each mapped to one status by the
// handler. Their text never carries anything from the upload.
var (
	// ErrUnsupportedType: the first bytes are neither JPEG nor PNG (415).
	ErrUnsupportedType = errors.New("acctimage: not a JPEG or PNG")
	// ErrDimensions: the header's width or height is outside 16..2560 (422).
	ErrDimensions = errors.New("acctimage: width or height out of range")
	// ErrUndecodable: the header or the image does not decode (422).
	ErrUndecodable = errors.New("acctimage: the image does not decode")
	// ErrTooSlow: the decode ran past DecodeBudget (422).
	ErrTooSlow = errors.New("acctimage: the image took too long to decode")
	// ErrBusy: the decode slot stayed taken for SlotWait (503).
	ErrBusy = errors.New("acctimage: busy with other images")
)

var sosMarker = []byte{0xFF, 0xDA}

// errBudget is what a deadlineReader's Read fails with once the budget
// is spent.
var errBudget = errors.New("acctimage: decode budget spent")

// deadlineReader fails every Read after its deadline. image/jpeg refills
// its buffer every 4 KiB, and with the scan cap the work between refills
// is small, so a decode cannot run on long past it. Not a goroutine and
// a timeout: a decode cannot be cancelled, and an abandoned one would
// keep the core and the slot's memory.
type deadlineReader struct {
	r        io.Reader
	deadline time.Time
	expired  bool
}

func (d *deadlineReader) Read(p []byte) (int, error) {
	if !time.Now().Before(d.deadline) {
		d.expired = true
		return 0, errBudget
	}
	return d.r.Read(p)
}

type kind int

const (
	kindNone kind = iota
	kindJPEG
	kindPNG
)

var pngSignature = []byte("\x89PNG\r\n\x1a\n")

// sniff decides the type from the first bytes alone, never a declared
// type or a name. A JPEG starts SOI then a marker; a PNG with its
// eight-byte signature.
func sniff(b []byte) kind {
	switch {
	case isJPEG(b):
		return kindJPEG
	case bytes.HasPrefix(b, pngSignature):
		return kindPNG
	}
	return kindNone
}

func isJPEG(b []byte) bool {
	return len(b) >= 3 && b[0] == 0xFF && b[1] == 0xD8 && b[2] == 0xFF
}

// decodeSlot is the one decode allowed at a time across the server
// (decision 8.3): a decoded 2560 by 2560 picture and its flattened copy
// are tens of MiB, and the slot bounds that to one upload's worth however
// many arrive together. One more waits for it (the handler admits two),
// at most SlotWait; a progressive decode at full size peaks near 130 MB,
// and this slot is what bounds that.
var decodeSlot = make(chan struct{}, 1)

// Reencode turns an uploaded body into the JPEG that is stored: type from
// the first bytes, dimensions from the header, then -- holding the decode
// slot -- a decode with the standard library, transparency flattened
// onto Void, and a new baseline JPEG at Quality. Nothing of body is in
// the result: no metadata segment, no trailing data, no original table.
//
// body must already be bounded by the caller (MaxBytes). The slot is
// waited for at most SlotWait (then ErrBusy) or until ctx ends; a decode
// already running is ended only by DecodeBudget (ErrTooSlow).
func Reencode(ctx context.Context, body []byte) ([]byte, error) {
	k := sniff(body)
	if k == kindNone {
		return nil, ErrUnsupportedType
	}

	// The scan cap, before anything else is spent on it. The count is
	// deliberately naive: every start-of-scan the decoder can meet is
	// such a pair (entropy-coded data byte-stuffs FF), so it is an upper
	// bound on scans whatever the decoder skips.
	if k == kindJPEG && bytes.Count(body, sosMarker) > MaxScans {
		return nil, ErrUndecodable
	}

	// The header only: a decompression bomb's claimed size is refused
	// here, before a single pixel is allocated.
	var cfg image.Config
	var err error
	if k == kindJPEG {
		cfg, err = jpeg.DecodeConfig(bytes.NewReader(body))
	} else {
		cfg, err = png.DecodeConfig(bytes.NewReader(body))
	}
	if err != nil {
		return nil, ErrUndecodable
	}
	if cfg.Width < MinDimension || cfg.Height < MinDimension || cfg.Width > MaxDimension || cfg.Height > MaxDimension {
		return nil, ErrDimensions
	}

	wait := time.NewTimer(SlotWait)
	defer wait.Stop()
	select {
	case decodeSlot <- struct{}{}:
	case <-wait.C:
		return nil, ErrBusy
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	defer func() { <-decodeSlot }()

	in := &deadlineReader{r: bytes.NewReader(body), deadline: time.Now().Add(DecodeBudget)}
	var src image.Image
	if k == kindJPEG {
		src, err = jpeg.Decode(in)
	} else {
		src, err = png.Decode(in)
	}
	if in.expired {
		return nil, ErrTooSlow
	}
	if err != nil {
		return nil, ErrUndecodable
	}
	b := src.Bounds()
	// The decoder read the same header; a mismatch would mean it did not.
	if b.Dx() != cfg.Width || b.Dy() != cfg.Height {
		return nil, ErrUndecodable
	}

	flat := image.NewRGBA(image.Rect(0, 0, b.Dx(), b.Dy()))
	draw.Draw(flat, flat.Bounds(), &image.Uniform{C: Void}, image.Point{}, draw.Src)
	draw.Draw(flat, flat.Bounds(), src, b.Min, draw.Over)

	var out flushBuffer
	// image/jpeg writes baseline (SOF0) only, and no APPn or COM segment.
	if err := jpeg.Encode(&out, flat, &jpeg.Options{Quality: Quality}); err != nil {
		return nil, err
	}
	return out.Bytes(), nil
}

// flushBuffer is a bytes.Buffer with the Flush image/jpeg looks for, so
// the encoder writes into it directly rather than through a bufio.Writer
// of its own.
type flushBuffer struct{ bytes.Buffer }

func (*flushBuffer) Flush() error { return nil }
