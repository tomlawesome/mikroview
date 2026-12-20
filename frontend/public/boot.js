// SPDX-License-Identifier: AGPL-3.0-only
//
// #1660: sets data-theme on <html> from the local copy before first paint.
// The app corrects it once the preferences record loads. Plain script, no
// dependencies; must never throw (storage may be unavailable).
//
// #1764 (theme-pack contract section 4): then a theme pack's own first-paint
// function, window.themeBoot[id], registered by a classic script the pack's
// build plug-in loads ahead of this file. Called only when it is an own
// property and a function: `constructor` is a valid id, and an inherited
// function of a plain object is no pack's.
(function () {
  try {
    var id = window.localStorage.getItem('mikroview.theme')
    if (typeof id === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(id)) {
      window.document.documentElement.setAttribute('data-theme', id)
      var b = window.themeBoot
      if (b && Object.prototype.hasOwnProperty.call(b, id) && typeof b[id] === 'function') b[id]()
    }
  } catch (e) {
    // no stored theme, or a pack's function failed: the default (or the theme without its first-paint look)
  }
})()
