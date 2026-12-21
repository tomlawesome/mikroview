// SPDX-License-Identifier: AGPL-3.0-only
//
// #1660: sets data-theme on <html> from the local copy before first paint.
// The app corrects it once the preferences record loads. Plain script, no
// dependencies; must never throw (storage may be unavailable).
//
// #1780 step 6a: the attribute is ALWAYS set, defaulting to atlas, so the
// default is selected the same way every other theme is rather than by the
// absence of an attribute. The default goes on before the stored value is
// read, because that read is what can throw and the default has to survive
// it -- but inside the try, not before it, because "must never throw" above
// is the stronger promise and reaching the document is itself a thing that
// can fail. Nothing here checks the id against the theme registry -- this
// file has no access to one -- so an id-shaped id for a theme that is not
// installed is still set here and still corrected by the app.
//
// #1764 (theme-pack contract section 4): then a theme pack's own first-paint
// function, window.themeBoot[id], registered by a classic script the pack's
// build plug-in loads ahead of this file. Called only when it is an own
// property and a function: `constructor` is a valid id, and an inherited
// function of a plain object is no pack's.
(function () {
  try {
    var root = window.document.documentElement
    root.setAttribute('data-theme', 'atlas')
    var id = window.localStorage.getItem('mikroview.theme')
    if (typeof id === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(id)) {
      root.setAttribute('data-theme', id)
      var b = window.themeBoot
      if (b && Object.prototype.hasOwnProperty.call(b, id) && typeof b[id] === 'function') b[id]()
    }
  } catch (e) {
    // no stored theme, or a pack's function failed: atlas stays set (or the theme without its first-paint look)
  }
})()
