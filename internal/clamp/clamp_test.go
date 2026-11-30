// SPDX-License-Identifier: AGPL-3.0-only

package clamp

import "testing"

// Limit maps a caller-supplied limit onto [1, max]: zero or negative
// means "not supplied" and gives the default; above max gives max
// (#1513, replacing three identical clampLimit copies).
func TestLimit(t *testing.T) {
	tests := []struct {
		name                string
		requested, def, max int
		want                int
	}{
		{"zero gives default", 0, 500, 5000, 500},
		{"negative gives default", -1, 500, 5000, 500},
		{"very negative gives default", -1 << 30, 500, 5000, 500},
		{"one is kept", 1, 500, 5000, 1},
		{"inside range is kept", 123, 500, 5000, 123},
		{"equal to default is kept", 500, 500, 5000, 500},
		{"equal to max is kept", 5000, 500, 5000, 5000},
		{"above max gives max", 5001, 500, 5000, 5000},
		{"huge gives max", 1 << 40, 500, 5000, 5000},
		{"audit-sized bounds", 0, 100, 5000, 100},
		{"matchlog-style small bounds", 7, 10, 20, 7},
		{"matchlog-style above max", 21, 10, 20, 20},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			if got := Limit(tt.requested, tt.def, tt.max); got != tt.want {
				t.Errorf("Limit(%d, %d, %d) = %d, want %d", tt.requested, tt.def, tt.max, got, tt.want)
			}
		})
	}
}
