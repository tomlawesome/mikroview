// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/tomlawesome/mikroview/internal/audit"
)

// A delete that only half worked is in the audit log: DELETE
// /api/settings/history/files records what was held before and, when the
// delete fails part way, what is still on disk.

const heldBefore27 = "27 days, 851443712 bytes, 2026-08-07–2026-09-02"

// auditEntriesFor is every audit entry for action, read through
// GET /api/audit as admin.
func auditEntriesFor(t *testing.T, admin *http.Client, ts *httptest.Server, action string) []audit.Entry {
	t.Helper()
	var out []audit.Entry
	for _, e := range fetchAudit(t, admin, ts).Entries {
		if e.Action == action {
			out = append(out, e)
		}
	}
	return out
}

const partialDeleteSentence = "the on-disk event history files could not all be deleted -- see the server log"

func TestHistoryFilesDeleteEverythingRecordsWhatWasHeld(t *testing.T) {
	t.Parallel()
	ctl := offWithFilesHistory()
	_, ts, admin := historyFilesServer(t, ctl)

	resp, body := deleteHistoryFiles(t, admin, ts, fixtureAdminPassword)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("deleting returned %d: %s", resp.StatusCode, body)
	}
	entries := auditEntriesFor(t, admin, ts, "history.delete")
	if len(entries) != 1 {
		t.Fatalf("%d history.delete entries, want 1", len(entries))
	}
	if entries[0].Target != "history" || entries[0].Detail != heldBefore27 || entries[0].Actor != fixtureAdminUsername {
		t.Errorf("entry = %+v, want target history, detail %q, actor %q", entries[0], heldBefore27, fixtureAdminUsername)
	}
}

func TestHistoryFilesPartialDeleteIsAuditedWithWhatIsLeft(t *testing.T) {
	t.Parallel()
	ctl := offWithFilesHistory()
	ctl.deleteErr = errors.New("remove failed")
	ctl.leftAfterDelete = &HistoryHeld{Days: 12, Oldest: "2026-08-21", Newest: "2026-09-02", Bytes: 400000000}
	_, ts, admin := historyFilesServer(t, ctl)

	resp, body := deleteHistoryFiles(t, admin, ts, fixtureAdminPassword)
	if resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("a partial delete returned %d, want 500: %s", resp.StatusCode, body)
	}
	if got := problemDetail(t, resp.Header.Get("Content-Type"), []byte(body)); got != partialDeleteSentence {
		t.Errorf("the refusal reads %q, want %q", got, partialDeleteSentence)
	}
	entries := auditEntriesFor(t, admin, ts, "history.delete")
	if len(entries) != 1 {
		t.Fatalf("%d history.delete entries after a partial delete, want 1", len(entries))
	}
	want := heldBefore27 + "; not all deleted, still on disk: 12 days, 400000000 bytes, 2026-08-21–2026-09-02"
	if entries[0].Detail != want {
		t.Errorf("audit detail %q, want %q", entries[0].Detail, want)
	}
	if entries[0].Target != "history" || entries[0].Actor != fixtureAdminUsername {
		t.Errorf("entry = %+v, want target history by %q", entries[0], fixtureAdminUsername)
	}
}

func TestHistoryFilesPartialDeleteWithUnreadableRemainderIsAudited(t *testing.T) {
	t.Parallel()
	ctl := offWithFilesHistory()
	ctl.deleteErr = errors.New("remove failed")
	ctl.leftAfterDelete = nil
	_, ts, admin := historyFilesServer(t, ctl)

	resp, body := deleteHistoryFiles(t, admin, ts, fixtureAdminPassword)
	if resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("a failed delete returned %d, want 500: %s", resp.StatusCode, body)
	}
	entries := auditEntriesFor(t, admin, ts, "history.delete")
	if len(entries) != 1 {
		t.Fatalf("%d history.delete entries, want 1", len(entries))
	}
	want := heldBefore27 + "; not all deleted, what is left could not be read"
	if entries[0].Detail != want {
		t.Errorf("audit detail %q, want %q", entries[0].Detail, want)
	}
}

