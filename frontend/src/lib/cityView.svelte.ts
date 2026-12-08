// SPDX-License-Identifier: AGPL-3.0-only
//
// Whether this person has turned the unfinished city view on (#1623).
// Off unless they chose it in Settings.
import { SwitchPreference } from './switchPreference.svelte'

export const cityViewState = new SwitchPreference('cityView')
