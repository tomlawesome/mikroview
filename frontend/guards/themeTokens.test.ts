// SPDX-License-Identifier: AGPL-3.0-only
//
// #1782 (Atlas stops being the floor), specification section 7: frontend/themeTokens.ts reads app.css for the tokens a
// theme must declare (the custom properties of the one rule that is a base rule for `atlas`) and checks a theme's
// stylesheets against them (the rule in section 4 of the specification). These are the unit cases, on made-up CSS and
// made-up folders, then the plug-in that fails a build, then text checks on the files that wire it in. The made-up ids
// name no real theme pack. The same list is checked against the installed pack in src/themes/themeTokens1782.test.ts.

// @vitest-environment node
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { checkPack, checkTheme, floorTokens, packTokenGate, readSheets, requiredTokens, themeIds } from '../themeTokens.ts'

const ROOT = resolve(__dirname, '..')
const read = (f: string) => readFileSync(join(ROOT, f), 'utf8')
const sheet = (text: string, path = 'a.css') => ({ path, text })
const decls = (o: Record<string, string>) => Object.entries(o).map(([k, v]) => `${k}: ${v};`).join(' ')
const rule = (sel: string, o: Record<string, string>) => `${sel} { ${decls(o)} }`

let tmp = ''
afterEach(() => {
  if (tmp) rmSync(tmp, { recursive: true, force: true })
  tmp = ''
})
/** A made-up folder holding the given files (relative path to text). */
function folder(files: Record<string, string>): string {
  tmp = mkdtempSync(join(tmpdir(), 'mv-theme-tokens-'))
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(join(tmp, p, '..'), { recursive: true })
    writeFileSync(join(tmp, p), text)
  }
  return tmp
}

describe('requiredTokens', () => {
  it('reads the names, in source order, from a rule listed :root, atlas, void', () => {
    const css = rule(':root, [data-theme="atlas"], [data-void]', { '--b': '1', '--a': '2', '--c': '3' })
    expect(requiredTokens(css)).toEqual(['--b', '--a', '--c'])
  })
  it('reads them from a rule listed atlas, water, void', () => {
    const css = rule('[data-theme="atlas"], [data-theme="water"], [data-void]', { '--z': '1', '--y': '2' })
    expect(requiredTokens(css)).toEqual(['--z', '--y'])
  })
  it('ignores ordinary declarations', () => {
    const css = '[data-theme="atlas"] { color: red; --a: 1; background: blue; --b: 2; color-scheme: dark; }'
    expect(requiredTokens(css)).toEqual(['--a', '--b'])
  })
  it('ignores a commented-out declaration', () => {
    const css = '[data-theme="atlas"] { --a: 1; /* --gone: 2; */ --b: 3; }\n/* [data-theme="atlas"] { --ghost: 1; } */'
    expect(requiredTokens(css)).toEqual(['--a', '--b'])
  })
  it('names a property declared twice in the rule once', () => {
    expect(requiredTokens('[data-theme="atlas"] { --a: 1; --b: 2; --a: 3; }')).toEqual(['--a', '--b'])
  })
  it('reads only the atlas rule, not the others in the file', () => {
    const css = [rule(':root', { '--scale': '1' }), rule('[data-theme="atlas"]', { '--a': '1' }), rule('[data-theme="other"]', { '--o': '1' })].join('\n')
    expect(requiredTokens(css)).toEqual(['--a'])
  })
  it('does not count a rule that adds a condition, so it throws when that is all there is', () => {
    expect(() => requiredTokens('[data-theme="atlas"][data-x] { --a: 1; }')).toThrow()
  })
  it('throws when there is no atlas rule', () => {
    expect(() => requiredTokens(':root { --a: 1; }')).toThrow()
    expect(() => requiredTokens('')).toThrow()
  })
  it('throws when there are two', () => {
    const css = rule('[data-theme="atlas"]', { '--a': '1' }) + '\n' + rule(':root, [data-theme="atlas"]', { '--b': '2' })
    expect(() => requiredTokens(css)).toThrow()
  })
  it('throws when the rule declares no custom property', () => {
    expect(() => requiredTokens('[data-theme="atlas"] { color: red; }')).toThrow()
    expect(() => requiredTokens('[data-theme="atlas"] { }')).toThrow()
  })
  it('does not take a rule nested in @media', () => {
    const nested = '@media (min-width: 1px) { [data-theme="atlas"] { --m: 1; } }'
    expect(() => requiredTokens(nested)).toThrow()
    expect(requiredTokens(nested + '\n[data-theme="atlas"] { --a: 1; }')).toEqual(['--a'])
  })
})

