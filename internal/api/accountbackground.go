// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"errors"
	"io"
	"net/http"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/tomlawesome/mikroview/internal/acctimage"
	"github.com/tomlawesome/mikroview/internal/persist"
)

// The caller's own account background image (#1684, decision 8.3): PUT
// replaces it, GET reads it, DELETE removes it. Session-only and always
// the session's own account -- there is no id in the path. gate requires
// the CSRF header on PUT and DELETE before any of this runs.
//
// What is logged is the account id and the outcome, never the image, its
// size, its type or anything from the request body.

// backgroundStoreMissing answers a server without the store: one whose store
// could not be opened at start (its listing failed; main logs why), or a
// test server built without it. The setup-only mode never registers these
// routes. It lasts until a restart, so the Retry-After is longer than the
// 5 seconds of a store that is only slow to answer.
func (s *Server) backgroundStoreMissing(w http.ResponseWriter) bool {
	if s.AccountBackgrounds == nil {
		w.Header().Set("Retry-After", "60")
		writeProblem(w, http.StatusServiceUnavailable, "background images are not available on this server")
		return true
	}
	return false
}

// backgroundAdmission is the upload bulkhead (#1684 ruling 3.2): admit before
// reading the body, never after. One upload per account at a time (429),
// and at most acctimage.MaxAdmitted in the server -- one decoding, one
// waiting (503). Memory held by uploads is then at most MaxAdmitted
// bodies plus one decode.
type backgroundAdmission struct {
	mu        sync.Mutex
	uploading map[string]struct{}
	admitted  int
}

// admitAccount is the per-account try-lock; false means this account
// already has an upload in progress.
func (a *backgroundAdmission) admitAccount(id string) bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if _, busy := a.uploading[id]; busy {
		return false
	}
	if a.uploading == nil {
		a.uploading = map[string]struct{}{}
	}
	a.uploading[id] = struct{}{}
	return true
}

func (a *backgroundAdmission) releaseAccount(id string) {
	a.mu.Lock()
	delete(a.uploading, id)
	a.mu.Unlock()
}

// admit is the server-wide try-acquire; false means it is full.
func (a *backgroundAdmission) admit() bool {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.admitted >= acctimage.MaxAdmitted {
		return false
	}
	a.admitted++
	return true
}

func (a *backgroundAdmission) release() {
	a.mu.Lock()
	a.admitted--
	a.mu.Unlock()
}

func writeBackgroundBusy(w http.ResponseWriter) {
	w.Header().Set("Retry-After", "5")
	writeProblem(w, http.StatusServiceUnavailable, "the server is busy with other images; try again")
}

// readBackgroundBody reads the body into one buffer allocated once: capacity
// the declared length, or the cap when none is declared (chunked). One
// byte more than that is an overrun. Not io.ReadAll: its growth doubled
// the memory an upload held.
func readBackgroundBody(r *http.Request) (body []byte, tooBig bool, err error) {
	size := int64(acctimage.MaxBytes)
	if r.ContentLength >= 0 {
		size = r.ContentLength
	}
	buf := make([]byte, size)
	n, err := io.ReadFull(r.Body, buf)
	switch {
	case err == nil:
		var one [1]byte
		m, extraErr := r.Body.Read(one[:])
		if m > 0 {
			return nil, true, nil
		}
		if extraErr != nil && extraErr != io.EOF {
			var maxErr *http.MaxBytesError
			if errors.As(extraErr, &maxErr) {
				return nil, true, nil
			}
			return nil, false, extraErr
		}
	case errors.Is(err, io.ErrUnexpectedEOF) || errors.Is(err, io.EOF):
		if r.ContentLength >= 0 {
			return nil, false, err // shorter than it declared
		}
	default:
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			return nil, true, nil
		}
		return nil, false, err
	}
	return buf[:n], false, nil
}

