// SPDX-License-Identifier: AGPL-3.0-only
//
// Test support for #1663: a theme that exists only in tests. Its registry
// entry is added by each test file's mock of ../index, with `load` set to
// a spy that resolves to these parts.
import type { ThemeParts } from '../parts'
import TestBackdrop from './TestBackdrop.svelte'
import TestGround from './TestGround.svelte'
import TestRig from './TestRig.svelte'

export const testParts: ThemeParts = {
  backdrop: TestBackdrop,
  layers: { 'fall.ground': TestGround, 'fall.rig': TestRig },
}
