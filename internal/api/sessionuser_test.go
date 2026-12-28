// SPDX-License-Identifier: AGPL-3.0-only

package api

// Server.sessionUser, the one place mikroview checks a session itself
// (#1843). These tests call it, and one handler that uses it, directly and
// not through Routes: every route that uses it sits behind gate's Protect,
// which makes the same check first and would answer 401 on its own, so a
// sessionUser that lets an ended session through would never show.

import (
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"github.com/tomlawesome/gauntlet"
	gpersist "github.com/tomlawesome/gauntlet/persist"
)

// sessionUserAsks are the two ways these tests ask whether a request's
// session is accepted: sessionUser itself, and a handler that refuses on
// its answer.
var sessionUserAsks = []struct {
	name     string
	accepted func(s *Server, r *http.Request) bool
}{
	{"sessionUser", func(s *Server, r *http.Request) bool {
		_, ok := s.sessionUser(r, time.Now())
		return ok
	}},
	{"GET /api/me/preferences handler", func(s *Server, r *http.Request) bool {
		rec := httptest.NewRecorder()
		s.handlePreferencesGet(rec, r)
		return rec.Code != http.StatusUnauthorized
	}},
}

// requestWithSession is a request carrying session id's cookie.
func requestWithSession(s *Server, id string) *http.Request {
	r := httptest.NewRequest(http.MethodGet, "/api/me/preferences", nil)
	r.AddCookie(&http.Cookie{Name: s.sessionCookie(), Value: id})
	return r
}

// setPasswordInAnotherProcess sets username's password as
// -recover-admin-account does while the server runs: through a second store
// on the same document, which cannot reach s.Sessions. at is the time the
// command read off its clock, which is what the change is recorded under.
func setPasswordInAnotherProcess(t *testing.T, s *Server, username, password string, at time.Time) {
	t.Helper()
	v, ok := testAccountBackends.Load(s.Auth)
	if !ok {
		t.Fatal("this accounts store was not opened by newTestAuthStores, so its backend is unknown")
	}
	other, err := gauntlet.OpenStore(v.(gpersist.Backend), gauntlet.Options{
		ProductName:  ProductName,
		OnSetupCode:  gauntlet.SetupCodeFunc(func(string) {}),
		OnUnlockCode: gauntlet.UnlockCodeFunc(func(string, string) {}),
	})
	if err != nil {
		t.Fatalf("opening a second store on the accounts document: %v", err)
	}
	if err := other.SetPassword(username, password, at); err != nil {
		t.Fatalf("setting the password through the second store: %v", err)
	}
}

// The recovery command reads its clock, then takes a moment to hash and
// save. Someone who signs in with the old password in that moment holds a
// session issued after the time the change is recorded under, so comparing
// the two times calls it good. It must be refused, and revoked.
func TestSessionUserRefusesASessionAPasswordSetElsewhereOvertook(t *testing.T) {
	t.Parallel()
	for _, ask := range sessionUserAsks {
		t.Run(ask.name, func(t *testing.T) {
			t.Parallel()
			s := newAuthTestServer(t)
			ts := httptest.NewServer(s.Routes())
			defer ts.Close()
			registerAdmin(t, s, ts)

			commandClock := time.Now()
			// Signed in through the routes, not sessionClient: only a
			// session a sign-in made knows which password it was given for.
			client := loggedInClient(t, ts.URL, fixtureAdminUsername, fixtureAdminPassword)
			id := sessionIDFromJar(t, s, client, ts.URL)
			if !ask.accepted(s, requestWithSession(s, id)) {
				t.Fatal("the session was refused before the password was set")
			}

			setPasswordInAnotherProcess(t, s, fixtureAdminUsername, fixtureOtherPassword, commandClock)

			// The situation this test is about: the change is known here, and
			// is recorded before the session was issued.
			sess, live := s.Sessions.Validate(id, time.Now())
			user, found := s.Auth.ByUsername(fixtureAdminUsername)
			if !live || !found {
				t.Fatalf("before the check: session live = %v, account found = %v, want both", live, found)
			}
			if !user.PasswordChangedAt.Equal(commandClock) || sess.IssuedAt.Before(user.SessionCutoff()) {
				t.Fatalf("password changed at %v, session issued at %v: want the change seen, at %v, before the session",
					user.PasswordChangedAt, sess.IssuedAt, commandClock)
			}

			if ask.accepted(s, requestWithSession(s, id)) {
				t.Error("a session made with the old password was accepted after another process set a new one")
			}
			if _, live := s.Sessions.Validate(id, time.Now()); live {
				t.Error("the session made with the old password was not revoked")
			}
		})
	}
}