describe('floorTokens', () => {
  it('reads the names, in source order, of the rules whose list is exactly :root', () => {
    const css = [rule(':root', { '--s1': '1px', '--s2': '2px' }), rule('[data-theme="atlas"]', { '--a': '1' }), rule(':root', { '--s3': '3px' })].join('\n')
    expect(floorTokens(css)).toEqual(['--s1', '--s2', '--s3'])
  })
  it('leaves out a rule that lists :root with anything else', () => {
    const css = [rule(':root, [data-void]', { '--v': '1' }), rule(':root, [data-theme="atlas"]', { '--a': '1' }), rule(':root', { '--s': '1' })].join('\n')
    expect(floorTokens(css)).toEqual(['--s'])
  })
  it('leaves out ordinary declarations, comments and rules inside @media', () => {
    const css = ':root { color: red; --s: 1; /* --c: 2; */ }\n@media (min-width: 1px) { :root { --m: 1; } }'
    expect(floorTokens(css)).toEqual(['--s'])
  })
  it('is empty when there is no :root rule', () => {
    expect(floorTokens('[data-theme="atlas"] { --a: 1; }')).toEqual([])
  })
})

describe('checkTheme', () => {
  const required = ['--a', '--b']
  const check = (css: string | string[], id = 'x', req = required, floor: string[] = []) =>
    checkTheme(req, floor, (Array.isArray(css) ? css : [css]).map((t, i) => sheet(t, `s${i}.css`)), id)

  it('passes a block that declares every required name, with nothing to report', () => {
    expect(check('[data-theme="x"] { --a: 1; --b: 2; }')).toEqual([])
  })
  it('passes an extra property', () => {
    expect(check('[data-theme="x"] { --a: 1; --b: 2; --extra: 3; }')).toEqual([])
  })

  describe('no-block', () => {
    it('is one failure, with token empty, and nothing else is reported', () => {
      const f = check('[data-theme="other"] { --a: 1; }')
      expect(f).toEqual([{ theme: 'x', token: '', kind: 'no-block', message: 'theme "x": no [data-theme="x"] block' }])
    })
    it('is what no stylesheet at all gives', () => {
      expect(check([])).toHaveLength(1)
      expect(check([])[0].kind).toBe('no-block')
    })
    it('is what a block that is only a variant, a descendant or in @media gives', () => {
      for (const css of [
        '[data-theme="x"][data-side="light"] { --a: 1; --b: 2; }',
        '[data-theme="x"] .pane { --a: 1; --b: 2; }',
        '[data-theme="x"]:hover { --a: 1; --b: 2; }',
        '[data-theme="x"].light { --a: 1; --b: 2; }',
        '@media (min-width: 1px) { [data-theme="x"] { --a: 1; --b: 2; } }',
        '@supports (color: red) { [data-theme="x"] { --a: 1; --b: 2; } }',
        '@layer base { [data-theme="x"] { --a: 1; --b: 2; } }',
      ]) {
        expect(check(css).map((f) => f.kind), css).toEqual(['no-block'])
      }
    })
  })

  describe('missing', () => {
    it('names the token and the theme, in the order the names are given', () => {
      const f = check('[data-theme="x"] { --other: 1; }', 'x', ['--b', '--a', '--c'])
      expect(f.map((x) => [x.theme, x.token, x.kind])).toEqual([
        ['x', '--b', 'missing'],
        ['x', '--a', 'missing'],
        ['x', '--c', 'missing'],
      ])
      expect(f[0].message).toBe('theme "x": --b is not declared')
    })
    it('counts a name declared only in a variant, a descendant or a nested rule as missing', () => {
      const css = [
        '[data-theme="x"] { --a: 1; }',
        '[data-theme="x"][data-side="light"] { --b: 2; }',
        '[data-theme="x"] .pane { --b: 2; }',
        '@media (min-width: 1px) { [data-theme="x"] { --b: 2; } }',
      ].join('\n')
      expect(check(css).map((f) => [f.token, f.kind])).toEqual([['--b', 'missing']])
    })
    it('treats names as case-sensitive', () => {
      expect(check('[data-theme="x"] { --A: 1; --b: 2; }').map((f) => [f.token, f.kind])).toEqual([['--a', 'missing']])
    })
    it('takes no declaration from a comment', () => {
      expect(check('[data-theme="x"] { --a: 1; /* --b: 2; */ }').map((f) => [f.token, f.kind])).toEqual([['--b', 'missing']])
    })
  })

  describe('empty', () => {
    it.each(['', ' ', 'initial', 'INITIAL', 'Inherit', 'unset', 'revert', 'revert-layer', 'Revert-Layer', 'initial !important', 'initial ! important'])(
      'a value of %j has no value',
      (v) => {
        const f = check(`[data-theme="x"] { --a: ${v}; --b: 2; }`)
        expect(f.map((x) => [x.theme, x.token, x.kind])).toEqual([['x', '--a', 'empty']])
        expect(f[0].message).toBe('theme "x": --a has no value')
      },
    )
    it('does not call a value that merely starts with such a word empty', () => {
      expect(check('[data-theme="x"] { --a: initialize; --b: inherited; }')).toEqual([])
    })
    it('a later value replaces an earlier one: red then initial is empty, initial then red is fine', () => {
      expect(check('[data-theme="x"] { --a: red; --b: 1; }\n[data-theme="x"] { --a: initial; }').map((f) => [f.token, f.kind])).toEqual([['--a', 'empty']])
      expect(check('[data-theme="x"] { --a: initial; --b: 1; }\n[data-theme="x"] { --a: red; }')).toEqual([])
    })
  })

  describe('dangling', () => {
    it('is a var() with no fallback of a name the block does not declare', () => {
      const f = check('[data-theme="x"] { --a: var(--n); --b: 2; }')
      expect(f.map((x) => [x.theme, x.token, x.kind])).toEqual([['x', '--a', 'dangling']])
      expect(f[0].message).toBe('theme "x": --a points at --n, which the block does not declare')
    })
    it('passes a name the block declares, even one that is not required, and a floor name', () => {
      expect(check('[data-theme="x"] { --a: var(--b); --b: var(--own); --own: 1; }')).toEqual([])
      expect(check('[data-theme="x"] { --a: var(--s); --b: 2; }', 'x', required, ['--s'])).toEqual([])
    })
    it('does not pass a name that is a floor name only for a different list', () => {
      expect(check('[data-theme="x"] { --a: var(--s); --b: 2; }', 'x', required, ['--other']).map((f) => f.kind)).toEqual(['dangling'])
    })
    it('passes a var() with a fallback', () => {
      expect(check('[data-theme="x"] { --a: var(--n, 1px); --b: var(--m,); }')).toEqual([])
    })
    it('judges a var() nested in a fallback on its own: var(--a, var(--n)) dangles on --n', () => {
      const f = check('[data-theme="x"] { --a: var(--b, var(--n)); --b: 2; }')
      expect(f.map((x) => [x.token, x.kind])).toEqual([['--a', 'dangling']])
      expect(f[0].message).toContain('--n')
      expect(check('[data-theme="x"] { --a: var(--n, var(--b)); --b: 2; }')).toEqual([])
    })
    it('judges a var() inside another function by that var()\'s own commas', () => {
      const f = check('[data-theme="x"] { --a: color-mix(in srgb, var(--n) 20%, red); --b: 2; }')
      expect(f.map((x) => [x.token, x.kind])).toEqual([['--a', 'dangling']])
      expect(check('[data-theme="x"] { --a: color-mix(in srgb, var(--b) 20%, red); --b: 2; }')).toEqual([])
    })
    it('gives one failure for each distinct name, in order of appearance, and one for a name used twice', () => {
      const f = check('[data-theme="x"] { --a: calc(var(--n2) + var(--n1) + var(--n2)); --b: 2; }')
      expect(f.map((x) => x.kind)).toEqual(['dangling', 'dangling'])
      expect(f[0].message).toContain('--n2')
      expect(f[1].message).toContain('--n1')
    })
    it('reports each required name that dangles, in the order the names are given', () => {
      const f = check('[data-theme="x"] { --a: var(--n); --b: var(--m); }')
      expect(f.map((x) => [x.token, x.kind])).toEqual([
        ['--a', 'dangling'],
        ['--b', 'dangling'],
      ])
    })
    it('is not reported for a property that is not required', () => {
      expect(check('[data-theme="x"] { --a: 1; --b: 2; --extra: var(--nowhere); }')).toEqual([])
    })
    it('drops a trailing !important before it reads the value', () => {
      expect(check('[data-theme="x"] { --a: var(--b) !important; --b: 2; }')).toEqual([])
      expect(check('[data-theme="x"] { --a: var(--n) !important; --b: 2; }').map((f) => f.kind)).toEqual(['dangling'])
    })
  })

  describe('which rules count', () => {
    it.each([
      ['[data-theme="x"]'],
      ["[data-theme='x']"],
      ['[data-theme=x]'],
      ['[ data-theme = "x" ]'],
      ['html[data-theme="x"]'],
      [':root[data-theme="x"]'],
      [':root,\n[data-theme="x"],\n[data-void]'],
      ['[data-void], [data-theme="x"]'],
    ])('%j is a base selector', (sel) => {
      expect(check(`${sel} { --a: 1; --b: 2; }`)).toEqual([])
    })
    it('does not take another id\'s block, a longer id or a prefix', () => {
      for (const sel of ['[data-theme="xy"]', '[data-theme="y"]', '[data-theme="X"]', '[data-theme~="x"]', '[data-theme^="x"]']) {
        expect(check(`${sel} { --a: 1; --b: 2; }`).map((f) => f.kind), sel).toEqual(['no-block'])
      }
    })
    it('merges two base rules in two sheets', () => {
      expect(check(['[data-theme="x"] { --a: 1; }', '[data-theme="x"] { --b: 2; }'])).toEqual([])
    })
    it('merges two base rules in one sheet', () => {
      expect(check('[data-theme="x"] { --a: 1; }\n[data-theme="x"] { --b: 2; }')).toEqual([])
    })
    it('lets a later sheet replace an earlier value', () => {
      expect(check(['[data-theme="x"] { --a: red; --b: 1; }', '[data-theme="x"] { --a: initial; }']).map((f) => [f.token, f.kind])).toEqual([['--a', 'empty']])
    })
    it('lets a variant sit beside the base rule without adding to it', () => {
      const css = '[data-theme="x"] { --a: 1; }\n[data-theme="x"][data-side="light"] { --b: 2; }'
      expect(check(css).map((f) => [f.token, f.kind])).toEqual([['--b', 'missing']])
    })
    it('does not split a declaration on a semicolon inside parentheses', () => {
      expect(check('[data-theme="x"] { --a: url(data:image/png;base64,AAA); --b: 2; }')).toEqual([])
    })
    it('takes the name from before the first colon', () => {
      expect(check('[data-theme="x"] { --a: a:b; --b: 2; }')).toEqual([])
    })
    it('skips @import and @charset', () => {
      expect(check('@charset "utf-8"; @import url("x.css");\n[data-theme="x"] { --a: 1; --b: 2; }')).toEqual([])
    })
  })

  it('every failure\'s message holds the id and the token (and no-block holds the id)', () => {
    for (const f of check('[data-theme="my-id"] { --a: var(--n); --other: 1; }', 'my-id', ['--a', '--b', '--c']).concat(check('', 'my-id'))) {
      expect(f.theme).toBe('my-id')
      expect(f.message).toContain('my-id')
      if (f.token) expect(f.message).toContain(f.token)
    }
  })
})

