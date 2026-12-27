// SPDX-License-Identifier: AGPL-3.0-only

import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { collect, unresolved } from './tokenRefs.js'
import type { FileKind } from './tokenFloor.js'

// #1781: every var(--x) names a token something declares. Unit cases for
// collect() and unresolved() first, then the one test that walks
// frontend/src. See tokenRefs.ts. The guard proves a name is declared
// somewhere, not that it is in scope where it is read.

const declared = (text: string, kind: FileKind = 'css') => [...collect(text, kind).declared].sort()
const refs = (text: string, kind: FileKind = 'css') => collect(text, kind).references
const names = (text: string, kind: FileKind = 'css') => refs(text, kind).map((r) => r.name)
const file = (path: string, text: string, kind: FileKind = 'css') => ({ path, text, kind })

describe('token refs: declarations', () => {
  const cases: [string, string, FileKind, string[]][] = [
    ['a CSS custom property', ':root { --ink: #fff; }', 'css', ['--ink']],
    ['a custom property in a style block', '<style>\n  .a { --gap: 4px; }\n</style>', 'svelte', ['--gap']],
    ['several custom properties in one rule', 'a { --a: 1; --b: 2; }', 'css', ['--a', '--b']],
    ['a custom property with no space after the colon', 'a { --a:1px; }', 'css', ['--a']],
    ['a Svelte style directive', '<div style:--tint={c}></div>', 'svelte', ['--tint']],
    ['a Svelte style directive with a string', '<div style:--tint="red"></div>', 'svelte', ['--tint']],
    ['setProperty in single quotes', "el.style.setProperty('--x', v)", 'ts', ['--x']],
    ['setProperty in double quotes', 'el.style.setProperty("--x", v)', 'ts', ['--x']],
    ['setProperty in backticks', 'el.style.setProperty(`--x`, v)', 'ts', ['--x']],
    ['setProperty in a component script', '<script>\n  node.style.setProperty("--y", "1")\n</script>', 'svelte', ['--y']],
  ]
  for (const [name, text, kind, want] of cases) {
    it(`declares ${name}`, () => expect(declared(text, kind)).toEqual(want))
  }

  it('does not declare a name that is only read', () => expect(declared('a { color: var(--ink); }')).toEqual([]))
  it('does not declare a name only mentioned in a plain string', () =>
    expect(declared("const k = '--x'", 'ts')).toEqual([]))
})

describe('token refs: references', () => {
  it('finds a var() in a CSS rule', () => {
    expect(refs('a { color: var(--ink); }')).toEqual([{ name: '--ink', line: 1, fallback: false, prefix: false }])
  })
  it('finds a var() in a style block', () => {
    expect(names('<p>x</p>\n<style>\n  a { color: var(--ink); }\n</style>', 'svelte')).toEqual(['--ink'])
  })
  it('finds a var() in a markup attribute', () => {
    expect(names('<div style="color: var(--ink)"></div>', 'svelte')).toEqual(['--ink'])
  })
  it('finds a var() in a script string', () => {
    expect(names("const c = 'var(--ink)'", 'ts')).toEqual(['--ink'])
  })
  it('finds a var() in a script template string', () => {
    expect(names('const c = `1px solid var(--edge)`', 'ts')).toEqual(['--edge'])
  })
  it('finds several on one line', () => {
    expect(names('a { margin: var(--a) var(--b); }')).toEqual(['--a', '--b'])
  })
  it('reports the line number, counting from 1', () => {
    const r = refs('a {\n  margin: 0;\n  color: var(--ink);\n}')
    expect(r).toHaveLength(1)
    expect(r[0].line).toBe(3)
  })
  it('reports the line of each var() separately', () => {
    const r = refs('a { color: var(--a); }\nb { color: var(--b); }')
    expect(r.map((x) => [x.name, x.line])).toEqual([
      ['--a', 1],
      ['--b', 2],
    ])
  })
  it('reads var( --x ) with spaces inside', () => {
    expect(names('a { color: var( --ink ); }')).toEqual(['--ink'])
  })
  it('reads a newline inside var()', () => {
    const r = refs('a {\n  color: var(\n    --ink\n  );\n}')
    expect(r.map((x) => x.name)).toEqual(['--ink'])
    expect(r[0].fallback).toBe(false)
  })
  it('does not take a name that merely looks like var', () => {
    expect(names('a { color: myvar(--ink); }')).toEqual([])
  })
  it('does not take a custom property being declared as a reference', () => {
    expect(names('a { --ink: red; }')).toEqual([])
  })
})