// The server-wide 15 s limits would stop a 4 MiB upload on an uplink under
// about 2.2 Mbit/s (#1800). Only this route lengthens them, and only once
// the sign-in and concurrency checks have passed, so a stranger cannot hold
// a connection open with them. Reading gets 120 s; the write deadline sits
// 120 s after that, so the reply still has 120 s once the body is in.
const (
	backgroundReadLimit  = 120 * time.Second
	backgroundWriteLimit = 240 * time.Second
)

func extendBackgroundUploadLimits(w http.ResponseWriter, now time.Time) {
	rc := http.NewResponseController(w)
	if err := rc.SetReadDeadline(now.Add(backgroundReadLimit)); err != nil {
		// Only a ResponseWriter that does not support deadlines fails here
		// (as in write_deadline.go); the request keeps the server default.
		apiLog.Debug("extending the upload read deadline: " + err.Error())
	}
	if err := rc.SetWriteDeadline(now.Add(backgroundWriteLimit)); err != nil {
		apiLog.Debug("extending the upload write deadline: " + err.Error())
	}
}

func (s *Server) handleAccountBackgroundPut(w http.ResponseWriter, r *http.Request) {
	user, ok := s.sessionUser(r, time.Now())
	if !ok {
		writeUnauthorized(w, "sign in first")
		return
	}
	if s.backgroundStoreMissing(w) {
		return
	}
	// A declared length over the cap is refused before a byte is read;
	// MaxBytesReader then holds every body to the cap whatever it
	// declared, chunked included.
	if r.ContentLength > acctimage.MaxBytes {
		writeProblem(w, http.StatusRequestEntityTooLarge, "the image is over 4 MiB")
		return
	}
	if !s.backgroundUploads.admitAccount(user.ID) {
		w.Header().Set("Retry-After", "1")
		writeProblem(w, http.StatusTooManyRequests, "one upload at a time")
		return
	}
	defer s.backgroundUploads.releaseAccount(user.ID)
	if !s.backgroundUploads.admit() {
		writeBackgroundBusy(w)
		return
	}
	defer s.backgroundUploads.release()

	extendBackgroundUploadLimits(w, time.Now())

	r.Body = http.MaxBytesReader(w, r.Body, acctimage.MaxBytes)
	body, tooBig, err := readBackgroundBody(r)
	if tooBig {
		writeProblem(w, http.StatusRequestEntityTooLarge, "the image is over 4 MiB")
		return
	}
	if err != nil {
		writeProblem(w, http.StatusBadRequest, "the request body could not be read")
		return
	}

	jpegBytes, err := acctimage.Reencode(r.Context(), body)
	switch {
	case err == nil:
	case errors.Is(err, acctimage.ErrUnsupportedType):
		apiLog.Info("background image refused for account " + user.ID + ": not a JPEG or PNG")
		writeProblem(w, http.StatusUnsupportedMediaType, "the image must be a JPEG or a PNG")
		return
	case errors.Is(err, acctimage.ErrDimensions):
		apiLog.Info("background image refused for account " + user.ID + ": dimensions out of range")
		writeProblem(w, http.StatusUnprocessableEntity, "the image must be 16 to 2560 pixels wide and high")
		return
	case errors.Is(err, acctimage.ErrUndecodable):
		apiLog.Info("background image refused for account " + user.ID + ": does not decode")
		writeProblem(w, http.StatusUnprocessableEntity, "the image could not be read")
		return
	case errors.Is(err, acctimage.ErrTooSlow):
		apiLog.Info("background image for account " + user.ID + " refused: over the decode budget")
		writeProblem(w, http.StatusUnprocessableEntity, "the image took too long to read")
		return
	case errors.Is(err, acctimage.ErrBusy):
		writeBackgroundBusy(w)
		return
	case r.Context().Err() != nil:
		// The client went away while waiting for the decode slot.
		return
	default:
		apiLog.Error("background image for account " + user.ID + " could not be re-encoded")
		writeProblem(w, http.StatusInternalServerError, "the image could not be processed")
		return
	}

	stillExists := func() bool { _, ok := s.Auth.Get(user.ID); return ok }
	err = s.AccountBackgrounds.Put(r.Context(), user.ID, jpegBytes, stillExists)
	switch {
	case err == nil:
	case errors.Is(err, acctimage.ErrAccountGone):
		// The session died with the account.
		writeUnauthorized(w, "sign in first")
		return
	case errors.Is(err, acctimage.ErrTooLarge):
		apiLog.Info("background image for account " + user.ID + " refused: too large to store")
		writeProblem(w, http.StatusUnprocessableEntity, "the image could not be stored at this size")
		return
	default:
		apiLog.Error("background image for account " + user.ID + " could not be saved: " + err.Error())
		writeProblem(w, http.StatusInternalServerError, "the image could not be saved")
		return
	}
	apiLog.Info("background image replaced for account " + user.ID)
	w.WriteHeader(http.StatusNoContent)
}