describe('themeIds', () => {
  it('finds the ids that have a base rule, sorted, each once', () => {
    const css = [
      rule('[data-theme="zed"]', { '--a': '1' }),
      rule(':root, [data-theme="abc"], [data-void]', { '--a': '1' }),
      rule('[data-theme="zed"]', { '--b': '1' }),
      rule("html[data-theme='mid-1']", { '--a': '1' }),
    ].join('\n')
    expect(themeIds([sheet(css)])).toEqual(['abc', 'mid-1', 'zed'])
  })
  it('collects across sheets', () => {
    expect(themeIds([sheet('[data-theme="b"] { --a: 1; }', 'b.css'), sheet('[data-theme="a"] { --a: 1; }', 'a.css')])).toEqual(['a', 'b'])
  })
  it('ignores an id that has only a variant, a descendant, or a rule in @media', () => {
    const css = [
      rule('[data-theme="v1"][data-side="light"]', { '--a': '1' }),
      rule('[data-theme="v2"] .pane', { '--a': '1' }),
      '@media (min-width: 1px) { [data-theme="v3"] { --a: 1; } }',
      rule('[data-theme="ok"]', { '--a': '1' }),
    ].join('\n')
    expect(themeIds([sheet(css)])).toEqual(['ok'])
  })
  it('ignores a value that is not id-shaped', () => {
    const long = 'a' + 'b'.repeat(31)
    const tooLong = 'a' + 'b'.repeat(32)
    const css = ['Not-An-Id', '9lives', '-lead', 'has_underscore', 'a b', long, tooLong, 'a'].map((id) => rule(`[data-theme="${id}"]`, { '--a': '1' })).join('\n')
    expect(themeIds([sheet(css)])).toEqual(['a', long])
  })
  it('is empty for no sheets, and for sheets without a theme rule', () => {
    expect(themeIds([])).toEqual([])
    expect(themeIds([sheet(':root { --a: 1; }')])).toEqual([])
  })
})

