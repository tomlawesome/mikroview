package authe2e

import (
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"
)

// TestStartSurvivesPortTakenBetweenPickAndBind reproduces #1556: the harness
// picks a free port, releases it, and only then starts the child, so a
// parallel test can bind it in between. The test plays that parallel test:
// the first port the harness picks is one this test is already listening on.
// start must still bring the server up (retrying with a fresh port), and must
// leave the squatter's listener alone.
//
// Seam the harness must provide (in harness_test.go): a package variable
//
//	var pickPort = freePort   // func(t *testing.T) int
//
// which prepare() calls instead of freePort(t) directly, and a start() that,
// when the child exits with "address already in use", calls prepare again
// (fresh pick) and retries a bounded number of times.
func TestStartSurvivesPortTakenBetweenPickAndBind(t *testing.T) {
	squatter, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = squatter.Close() })
	busy := squatter.Addr().(*net.TCPAddr).Port

	var mu sync.Mutex
	calls := 0
	orig := pickPort
	pickPort = func(t *testing.T) int {
		mu.Lock()
		calls++
		first := calls == 1
		mu.Unlock()
		if first {
			return busy
		}
		return orig(t)
	}
	t.Cleanup(func() { pickPort = orig })

	a, err := start(t, Opts{})
	if err != nil {
		t.Fatalf("server failed to start after its port was taken: %v", err)
	}
	if a.port == busy {
		t.Fatalf("server reports the squatted port %d as its own", busy)
	}
	mu.Lock()
	defer mu.Unlock()
	if calls < 2 {
		t.Fatalf("expected a fresh port pick after the collision, got %d pick(s)", calls)
	}
}

// healthSquatter listens on 127.0.0.1 and answers 200 to /api/healthz, the way
// a parallel test's healthy server does. It returns the port.
func healthSquatter(t *testing.T) int {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/healthz" {
			w.WriteHeader(http.StatusOK)
			return
		}
		http.NotFound(w, r)
	}))
	t.Cleanup(srv.Close)
	return srv.Listener.Addr().(*net.TCPAddr).Port
}

// answers reports whether the squatter on port still serves /api/healthz.
func answers(port int) bool {
	hc := &http.Client{Timeout: 30 * time.Second}
	resp, err := hc.Get("http://127.0.0.1:" + strconv.Itoa(port) + "/api/healthz")
	if err != nil {
		return false
	}
	resp.Body.Close()
	return resp.StatusCode == http.StatusOK
}

// TestStartDoesNotMistakeSquatterForRefusingProgram: a program that refuses to
// start (no history key) is given a port a healthy server already answers on,
// on every pick. start must return an error carrying the program's own
// refusal; it must not report ready because the squatter answered.
func TestStartDoesNotMistakeSquatterForRefusingProgram(t *testing.T) {
	busy := healthSquatter(t)
	orig := pickPort
	pickPort = func(*testing.T) int { return busy }
	t.Cleanup(func() { pickPort = orig })

	a, err := start(t, Opts{NoKey: true})
	if err == nil {
		t.Fatalf("start reported ready on squatted port %d although the program refuses to start:\n%s", busy, a.out.String())
	}
	if cfgCodeRe.FindString(a.out.String()) == "" && !strings.Contains(err.Error(), "CFG") {
		t.Fatalf("the program's own refusal is not in the output:\nerr: %v\nout:\n%s", err, a.out.String())
	}
}

// TestStartMovesOffSquattedPortWhenChildCannotBind: a normal start is given the
// squatter's port on the first pick only. start must return an app on a
// different port that is the child's own, and the squatter must still answer.
func TestStartMovesOffSquattedPortWhenChildCannotBind(t *testing.T) {
	busy := healthSquatter(t)
	var mu sync.Mutex
	calls := 0
	orig := pickPort
	pickPort = func(t *testing.T) int {
		mu.Lock()
		calls++
		first := calls == 1
		mu.Unlock()
		if first {
			return busy
		}
		return orig(t)
	}
	t.Cleanup(func() { pickPort = orig })

	a, err := start(t, Opts{})
	if err != nil {
		t.Fatalf("start failed: %v", err)
	}
	if a.port == busy {
		t.Fatalf("app reports the squatter's port %d as its own", busy)
	}
	select {
	case <-a.exited:
		t.Fatalf("returned app's process has exited:\n%s", a.out.String())
	default:
	}
	if !answers(busy) {
		t.Fatalf("squatter on port %d no longer answers", busy)
	}
}
