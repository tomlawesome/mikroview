// SPDX-License-Identifier: AGPL-3.0-only
//
// #1445, #1446: the people section for a locked, disabled or held account:
// pills, lines, the two verbs, their prompt and the line when it is done.
// The people calls run through the real lib/api over a stubbed fetch; the
// other sections' reads are mocked, as in EngineRoom.adminPassword.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/svelte'
import { flushSync } from 'svelte'

vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  fetchNetworks: vi.fn(async () => []),
  fetchRouterAddresses: vi.fn(async () => ({ available: false, rules: [] })),
  fetchSetupStatus: vi.fn(async () => ({
    instance: { tlsEnabled: true, hosts: [], syslogPort: ':6514', syslogEnabled: true },
    sources: [],
    devices: [],
    pushKinds: [],
  })),
  fetchDefinitions: vi.fn(async () => ({
    definitions: [
      {
        id: 'port_scan',
        name: 'Port scan',
        intent: 'detection',
        kind: 'declarative',
        enabled: true,
        scope: { hosts: ['203.0.113.9'], hostsMode: 'deny' },
        params: { threshold: 15, window: '1m0s' },
        provenance: { origin: 'shipped' },
        available: true,
        replay: { known: true, capable: true },
      },
      {
        id: 'device_silence',
        name: 'Device gone quiet',
        intent: 'detection',
        kind: 'declarative',
        enabled: false,
        provenance: { origin: 'shipped' },
        available: true,
        replay: { known: true, capable: true },
      },
    ],
    coverageEvidence: { complete: true },
  })),
  fetchTokens: vi.fn(async () => [
    { id: 't1', name: 'rb5009-ingest', kind: 'ingest', device: 'rb5009', createdAt: '2026-08-01T00:00:00Z', lastUsedAt: '2026-08-24T14:02:00Z' },
  ]),
  fetchDevices: vi.fn(async () => []),
  fetchSetupCommands: vi.fn(async () => ({
    routeros: { minimum: '7.18', newest: '7.24.1', rows: [] },
    picked: null,
    routers: [],
    steps: {
      caTrust: { commands: '', note: '' },
      syslog: { commands: '', note: '' },
      ruleTagging: { commands: '', note: '' },
      push: { commands: '', note: '' },
      schedule: { commands: '', note: '' },
    },
  })),
  signOutEverywhere: vi.fn(async () => null),
  fetchPersistence: vi.fn(async () => ({ backend: 'file', dir: '/var/lib/mikroview' })),
  fetchHistorySettings: vi.fn(async () => ({
    keyed: true,
    enabled: true,
    days: 30,
    maxBytes: 1024 * 1024 * 1024,
    held: { days: 27, oldest: '2026-08-07', newest: '2026-09-02', bytes: 812 * 1024 * 1024 },
    capped: false,
    bytesPerDay: 30 * 1024 * 1024,
  })),
  fetchRouterBackups: vi.fn(async () => ({
    enabled: false,
    routers: [],
    totalGenerations: 0,
    totalRouters: 0,
    totalBytes: 0,
  })),
  fetchDroplist: vi.fn(async () => ({
    listName: 'mikroview-drops',
    entries: [],
    key: { present: false },
    ownRangesKnown: false,
    setup: { scheduler: '', rule: '', disableRule: '', emptyList: '' },
  })),
  fetchConfigUpgrade: vi.fn(async () => ({ version: 'v1.2.3', settings: [] })),
  fetchGeoSettings: vi.fn(async () => ({
    source: 'dbip',
    sources: {
      dbip: { loaded: true, fetchedAt: '2026-09-27T00:00:00Z', nextRefresh: null, lastError: null },
      ipinfo: { keySet: false, setAt: null, setBy: null, loaded: false, fetchedAt: null, nextRefresh: null, lastError: null },
      maxmind: { keySet: false, setAt: null, setBy: null, loaded: false, fetchedAt: null, nextRefresh: null, lastError: null },
    },
  })),
  fetchAuthSession: vi.fn(async () => ({
    setupRequired: false,
    authenticated: true,
    username: 'admin',
    role: 'admin',
    ssoAvailable: false,
    signedInSince: new Date().toISOString(),
  })),
}))