describe('readSheets', () => {
  it('finds nested .css files, with / paths relative to the folder, sorted, and their text', () => {
    const dir = folder({ 'z.css': 'z', 'a.css': 'a', 'sub/deep/m.css': 'm', 'sub/b.css': 'b' })
    expect(readSheets(dir)).toEqual([
      { path: 'a.css', text: 'a' },
      { path: 'sub/b.css', text: 'b' },
      { path: 'sub/deep/m.css', text: 'm' },
      { path: 'z.css', text: 'z' },
    ])
  })
  it('skips folders named node_modules, wherever they are, and folders whose name starts with a dot', () => {
    const dir = folder({
      'keep.css': 'k',
      'node_modules/x.css': 'n',
      'sub/node_modules/y.css': 'n',
      '.hidden/h.css': 'h',
      'sub/.cache/c.css': 'h',
      'sub/ok.css': 'o',
    })
    expect(readSheets(dir).map((s) => s.path)).toEqual(['keep.css', 'sub/ok.css'])
  })
  it('does not follow a linked folder, so a loop of links ends', () => {
    const dir = folder({ 'a.css': 'a', 'sub/b.css': 'b' })
    symlinkSync(dir, join(dir, 'sub', 'loop'))
    expect(readSheets(dir).map((s) => s.path)).toEqual(['a.css', 'sub/b.css'])
  })
  it('ignores other extensions', () => {
    const dir = folder({ 'a.css': 'a', 'a.scss': 'x', 'a.css.map': 'x', 'a.txt': 'x', 'a.json': 'x', 'css': 'x' })
    expect(readSheets(dir).map((s) => s.path)).toEqual(['a.css'])
  })
  it('is empty for a folder with no .css', () => {
    expect(readSheets(folder({ 'a.txt': 'x' }))).toEqual([])
  })
  it('throws for a folder that does not exist', () => {
    const dir = folder({ 'a.css': 'a' })
    expect(() => readSheets(join(dir, 'missing'))).toThrow()
  })
})