func setBackgroundCacheHeaders(h http.Header, etag string) {
	// Overrides the /api-wide no-store (noStore): the browser may keep
	// it, privately, and must revalidate every use -- a 304 is cheap.
	h.Set("Cache-Control", "private, no-cache")
	h.Set("ETag", etag)
	h.Set("Cross-Origin-Resource-Policy", "same-origin")
}

func (s *Server) handleAccountBackgroundGet(w http.ResponseWriter, r *http.Request) {
	user, ok := s.sessionUser(r, time.Now())
	if !ok {
		writeUnauthorized(w, "sign in first")
		return
	}
	if s.backgroundStoreMissing(w) {
		return
	}
	// A tag this process already knows answers a conditional GET with no
	// load at all.
	inm := r.Header.Get("If-None-Match")
	if tag, known := s.AccountBackgrounds.ETag(user.ID); known && etagListMatches(inm, tag) {
		setBackgroundCacheHeaders(w.Header(), tag)
		w.WriteHeader(http.StatusNotModified)
		return
	}
	img, err := s.AccountBackgrounds.Get(r.Context(), user.ID)
	switch {
	case err == nil:
	case errors.Is(err, persist.ErrNotFound), errors.Is(err, persist.ErrCorrupt):
		// A damaged record is answered as no image (the store logged it
		// once and left it where it is). 204 and not 404: having none is
		// normal, and a browser logs every 404 as an error (#1715).
		w.WriteHeader(http.StatusNoContent)
		return
	case r.Context().Err() != nil:
		return
	default:
		// Not 204: that would tell the browser the image is gone when it
		// is not.
		apiLog.Warn("background image for account " + user.ID + " could not be read: " + err.Error())
		w.Header().Set("Retry-After", "5")
		writeProblem(w, http.StatusServiceUnavailable, "the background image is not available right now")
		return
	}
	setBackgroundCacheHeaders(w.Header(), img.ETag)
	if etagListMatches(inm, img.ETag) {
		w.WriteHeader(http.StatusNotModified)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "image/jpeg")
	h.Set("Content-Length", strconv.Itoa(len(img.JPEG)))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(img.JPEG)
}

func (s *Server) handleAccountBackgroundDelete(w http.ResponseWriter, r *http.Request) {
	user, ok := s.sessionUser(r, time.Now())
	if !ok {
		writeUnauthorized(w, "sign in first")
		return
	}
	if s.backgroundStoreMissing(w) {
		return
	}
	if err := s.AccountBackgrounds.Delete(user.ID); err != nil {
		apiLog.Error("background image for account " + user.ID + " could not be removed: " + err.Error())
		writeProblem(w, http.StatusInternalServerError, "the image could not be removed")
		return
	}
	apiLog.Info("background image removed for account " + user.ID)
	w.WriteHeader(http.StatusNoContent)
}

// etagListMatches is If-None-Match's weak comparison (RFC 9110 13.1.2):
// "*" or any listed tag equal to etag once a W/ prefix is set aside.
func etagListMatches(header, etag string) bool {
	if header == "" {
		return false
	}
	want := strings.TrimPrefix(etag, "W/")
	for _, part := range strings.Split(header, ",") {
		tag := strings.TrimSpace(part)
		if tag == "*" {
			return true
		}
		if strings.TrimPrefix(tag, "W/") == want {
			return true
		}
	}
	return false
}
