package authe2e

import (
	"net"
	"sync"
	"testing"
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