// What was held could not be read, and then could: whether anything went is
// unknown, so the entry says so rather than claiming nothing was held.
func TestHistoryFilesFailedDeleteWithUnreadableStartIsAudited(t *testing.T) {
	t.Parallel()
	ctl := offWithFilesHistory()
	ctl.state.Held = nil
	ctl.deleteErr = errors.New("remove failed")
	ctl.leftAfterDelete = &HistoryHeld{Days: 12, Oldest: "2026-08-21", Newest: "2026-09-02", Bytes: 400000000}
	_, ts, admin := historyFilesServer(t, ctl)

	resp, body := deleteHistoryFiles(t, admin, ts, fixtureAdminPassword)
	if resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("a failed delete returned %d, want 500: %s", resp.StatusCode, body)
	}
	entries := auditEntriesFor(t, admin, ts, "history.delete")
	want := "what was held could not be read; not all deleted, still on disk: 12 days, 400000000 bytes, 2026-08-21–2026-09-02"
	if len(entries) != 1 || entries[0].Detail != want {
		t.Errorf("entries = %+v, want one with detail %q", entries, want)
	}
}

// An error that removed nothing changed nothing, so there is nothing to
// record.
func TestHistoryFilesDeleteThatRemovedNothingIsNotAudited(t *testing.T) {
	t.Parallel()
	t.Run("same days and bytes before and after", func(t *testing.T) {
		ctl := offWithFilesHistory()
		same := *ctl.state.Held
		ctl.deleteErr = errors.New("remove failed")
		ctl.leftAfterDelete = &same
		_, ts, admin := historyFilesServer(t, ctl)

		resp, body := deleteHistoryFiles(t, admin, ts, fixtureAdminPassword)
		if resp.StatusCode != http.StatusInternalServerError {
			t.Fatalf("got %d, want 500: %s", resp.StatusCode, body)
		}
		if n := len(auditEntriesFor(t, admin, ts, "history.delete")); n != 0 {
			t.Errorf("%d history.delete entries for a delete that removed nothing, want 0", n)
		}
	})
	t.Run("nothing held before or after", func(t *testing.T) {
		ctl := offWithFilesHistory()
		ctl.state.Held = nil
		ctl.deleteErr = errors.New("remove failed")
		_, ts, admin := historyFilesServer(t, ctl)

		resp, body := deleteHistoryFiles(t, admin, ts, fixtureAdminPassword)
		if resp.StatusCode != http.StatusInternalServerError {
			t.Fatalf("got %d, want 500: %s", resp.StatusCode, body)
		}
		if n := len(auditEntriesFor(t, admin, ts, "history.delete")); n != 0 {
			t.Errorf("%d history.delete entries for a delete that removed nothing, want 0", n)
		}
	})
}

func TestHistoryFilesRetryAfterAPartialDeleteRecordsWhatWasStillThere(t *testing.T) {
	t.Parallel()
	ctl := offWithFilesHistory()
	ctl.deleteErr = errors.New("remove failed")
	ctl.leftAfterDelete = &HistoryHeld{Days: 12, Oldest: "2026-08-21", Newest: "2026-09-02", Bytes: 400000000}
	_, ts, admin := historyFilesServer(t, ctl)

	if resp, body := deleteHistoryFiles(t, admin, ts, fixtureAdminPassword); resp.StatusCode != http.StatusInternalServerError {
		t.Fatalf("first delete returned %d, want 500: %s", resp.StatusCode, body)
	}
	ctl.mu.Lock()
	ctl.deleteErr = nil
	ctl.mu.Unlock()

	resp, body := deleteHistoryFiles(t, admin, ts, fixtureAdminPassword)
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("the retry returned %d, want 200: %s", resp.StatusCode, body)
	}
	entries := auditEntriesFor(t, admin, ts, "history.delete")
	if len(entries) != 2 {
		t.Fatalf("%d history.delete entries after the failed delete and its retry, want 2", len(entries))
	}
	want := "12 days, 400000000 bytes, 2026-08-21–2026-09-02"
	found := false
	for _, e := range entries {
		if e.Detail == want {
			found = true
		}
	}
	if !found {
		t.Errorf("entries = %+v, want one whose detail is only what was still there: %q", entries, want)
	}
}

