// SPDX-License-Identifier: AGPL-3.0-only

package authe2e

// #1684 (Acct: your own background image -- the server), written from
// docs spec step 9 and decision 8.3 alone, before the code exists. Driven
// through the real binary over HTTP and its command line, like the rest of
// this package, so it depends on no internal name the spec does not give:
// PUT, GET and DELETE /api/me/background.
//
// Guesses where the spec is silent (each is also in the commit message):
//   - a successful PUT and a DELETE answer any 2xx; a DELETE with nothing
//     to remove answers 204 or 404 (never an error);
//   - an empty body, or one under any known type, is 415 or 422;
//   - the missing-CSRF refusal is 403;
//   - the image store needs no config key of its own: the harness config
//     is unchanged and the server derives the store's place itself;
//   - the ETag is a strong or weak validator the server picks; it changes
//     when the image changes.

import (
	"bytes"
	"encoding/binary"
	"fmt"
	"hash/crc32"
	"image"
	"image/color"
	"image/jpeg"
	"image/png"
	"io"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

const acctPath = "/api/me/background"

// ---- building images ---------------------------------------------------

func acctGradient(w, h int, seed uint8) *image.RGBA {
	img := image.NewRGBA(image.Rect(0, 0, w, h))
	for y := 0; y < h; y++ {
		for x := 0; x < w; x++ {
			img.Set(x, y, color.RGBA{uint8(x*3) + seed, uint8(y*5) ^ seed, uint8(x+y) * 2, 255})
		}
	}
	return img
}

func acctJPEG(t *testing.T, w, h int, seed uint8, quality int) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := jpeg.Encode(&b, acctGradient(w, h, seed), &jpeg.Options{Quality: quality}); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

func acctPNG(t *testing.T, img image.Image) []byte {
	t.Helper()
	var b bytes.Buffer
	if err := png.Encode(&b, img); err != nil {
		t.Fatal(err)
	}
	return b.Bytes()
}

// jpegSegment is one marker segment with a length: marker byte and payload.
func jpegSegment(marker byte, payload []byte) []byte {
	out := []byte{0xFF, marker, 0, 0}
	binary.BigEndian.PutUint16(out[2:], uint16(len(payload)+2))
	return append(out, payload...)
}

// jpegWithMetadata splices an Exif APP1, an XMP-like APP1, an APP13 and a
// COM segment, each carrying a marker string, in after the SOI.
func jpegWithMetadata(t *testing.T, base []byte, markers ...string) []byte {
	t.Helper()
	if len(base) < 2 || base[0] != 0xFF || base[1] != 0xD8 {
		t.Fatal("base is not a JPEG")
	}
	out := []byte{0xFF, 0xD8}
	out = append(out, jpegSegment(0xE1, append([]byte("Exif\x00\x00"), []byte(markers[0])...))...)
	out = append(out, jpegSegment(0xE1, []byte("http://ns.adobe.com/xap/1.0/\x00"+markers[1]))...)
	out = append(out, jpegSegment(0xED, []byte("Photoshop 3.0\x00"+markers[2]))...)
	out = append(out, jpegSegment(0xFE, []byte(markers[3]))...)
	return append(out, base[2:]...)
}

// pngHeaderOnly is a PNG signature and an IHDR that claims w by h pixels,
// and nothing else: a valid-looking header on a file that cannot be
// decoded, the shape of a decompression bomb's front.
func pngHeaderOnly(w, h uint32) []byte {
	out := []byte("\x89PNG\r\n\x1a\n")
	ihdr := make([]byte, 13)
	binary.BigEndian.PutUint32(ihdr[0:], w)
	binary.BigEndian.PutUint32(ihdr[4:], h)
	ihdr[8], ihdr[9] = 8, 2 // 8-bit truecolour
	chunk := make([]byte, 4)
	binary.BigEndian.PutUint32(chunk, uint32(len(ihdr)))
	out = append(out, chunk...)
	body := append([]byte("IHDR"), ihdr...)
	out = append(out, body...)
	crc := make([]byte, 4)
	binary.BigEndian.PutUint32(crc, crc32.ChecksumIEEE(body))
	return append(out, crc...)
}

// jpegHeaderOnly is a JPEG whose SOF0 claims w by h and which stops there.
func jpegHeaderOnly(w, h uint16) []byte {
	sof := []byte{8, byte(h >> 8), byte(h), byte(w >> 8), byte(w), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1}
	out := []byte{0xFF, 0xD8}
	return append(out, jpegSegment(0xC0, sof)...)
}

// ---- talking to it -----------------------------------------------------

type acctOpt struct {
	ctype     string            // Content-Type; "" sends none
	noCSRF    bool              // leave the CSRF header off
	hdr       map[string]string // extra headers
	noSession bool              // use a client with no cookies
}

func acctReq(t *testing.T, c *client, method string, body []byte, o acctOpt) resp {
	t.Helper()
	hc := c.hc
	if o.noSession {
		hc = c.a.client().hc
	}
	var rd io.Reader
	if body != nil {
		rd = bytes.NewReader(body)
	}
	req, err := http.NewRequest(method, c.a.base+acctPath, rd)
	if err != nil {
		t.Fatal(err)
	}
	if o.ctype != "" {
		req.Header.Set("Content-Type", o.ctype)
	}
	if method != http.MethodGet && !o.noCSRF {
		req.Header.Set("X-Requested-With", "mikroview")
	}
	for k, v := range o.hdr {
		req.Header.Set(k, v)
	}
	res, err := hc.Do(req)
	if err != nil {
		t.Fatalf("%s %s: %v", method, acctPath, err)
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	return resp{Status: res.StatusCode, H: res.Header, Body: raw, Cookies: res.Cookies()}
}

func acctPut(t *testing.T, c *client, body []byte, ctype string) resp {
	t.Helper()
	return acctReq(t, c, http.MethodPut, body, acctOpt{ctype: ctype})
}

func acctGet(t *testing.T, c *client) resp {
	t.Helper()
	return acctReq(t, c, http.MethodGet, nil, acctOpt{})
}
func acctDel(t *testing.T, c *client) resp {
	t.Helper()
	return acctReq(t, c, http.MethodDelete, nil, acctOpt{})
}
func is2xx(r resp) bool { return r.Status >= 200 && r.Status < 300 }
func acctMustPut(t *testing.T, c *client, body []byte, ctype string) {
	t.Helper()
	if r := acctPut(t, c, body, ctype); !is2xx(r) {
		t.Fatalf("PUT %s = %s, want 2xx", acctPath, r)
	}
}

func wantAcctProblem(t *testing.T, what string, r resp, status int) {
	t.Helper()
	if r.Status != status {
		t.Errorf("%s: status = %d, want %d (%s)", what, r.Status, status, r.Body)
		return
	}
	if ct := r.H.Get("Content-Type"); !strings.HasPrefix(ct, "application/problem+json") {
		t.Errorf("%s: Content-Type = %q, want application/problem+json", what, ct)
	}
}

// jpegSegments lists the marker bytes of the segments before the scan, and
// returns the quantisation-table segment payloads too.
func jpegMarkers(t *testing.T, b []byte) (markers []byte, dqt [][]byte) {
	t.Helper()
	if len(b) < 4 || b[0] != 0xFF || b[1] != 0xD8 {
		t.Fatalf("not a JPEG: starts % x", b[:min(4, len(b))])
	}
	i := 2
	for i+4 <= len(b) {
		if b[i] != 0xFF {
			t.Fatalf("lost marker sync at %d", i)
		}
		m := b[i+1]
		markers = append(markers, m)
		if m == 0xDA { // start of scan: stop before entropy-coded data
			return
		}
		n := int(binary.BigEndian.Uint16(b[i+2:]))
		if i+2+n > len(b) {
			t.Fatalf("segment %#x overruns the file", m)
		}
		if m == 0xDB {
			dqt = append(dqt, b[i+4:i+2+n])
		}
		i += 2 + n
	}
	return
}

// ---- starting an install with a second, viewer account ----------------

type acctWorld struct {
	w   *world
	bob *acct
	c   *client // admin
	bc  *client // bob
}

func newAcctWorld(t *testing.T, o Opts) *acctWorld {
	t.Helper()
	w := bootstrap(t, o)
	bob := w.enrolled(t, "bob-viewer", "viewer")
	bc, r := w.signIn(t, bob, bob.recovery(t))
	wantStatus(t, "bob signs in", r, 200)
	return &acctWorld{w: w, bob: bob, c: w.c, bc: bc}
}

// ---- acceptance ---------------------------------------------------------

// Round trip: a JPEG and a PNG come back as a JPEG, not the uploaded bytes,
// with no metadata block, baseline, at quality 85.
func TestAccountBackgroundRoundTripJPEGAndPNG(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	jp := acctJPEG(t, 320, 200, 1, 95)
	pn := acctPNG(t, acctGradient(300, 180, 7))

	for name, tc := range map[string]struct {
		body  []byte
		ctype string
		w, h  int
	}{
		"jpeg": {jp, "image/jpeg", 320, 200},
		"png":  {pn, "image/png", 300, 180},
	} {
		acctMustPut(t, g.c, tc.body, tc.ctype)
		got := acctGet(t, g.c)
		if got.Status != 200 {
			t.Fatalf("%s: GET = %s", name, got)
		}
		if bytes.Equal(got.Body, tc.body) {
			t.Errorf("%s: the stored bytes are the uploaded bytes; the server must re-encode", name)
		}
		img, err := jpeg.Decode(bytes.NewReader(got.Body))
		if err != nil {
			t.Fatalf("%s: GET body is not a decodable JPEG: %v", name, err)
		}
		if b := img.Bounds(); b.Dx() != tc.w || b.Dy() != tc.h {
			t.Errorf("%s: dimensions %dx%d, want %dx%d", name, b.Dx(), b.Dy(), tc.w, tc.h)
		}
	}
}

func TestAccountBackgroundIsReencodedBaselineQuality85(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	// Uploaded at quality 100, so a server that stored or merely copied
	// the upload would show different tables.
	acctMustPut(t, g.c, acctJPEG(t, 256, 128, 3, 100), "image/jpeg")
	got := acctGet(t, g.c)
	markers, dqt := jpegMarkers(t, got.Body)
	hasSOF0 := false
	for _, m := range markers {
		if m == 0xC0 {
			hasSOF0 = true
		}
		if m == 0xC2 {
			t.Error("the stored JPEG is progressive (SOF2), want baseline")
		}
	}
	if !hasSOF0 {
		t.Errorf("no baseline SOF0 segment; markers % x", markers)
	}
	// The reference is the standard library's own quality-85 encode.
	ref := acctJPEG(t, 256, 128, 3, 85)
	_, refDQT := jpegMarkers(t, ref)
	if len(dqt) == 0 || len(refDQT) == 0 || !bytes.Equal(bytes.Join(dqt, nil), bytes.Join(refDQT, nil)) {
		t.Errorf("quantisation tables are not the standard library's quality 85 tables")
	}
}

func TestAccountBackgroundCarriesNoMetadataBlockAndNoUploadedByte(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	m := []string{"GPS-LAT-MARK-5150", "XMP-MARK-7731", "IPTC-MARK-9902", "COMMENT-MARK-1234"}
	up := jpegWithMetadata(t, acctJPEG(t, 128, 96, 5, 90), m...)
	acctMustPut(t, g.c, up, "image/jpeg")
	got := acctGet(t, g.c)
	if got.Status != 200 {
		t.Fatalf("GET = %s", got)
	}
	for _, s := range m {
		if bytes.Contains(got.Body, []byte(s)) {
			t.Errorf("the served image still holds %q", s)
		}
	}
	markers, _ := jpegMarkers(t, got.Body)
	for _, mk := range markers {
		if (mk >= 0xE1 && mk <= 0xEF) || mk == 0xFE {
			t.Errorf("the served image has metadata segment %#x", mk)
		}
	}
	// Nothing of the upload reaches the data directory either.
	g.w.a.stop()
	for _, f := range dataFiles(t, g.w.a) {
		raw, err := os.ReadFile(g.w.a.file(f))
		if err != nil {
			continue
		}
		for _, s := range m {
			if bytes.Contains(raw, []byte(s)) {
				t.Errorf("data file %s holds uploaded marker %q", f, s)
			}
		}
	}
}

func TestAccountBackgroundTransparencyIsFlattenedOntoOneColour(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	mk := func(under color.NRGBA) []byte {
		img := image.NewNRGBA(image.Rect(0, 0, 64, 64))
		for y := 0; y < 64; y++ {
			for x := 0; x < 64; x++ {
				if x < 32 {
					img.SetNRGBA(x, y, under) // fully transparent, hidden colour differs
				} else {
					img.SetNRGBA(x, y, color.NRGBA{200, 40, 40, 255})
				}
			}
		}
		return acctPNG(t, img)
	}
	var left [2]color.Color
	for i, under := range []color.NRGBA{{255, 255, 0, 0}, {0, 0, 255, 0}} {
		acctMustPut(t, g.c, mk(under), "image/png")
		got := acctGet(t, g.c)
		img, err := jpeg.Decode(bytes.NewReader(got.Body))
		if err != nil {
			t.Fatalf("GET body is not a JPEG: %v", err)
		}
		left[i] = img.At(8, 32)
		// The opaque half survives.
		r, gg, b, _ := img.At(56, 32).RGBA()
		if r>>8 < 150 || gg>>8 > 100 || b>>8 > 100 {
			t.Errorf("the opaque red half came back as %v", img.At(56, 32))
		}
	}
	r0, g0, b0, _ := left[0].RGBA()
	r1, g1, b1, _ := left[1].RGBA()
	d := func(a, b uint32) int {
		x, y := int(a>>8), int(b>>8)
		if x > y {
			return x - y
		}
		return y - x
	}
	if d(r0, r1) > 12 || d(g0, g1) > 12 || d(b0, b1) > 12 {
		t.Errorf("transparent pixels came back as %v and %v: the hidden colour leaked instead of one flat colour", left[0], left[1])
	}
}

// ---- refusals -----------------------------------------------------------

func TestAccountBackgroundRefusals(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	good := acctJPEG(t, 64, 64, 2, 90)
	// Something is stored first, so every refusal can show it left alone.
	acctMustPut(t, g.c, good, "image/jpeg")
	before := acctGet(t, g.c)
	if before.Status != 200 {
		t.Fatalf("setup GET = %s", before)
	}

	gif := []byte("GIF89a\x01\x00\x01\x00\x80\x00\x00\x00\x00\x00\xff\xff\xff!\xf9\x04\x01\x00\x00\x00\x00,\x00\x00\x00\x00\x01\x00\x01\x00\x00\x02\x02D\x01\x00;")
	webp := append([]byte("RIFF\x24\x00\x00\x00WEBPVP8 "), make([]byte, 40)...)
	bigW := acctPNG(t, acctGradient(2561, 16, 1))
	bigH := acctPNG(t, acctGradient(16, 2561, 1))
	smallW := acctPNG(t, acctGradient(15, 64, 1))
	smallH := acctPNG(t, acctGradient(64, 15, 1))
	trunc := func(b []byte) []byte { return b[:len(b)/2] }
	jpgTrunc := acctJPEG(t, 400, 300, 4, 90)
	pngFull := acctPNG(t, acctGradient(300, 300, 2))

	tests := []struct {
		name   string
		body   []byte
		ctype  string
		status []int
	}{
		{"gif bytes declared jpeg", gif, "image/jpeg", []int{415}},
		{"gif bytes declared png", gif, "image/png", []int{415}},
		{"webp bytes declared jpeg", webp, "image/jpeg", []int{415}},
		{"html declared png", []byte("<html><script>alert(1)</script></html>"), "image/png", []int{415}},
		{"svg declared png", []byte(`<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`), "image/png", []int{415}},
		{"plain text declared jpeg", []byte("hello, this is not an image at all"), "image/jpeg", []int{415}},
		{"empty body", []byte{}, "image/jpeg", []int{415, 422}},
		{"jpeg header then other content", append([]byte{0xFF, 0xD8, 0xFF, 0xE0}, []byte("<?php system($_GET['c']); ?> not a picture, just text after a JPEG header")...), "image/jpeg", []int{422}},
		{"png signature then other content", append([]byte("\x89PNG\r\n\x1a\n"), []byte("this is not a PNG body")...), "image/png", []int{422}},
		{"truncated png", trunc(pngFull), "image/png", []int{422}},
		{"truncated jpeg", trunc(jpgTrunc), "image/jpeg", []int{422}},
		{"png wider than 2560", bigW, "image/png", []int{422}},
		{"png taller than 2560", bigH, "image/png", []int{422}},
		{"png narrower than 16", smallW, "image/png", []int{422}},
		{"png shorter than 16", smallH, "image/png", []int{422}},
		{"png bomb header 60000x60000", pngHeaderOnly(60000, 60000), "image/png", []int{422}},
		{"png bomb header at the 32-bit edge", pngHeaderOnly(1<<31-1, 1<<31-1), "image/png", []int{422}},
		{"jpeg bomb header 65535x65535", jpegHeaderOnly(65535, 65535), "image/jpeg", []int{422}},
	}
	for _, tc := range tests {
		t.Run(tc.name, func(t *testing.T) {
			start := time.Now()
			r := acctPut(t, g.c, tc.body, tc.ctype)
			ok := false
			for _, s := range tc.status {
				ok = ok || r.Status == s
			}
			if !ok {
				t.Errorf("PUT = %d, want one of %v (%s)", r.Status, tc.status, r.Body)
			} else if ct := r.H.Get("Content-Type"); !strings.HasPrefix(ct, "application/problem+json") {
				t.Errorf("Content-Type = %q, want application/problem+json", ct)
			}
			// A header read, not a decode: a bomb must not cost seconds.
			if strings.Contains(tc.name, "bomb") && time.Since(start) > 5*time.Second {
				t.Errorf("the bomb took %v to refuse; it was probably decoded", time.Since(start))
			}
		})
	}

	after := acctGet(t, g.c)
	if after.Status != 200 || !bytes.Equal(after.Body, before.Body) {
		t.Errorf("a refused upload changed the stored image (GET = %d)", after.Status)
	}
	// The server is still alive after the bombs.
	wantStatus(t, "healthz after the bombs", g.c.get("/api/healthz"), 200)
}

// The type is decided by the first bytes, not the declared type.
func TestAccountBackgroundTypeComesFromTheBytesNotTheHeader(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	for _, ct := range []string{"text/plain", "application/octet-stream", "image/gif", "", "image/png"} {
		acctMustPut(t, g.c, acctJPEG(t, 64, 64, 1, 90), ct) // JPEG bytes under every label
		if r := acctGet(t, g.c); r.Status != 200 {
			t.Errorf("JPEG bytes declared %q then GET = %s", ct, r)
		}
	}
	for _, ct := range []string{"text/plain", "image/jpeg", ""} {
		acctMustPut(t, g.c, acctPNG(t, acctGradient(64, 64, 1)), ct) // PNG bytes
		if r := acctGet(t, g.c); r.Status != 200 {
			t.Errorf("PNG bytes declared %q then GET = %s", ct, r)
		}
	}
}

// A JPEG with something appended: accepted or refused, but never kept.
func TestAccountBackgroundDropsDataAppendedAfterAValidImage(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	trailer := "TRAILING-PAYLOAD-MARK-8841"
	up := append(acctJPEG(t, 64, 64, 1, 90), []byte(trailer)...)
	r := acctPut(t, g.c, up, "image/jpeg")
	if r.Status != 422 && !is2xx(r) {
		t.Fatalf("PUT = %s, want 2xx or 422", r)
	}
	if is2xx(r) {
		if got := acctGet(t, g.c); bytes.Contains(got.Body, []byte(trailer)) {
			t.Error("data appended after the image was stored")
		}
	}
}

// ---- size ----------------------------------------------------------------

func TestAccountBackgroundSizeLimit(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	const limit = 4 << 20
	img := acctJPEG(t, 64, 64, 1, 90)

	atLimit := append(append([]byte{}, img...), make([]byte, limit-len(img))...)
	if r := acctPut(t, g.c, atLimit, "image/jpeg"); !is2xx(r) {
		t.Errorf("a body of exactly 4 MiB: PUT = %d, want 2xx (%s)", r.Status, r.Body)
	}
	// Oversize bodies go over a raw socket: a server that answers 413 and
	// hangs up early would otherwise surface as a client write error.
	for name, n := range map[string]int{"4 MiB + 1 byte": limit + 1, "a 20 MiB body": 20 << 20} {
		body := append(append([]byte{}, img...), make([]byte, n-len(img))...)
		status, line := acctRawPut(t, g.c, []string{fmt.Sprintf("Content-Length: %d", len(body))}, func(c net.Conn) { _, _ = c.Write(body) })
		if status != 413 {
			t.Errorf("%s: status %d, want 413\n%.300s", name, status, line)
		}
		if !strings.Contains(strings.ToLower(line), "application/problem+json") {
			t.Errorf("%s: not a problem-details answer\n%.300s", name, line)
		}
	}
	body := bytes.Repeat([]byte("x"), limit+1) // oversize and not an image: size is checked first
	status, line := acctRawPut(t, g.c, []string{fmt.Sprintf("Content-Length: %d", len(body))}, func(c net.Conn) { _, _ = c.Write(body) })
	if status != 413 {
		t.Errorf("oversize junk: status %d, want 413\n%.300s", status, line)
	}
}

// rawPut speaks HTTP by hand so the declared length can lie. cookies are
// taken from the client's jar.
func acctRawPut(t *testing.T, c *client, headers []string, send func(net.Conn)) (int, string) {
	t.Helper()
	u, err := url.Parse(c.a.base)
	if err != nil {
		t.Fatal(err)
	}
	conn, err := net.DialTimeout("tcp", u.Host, 5*time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	var cookies []string
	for _, ck := range c.jar.Cookies(u) {
		cookies = append(cookies, ck.Name+"="+ck.Value)
	}
	req := "PUT " + acctPath + " HTTP/1.1\r\nHost: " + u.Host + "\r\nContent-Type: image/jpeg\r\nX-Requested-With: mikroview\r\nConnection: close\r\nCookie: " + strings.Join(cookies, "; ") + "\r\n" + strings.Join(headers, "\r\n") + "\r\n\r\n"
	_ = conn.SetDeadline(time.Now().Add(20 * time.Second))
	if _, err := conn.Write([]byte(req)); err != nil {
		t.Fatal(err)
	}
	go func() {
		defer func() { _ = recover() }()
		send(conn)
	}()
	buf := make([]byte, 4096)
	n, _ := conn.Read(buf)
	line := string(buf[:n])
	var status int
	_, _ = fmt.Sscanf(line, "HTTP/1.1 %d", &status)
	return status, line
}

func TestAccountBackgroundBodyThatLiesAboutItsLength(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	acctMustPut(t, g.c, acctJPEG(t, 64, 64, 9, 90), "image/jpeg")
	before := acctGet(t, g.c)

	// 1. Claims 100 MiB, sends a little: refused from the header.
	status, line := acctRawPut(t, g.c, []string{"Content-Length: 104857600"}, func(c net.Conn) {
		_, _ = c.Write(acctJPEG(t, 32, 32, 1, 90))
		time.Sleep(10 * time.Second)
	})
	if status != 413 {
		t.Errorf("Content-Length 100 MiB: status %d, want 413\n%s", status, line)
	}

	// 2. Chunked, so no length is declared, and then more than 4 MiB.
	status, line = acctRawPut(t, g.c, []string{"Transfer-Encoding: chunked"}, func(c net.Conn) {
		chunk := bytes.Repeat([]byte{0xAB}, 64<<10)
		_, _ = c.Write([]byte("10000\r\n"))
		_, _ = c.Write(append([]byte{0xFF, 0xD8, 0xFF, 0xE0}, chunk[4:]...))
		_, _ = c.Write([]byte("\r\n"))
		for i := 0; i < 80; i++ { // 80 x 64 KiB = 5 MiB
			if _, err := c.Write([]byte("10000\r\n")); err != nil {
				return
			}
			if _, err := c.Write(chunk); err != nil {
				return
			}
			if _, err := c.Write([]byte("\r\n")); err != nil {
				return
			}
		}
		_, _ = c.Write([]byte("0\r\n\r\n"))
	})
	if status != 413 {
		t.Errorf("chunked 5 MiB with no declared length: status %d, want 413\n%s", status, line)
	}

	// 3. Claims 50 bytes and sends 5 MiB: whatever happens, the server must
	// not keep more than it declared, nor store an image.
	_, _ = acctRawPut(t, g.c, []string{"Content-Length: 50"}, func(c net.Conn) {
		_, _ = c.Write(bytes.Repeat([]byte{0xFF}, 5<<20))
	})

	after := acctGet(t, g.c)
	if after.Status != 200 || !bytes.Equal(after.Body, before.Body) {
		t.Errorf("a lying upload changed the stored image (GET = %d)", after.Status)
	}
	wantStatus(t, "healthz after the lying bodies", g.c.get("/api/healthz"), 200)
}

// ---- sessions, CSRF, ownership --------------------------------------------

func TestAccountBackgroundNeedsASession(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	acctMustPut(t, g.c, acctJPEG(t, 64, 64, 1, 90), "image/jpeg")
	body := acctJPEG(t, 64, 64, 2, 90)
	for _, m := range []string{http.MethodGet, http.MethodPut, http.MethodDelete} {
		var b []byte
		if m == http.MethodPut {
			b = body
		}
		r := acctReq(t, g.c, m, b, acctOpt{ctype: "image/jpeg", noSession: true})
		if r.Status != 401 {
			t.Errorf("%s with no session = %d, want 401 (%s)", m, r.Status, r.Body)
		}
		if bytes.HasPrefix(r.Body, []byte{0xFF, 0xD8}) {
			t.Errorf("%s with no session returned image bytes", m)
		}
	}
	// And nothing changed.
	if r := acctGet(t, g.c); r.Status != 200 {
		t.Errorf("the image was lost to unauthenticated calls: %s", r)
	}
}

func TestAccountBackgroundWritesNeedTheCSRFHeader(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	first := acctJPEG(t, 64, 64, 1, 90)
	acctMustPut(t, g.c, first, "image/jpeg")
	before := acctGet(t, g.c)

	r := acctReq(t, g.c, http.MethodPut, acctJPEG(t, 64, 64, 8, 90), acctOpt{ctype: "image/jpeg", noCSRF: true})
	if r.Status != 403 {
		t.Errorf("PUT without the CSRF header = %d, want 403 (%s)", r.Status, r.Body)
	}
	r = acctReq(t, g.c, http.MethodDelete, nil, acctOpt{noCSRF: true})
	if r.Status != 403 {
		t.Errorf("DELETE without the CSRF header = %d, want 403 (%s)", r.Status, r.Body)
	}
	after := acctGet(t, g.c)
	if after.Status != 200 || !bytes.Equal(after.Body, before.Body) {
		t.Errorf("a refused write changed the image (GET = %d)", after.Status)
	}
	// GET needs no CSRF header.
	if r := acctReq(t, g.c, http.MethodGet, nil, acctOpt{}); r.Status != 200 {
		t.Errorf("GET = %d", r.Status)
	}
}

func TestAccountBackgroundIsPerAccountAndNeverAnotherAccounts(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	adminImg := acctJPEG(t, 96, 64, 11, 90)
	acctMustPut(t, g.c, adminImg, "image/jpeg")
	adminGet := acctGet(t, g.c)

	// Bob has none: 204 with no body, never the admin's.
	r := acctGet(t, g.bc)
	if r.Status != 204 {
		t.Fatalf("bob GET with none of his own = %d, want 204", r.Status)
	}
	if bytes.Contains(r.Body, adminGet.Body[:64]) {
		t.Error("bob's 204 carries the admin's image")
	}
	// No way to name another account's image: no id parameter, no id path.
	adminID := g.userID(t, "mv-admin")
	for _, p := range []string{acctPath + "?id=" + adminID, acctPath + "?user=mv-admin&userId=" + adminID, acctPath + "/" + adminID, acctPath + "/mv-admin"} {
		req, _ := http.NewRequest(http.MethodGet, g.w.a.base+p, nil)
		res, err := g.bc.hc.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		b, _ := io.ReadAll(res.Body)
		res.Body.Close()
		if res.StatusCode == 200 || bytes.Equal(b, adminGet.Body) {
			t.Errorf("GET %s as bob = %d with the admin's image", p, res.StatusCode)
		}
	}

	// Bob's own, different image; each sees only theirs.
	bobImg := acctJPEG(t, 96, 64, 77, 90)
	acctMustPut(t, g.bc, bobImg, "image/jpeg")
	b1, a1 := acctGet(t, g.bc), acctGet(t, g.c)
	if b1.Status != 200 || a1.Status != 200 || bytes.Equal(b1.Body, a1.Body) {
		t.Errorf("each account should see its own image: bob %d, admin %d, equal=%v", b1.Status, a1.Status, bytes.Equal(b1.Body, a1.Body))
	}
	if !bytes.Equal(a1.Body, adminGet.Body) {
		t.Error("bob's upload changed the admin's image")
	}
	if b1.H.Get("ETag") == a1.H.Get("ETag") {
		t.Error("two different images share an ETag")
	}
	// An ETag from one account does not make a 304 for the other.
	r = acctReq(t, g.bc, http.MethodGet, nil, acctOpt{hdr: map[string]string{"If-None-Match": a1.H.Get("ETag")}})
	if r.Status != 200 {
		t.Errorf("bob presenting the admin's ETag = %d, want 200", r.Status)
	}
	// Bob's delete leaves the admin's alone.
	if d := acctDel(t, g.bc); !is2xx(d) {
		t.Fatalf("bob DELETE = %s", d)
	}
	if r := acctGet(t, g.c); r.Status != 200 || !bytes.Equal(r.Body, adminGet.Body) {
		t.Errorf("bob's DELETE touched the admin's image (GET = %d)", r.Status)
	}
}

func (g *acctWorld) userID(t *testing.T, name string) string {
	t.Helper()
	list := g.c.get("/api/auth/users")
	wantStatus(t, "list users", list, 200)
	var rows []struct{ ID, Username string }
	list.json(t, &rows)
	for _, u := range rows {
		if u.Username == name {
			return u.ID
		}
	}
	t.Fatalf("no account %q", name)
	return ""
}

// ---- headers, ETag, 304 ----------------------------------------------------

func TestAccountBackgroundServingHeaders(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	acctMustPut(t, g.c, acctJPEG(t, 64, 64, 1, 90), "image/jpeg")
	r := acctGet(t, g.c)
	if r.Status != 200 {
		t.Fatalf("GET = %s", r)
	}
	if ct := r.H.Get("Content-Type"); ct != "image/jpeg" {
		t.Errorf("Content-Type = %q, want image/jpeg", ct)
	}
	cc := strings.ToLower(strings.ReplaceAll(r.H.Get("Cache-Control"), " ", ""))
	parts := strings.Split(cc, ",")
	has := func(s string) bool {
		for _, p := range parts {
			if p == s {
				return true
			}
		}
		return false
	}
	if !has("private") || !has("no-cache") || has("public") || strings.Contains(cc, "max-age=") && !strings.Contains(cc, "max-age=0") || has("immutable") {
		t.Errorf("Cache-Control = %q, want private, no-cache", r.H.Get("Cache-Control"))
	}
	if r.H.Get("ETag") == "" {
		t.Error("no ETag")
	}
	if got := r.H.Get("Cross-Origin-Resource-Policy"); got != "same-origin" {
		t.Errorf("Cross-Origin-Resource-Policy = %q, want same-origin", got)
	}
	if got := r.H.Get("X-Content-Type-Options"); !strings.EqualFold(got, "nosniff") {
		t.Errorf("X-Content-Type-Options = %q, want nosniff", got)
	}
	if got := r.H.Get("Content-Security-Policy"); got != "default-src 'self'" {
		t.Errorf("Content-Security-Policy = %q, want exactly default-src 'self'", got)
	}
	if r.H.Get("Content-Disposition") != "" && !strings.HasPrefix(strings.ToLower(r.H.Get("Content-Disposition")), "inline") {
		t.Errorf("Content-Disposition = %q", r.H.Get("Content-Disposition"))
	}
	// The same policy as every other route: nothing about the image route
	// loosened it, and nothing else changed it.
	other := g.c.get("/api/me/preferences")
	if got := other.H.Get("Content-Security-Policy"); got != "default-src 'self'" {
		t.Errorf("CSP on preferences = %q, want default-src 'self'", got)
	}
	// No image is a 204 with no body, no Content-Type and no ETag (#1715).
	if r204 := acctGet(t, g.bc); r204.Status != 204 {
		t.Errorf("no image: GET = %d, want 204", r204.Status)
	} else {
		if ct := r204.H.Get("Content-Type"); ct != "" {
			t.Errorf("204 carries Content-Type %q", ct)
		}
		if et := r204.H.Get("ETag"); et != "" {
			t.Errorf("204 carries ETag %q", et)
		}
		if len(r204.Body) != 0 {
			t.Errorf("204 carries a body of %d bytes", len(r204.Body))
		}
	}
}

func TestAccountBackgroundETagAnd304(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	acctMustPut(t, g.c, acctJPEG(t, 64, 64, 1, 90), "image/jpeg")
	first := acctGet(t, g.c)
	tag := first.H.Get("ETag")
	if tag == "" {
		t.Fatal("no ETag")
	}
	if again := acctGet(t, g.c); again.H.Get("ETag") != tag || !bytes.Equal(again.Body, first.Body) {
		t.Error("two reads of an unchanged image differ in ETag or bytes")
	}

	r := acctReq(t, g.c, http.MethodGet, nil, acctOpt{hdr: map[string]string{"If-None-Match": tag}})
	if r.Status != 304 {
		t.Fatalf("If-None-Match with the current ETag = %d, want 304", r.Status)
	}
	if len(r.Body) != 0 {
		t.Errorf("a 304 carried %d body bytes", len(r.Body))
	}
	if !strings.Contains(strings.ToLower(r.H.Get("Cache-Control")), "private") {
		t.Errorf("304 Cache-Control = %q, want private", r.H.Get("Cache-Control"))
	}
	// A list holding the tag, and a stale tag.
	r = acctReq(t, g.c, http.MethodGet, nil, acctOpt{hdr: map[string]string{"If-None-Match": `"stale-tag", ` + tag}})
	if r.Status != 304 {
		t.Errorf("If-None-Match list holding the tag = %d, want 304", r.Status)
	}
	r = acctReq(t, g.c, http.MethodGet, nil, acctOpt{hdr: map[string]string{"If-None-Match": `"stale-tag"`}})
	if r.Status != 200 || !bytes.Equal(r.Body, first.Body) {
		t.Errorf("If-None-Match with a stale tag = %d, want 200 and the image", r.Status)
	}
	// The conditional never skips the session.
	r = acctReq(t, g.c, http.MethodGet, nil, acctOpt{noSession: true, hdr: map[string]string{"If-None-Match": tag}})
	if r.Status != 401 {
		t.Errorf("If-None-Match with no session = %d, want 401", r.Status)
	}

	// Replacing the image changes the tag, and the old tag no longer matches.
	acctMustPut(t, g.c, acctJPEG(t, 64, 64, 99, 90), "image/jpeg")
	next := acctGet(t, g.c)
	if next.H.Get("ETag") == tag || bytes.Equal(next.Body, first.Body) {
		t.Error("replacing the image left the ETag or the bytes unchanged")
	}
	r = acctReq(t, g.c, http.MethodGet, nil, acctOpt{hdr: map[string]string{"If-None-Match": tag}})
	if r.Status != 200 {
		t.Errorf("the old ETag after a replace = %d, want 200", r.Status)
	}
}

// ---- replace, delete --------------------------------------------------------

func TestAccountBackgroundPutReplacesWholeAndDeleteThenGetIs204(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	if r := acctGet(t, g.c); r.Status != 204 {
		t.Fatalf("GET before any upload = %d, want 204", r.Status)
	}
	// DELETE with none: an answer, not a fault.
	if r := acctDel(t, g.c); r.Status != 204 && r.Status != 404 {
		t.Errorf("DELETE with no image = %d, want 204 or 404", r.Status)
	}

	big := acctJPEG(t, 512, 300, 1, 90)
	small := acctJPEG(t, 80, 48, 2, 90)
	acctMustPut(t, g.c, big, "image/jpeg")
	acctMustPut(t, g.c, small, "image/jpeg")
	got := acctGet(t, g.c)
	img, err := jpeg.Decode(bytes.NewReader(got.Body))
	if err != nil {
		t.Fatal(err)
	}
	if b := img.Bounds(); b.Dx() != 80 || b.Dy() != 48 {
		t.Errorf("after two uploads the image is %dx%d, want the second (80x48) whole", b.Dx(), b.Dy())
	}

	if r := acctDel(t, g.c); !is2xx(r) {
		t.Fatalf("DELETE = %s", r)
	}
	if r := acctGet(t, g.c); r.Status != 204 {
		t.Errorf("GET after DELETE = %d, want 204", r.Status)
	}
	if r := acctDel(t, g.c); r.Status != 204 && r.Status != 404 {
		t.Errorf("second DELETE = %d, want 204 or 404", r.Status)
	}
	// Edge sizes are accepted.
	for _, wh := range [][2]int{{16, 16}, {2560, 16}, {16, 2560}} {
		if r := acctPut(t, g.c, acctPNG(t, acctGradient(wh[0], wh[1], 1)), "image/png"); !is2xx(r) {
			t.Errorf("%dx%d PNG = %d, want accepted (%s)", wh[0], wh[1], r.Status, r.Body)
		}
	}
}

// Concurrent uploads under admission control (#1684 ruling 3.2): each is
// taken in, or turned away with 429 (one per account at a time) or 503
// (two in the server), and each account is left with one valid image or
// none.
func TestAccountBackgroundConcurrentUploadsAllCompleteAndLeaveOneImage(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	var wg sync.WaitGroup
	statuses := make([]int, 6)
	retry := make([]string, 6)
	for i := range statuses {
		body := acctPNG(t, acctGradient(900, 700, uint8(i)))
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			c := g.c
			if i%2 == 1 {
				c = g.bc
			}
			r := acctReq(t, c, http.MethodPut, body, acctOpt{ctype: "image/png"})
			statuses[i], retry[i] = r.Status, r.H.Get("Retry-After")
		}(i)
	}
	wg.Wait()
	// #1684: admission control. One upload per account at a time (429,
	// Retry-After 1) and two in the server (503, Retry-After 5) are the
	// ruling's answers; nothing else may fail. At least one upload of each
	// account may win, but the first to arrive for an account always can.
	ok := map[int]bool{}
	for i, s := range statuses {
		switch {
		case s >= 200 && s <= 299:
			ok[i%2] = true
		case s == 429 && retry[i] == "1":
		case s == 503 && retry[i] == "5":
		default:
			t.Errorf("concurrent upload %d = %d (Retry-After %q), want 2xx, 429 with 1 or 503 with 5", i, s, retry[i])
		}
	}
	if len(ok) == 0 {
		t.Error("no concurrent upload succeeded")
	}
	for name, c := range map[string]*client{"admin": g.c, "bob": g.bc} {
		r := acctGet(t, c)
		if r.Status == 204 {
			continue // every one of this account's uploads was turned away
		}
		if _, err := jpeg.Decode(bytes.NewReader(r.Body)); r.Status != 200 || err != nil {
			t.Errorf("%s: GET after concurrent uploads = %d, decode %v", name, r.Status, err)
		}
	}
}

// ---- accounts ----------------------------------------------------------------

func TestAccountBackgroundGoesWithItsAccount(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	bobID := g.userID(t, g.bob.name)
	acctMustPut(t, g.bc, acctJPEG(t, 64, 64, 5, 90), "image/jpeg")
	acctMustPut(t, g.c, acctJPEG(t, 64, 64, 6, 90), "image/jpeg")

	d := g.c.del("/api/auth/users/"+bobID, map[string]string{"password": g.w.admin.pass})
	// 200 with a body, the route's existing answer (admin_test.go pins it).
	wantStatus(t, "delete bob", d, 200)

	// His session is gone.
	if r := acctGet(t, g.bc); r.Status != 401 {
		t.Errorf("deleted account's old session GET = %d, want 401", r.Status)
	}
	// A new account with the same name is a new id and starts with nothing.
	again := g.w.enrolled(t, g.bob.name, "viewer")
	c2, r := g.w.signIn(t, again, again.recovery(t))
	wantStatus(t, "second bob signs in", r, 200)
	if r := acctGet(t, c2); r.Status != 204 {
		t.Errorf("a new account of the same name sees an image = %d, want 204", r.Status)
	}
	// The admin's own stays, through a restart (and so through the start-up sweep).
	a := g.w.a.restart(t, nil)
	t.Cleanup(a.stop)
	g.w.rebind(t, a)
	c3 := g.w.c
	if r := acctGet(t, c3); r.Status != 200 {
		t.Errorf("the admin's image after the sweep = %d, want 200", r.Status)
	}
	// Bob's is not resurrected by the restart either.
	if r := acctGet(t, a.client()); r.Status != 401 {
		t.Errorf("anonymous after restart = %d, want 401", r.Status)
	}
}

// ---- restart, backup and restore ---------------------------------------------

func acctSurvivesRestart(t *testing.T, o Opts) {
	t.Helper()
	g := newAcctWorld(t, o)
	img := acctPNG(t, acctGradient(200, 120, 4))
	acctMustPut(t, g.c, img, "image/png")
	acctMustPut(t, g.bc, acctJPEG(t, 100, 100, 9, 90), "image/jpeg")
	before := acctGet(t, g.c)
	bobBefore := acctGet(t, g.bc)
	if before.Status != 200 || bobBefore.Status != 200 {
		t.Fatalf("setup GETs: %d, %d", before.Status, bobBefore.Status)
	}

	a := g.w.a.restart(t, nil)
	t.Cleanup(a.stop)
	g.w.rebind(t, a)
	after := acctGet(t, g.w.c)
	if after.Status != 200 || !bytes.Equal(after.Body, before.Body) {
		t.Errorf("admin's image after a restart: status %d, same bytes %v", after.Status, bytes.Equal(after.Body, before.Body))
	}
	bc, r := g.w.signIn(t, g.bob, g.bob.recovery(t))
	wantStatus(t, "bob signs in after restart", r, 200)
	bobAfter := acctGet(t, bc)
	if bobAfter.Status != 200 || !bytes.Equal(bobAfter.Body, bobBefore.Body) {
		t.Errorf("bob's image after a restart: status %d, same bytes %v", bobAfter.Status, bytes.Equal(bobAfter.Body, bobBefore.Body))
	}
	// The deletion also survives a restart.
	if d := acctDel(t, g.w.c); !is2xx(d) {
		t.Fatalf("DELETE = %s", d)
	}
	b := a.restart(t, nil)
	t.Cleanup(b.stop)
	g.w.rebind(t, b)
	if r := acctGet(t, g.w.c); r.Status != 204 {
		t.Errorf("a deleted image after a restart: GET = %d, want 204", r.Status)
	}
}

func TestAccountBackgroundSurvivesARestartOnFiles(t *testing.T) {
	t.Parallel()
	acctSurvivesRestart(t, Opts{})
}

// The Postgres half, skipped without MIKROVIEW_TEST_POSTGRES like the rest.
func TestAccountBackgroundSurvivesARestartOnPostgres(t *testing.T) {
	p := newPG(t)
	acctSurvivesRestart(t, Opts{PostgresDSN: p.dsn})
}

func TestAccountBackgroundIsInTheBackupAndComesBackOnRestore(t *testing.T) {
	g := newAcctWorld(t, Opts{})
	acctMustPut(t, g.c, acctJPEG(t, 150, 90, 21, 90), "image/jpeg")
	want := acctGet(t, g.c)
	if want.Status != 200 {
		t.Fatalf("setup GET = %s", want)
	}
	// A backup is taken of a stopped install, as in the match-log test.
	if code, out := g.w.cliOn(t, "saved\n", "-generate-recovery-keys"); code != 0 {
		t.Fatalf("-generate-recovery-keys exit %d:\n%s", code, out)
	}
	g.w.a.stop()
	out := filepath.Join(g.w.a.root, "acct.backup")
	code, text, _ := cli(t, Opts{Root: g.w.a.root}, "", "-backup", out, "--force")
	if code != 0 {
		t.Fatalf("-backup exit %d:\n%s", code, text)
	}

	o := Opts{KeyFile: g.w.a.key}
	code, text, fresh := cli(t, o, "", "-restore", out, "--force")
	if code != 0 {
		t.Fatalf("-restore exit %d:\n%s", code, text)
	}
	o.Root = fresh.root
	a, err := start(t, o)
	if err != nil {
		t.Fatalf("start on the restored install: %v", err)
	}
	t.Cleanup(a.stop)
	w := &world{a: a, admin: g.w.admin}
	c, r := w.signIn(t, g.w.admin, g.w.admin.recovery(t))
	wantStatus(t, "sign-in on the restored install", r, 200)
	got := acctGet(t, c)
	if got.Status != 200 || !bytes.Equal(got.Body, want.Body) {
		t.Errorf("the restored install's image: status %d, same bytes %v", got.Status, bytes.Equal(got.Body, want.Body))
	}
}

// #1715: a stale If-None-Match with no picture stored is 204, not 304; the
// answer is uncacheable so a picture stored later in another browser shows
// on reload.
func TestAccountBackgroundStaleTagWithNoPictureIs204AndUncacheable(t *testing.T) {
	t.Parallel()
	g := newAcctWorld(t, Opts{})
	acctMustPut(t, g.c, acctJPEG(t, 64, 64, 1, 90), "image/jpeg")
	tag := acctGet(t, g.c).H.Get("ETag")
	if tag == "" {
		t.Fatal("no ETag")
	}
	if r := acctDel(t, g.c); !is2xx(r) {
		t.Fatalf("DELETE = %s", r)
	}
	r := acctReq(t, g.c, http.MethodGet, nil, acctOpt{hdr: map[string]string{"If-None-Match": tag}})
	if r.Status != 204 {
		t.Fatalf("stale If-None-Match with no picture = %d, want 204", r.Status)
	}
	if got := r.H.Get("Cache-Control"); got != "no-store" {
		t.Errorf("Cache-Control on the 204 = %q, want no-store", got)
	}
	if r.H.Get("ETag") != "" || r.H.Get("Content-Type") != "" {
		t.Errorf("the 204 carries ETag %q / Content-Type %q", r.H.Get("ETag"), r.H.Get("Content-Type"))
	}
}
