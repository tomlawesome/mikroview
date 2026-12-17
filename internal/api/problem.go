// SPDX-License-Identifier: AGPL-3.0-only

package api

import (
	"encoding/json"
	"net/http"
)

// problem is an RFC 9457 problem document with no specific type
// (section 4.2.1): type is about:blank and title is the status phrase.
type problem struct {
	Type   string `json:"type"`
	Title  string `json:"title"`
	Status int    `json:"status"`
	Detail string `json:"detail,omitempty"`
}

// writeProblem is the one way MikroView's own handlers answer an error
// (#1502). It replaces http.Error: the same status and message, but as
// application/problem+json, the shape gauntlet's routes already answer.
// detail is the message the handler used to pass to http.Error; it is
// left out of the body when empty.
//
// Headers match http.Error and gauntlet: any Content-Length meant for
// other content is dropped, nosniff is set, and the error is not cached.
// Content-Type carries no charset parameter, as gauntlet's does not.
func writeProblem(w http.ResponseWriter, status int, detail string) {
	writeTypedProblem(w, status, "about:blank", detail)
}

// writeTypedProblem is writeProblem with a problem type, for the few
// answers the frontend tells apart by it rather than by status.
func writeTypedProblem(w http.ResponseWriter, status int, problemType, detail string) {
	h := w.Header()
	h.Del("Content-Length")
	h.Set("Content-Type", "application/problem+json")
	h.Set("Cache-Control", "no-store")
	h.Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(status)
	// The status line is already on the wire; a failed write cannot
	// become a different status, so there is nothing more to do with it.
	_ = json.NewEncoder(w).Encode(problem{
		Type:   problemType,
		Title:  http.StatusText(status),
		Status: status,
		Detail: detail,
	})
}