import { jsonResponse, statsExtras } from '../lib/testing/fixtures'
import { problem, stubAuthServer, words } from '../lib/testing/authServer'
import { appState } from '../lib/state.svelte'
import { authState } from '../lib/auth.svelte'
import { usersState } from '../lib/users.svelte'
import type { Stats, UserSummary } from '../lib/types'
import EngineRoom from './EngineRoom.svelte'

function stats(overrides: Partial<Stats> = {}): Stats {
  return {
    ...statsExtras(),
    total: 0,
    byAction: {},
    topRules: [],
    timeSeries: [],
    eventsPerSecond: 7.4,
    capacity: 100000,
    count: 41208,
    oldestHeld: null,
    windowSeconds: 72 * 3600,
    connectedClients: 1,
    ...overrides,
  }
}

const at = (h: number, m: number, day = 24) => new Date(2026, 8, day, h, m).toISOString()
const clock = (h: number, m: number) => new Date(2026, 8, 24, h, m).getTime()

const IPHONE_SAFARI =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1'

function person(username: string, over: Partial<UserSummary> = {}): UserSummary {
  return { id: `id-${username}`, username, role: 'user', createdAt: at(9, 0, 1), hasLocalPassword: true, sso: false, ...over }
}
const alex = (over: Partial<UserSummary> = {}) => person('alex', { role: 'admin', ...over })
const held = { at: at(14, 31), outcome: 'refused', userAgent: IPHONE_SAFARI, country: 'PT' }
const HELD_LINE = 'held 14:31 — Safari on iPhone, from Portugal; everything entered was right, then it stopped here'
const LOCK_LINE = 'locked until 14:46 — too many failed sign-ins · lifts itself at 14:46'

const USERS = 'GET /api/auth/users'
const UNLOCK = 'POST /api/auth/users/id-anna/unlock'
const ALLOW = 'POST /api/auth/users/id-anna/allow-sign-in'
const unlocked = () => jsonResponse({ username: 'anna', wasDisabled: false, wasLockedOut: true })
const allowed = () => jsonResponse({ username: 'anna', allowedUntil: at(14, 47) })

