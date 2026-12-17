// SPDX-License-Identifier: AGPL-3.0-only

package acctimage

// #1684 ruling, section 3.1 (decode hardening) and the worst-case size
// check of section 1.2, written from /tmp/plan/step-9-ruling.md alone.
//
// Names from the ruling: MaxScans (32), DecodeBudget (a package variable,
// 3 s), ErrTooSlow, MaxStoredBytes, and the existing decodeSlot, Reencode,
// ErrUndecodable, ErrDimensions.
//
// These tests change DecodeBudget and fill decodeSlot, so none of them runs
// in parallel.
//
// Guess: the scan cap is observable as "ErrUndecodable while the decode slot
// is held by someone else": a refusal that does not wait for the slot.

import (
	"bytes"
	"context"
	"encoding/binary"
	"errors"
	"image"
	"image/jpeg"
	"image/png"
	"math/rand"
	"os"
	"path/filepath"
	"testing"
	"time"
)

var sosPair = []byte{0xFF, 0xDA}

func countScans(b []byte) int { return bytes.Count(b, sosPair) }

func smallPNG(t *testing.T) []byte {
	t.Helper()
	img := image.NewNRGBA(image.Rect(0, 0, 48, 48))
	for i := range img.Pix {
		img.Pix[i] = uint8(i * 7)
	}
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func baselineJPEG(t *testing.T) []byte {
	t.Helper()
	img := image.NewRGBA(image.Rect(0, 0, 64, 64))
	for i := range img.Pix {
		img.Pix[i] = uint8(i/3) ^ 0x5a
		if i%4 == 3 {
			img.Pix[i] = 255
		}
	}
	var out bytes.Buffer
	if err := jpeg.Encode(&out, img, &jpeg.Options{Quality: 90}); err != nil {
		t.Fatal(err)
	}
	return out.Bytes()
}

func withBudget(t *testing.T, d time.Duration) {
	t.Helper()
	old := DecodeBudget
	DecodeBudget = d
	t.Cleanup(func() { DecodeBudget = old })
}

func slotIsFree(t *testing.T) {
	t.Helper()
	select {
	case decodeSlot <- struct{}{}:
		<-decodeSlot
	default:
		t.Error("the decode slot is still held after Reencode returned")
	}
}

// 14. Worst case fits: 2560 x 2560 random noise re-encodes to at most
// MaxStoredBytes. If it does not, stop and report; the constant is not raised.
func TestWorstCaseNoiseReencodesWithinMaxStoredBytes(t *testing.T) {
	if testing.Short() {
		t.Skip("encodes a 2560 x 2560 picture")
	}
	// A minute, not the production three seconds: what this test checks is the
	// size of what comes back, not how fast the machine is. On this host the
	// decode of the 19.6 MB noise PNG below takes about 100 ms, so three
	// seconds is thirty times the headroom it needs -- but CI runs every
	// package's tests at once on a runner shared with other projects, and
	// there the decode goroutine can be starved past the budget and answer
	// ErrTooSlow. That is the budget doing its job, and it failed this test
	// for a reason this test is not about (#1766). The three-second default is
	// pinned by TestTheDefaultDecodeBudgetIsThreeSeconds and the over-budget
	// path by TestOverTheDecodeBudgetIsErrTooSlowAndFreesTheSlot, so nothing
	// here is left unchecked.
	withBudget(t, time.Minute)
	r := rand.New(rand.NewSource(1684))
	img := image.NewNRGBA(image.Rect(0, 0, MaxDimension, MaxDimension))
	for i := 0; i < len(img.Pix); i += 4 {
		img.Pix[i], img.Pix[i+1], img.Pix[i+2], img.Pix[i+3] = uint8(r.Intn(256)), uint8(r.Intn(256)), uint8(r.Intn(256)), 255
	}
	var body bytes.Buffer
	if err := (&png.Encoder{CompressionLevel: png.BestSpeed}).Encode(&body, img); err != nil {
		t.Fatal(err)
	}
	out, err := Reencode(context.Background(), body.Bytes())
	if err != nil {
		t.Fatalf("Reencode of a 2560 x 2560 noise picture: %v", err)
	}
	if len(out) > MaxStoredBytes {
		t.Fatalf("worst-case noise re-encodes to %d bytes, over MaxStoredBytes (%d): report this, do not raise the constant", len(out), MaxStoredBytes)
	}
	t.Logf("worst case: %d bytes of %d allowed", len(out), MaxStoredBytes)
}

// 15. Scan cap: a JPEG with 33 FF DA pairs is ErrUndecodable without
// taking the decode slot.
func TestMoreThan32ScansIsRefusedWithoutTakingTheDecodeSlot(t *testing.T) {
	base := baselineJPEG(t)
	if countScans(base) != 1 {
		t.Fatalf("test image has %d scans", countScans(base))
	}
	body := append([]byte(nil), base...)
	for countScans(body) < MaxScans+1 {
		body = append(body, sosPair...)
	}
	if countScans(body) != 33 || MaxScans != 32 {
		t.Fatalf("MaxScans = %d, scans in body = %d; the ruling says 32 and 33", MaxScans, countScans(body))
	}

	// Someone else is decoding: a refusal must not wait for them.
	decodeSlot <- struct{}{}
	defer func() { <-decodeSlot }()
	ctx, cancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := Reencode(ctx, body)
	if !errors.Is(err, ErrUndecodable) {
		t.Fatalf("a JPEG with 33 scans = %v, want ErrUndecodable (it must not wait for the slot)", err)
	}
	if time.Since(start) > 300*time.Millisecond {
		t.Errorf("refusal took %v: it waited for the decode slot", time.Since(start))
	}
}

func TestExactly32ScansIsStillAccepted(t *testing.T) {
	body := append([]byte(nil), baselineJPEG(t)...)
	for countScans(body) < MaxScans {
		body = append(body, sosPair...) // after EOI: the decoder ignores it, the count does not
	}
	if countScans(body) != 32 {
		t.Fatalf("scans = %d", countScans(body))
	}
	out, err := Reencode(context.Background(), body)
	if err != nil {
		t.Fatalf("a JPEG with 32 scans: %v", err)
	}
	if !isJPEG(out) {
		t.Error("not a JPEG")
	}
	slotIsFree(t)
}

// The cap is for JPEG: a PNG that happens to carry the byte pair is a PNG.
func TestTheScanCapDoesNotApplyToPNG(t *testing.T) {
	body := smallPNG(t)
	for i := 0; i < 40; i++ {
		body = append(body, sosPair...)
	}
	if _, err := Reencode(context.Background(), body); err != nil {
		t.Errorf("a PNG with trailing FF DA pairs = %v, want it accepted", err)
	}
}

// A real, ordinary progressive JPEG (10 scans, as libjpeg writes them)
// round trips to a baseline JPEG.
func TestARealTenScanProgressiveJPEGRoundTrips(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join("testdata", "progressive-10-scans.jpg"))
	if err != nil {
		t.Fatal(err)
	}
	if n := countScans(raw); n != 10 {
		t.Fatalf("fixture has %d scans, want 10", n)
	}
	if !bytes.Contains(raw, []byte{0xFF, 0xC2}) {
		t.Fatal("fixture is not progressive (no SOF2)")
	}
	out, err := Reencode(context.Background(), raw)
	if err != nil {
		t.Fatalf("Reencode of a 10-scan progressive JPEG: %v", err)
	}
	if bytes.Contains(out, []byte{0xFF, 0xC2}) || !bytes.Contains(out, []byte{0xFF, 0xC0}) {
		t.Error("the stored JPEG is not baseline")
	}
	img, err := jpeg.Decode(bytes.NewReader(out))
	if err != nil {
		t.Fatalf("the result does not decode: %v", err)
	}
	if b := img.Bounds(); b.Dx() != 96 || b.Dy() != 64 {
		t.Errorf("dimensions %dx%d, want 96x64", b.Dx(), b.Dy())
	}
}

