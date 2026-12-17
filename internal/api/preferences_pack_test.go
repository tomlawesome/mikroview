// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

// #1678: Pack's settings live under the key "pack" in the user's
// preferences record, and "the backend stays opaque". These pin that the
// record carries the object back exactly as sent -- even a shape the
// frontend would read as defaults -- so the forgiving read stays the
// frontend's job, and that two saves at once leave one consistent record.
// They describe behaviour that exists today (no backend change is
// specified), so they are expected to pass before the frontend is built.

func packPrefsGet(t *testing.T, ts *httptest.Server, client *http.Client) map[string]any {
	t.Helper()
	resp, err := client.Get(ts.URL + "/api/me/preferences")
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	var doc preferencesDocument
	if err := json.NewDecoder(resp.Body).Decode(&doc); err != nil {
		t.Fatal(err)
	}
	var prefs map[string]any
	if err := json.Unmarshal(doc.Prefs, &prefs); err != nil {
		t.Fatal(err)
	}
	return prefs
}

func TestPreferencesPackObjectRoundTripsUnjudged(t *testing.T) {
	s := newAuthTestServer(t)
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()
	client := registerAdmin(t, s, ts)

	patchJSON(t, client, ts.URL+"/api/me/preferences", map[string]any{
		"version": 1, "prefs": map[string]any{"uiTheme": "pack", "altitudeStop": 3},
	}).Body.Close()

	// Out-of-range numbers, an unknown ground and an extra key: the
	// server does not judge any of it.
	odd := map[string]any{"v": 1, "shade": 250, "ground": "no-such-ground", "frost": -4, "edge": 50.5, "glow": "x", "extra": true}
	resp := patchJSON(t, client, ts.URL+"/api/me/preferences", map[string]any{"version": 1, "prefs": map[string]any{"pack": odd}})
	resp.Body.Close()
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("PATCH status = %d, want 204 (the record is opaque)", resp.StatusCode)
	}

	got := packPrefsGet(t, ts, client)
	g, ok := got["pack"].(map[string]any)
	if !ok {
		t.Fatalf("pack = %v, want the object back", got["pack"])
	}
	if mustJSON(t, g) != mustJSON(t, odd) {
		t.Errorf("pack = %v, want %v unchanged", g, odd)
	}
	if got["uiTheme"] != "pack" || got["altitudeStop"] != float64(3) {
		t.Errorf("other preferences changed by saving pack: %v", got)
	}
}

func TestPreferencesPackSaveLeavesOtherKeysAlone(t *testing.T) {
	s := newAuthTestServer(t)
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()
	client := registerAdmin(t, s, ts)

	patchJSON(t, client, ts.URL+"/api/me/preferences", map[string]any{
		"version": 1, "prefs": map[string]any{"uiTheme": "pack", "retention": 30},
	}).Body.Close()
	patchJSON(t, client, ts.URL+"/api/me/preferences", map[string]any{
		"version": 1, "prefs": map[string]any{"pack": map[string]any{"v": 1, "shade": 90, "ground": "scales", "frost": 0, "edge": 50, "glow": 50}},
	}).Body.Close()

	got := packPrefsGet(t, ts, client)
	if got["uiTheme"] != "pack" || got["retention"] != float64(30) {
		t.Errorf("prefs = %v, saving pack disturbed another key", got)
	}
	if g, _ := got["pack"].(map[string]any); g["shade"] != float64(90) {
		t.Errorf("pack = %v, want shade 90", got["pack"])
	}
}

// TestPreferencesPackDoubleSubmit sends the same save many times at
// once: every request succeeds and the record holds exactly that one
// object -- not a blend, not a lost write.
func TestPreferencesPackDoubleSubmit(t *testing.T) {
	s := newAuthTestServer(t)
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()
	client := registerAdmin(t, s, ts)

	want := map[string]any{"v": 1, "shade": 90, "ground": "scales", "frost": 40, "edge": 60, "glow": 70}
	const n = 8
	var wg sync.WaitGroup
	codes := make([]int, n)
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func(i int) {
			defer wg.Done()
			r := patchJSON(t, client, ts.URL+"/api/me/preferences", map[string]any{"version": 1, "prefs": map[string]any{"pack": want}})
			r.Body.Close()
			codes[i] = r.StatusCode
		}(i)
	}
	wg.Wait()
	for i, c := range codes {
		if c != http.StatusNoContent {
			t.Errorf("request %d status = %d, want 204", i, c)
		}
	}
	got := packPrefsGet(t, ts, client)
	g, _ := got["pack"].(map[string]any)
	if mustJSON(t, g) != mustJSON(t, want) {
		t.Errorf("pack = %v, want exactly %v", g, want)
	}
}

// TestPreferencesPackAndThemeSavedAtOnceBothSurvive: the slider's save
// and the theme choice are different keys saved at the same moment from
// two places; neither may erase the other.
func TestPreferencesPackAndThemeSavedAtOnceBothSurvive(t *testing.T) {
	s := newAuthTestServer(t)
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()
	client := registerAdmin(t, s, ts)

	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(2)
		go func() {
			defer wg.Done()
			patchJSON(t, client, ts.URL+"/api/me/preferences", map[string]any{"version": 1, "prefs": map[string]any{"uiTheme": "pack"}}).Body.Close()
		}()
		go func() {
			defer wg.Done()
			patchJSON(t, client, ts.URL+"/api/me/preferences", map[string]any{"version": 1, "prefs": map[string]any{"pack": map[string]any{"v": 1, "shade": 33}}}).Body.Close()
		}()
	}
	wg.Wait()
	got := packPrefsGet(t, ts, client)
	if got["uiTheme"] != "pack" {
		t.Errorf("uiTheme = %v, want pack", got["uiTheme"])
	}
	if g, _ := got["pack"].(map[string]any); g["shade"] != float64(33) {
		t.Errorf("pack = %v, want shade 33", got["pack"])
	}
}

func mustJSON(t *testing.T, v any) string {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}