describe('token refs: fallbacks and nesting', () => {
  it('marks a var() with a fallback', () => {
    expect(refs('a { color: var(--ink, red); }')).toEqual([{ name: '--ink', line: 1, fallback: true, prefix: false }])
  })
  it('marks a var() with an empty fallback', () => {
    expect(refs('a { color: var(--ink,); }')[0].fallback).toBe(true)
  })
  it('marks a var() whose fallback is a comma list', () => {
    const r = refs('a { font-family: var(--font, Georgia, serif); }')
    expect(r).toEqual([{ name: '--font', line: 1, fallback: true, prefix: false }])
  })
  it('finds a var() nested in a fallback', () => {
    const r = refs('a { color: var(--a, var(--b)); }')
    expect(r.map((x) => [x.name, x.fallback])).toEqual([
      ['--a', true],
      ['--b', false],
    ])
  })
  it('finds a nested var() with its own fallback', () => {
    const r = refs('a { color: var(--a, var(--b, red)); }')
    expect(r.map((x) => [x.name, x.fallback])).toEqual([
      ['--a', true],
      ['--b', true],
    ])
  })
  it('finds a var() nested in a fallback after a comma list', () => {
    expect(names('a { margin: var(--a, 1px, var(--b)); }').sort()).toEqual(['--a', '--b'])
  })
  it('finds var() inside color-mix()', () => {
    const r = refs('a { color: color-mix(in srgb, var(--a) 20%, var(--b)); }')
    expect(r.map((x) => [x.name, x.fallback])).toEqual([
      ['--a', false],
      ['--b', false],
    ])
  })
  it('finds a var() inside color-mix() inside a fallback', () => {
    expect(names('a { color: var(--a, color-mix(in srgb, var(--b) 20%, transparent)); }').sort()).toEqual(['--a', '--b'])
  })
  it('finds a var() inside calc()', () => {
    expect(names('a { margin: calc(var(--a) * 2); }')).toEqual(['--a'])
  })
})

describe('token refs: interpolated names', () => {
  it('marks a script template name as a prefix', () => {
    expect(refs('const c = `var(--ink-${x})`', 'ts')).toEqual([{ name: '--ink-', line: 1, fallback: false, prefix: true }])
  })
  it('marks a markup name as a prefix', () => {
    expect(refs('<div style="color: var(--ink-{x})"></div>', 'svelte')).toEqual([
      { name: '--ink-', line: 1, fallback: false, prefix: true },
    ])
  })
  it('does not mark a plain name as a prefix', () => {
    expect(refs("const c = 'var(--ink)'", 'ts')[0].prefix).toBe(false)
  })
  it('keeps the fixed part when the interpolation follows more text', () => {
    const r = refs('const c = `var(--tone-${a}-${b})`', 'ts')
    expect(r).toHaveLength(1)
    expect(r[0].name).toBe('--tone-')
    expect(r[0].prefix).toBe(true)
  })
  it('marks an interpolated name that has a fallback', () => {
    const r = refs('const c = `var(--ink-${x}, red)`', 'ts')
    expect(r[0].prefix).toBe(true)
    expect(r[0].fallback).toBe(true)
  })
})