// A good session is accepted, also one signed in with the password another
// process set.
func TestSessionUserAcceptsAGoodSession(t *testing.T) {
	t.Parallel()
	s := newAuthTestServer(t)
	ts := httptest.NewServer(s.Routes())
	defer ts.Close()
	registerAdmin(t, s, ts)

	check := func(when, password string) {
		t.Helper()
		id := sessionIDFromJar(t, s, loggedInClient(t, ts.URL, fixtureAdminUsername, password), ts.URL)
		for _, ask := range sessionUserAsks {
			if !ask.accepted(s, requestWithSession(s, id)) {
				t.Errorf("%s: a good session was refused %s", ask.name, when)
			}
		}
		user, ok := s.sessionUser(requestWithSession(s, id), time.Now())
		if !ok || user.Username != fixtureAdminUsername {
			t.Errorf("sessionUser %s = %v, %v, want the admin's account", when, user, ok)
		}
	}
	check("on a password never changed", fixtureAdminPassword)
	setPasswordInAnotherProcess(t, s, fixtureAdminUsername, fixtureOtherPassword, time.Now())
	check("after a sign-in with the new password", fixtureOtherPassword)
}

// The two ordinary ends: the account's own password change, which keeps the
// caller signed in on a new session, and an admin's reset.
func TestSessionUserRefusesASessionEndedTheOrdinaryWay(t *testing.T) {
	t.Parallel()
	const username = "operator"
	for _, c := range []struct {
		name string
		end  func(t *testing.T, s *Server, ts *httptest.Server, admin, holder *http.Client)
	}{
		{"password change", func(t *testing.T, s *Server, ts *httptest.Server, _, holder *http.Client) {
			resp := postJSON(t, holder, ts.URL+"/api/auth/password",
				changePasswordRequest{CurrentPassword: fixtureUserPassword, NewPassword: fixtureOtherPassword})
			resp.Body.Close()
			if !success(resp.StatusCode) {
				t.Fatalf("changing the password = %d, want a 2xx", resp.StatusCode)
			}
			if _, ok := s.sessionUser(requestWithSession(s, sessionIDFromJar(t, s, holder, ts.URL)), time.Now()); !ok {
				t.Error("the new session the password change gave its caller was refused")
			}
		}},
		{"admin reset", func(t *testing.T, s *Server, ts *httptest.Server, admin, _ *http.Client) {
			user, ok := s.Auth.ByUsername(username)
			if !ok {
				t.Fatal("the account to reset is gone")
			}
			resp := postJSON(t, admin, ts.URL+"/api/auth/users/"+user.ID+"/reset-password",
				map[string]string{"password": fixtureAdminPassword})
			resp.Body.Close()
			if !success(resp.StatusCode) {
				t.Fatalf("resetting the account = %d, want a 2xx", resp.StatusCode)
			}
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			t.Parallel()
			s := newAuthTestServer(t)
			ts := httptest.NewServer(s.Routes())
			defer ts.Close()
			admin := registerAdmin(t, s, ts)
			createAccount(t, s, ts, username, fixtureUserPassword, gauntlet.RoleUser)
			holder := loggedInClient(t, ts.URL, username, fixtureUserPassword)
			id := sessionIDFromJar(t, s, holder, ts.URL)
			if _, ok := s.sessionUser(requestWithSession(s, id), time.Now()); !ok {
				t.Fatal("the session was refused before it was ended")
			}

			c.end(t, s, ts, admin, holder)

			for _, ask := range sessionUserAsks {
				if ask.accepted(s, requestWithSession(s, id)) {
					t.Errorf("%s: a session ended by the %s was accepted", ask.name, c.name)
				}
			}
			if _, live := s.Sessions.Validate(id, time.Now()); live {
				t.Errorf("the session ended by the %s is still live", c.name)
			}
		})
	}
}
