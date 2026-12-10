// SPDX-License-Identifier: AGPL-3.0-only
//
// Shared by the #1476 tests. RENDERING CONTRACT the build must follow:
//  - the drawn code is ONE <svg role="img"> (the only svg with that role on
//    the screen) whose viewBox is "0 0 (n+8) (n+8)", n = modules a side;
//  - each dark module is a <rect x y width="1" height="1"> with
//    x = column + 4 and y = row + 4 (so a 4-module quiet zone all round);
//    light modules are not drawn as 1x1 rects (a larger background rect is ok);
//  - no <canvas> is used;
//  - when `qr` is missing or malformed no such svg is rendered, the secret
//    stays in [data-testid="totp-secret"], and a short note sits in an
//    element with data-testid="qr-note".

export const N = 21

// A deterministic 21x21 pattern that is asymmetric, so a transposed or
// mirrored drawing fails.
export function matrix(n = N): string[] {
  const rows: string[] = []
  for (let r = 0; r < n; r++) {
    let row = ''
    for (let c = 0; c < n; c++) row += (r * 7 + c * 13 + ((r * c) % 5)) % 3 === 0 || (r < 3 && c < 5) ? '1' : '0'
    rows.push(row)
  }
  return rows
}

export const SECRET = 'JBSWY3DPEHPK3PXP'
export const URI = `otpauth://totp/MikroView:meredith?secret=${SECRET}&issuer=MikroView`

export function drawnSvg(root: ParentNode): SVGSVGElement | null {
  return root.querySelector('svg[role="img"]')
}

// Reads the dark modules back out of the contract's svg.
export function readDark(svg: SVGSVGElement): { size: number; dark: Set<string> } {
  const vb = (svg.getAttribute('viewBox') ?? '').trim().split(/\s+/).map(Number)
  const dark = new Set<string>()
  svg.querySelectorAll('rect').forEach((rc) => {
    if (rc.getAttribute('width') === '1' && rc.getAttribute('height') === '1') {
      dark.add(`${Number(rc.getAttribute('y'))},${Number(rc.getAttribute('x'))}`)
    }
  })
  return { size: vb[2] - 8, dark }
}

export function expectedDark(rows: string[]): Set<string> {
  const s = new Set<string>()
  rows.forEach((row, r) => [...row].forEach((ch, c) => ch === '1' && s.add(`${r + 4},${c + 4}`)))
  return s
}

export const MALFORMED: Array<[string, unknown]> = [
  ['no qr field', undefined],
  ['rows of unequal length', [...matrix().slice(0, 20), '1'.repeat(20)]],
  ['characters other than 0 and 1', matrix().map((r, i) => (i === 5 ? r.slice(0, 3) + 'x' + r.slice(4) : r))],
  ['fewer than 21 rows (square 20)', matrix(20)],
  ['not square (21 rows of 22)', matrix().map((r) => r + '0')],
  ['an empty list', []],
  ['not a list of strings', 'not-an-array'],
]