describe('token refs: comments', () => {
  const none: [string, string, FileKind][] = [
    ['a CSS comment', '/* a { color: var(--ink); } */', 'css'],
    ['a CSS comment over several lines', '/*\n  color: var(--ink);\n*/', 'css'],
    ['an HTML comment', '<!-- <div style="color: var(--ink)"></div> -->', 'svelte'],
    ['a // comment in script', "// el.style.color = 'var(--ink)'", 'ts'],
    ['a // comment in a component script', '<script>\n  // var(--ink)\n</script>', 'svelte'],
  ]
  for (const [name, text, kind] of none) {
    it(`takes no reference from ${name}`, () => expect(names(text, kind)).toEqual([]))
  }

  const noneDeclared: [string, string, FileKind][] = [
    ['a CSS comment', '/* --ink: red; */', 'css'],
    ['an HTML comment', '<!-- <div style:--ink={c}></div> -->', 'svelte'],
    ['a // comment', "// el.style.setProperty('--ink', v)", 'ts'],
  ]
  for (const [name, text, kind] of noneDeclared) {
    it(`takes no declaration from ${name}`, () => expect(declared(text, kind)).toEqual([]))
  }

  it('keeps the line numbers after a comment', () => {
    const r = refs('/* one\n   two */\na { color: var(--ink); }')
    expect(r[0].line).toBe(3)
  })
  it('still finds a reference on the line after a // comment', () => {
    expect(names("// note\nconst c = 'var(--ink)'", 'ts')).toEqual(['--ink'])
  })
})

describe('token refs: unresolved', () => {
  it('passes a reference declared in the same file', () => {
    expect(unresolved([file('a.css', ':root { --ink: red; }\na { color: var(--ink); }')])).toEqual([])
  })
  it('passes a reference declared in another file', () => {
    expect(
      unresolved([file('app.css', ':root { --ink: red; }'), file('lib/A.svelte', 'a { color: var(--ink); }', 'svelte')]),
    ).toEqual([])
  })
  it('passes a reference declared by setProperty in another file', () => {
    expect(
      unresolved([file('lib/x.ts', "el.style.setProperty('--ink', v)", 'ts'), file('a.css', 'a { color: var(--ink); }')]),
    ).toEqual([])
  })
  it('fails a reference nobody declares, naming path, line and token', () => {
    const m = unresolved([file('lib/A.svelte', '<style>\n  a {\n    color: var(--ghost);\n  }\n</style>', 'svelte')])
    expect(m).toHaveLength(1)
    expect(m[0]).toContain('lib/A.svelte')
    expect(m[0]).toContain('3')
    expect(m[0]).toContain('--ghost')
  })
  it('gives one message for each bad reference', () => {
    const m = unresolved([file('a.css', 'a { color: var(--x); }\nb { color: var(--y); }')])
    expect(m).toHaveLength(2)
    expect(m[0]).toContain('--x')
    expect(m[1]).toContain('--y')
  })
  it('fails a name that is a prefix of a declared one', () => {
    // The bug the guard exists for: --hair was read where only --hair-2 exists.
    const m = unresolved([file('a.css', ':root { --hair-2: red; }\na { border-color: var(--hair); }')])
    expect(m).toHaveLength(1)
    expect(m[0]).toContain('--hair')
    expect(m[0]).toContain('a.css')
  })
  it('fails a name that extends a declared one', () => {
    expect(unresolved([file('a.css', ':root { --hair: red; }\na { color: var(--hair-2); }')])).toHaveLength(1)
  })
  it('treats case as significant', () => {
    expect(unresolved([file('a.css', ':root { --Ink: red; }\na { color: var(--ink); }')])).toHaveLength(1)
  })
  it('passes an undeclared reference that has a fallback', () => {
    expect(unresolved([file('a.css', 'a { color: var(--ghost, red); }')])).toEqual([])
  })
  it('fails a bare var() nested in a fallback', () => {
    const m = unresolved([file('a.css', 'a { color: var(--ghost, var(--other)); }')])
    expect(m).toHaveLength(1)
    expect(m[0]).toContain('--other')
    expect(m[0]).not.toContain('--ghost')
  })
  it('passes a nested var() in a fallback when it is declared', () => {
    expect(unresolved([file('a.css', ':root { --other: red; }\na { color: var(--ghost, var(--other)); }')])).toEqual([])
  })
  it('passes an interpolated name when a declared name starts with its prefix', () => {
    expect(
      unresolved([file('a.css', ':root { --ink-hi: red; }'), file('a.ts', 'const c = `var(--ink-${x})`', 'ts')]),
    ).toEqual([])
  })
  it('passes an interpolated markup name when a declared name starts with its prefix', () => {
    expect(
      unresolved([file('a.css', ':root { --ink-hi: red; }'), file('A.svelte', '<i style="color: var(--ink-{x})"></i>', 'svelte')]),
    ).toEqual([])
  })
  it('fails an interpolated name when no declared name starts with its prefix', () => {
    const m = unresolved([file('a.css', ':root { --tone-hi: red; }'), file('a.ts', 'const c = `var(--ink-${x})`', 'ts')])
    expect(m).toHaveLength(1)
    expect(m[0]).toContain('a.ts')
    expect(m[0]).toContain('--ink-')
  })
  it('fails an interpolated markup name when none matches', () => {
    expect(unresolved([file('A.svelte', '<i style="color: var(--ink-{x})"></i>', 'svelte')])).toHaveLength(1)
  })
  it('passes an interpolated name that has a fallback', () => {
    expect(unresolved([file('a.ts', 'const c = `var(--ink-${x}, red)`', 'ts')])).toEqual([])
  })
  it('ignores a name declared only in a comment', () => {
    expect(unresolved([file('a.css', '/* --ink: red; */\na { color: var(--ink); }')])).toHaveLength(1)
  })
  it('returns nothing for no files', () => expect(unresolved([])).toEqual([]))
})