// 16. Budget: with DecodeBudget at 1 ns a valid image is ErrTooSlow and the
// slot is free afterwards. PNG as well as JPEG.
func TestOverTheDecodeBudgetIsErrTooSlowAndFreesTheSlot(t *testing.T) {
	withBudget(t, time.Nanosecond)
	for name, body := range map[string][]byte{"jpeg": baselineJPEG(t), "png": smallPNG(t)} {
		t.Run(name, func(t *testing.T) {
			_, err := Reencode(context.Background(), body)
			if !errors.Is(err, ErrTooSlow) {
				t.Fatalf("with a 1 ns budget Reencode = %v, want ErrTooSlow", err)
			}
			if errors.Is(err, ErrUndecodable) {
				t.Error("ErrTooSlow must not also be ErrUndecodable: the handler tells the two apart")
			}
			slotIsFree(t)
		})
	}
	DecodeBudget = 3 * time.Second
	if _, err := Reencode(context.Background(), baselineJPEG(t)); err != nil {
		t.Errorf("with the budget back at 3 s the same image failed: %v", err)
	}
}

// The default budget is the ruled 3 seconds.
func TestTheDefaultDecodeBudgetIsThreeSeconds(t *testing.T) {
	if DecodeBudget != 3*time.Second {
		t.Errorf("DecodeBudget = %v, want 3s", DecodeBudget)
	}
}

// ---- 17: a crafted many-scan progressive JPEG ------------------------------

func seg(marker byte, payload []byte) []byte {
	out := []byte{0xFF, marker, 0, 0}
	binary.BigEndian.PutUint16(out[2:], uint16(len(payload)+2))
	return append(out, payload...)
}

