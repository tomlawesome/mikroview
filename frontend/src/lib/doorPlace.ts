// SPDX-License-Identifier: AGPL-3.0-only
//
// #1573: where the sign-in screen's wordmark box hangs, kept in one place
// because two things must agree on it to the pixel. The sign-in screen
// hangs its stack by this rule, so the box does not move when the fields
// under it change; and the sign-out exit lights its sign where the box
// will be once the page has reloaded onto the sign-in screen, which is not
// on the page to be measured at that moment.
//
// The rule is the ratified mock-up's (docs/design/screens/sign-in-motion/
// round-8/way-in.js, `hang`): the stack is centred as it stands with the
// password fields showing, and stays there whatever shows afterwards.

const KEY = 'mikroview.doorPlace'

export interface DoorMeasure {
  /** Height of the whole stack (box and password fields) at rest. */
  restH: number
  /** Outer height of the wordmark's box. */
  boxH: number
  /** Width of the wordmark inside the box. */
  wmW: number
}

// Used only by a page that has never shown the sign-in screen in this tab
// (a session restored into a fresh tab): the plain password form's sizes.
const FALLBACK: DoorMeasure = { restH: 330, boxH: 68, wmW: 232 }

let held: DoorMeasure | null = null

/** Top edge of the sign-in stack in a screen `screenH` tall. */
export function hangTop(screenH: number, restH: number): number {
  return Math.max(20, Math.round((screenH - restH) / 2))
}

/** The sign-in screen calls this once it has measured itself at rest. */
export function rememberDoor(m: DoorMeasure): void {
  held = m
  try {
    sessionStorage.setItem(KEY, JSON.stringify(m))
  } catch {
    // Storage refused (private mode): this page load still has `held`.
  }
}

/** The last measured sign-in screen, from this page load or this tab. */
export function doorMeasure(): DoorMeasure {
  if (held) return held
  try {
    const m = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Partial<DoorMeasure> | null
    if (m && [m.restH, m.boxH, m.wmW].every((v) => typeof v === 'number' && Number.isFinite(v) && v > 0)) {
      return m as DoorMeasure
    }
  } catch {
    // Unreadable or not ours: fall through.
  }
  return FALLBACK
}

/** Centre of the wordmark's box on a sign-in screen of this size. */
export function doorBoxCentre(screenW: number, screenH: number): { x: number; y: number } {
  const m = doorMeasure()
  return { x: screenW / 2, y: hangTop(screenH, m.restH) + m.boxH / 2 }
}
