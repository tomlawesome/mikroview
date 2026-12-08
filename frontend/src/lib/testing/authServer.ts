// SPDX-License-Identifier: AGPL-3.0-only
//
// Stands in for the server behind the sign-in and people screens (#1445,
// #1446): the real lib/api runs over a stubbed fetch, so a test pins what
// goes over the wire and what the screen does with the answer, not the
// names of the values handed between them.
import { vi } from 'vitest'
import { jsonResponse } from './fixtures'

const ERRORS_MD = 'https://github.com/tomlawesome/gauntlet/blob/main/docs/api/errors.md'

// A gauntlet refusal: RFC 9457 Problem Details, its type anchored into errors.md.
export function problem(status: number, cls: string, detail: string): Response {
  return new Response(JSON.stringify({ type: `${ERRORS_MD}#${cls}`, title: cls, status, detail }), {
    status,
    headers: { 'Content-Type': 'application/problem+json' },
  })
}

type Answer = () => Response | Promise<Response>
export interface Sent {
  method: string
  url: string
  body: string | undefined
}

// Answers are keyed "METHOD /path". Each is used once, in order, and the
// last one stands for every request after it. A request nobody planned for
// gets an empty 200 and is still recorded.
export function stubAuthServer(routes: Record<string, Answer[]>) {
  const sent: Sent[] = []
  const left = new Map(Object.entries(routes).map(([k, v]) => [k, [...v]]))
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: RequestInit = {}) => {
      const method = init.method ?? 'GET'
      sent.push({ method, url, body: init.body as string | undefined })
      const queue = left.get(`${method} ${url}`)
      if (!queue || queue.length === 0) return jsonResponse({})
      return (queue.length > 1 ? queue.shift()! : queue[0])()
    }),
  )
  return {
    sent,
    to: (method: string, url: string) => sent.filter((s) => s.method === method && s.url === url),
    set: (key: string, answers: Answer[]) => left.set(key, [...answers]),
  }
}

// A browser that can use a passkey at this address. `get` is the prompt.
export function stubPasskeyBrowser(get: () => Promise<unknown>) {
  const prompt = vi.fn(get)
  vi.stubGlobal(
    'PublicKeyCredential',
    class {
      static parseCreationOptionsFromJSON(o: unknown) {
        return o
      }
      static parseRequestOptionsFromJSON(o: unknown) {
        return o
      }
    },
  )
  vi.stubGlobal('navigator', { credentials: { get: prompt } })
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true })
  return prompt
}

export const words = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