describe('checkPack', () => {
  const required = ['--a', '--b']
  const app = rule('[data-theme="atlas"], [data-theme="water"], [data-void]', Object.fromEntries(required.map((n) => [n, '1'])))
  const none = {
    theme: '',
    token: '',
    kind: 'no-block',
    message: 'the pack\'s stylesheets hold no [data-theme="<id>"] block',
  }

  it('gives the one no-block failure, with theme empty, when no sheet has a theme block', () => {
    expect(checkPack(app, [sheet(':root { --a: 1; }')])).toEqual([none])
    expect(checkPack(app, [])).toEqual([none])
  })
  it('gives it too when the only blocks are variants or have ids that are not id-shaped', () => {
    expect(checkPack(app, [sheet('[data-theme="x"][data-side="l"] { --a: 1; --b: 2; }\n[data-theme="Bad"] { --a: 1; --b: 2; }')])).toEqual([none])
  })
  it('gives [] for a complete made-up pack', () => {
    expect(checkPack(app, [sheet('[data-theme="x"] { --a: 1; --b: 2; }')])).toEqual([])
  })
  it('checks each id and reports them in id order, whichever sheet each is in', () => {
    const sheets = [sheet('[data-theme="zz"] { --a: 1; }', 'a.css'), sheet('[data-theme="aa"] { --b: 2; }', 'b.css')]
    expect(checkPack(app, sheets).map((f) => [f.theme, f.token, f.kind])).toEqual([
      ['aa', '--a', 'missing'],
      ['zz', '--b', 'missing'],
    ])
  })
  it('passes when every id is complete, and fails as one when only one is', () => {
    const sheets = [sheet('[data-theme="aa"] { --a: 1; --b: 2; }'), sheet('[data-theme="bb"] { --a: 1; --b: 2; }', 'b.css')]
    expect(checkPack(app, sheets)).toEqual([])
    expect(checkPack(app, [sheets[0], sheet('[data-theme="bb"] { --a: 1; }', 'b.css')]).map((f) => [f.theme, f.token])).toEqual([['bb', '--b']])
  })
  it('lets a value point at a scale in the app\'s :root rule', () => {
    const withFloor = app + '\n' + rule(':root', { '--scale': '4px' })
    expect(checkPack(withFloor, [sheet('[data-theme="x"] { --a: var(--scale); --b: 2; }')])).toEqual([])
    expect(checkPack(app, [sheet('[data-theme="x"] { --a: var(--scale); --b: 2; }')]).map((f) => f.kind)).toEqual(['dangling'])
  })
})

