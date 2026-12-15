// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"net/http"
	"testing"
)

// #1548: a push carrying /interface/list/member rows is accepted and
// stored, and read back through the pushed state; a malformed page is
// refused the way every other table's is, leaving the held rows intact.
func TestIngestPushedInterfaceListMembersAreStored(t *testing.T) {
	t.Parallel()
	ts, srv, raw := ingestTestServer(t, "router-7")

	push := `{"kind":"interface-list-member","page":1,"pages":1,"records":[` +
		`{"list":"WAN","interface":"uplink0"},{"list":"LAN","interface":"bridge-home"}]}`
	resp := postIngest(t, ts, raw, push)
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("push: status = %d, want 200", resp.StatusCode)
	}
	members, updatedAt, ok := srv.RouterState.InterfaceListMembers("router-7")
	if !ok || updatedAt.IsZero() || len(members) != 2 {
		t.Fatalf("InterfaceListMembers = %+v, %v, ok=%v; want 2 rows with an updatedAt", members, updatedAt, ok)
	}

	bad := `{"kind":"interface-list-member","page":1,"pages":1,"records":[{"list":"WAN","interface":"uplink0","owner":"admin"}]}`
	resp = postIngest(t, ts, raw, bad)
	resp.Body.Close()
	if resp.StatusCode != http.StatusBadRequest {
		t.Fatalf("malformed member row: status = %d, want 400", resp.StatusCode)
	}
	if members, _, _ := srv.RouterState.InterfaceListMembers("router-7"); len(members) != 2 {
		t.Errorf("a refused page must leave the held rows alone, got %+v", members)
	}
}