// #1782: the bare `--hair` is not a token (Atlas declares `--border`; `--hair-2` is a different one), so a reference to
// it was only ever the fallback of a var(). A var() of that name, with or without a fallback, is not allowed.
const BARE_HAIR = /var\(\s*--hair\s*[,)]/

describe('bare --hair reference pattern', () => {
  it.each(['var(--hair)', 'var(--hair )', 'var( --hair)', 'var(--hair, var(--border))', 'var(--hair,red)', 'x var(--hair) y'])(
    'matches %s',
    (t) => expect(t).toMatch(BARE_HAIR),
  )
  it.each(['var(--hair-2)', 'var(--hair-2, red)', 'var(--hairline)', 'var(--border)', '--hair: red', "setProperty('--hair', v)"])(
    'does not match %s',
    (t) => expect(t).not.toMatch(BARE_HAIR),
  )
})

const SRC = join(import.meta.dirname, '..', 'src')

function walked(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) {
      walked(path, acc)
    } else if (/\.(svelte|ts|css)$/.test(name) && !/\.(test|spec)\.ts$/.test(name)) {
      acc.push(path)
    }
  }
  return acc
}

describe('token refs over frontend/src', () => {
  it('reads every var() against a declared name, with no baseline', () => {
    const paths = walked(SRC)
    // An empty or truncated walk must not pass: src holds several hundred files.
    expect(paths.length, 'the walk read too few files').toBeGreaterThan(200)
    const files = paths.map((path) => ({
      path: relative(SRC, path).split(sep).join('/'),
      text: readFileSync(path, 'utf8'),
      kind: (path.endsWith('.svelte') ? 'svelte' : path.endsWith('.css') ? 'css' : 'ts') as FileKind,
    }))
    expect(
      unresolved(files),
      'A var() names a token nothing declares (#1781). Use the token the app has, ' +
        'or give the var() a fallback; do not add an alias.',
    ).toEqual([])
  })

  it('no file holds var(--hair), which names no token (#1782); the allowlist is empty', () => {
    const hits: string[] = []
    for (const path of walked(SRC)) {
      const text = readFileSync(path, 'utf8')
      for (const m of text.matchAll(new RegExp(BARE_HAIR, 'g')))
        hits.push(`${relative(SRC, path).split(sep).join('/')}:${text.slice(0, m.index).split('\n').length}`)
    }
    expect(hits, 'Use var(--border), not var(--hair, var(--border)) (#1782).').toEqual([])
  })
})