describe('packTokenGate', () => {
  const names = Array.from({ length: 30 }, (_, i) => `--t${String(i + 1).padStart(2, '0')}`)
  const app = (list: string[] = names) => rule('[data-theme="atlas"], [data-theme="water"], [data-void]', Object.fromEntries(list.map((n) => [n, '1'])))
  /** The plug-in's buildStart, run as the bundler would; resolves to the error it threw, or null. */
  async function start(appCss: string, packDir: string | null): Promise<Error | null> {
    const p = packTokenGate({ appCss, packDir })
    const hook = p.buildStart as unknown as (this: unknown) => unknown
    try {
      await hook.call({})
      return null
    } catch (e) {
      return e as Error
    }
  }
  const header = (dir: string) => `theme pack at ${dir} does not meet the token rule (theme-pack contract, section 1, Tokens):`

  it('is a plug-in named theme-token-gate with a buildStart', () => {
    const p = packTokenGate({ appCss: '/nowhere/app.css', packDir: null })
    expect(p.name).toBe('theme-token-gate')
    expect(typeof p.buildStart).toBe('function')
  })
  it('does nothing when there is no pack, and does not read the app stylesheet', async () => {
    expect(await start(join(tmpdir(), 'mv-does-not-exist-1782', 'app.css'), null)).toBeNull()
  })
  it('does not throw for a folder with a complete block', async () => {
    const dir = folder({ 'app.css': app(), 'pack/t.css': rule('[data-theme="x"]', Object.fromEntries(names.map((n) => [n, '1']))) })
    expect(await start(join(dir, 'app.css'), join(dir, 'pack'))).toBeNull()
  })
  it('throws when 25 names are missing: the folder, the header, the first 20 messages, and and 5 more', async () => {
    const dir = folder({ 'app.css': app(), 'pack/t.css': rule('[data-theme="x"]', Object.fromEntries(names.slice(0, 5).map((n) => [n, '1']))) })
    const pack = join(dir, 'pack')
    const err = await start(join(dir, 'app.css'), pack)
    expect(err).toBeInstanceOf(Error)
    const want = [header(pack), ...names.slice(5, 25).map((n) => `theme "x": ${n} is not declared`), 'and 5 more']
    expect(err!.message.split('\n')).toEqual(want)
    expect(err!.message).not.toContain(names[25])
  })
  it('lists exactly 20 with no "and more" line, and 21 with and 1 more', async () => {
    const make = async (missing: number) => {
      const dir = folder({ 'app.css': app(), 'pack/t.css': rule('[data-theme="x"]', Object.fromEntries(names.slice(0, 30 - missing).map((n) => [n, '1']))) })
      const e = await start(join(dir, 'app.css'), join(dir, 'pack'))
      rmSync(dir, { recursive: true, force: true })
      return e!.message.split('\n')
    }
    const twenty = await make(20)
    expect(twenty).toHaveLength(21)
    expect(twenty.some((l) => /^and \d+ more$/.test(l))).toBe(false)
    const twentyOne = await make(21)
    expect(twentyOne).toHaveLength(22)
    expect(twentyOne[21]).toBe('and 1 more')
  })
  it('throws for a folder with no .css, with the no-block message', async () => {
    const dir = folder({ 'app.css': app(), 'pack/readme.txt': 'x' })
    const pack = join(dir, 'pack')
    const err = await start(join(dir, 'app.css'), pack)
    expect(err).toBeInstanceOf(Error)
    expect(err!.message.split('\n')).toEqual([header(pack), 'the pack\'s stylesheets hold no [data-theme="<id>"] block'])
  })
  it('reads the app stylesheet each time, so a name added to it is asked of the pack', async () => {
    const dir = folder({ 'app.css': app(names.slice(0, 2)), 'pack/t.css': rule('[data-theme="x"]', { [names[0]]: '1', [names[1]]: '1' }) })
    const p = packTokenGate({ appCss: join(dir, 'app.css'), packDir: join(dir, 'pack') })
    const hook = p.buildStart as unknown as (this: unknown) => unknown
    await hook.call({})
    writeFileSync(join(dir, 'app.css'), app(names.slice(0, 3)))
    await expect(Promise.resolve().then(() => hook.call({}))).rejects.toThrow(names[2])
  })
})

