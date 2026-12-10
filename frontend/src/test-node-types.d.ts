// #1476: tests under src/ read files with node:fs, node:path and node:url.
// Node's types used to reach this program only because @types/qrcode
// referenced them; with the qrcode library gone, this line keeps them, as
// before. App code must still not import node modules: Vite does not
// bundle them for the browser.
/// <reference types="node" />