beforeEach(() => {
  appState.stats = stats()
  appState.devices = []
  appState.now = clock(14, 37)
  usersState.reset()
  authState.state = 'authenticated'
  authState.role = 'admin'
  authState.username = 'alex'
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

// Each list is one answer to a read of the people; the last one stands.
async function open(lists: UserSummary[][], routes: Parameters<typeof stubAuthServer>[0] = {}) {
  const server = stubAuthServer({ [USERS]: lists.map((l) => () => jsonResponse(l)), ...routes })
  render(EngineRoom)
  await vi.waitFor(() => expect(document.querySelectorAll('#people .prow')).toHaveLength(lists[0].length))
  return server
}

function row(name: string): Element {
  const found = [...document.querySelectorAll('#people .prow')].find((r) => words(r.querySelector('.pn')) === name)
  if (!found) throw new Error(`no row for ${name}`)
  return found
}

// What stands between a person's row and the next one.
function under(name: string, sel: string): Element[] {
  const rows = [...document.querySelectorAll('#people .prow')]
  const mine = row(name)
  const next = rows[rows.indexOf(mine) + 1]
  const after = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
  return [...document.querySelectorAll(`#people ${sel}`)].filter((el) => after(mine, el) && (!next || after(el, next)))
}

const texts = (els: Iterable<Element>) => [...els].map((el) => words(el))
const pills = (name: string) => texts(row(name).querySelectorAll('.pr'))
const lines = (name: string) => texts(under(name, '.phold'))
const verbs = (name: string) => texts(row(name).querySelectorAll('.olink'))
const doneLines = () => texts(document.querySelectorAll('#people .oghint.done'))
const prompt = () => screen.getByLabelText('your password') as HTMLInputElement
const confirm = () => screen.getByRole('button', { name: /^confirm/ })

async function press(name: string) {
  await fireEvent.click(screen.getByRole('button', { name }))
}
async function typeAndConfirm(password: string) {
  await fireEvent.input(prompt(), { target: { value: password } })
  await fireEvent.click(confirm())
}

describe('what a row shows', () => {
  it('a locked account', async () => {
    await open([[alex(), person('anna', { hasTOTP: true, lockedUntil: at(14, 46) })]])
    expect(pills('anna')).toEqual(['can change things', 'authenticator app', 'locked'])
    expect(row('anna').querySelector('.pr.hold')).not.toBeNull()
    expect(lines('anna')).toEqual([LOCK_LINE])
    const [line] = under('anna', '.phold')
    expect(texts(line.querySelectorAll('.dim'))).toEqual(['lifts itself at 14:46'])
    expect(texts(line.querySelectorAll('.t'))[0]).toContain('14:46')
    expect(verbs('anna')).toEqual(['unlock', 'reset password', 'clear authenticator app', 'remove'])
    expect(screen.getByRole('button', { name: 'unlock anna' }).classList.contains('lift')).toBe(true)
  })

  it('a disabled sign-in, which stands for a lockout too', async () => {
    await open([[alex(), person('anna', { lockedUntil: at(14, 46), disabledUntil: at(9, 12, 25) })]])
    expect(pills('anna')).toEqual(['can change things', 'sign-in disabled'])
    expect(row('anna').querySelector('.pr.hold')).not.toBeNull()
    expect(lines('anna')).toEqual(['disabled until tomorrow 09:12 — 50 failed sign-ins in a row · lifts itself then'])
    expect(verbs('anna')).toEqual(['unlock', 'reset password', 'remove'])
  })

  it('a held sign-in', async () => {
    await open([[alex(), person('anna', { heldSignIn: held })]])
    expect(pills('anna')).toEqual(['can change things', 'sign-in held'])
    expect(row('anna').querySelector('.pr.hold')).not.toBeNull()
    expect(lines('anna')).toEqual([HELD_LINE])
    expect(texts(under('anna', '.phold .t'))).toEqual(['14:31'])
    expect(verbs('anna')).toEqual(['allow next sign-in', 'reset password', 'remove'])
    const verb = screen.getByRole('button', { name: "allow anna's next sign-in" })
    expect(verb.classList.contains('olink') && verb.classList.contains('lift')).toBe(true)
  })

  it('locked and held: two pills, two lines, two verbs, the lockout first', async () => {
    await open([[alex(), person('anna', { lockedUntil: at(14, 46), heldSignIn: held })]])
    expect(pills('anna')).toEqual(['can change things', 'locked', 'sign-in held'])
    expect(lines('anna')).toEqual([LOCK_LINE, HELD_LINE])
    expect(verbs('anna')).toEqual(['unlock', 'allow next sign-in', 'reset password', 'remove'])
  })

  it('an allowance', async () => {
    await open([[alex(), person('anna', { allowedUntil: at(14, 47) })]])
    expect(pills('anna')).toEqual(['can change things', 'allowed until 14:47'])
    expect(words(row('anna').querySelector('.pr.allowed'))).toBe('allowed until 14:47')
    expect(lines('anna')).toEqual([])
  })

  it('a lockout, a disabled sign-in and an allowance go when their time passes', async () => {
    await open([
      [
        alex(),
        person('anna', { lockedUntil: at(14, 46) }),
        person('ben', { disabledUntil: at(14, 48) }),
        person('mia', { allowedUntil: at(14, 47) }),
      ],
    ])
    expect([pills('anna')[1], pills('ben')[1], pills('mia')[1]]).toEqual(['locked', 'sign-in disabled', 'allowed until 14:47'])
    appState.now = clock(14, 49)
    flushSync()
    for (const name of ['anna', 'ben', 'mia']) {
      expect(pills(name)).toEqual(['can change things'])
      expect(lines(name)).toEqual([])
      expect(verbs(name)).toEqual(['reset password', 'remove'])
    }
  })

  it('another admin gets the verbs before console-only; your own row gets none', async () => {
    const both = { lockedUntil: at(14, 46), heldSignIn: held }
    await open([[alex(both), person('anna', { role: 'admin', ...both })]])
    expect(verbs('anna')).toEqual(['unlock', 'allow next sign-in', 'console-only'])
    expect(verbs('alex')).toEqual(['console-only'])
    expect(pills('alex')).toEqual(['admin', 'locked', 'sign-in held'])
    expect(lines('alex')).toEqual([LOCK_LINE, HELD_LINE])
  })

  it('with no hold, what it shows today', async () => {
    await open([[alex(), person('anna', { hasTOTP: true, passkeyCount: 2 })]])
    expect(pills('anna')).toEqual(['can change things', 'authenticator app', 'passkeys · 2'])
    expect(verbs('anna')).toEqual(['reset password', 'clear authenticator app', 'clear passkeys', 'remove'])
    expect(verbs('alex')).toEqual(['console-only'])
    expect(document.querySelector('#people .phold')).toBeNull()
    expect(doneLines()).toEqual([])
  })

  it.each([
    ['reset password', 'confirm — their password stops working now'],
    ['clear authenticator app', 'confirm — turns their authenticator app off'],
    ['clear passkeys', 'confirm — removes their passkeys'],
    ['remove', 'confirm — signs them out, revokes their keys'],
  ])('%s keeps its prompt', async (verb, label) => {
    await open([[alex(), person('anna', { hasTOTP: true, passkeyCount: 2 })]])
    await press(verb)
    expect(words(confirm())).toBe(label)
  })

  it.each([
    ['markup', '<img src=x>'],
    ['an empty string', ''],
    ['noise', Array.from({ length: 500 }, (_, i) => 'qzxj7/;.(_'[(i * i * 7 + i * 3) % 10]).join('')],
  ])('nothing of a browser string that is %s', async (_, userAgent) => {
    await open([[alex(), person('anna', { heldSignIn: { ...held, userAgent } })]])
    expect(lines('anna')).toEqual(['held 14:31 — from Portugal; everything entered was right, then it stopped here'])
    expect(document.querySelector('#people img')).toBeNull()
    if (!userAgent) return
    for (const el of document.querySelectorAll('#people, #people *')) {
      expect(el.textContent).not.toContain(userAgent)
      for (const attr of el.getAttributeNames()) expect(el.getAttribute(attr)).not.toContain(userAgent)
    }
  })
})

describe('the confirm button says what will happen', () => {
  it.each([
    ['unlock anna', {}, 'confirm — anna can sign in now; how they sign in stays as it is'],
    ['unlock anna', { hasTOTP: true }, 'confirm — anna can sign in now; their password and app stay as they are'],
    ['unlock anna', { hasTOTP: true, passkeyCount: 1 }, 'confirm — anna can sign in now; how they sign in stays as it is'],
    ['unlock anna', { hasTOTP: true, heldSignIn: held }, 'confirm — ends the lockout; the held sign-in is allowed separately'],
    ["allow anna's next sign-in", { heldSignIn: held }, 'confirm — their next sign-in gets through, once, within ten minutes'],
  ])('%s with %j', async (verb, over, label) => {
    await open([[alex(), person('anna', { lockedUntil: at(14, 46), ...over })]])
    await press(verb)
    expect(words(confirm())).toBe(label)
  })
})

describe('unlock', () => {
  it.each([
    [{}, 'unlocked — anna can sign in now, with the password they already have'],
    [{ hasTOTP: true }, 'unlocked — anna can sign in now, with the password and authenticator app they already have'],
    [{ passkeyCount: 2 }, 'unlocked — anna can sign in now, with the password and passkeys they already have'],
    [
      { hasTOTP: true, passkeyCount: 1 },
      'unlocked — anna can sign in now, with the password, authenticator app and passkey they already have',
    ],
    [{ sso: true, hasLocalPassword: false }, 'unlocked — anna can sign in now'],
  ])('sends the password, reads the list again and says so (%j)', async (has, line) => {
    const server = await open([[alex(), person('anna', { ...has, lockedUntil: at(14, 46) })], [alex(), person('anna', has)]], {
      [UNLOCK]: [unlocked],
    })
    await press('unlock anna')
    expect(server.to('POST', '/api/auth/users/id-anna/unlock')).toHaveLength(0)
    await typeAndConfirm('hunter2')
    await vi.waitFor(() => expect(doneLines()).toEqual([line]))

    expect(server.to('POST', '/api/auth/users/id-anna/unlock').map((s) => s.body)).toEqual(['{"password":"hunter2"}'])
    expect(server.to('GET', '/api/auth/users')).toHaveLength(2)
    const [done] = under('anna', '.oghint.done')
    expect(done.getAttribute('role')).toBe('status')
    expect(words(done.querySelector('b'))).toBe('unlocked')
    expect(screen.queryByLabelText('your password')).toBeNull()
    expect(pills('anna')).not.toContain('locked')
    expect(lines('anna')).toEqual([])
  })

  it('leaves a held sign-in to be allowed', async () => {
    await open([[alex(), person('anna', { lockedUntil: at(14, 46), heldSignIn: held })], [alex(), person('anna', { heldSignIn: held })]], {
      [UNLOCK]: [unlocked],
    })
    await press('unlock anna')
    await typeAndConfirm('hunter2')
    await vi.waitFor(() => expect(doneLines()).toEqual(['unlocked — the held sign-in still has to be allowed']))
    expect(pills('anna')).toEqual(['can change things', 'sign-in held'])
    expect(verbs('anna')).toEqual(['allow next sign-in', 'reset password', 'remove'])
  })
})

describe('allow next sign-in', () => {
  const DONE =
    "allowed — anna's next sign-in goes through from any browser or place until 14:47, once; they sign in again themselves. After that, a new browser or country is held again."
  const lists = [[alex(), person('anna', { heldSignIn: held })], [alex(), person('anna', { allowedUntil: at(14, 47) })]]

  it('sends the password, reads the list again and says until when', async () => {
    const server = await open(lists, { [ALLOW]: [allowed] })
    await press("allow anna's next sign-in")
    await typeAndConfirm('hunter2')
    await vi.waitFor(() => expect(doneLines()).toEqual([DONE]))

    expect(server.to('POST', '/api/auth/users/id-anna/allow-sign-in').map((s) => s.body)).toEqual(['{"password":"hunter2"}'])
    expect(server.to('GET', '/api/auth/users')).toHaveLength(2)
    const [done] = under('anna', '.oghint.done')
    expect(done.getAttribute('role')).toBe('status')
    expect(words(done.querySelector('b'))).toBe('allowed')
    expect(pills('anna')).toEqual(['can change things', 'allowed until 14:47'])
    expect(lines('anna')).toEqual([])
  })

  it('the line goes when the time passes', async () => {
    await open(lists, { [ALLOW]: [allowed] })
    await press("allow anna's next sign-in")
    await typeAndConfirm('hunter2')
    await vi.waitFor(() => expect(doneLines()).toEqual([DONE]))
    appState.now = clock(14, 48)
    flushSync()
    expect(doneLines()).toEqual([])
  })

  it('the line goes when any prompt is opened', async () => {
    await open(lists, { [ALLOW]: [allowed] })
    await press("allow anna's next sign-in")
    await typeAndConfirm('hunter2')
    await vi.waitFor(() => expect(doneLines()).toEqual([DONE]))
    await press('remove')
    expect(prompt()).toBeTruthy()
    expect(doneLines()).toEqual([])
  })
})

describe.each([
  { verb: 'unlock anna', route: UNLOCK, ok: unlocked, could: 'Could not unlock this account', did: 'Unlocked it' },
  { verb: "allow anna's next sign-in", route: ALLOW, ok: allowed, could: 'Could not allow their next sign-in', did: 'Allowed it' },
])('$verb, when it does not go through', ({ verb, route, ok, could, did }) => {
  const list = [alex(), person('anna', { lockedUntil: at(14, 46), heldSignIn: held })]
  const posts = (server: ReturnType<typeof stubAuthServer>) => server.sent.filter((s) => s.method === 'POST')

  it('asks for a password before sending anything', async () => {
    const server = await open([list], { [route]: [ok] })
    await press(verb)
    await fireEvent.click(confirm())
    expect(texts(document.querySelectorAll('#people .failure-line'))).toEqual(['Enter your password to go on.'])
    expect(posts(server)).toEqual([])
  })

  it.each([
    ['a wrong password', 401, 'invalid-credentials', 'incorrect password'],
    ['a spent budget', 429, 'rate-limited', 'too many attempts, try again later'],
    ['an admin with no password', 409, 'conflict', 'this account has no local password'],
  ])('%s keeps the prompt, emptied and focused, and the admin signed in', async (_, status, cls, detail) => {
    const lost = vi.spyOn(authState, 'handleUnauthorized').mockImplementation(() => {})
    await open([list], { [route]: [() => problem(status, cls, detail)] })
    await press(verb)
    await typeAndConfirm('wrong-one')
    await vi.waitFor(() => expect(texts(document.querySelectorAll('#people .failure-line'))).toEqual([`${could}: ${detail}`]))
    expect(prompt().value).toBe('')
    expect(document.activeElement).toBe(prompt())
    expect(lost).not.toHaveBeenCalled()
    expect(doneLines()).toEqual([])
    expect(pills('anna')).toEqual(['can change things', 'locked', 'sign-in held'])
  })

  it('a lost session goes to the sign-in door', async () => {
    const lost = vi.spyOn(authState, 'handleUnauthorized').mockImplementation(() => {})
    await open([list], { [route]: [() => problem(401, 'unauthenticated', 'sign in first')] })
    await press(verb)
    await typeAndConfirm('hunter2')
    await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(1))
    expect(doneLines()).toEqual([])
  })

  it('says it was done when only reading the list again fails', async () => {
    const server = await open([list], { [route]: [ok] })
    server.set(USERS, [() => new Response('', { status: 500 })])
    await press(verb)
    await typeAndConfirm('hunter2')
    const line = `${did}, but could not refresh the list. Reload to see the change.`
    await vi.waitFor(() => expect(texts(document.querySelectorAll('#people .failure-line'))).toEqual([line]))
    expect(screen.queryByLabelText('your password')).toBeNull()
  })

  it('empties the password as soon as it is read', async () => {
    let answer!: (r: Response) => void
    const server = await open([list], { [route]: [() => new Promise<Response>((resolve) => (answer = resolve))] })
    await press(verb)
    await typeAndConfirm('sw0rdfish')
    await vi.waitFor(() => expect(posts(server)).toHaveLength(1))
    expect(prompt().value).toBe('')
    answer(ok())
    await vi.waitFor(() => expect(screen.queryByLabelText('your password')).toBeNull())
  })
})

describe('while Settings is open', () => {
  it('reads the people again every 60 seconds, and stops when it closes', async () => {
    vi.useFakeTimers()
    const server = stubAuthServer({
      [USERS]: [() => jsonResponse([alex(), person('anna')]), () => jsonResponse([alex(), person('anna', { heldSignIn: held })])],
    })
    const reads = () => server.to('GET', '/api/auth/users').length
    const { unmount } = render(EngineRoom)
    await vi.advanceTimersByTimeAsync(59_000)
    expect(reads()).toBe(1)
    expect(pills('anna')).toEqual(['can change things'])

    await vi.advanceTimersByTimeAsync(1_500)
    expect(reads()).toBe(2)
    expect(pills('anna')).toEqual(['can change things', 'sign-in held'])
    await vi.advanceTimersByTimeAsync(60_000)
    expect(reads()).toBe(3)

    unmount()
    await vi.advanceTimersByTimeAsync(180_000)
    expect(reads()).toBe(3)
  })
})
