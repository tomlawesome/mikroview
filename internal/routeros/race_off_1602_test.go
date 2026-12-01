// SPDX-License-Identifier: AGPL-3.0-only

//go:build !race

package routeros

// raceSlack1602 widens every timing bound in the 1602 tests: -race runs
// 5-10x slower, and the quadratic code they guard takes minutes, so a wider
// bound still tells linear from quadratic.
const raceSlack1602 = 1