// Unchanged: the refusals leave no delete entry.
func TestHistoryFilesDeleteRefusalsLeaveNoEntry(t *testing.T) {
	t.Parallel()
	t.Run("history on", func(t *testing.T) {
		ctl := keyedHistory()
		_, ts, admin := historyFilesServer(t, ctl)
		resp, body := deleteHistoryFiles(t, admin, ts, fixtureAdminPassword)
		if resp.StatusCode != http.StatusConflict {
			t.Fatalf("got %d, want 409: %s", resp.StatusCode, body)
		}
		if n := len(auditEntriesFor(t, admin, ts, "history.delete")); n != 0 {
			t.Errorf("%d history.delete entries for a refused delete, want 0", n)
		}
	})
	t.Run("the control answers history on", func(t *testing.T) {
		ctl := offWithFilesHistory()
		ctl.deleteErr = ErrHistoryOn
		ctl.leftAfterDelete = ctl.state.Held
		_, ts, admin := historyFilesServer(t, ctl)
		resp, body := deleteHistoryFiles(t, admin, ts, fixtureAdminPassword)
		if resp.StatusCode != http.StatusConflict {
			t.Fatalf("got %d, want 409: %s", resp.StatusCode, body)
		}
		if n := len(auditEntriesFor(t, admin, ts, "history.delete")); n != 0 {
			t.Errorf("%d history.delete entries for a refused delete, want 0", n)
		}
	})
	t.Run("wrong password", func(t *testing.T) {
		ctl := offWithFilesHistory()
		_, ts, admin := historyFilesServer(t, ctl)
		resp, body := deleteHistoryFiles(t, admin, ts, "not-the-password")
		if resp.StatusCode != http.StatusUnauthorized {
			t.Fatalf("got %d, want 401: %s", resp.StatusCode, body)
		}
		if n := len(auditEntriesFor(t, admin, ts, "history.delete")); n != 0 {
			t.Errorf("%d history.delete entries for a wrong password, want 0", n)
		}
	})
}

// Two deletes at once: both answer 200, and the audit log tells the truth
// once -- one entry names what was held, the other says nothing was.
func TestHistoryFilesDeleteSentTwiceAtOnceIsAuditedOnce(t *testing.T) {
	t.Parallel()
	ctl := offWithFilesHistory()
	ctl.deleteDelay = 150 * time.Millisecond
	_, ts, admin := historyFilesServer(t, ctl)

	var wg sync.WaitGroup
	start := make(chan struct{})
	codes := make([]int, 2)
	for i := range codes {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			resp := deleteJSON(t, admin, ts.URL+"/api/settings/history/files", historyFilesDeleteRequest{Password: fixtureAdminPassword})
			resp.Body.Close()
			codes[i] = resp.StatusCode
		}()
	}
	close(start)
	wg.Wait()

	for i, c := range codes {
		if c != http.StatusOK {
			t.Errorf("request %d returned %d, want 200", i, c)
		}
	}
	entries := auditEntriesFor(t, admin, ts, "history.delete")
	if len(entries) != 2 {
		t.Fatalf("%d history.delete entries, want 2", len(entries))
	}
	held, empty := 0, 0
	for _, e := range entries {
		switch {
		case e.Detail == heldBefore27:
			held++
		case strings.HasPrefix(e.Detail, "0 days, 0 bytes"):
			empty++
		}
	}
	if held != 1 || empty != 1 {
		t.Errorf("entries = %+v, want exactly one naming the days that were held and one saying 0 days, 0 bytes", entries)
	}
}