// stuffed appends entropy-coded bytes with 0xFF stuffed as FF 00.
func stuffed(dst []byte, bits string) []byte {
	for len(bits)%8 != 0 {
		bits += "1"
	}
	for i := 0; i < len(bits); i += 8 {
		var b byte
		for j := 0; j < 8; j++ {
			b <<= 1
			if bits[i+j] == '1' {
				b |= 1
			}
		}
		dst = append(dst, b)
		if b == 0xFF {
			dst = append(dst, 0x00)
		}
	}
	return dst
}

// manyScanJPEG is a grayscale progressive JPEG of w x h with one DC scan,
// one AC first scan and n AC refinement scans. Each scan's data is a few
// bytes (an end-of-band run of 32767 blocks, four times), but the decoder
// walks every block of the picture in every refinement scan: tiny on the
// wire, expensive to decode.
func manyScanJPEG(w, h, n int) []byte {
	out := []byte{0xFF, 0xD8}
	dqt := append([]byte{0x00}, bytes.Repeat([]byte{1}, 64)...)
	out = append(out, seg(0xDB, dqt)...)
	sof := []byte{8, byte(h >> 8), byte(h), byte(w >> 8), byte(w), 1, 1, 0x11, 0}
	out = append(out, seg(0xC2, sof)...)
	counts := func(first byte) []byte {
		c := make([]byte, 16)
		c[0] = 1
		return append(c, first)
	}
	out = append(out, seg(0xC4, append([]byte{0x00}, counts(0x00)...))...) // DC table 0: symbol 0, code "0"
	out = append(out, seg(0xC4, append([]byte{0x10}, counts(0xE0)...))...) // AC table 0: EOB14, code "0"
	sos := func(ss, se, ah, al byte) []byte {
		return seg(0xDA, []byte{1, 1, 0x00, ss, se, ah<<4 | al})
	}
	blocks := ((w + 7) / 8) * ((h + 7) / 8)
	// First DC scan: one "0" bit per block (category 0).
	out = append(out, sos(0, 0, 0, 1)...)
	out = stuffed(out, string(bytes.Repeat([]byte("0"), blocks)))
	// An AC scan's data: EOB14 runs of 32767 blocks, enough to cover the picture.
	eobRuns := ""
	for covered := 0; covered < blocks; covered += 32767 {
		eobRuns += "0" + "11111111111111"
	}
	out = append(out, sos(1, 63, 0, 1)...)
	out = stuffed(out, eobRuns)
	for i := 0; i < n; i++ {
		out = append(out, sos(1, 63, 1, 0)...)
		out = stuffed(out, eobRuns)
	}
	return append(out, 0xFF, 0xD9)
}

func TestACraftedManyScanProgressiveJPEGIsRefusedInUnderOneSecond(t *testing.T) {
	// Sanity first: the same construction with a few scans is a JPEG the
	// standard library decodes, so the hostile one is not refused merely for
	// being malformed.
	sane := manyScanJPEG(MaxDimension, MaxDimension, 3)
	if _, err := jpeg.Decode(bytes.NewReader(sane)); err != nil {
		t.Fatalf("the crafted construction is not a valid progressive JPEG (%v); the test would prove nothing", err)
	}

	hostile := manyScanJPEG(MaxDimension, MaxDimension, 3000)
	if len(hostile) > MaxBytes {
		t.Fatalf("crafted file is %d bytes, over the upload cap", len(hostile))
	}
	if n := countScans(hostile); n < 3000 {
		t.Fatalf("crafted file holds %d scans", n)
	}
	type result struct {
		err error
		d   time.Duration
	}
	done := make(chan result, 1)
	go func() {
		start := time.Now()
		_, err := Reencode(context.Background(), hostile)
		done <- result{err, time.Since(start)}
	}()
	select {
	case r := <-done:
		if !errors.Is(r.err, ErrUndecodable) {
			t.Errorf("Reencode of %d scans = %v, want ErrUndecodable", countScans(hostile), r.err)
		}
		if r.d > time.Second {
			t.Errorf("took %v, want under one second", r.d)
		}
	case <-time.After(20 * time.Second):
		t.Fatal("Reencode was still decoding thousands of scans after 20 seconds")
	}
	slotIsFree(t)
}

// A single wide progressive image that is cheap per scan but within the cap
// still finishes (the budget, not the cap, is what stops a slow one).
func TestAManyScanFileWithinTheCapStillDecodes(t *testing.T) {
	body := manyScanJPEG(64, 64, 20) // 22 scans
	out, err := Reencode(context.Background(), body)
	if err != nil {
		t.Fatalf("a 22-scan progressive JPEG: %v", err)
	}
	if !isJPEG(out) {
		t.Error("not a JPEG")
	}
}