describe('on the real app.css', () => {
  const appCss = read('src/app.css')
  const req = requiredTokens(appCss)
  it('requiredTokens is not empty and holds --bg, --border and --font-mono', () => {
    expect(req.length).toBeGreaterThan(0)
    expect(req).toEqual(expect.arrayContaining(['--bg', '--border', '--font-mono']))
  })
  it('lists each name once, every one a custom property name', () => {
    expect(new Set(req).size).toBe(req.length)
    for (const n of req) expect(n).toMatch(/^--[A-Za-z0-9_-]+$/)
  })
  it('no name is in both requiredTokens and floorTokens', () => {
    const floor = floorTokens(appCss)
    expect(floor.length).toBeGreaterThan(0)
    expect(req.filter((n) => floor.includes(n))).toEqual([])
  })
})

describe('the files that wire the gate in (text checks)', () => {
  it('vite.config.ts calls packTokenGate( and vitest.config.ts does not', () => {
    expect(read('vite.config.ts')).toContain('packTokenGate(')
    expect(read('vitest.config.ts')).not.toContain('packTokenGate')
  })
  it('themeTokens.ts imports nothing but node: modules and a type from vite', () => {
    const text = read('themeTokens.ts')
    const imports = [...text.matchAll(/^\s*(?:import|export)\b[^'"`;]*?\bfrom\s+['"]([^'"]+)['"]/gm)].map((m) => [m[0], m[1]] as const)
    expect(imports.length).toBeGreaterThan(0)
    for (const [stmt, spec] of imports) {
      if (spec.startsWith('node:')) continue
      expect(spec, stmt).toBe('vite')
      expect(stmt, stmt).toMatch(/^\s*import\s+type\b/)
    }
    expect(text).not.toMatch(/\brequire\s*\(|\bimport\s*\(/)
  })
  it.each(['dev/city-preview.html', 'dev/city-devices.html'])('%s carries data-theme="atlas" on its <html> tag', (f) => {
    const tag = read(f).match(/<html\b[^>]*>/i)
    expect(tag).not.toBeNull()
    expect(tag![0]).toMatch(/\sdata-theme="atlas"/)
  })
})
