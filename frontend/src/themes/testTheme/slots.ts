// SPDX-License-Identifier: AGPL-3.0-only
//
// Test support for #1764 chunk 3 (surfaces and small slots): ThemeParts a test sets on `themeLoader.parts`. None names
// a real theme; each says only the behaviour it asks for.
import type { ThemeParts } from '../parts'
import TestBarMark from './TestBarMark.svelte'
import TestRateMark from './TestRateMark.svelte'

export const surfaceParts: ThemeParts = { surfaces: 'separate' }
export const sceneHeadingParts: ThemeParts = { sceneHeading: 'row' }
export const rateParts: ThemeParts = { layers: { 'device.rate': TestRateMark } }
export const barMarkParts: ThemeParts = { layers: { 'bar.mark': TestBarMark } }
