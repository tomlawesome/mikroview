// SPDX-License-Identifier: AGPL-3.0-only
//
// #1663 point 7: the class guard. A theme's stylesheet may name only
// classes some scene component has, and every rule sits under
// [data-theme="<id>"]. Written from the issue alone. Names picked, in
// guards/themeClasses.ts (not yet written):
//   sceneClassNames(root)                    -> Set<string>, the classes the scene components use
//   themeStyleProblems(id, css, classes)     -> string[], one line per problem, [] when clean
//   themeTreeProblems(root)                  -> string[], every src/themes/<id>/*.css against the tree

import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { sceneClassNames, themeStyleProblems } from './themeClasses.js'
import { themeTreeProblems } from './themeTree.js'

const ROOT = resolve(__dirname, '..')
const real = new Set(['card', 'rail-name', 'deck', 'on'])

describe('themeStyleProblems', () => {
  it('passes a stylesheet whose rules are all under the theme and name real classes', () => {
    const css = `[data-theme="tt"] .card { color: red } [data-theme="tt"] .rail-name.on, [data-theme="tt"] .deck { opacity: 0.5 }`
    expect(themeStyleProblems('tt', css, real)).toEqual([])
  })

  it('fails a made-up class, naming it', () => {
    const css = `[data-theme="tt"] .card-that-nothing-has { color: red }`
    const problems = themeStyleProblems('tt', css, real)
    expect(problems.length).toBeGreaterThan(0)
    expect(problems.join('\n')).toContain('card-that-nothing-has')
  })

  it('fails when only one of several classes in a rule is made up', () => {
    const problems = themeStyleProblems('tt', `[data-theme="tt"] .card.ghostly { color: red }`, real)
    expect(problems.join('\n')).toContain('ghostly')
  })

  it('fails a rule that is not under [data-theme="<id>"]', () => {
    expect(themeStyleProblems('tt', `.card { color: red }`, real).length).toBeGreaterThan(0)
  })

  it('fails a rule under another theme\'s attribute', () => {
    expect(themeStyleProblems('tt', `[data-theme="other"] .card { color: red }`, real).length).toBeGreaterThan(0)
  })

  it('fails when one rule of several is outside the theme', () => {
    const css = `[data-theme="tt"] .card { color: red } .deck { color: blue }`
    expect(themeStyleProblems('tt', css, real).length).toBeGreaterThan(0)
  })

  it('looks inside @media blocks: a loose rule there fails, a scoped one passes', () => {
    expect(themeStyleProblems('tt', `@media (min-width: 1px) { .card { color: red } }`, real).length).toBeGreaterThan(0)
    expect(themeStyleProblems('tt', `@media (min-width: 1px) { [data-theme="tt"] .card { color: red } }`, real)).toEqual([])
  })

  it('does not mistake a class name inside a comment or a property value for a class', () => {
    const css = `/* .made-up */ [data-theme="tt"] .card { background: url(a.b.png); width: 1.5px }`
    expect(themeStyleProblems('tt', css, real)).toEqual([])
  })
})

describe('the scene components', () => {
  it('sceneClassNames finds classes the deck and the fall really use', () => {
    const names = sceneClassNames(ROOT)
    expect(names.has('card')).toBe(true)
    expect(names.has('rail-name')).toBe(true)
    expect(names.has('no-such-class-anywhere')).toBe(false)
  })
})

describe('the tree', () => {
  it('every theme stylesheet under src/themes passes', () => {
    expect(themeTreeProblems(ROOT)).toEqual([])
  })
})
