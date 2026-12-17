// SPDX-License-Identifier: AGPL-3.0-only
//
// #1764 chunk 1, spec sections 1 and 3 (ThemeSettings): `ThemeParts.settings` is rendered in `.gcard` while the theme is
// applied, with no heading, switch or word of the app's, and is gone on the switch back.

import { fireEvent, render, screen } from '@testing-library/svelte'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TestSettings from '../themes/testTheme/TestSettings.svelte'

const h = vi.hoisted(() => ({ load: vi.fn() }))
vi.mock('../lib/api', () => ({
  fetchMyPreferences: vi.fn(() => new Promise(() => {})),
  saveMyPreferences: vi.fn().mockResolvedValue(null),
}))
vi.mock('virtual:theme-packs', () => ({
  packs: [
    { id: 'ts', name: 'Settingsy', themeColor: '#333333', install: () => undefined, load: (...a: unknown[]) => h.load(...a) },
    { id: 'tn', name: 'Nosettings', themeColor: '#444444', install: () => undefined, load: async () => ({ default: {} }) },
  ],
}))

import { themeLoader } from '../themes/loader.svelte'
import { applyTheme } from '../lib/theme.svelte'
import ThemeSettings from './ThemeSettings.svelte'

const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve()
}

beforeEach(() => {
  themeLoader.reset()
  h.load.mockReset()
  h.load.mockResolvedValue({ default: { settings: TestSettings } })
})
afterEach(async () => {
  await applyTheme(undefined)
  themeLoader.reset()
})

describe('ThemeParts.settings in the Theme group', () => {
  it('shows nothing of a theme\'s while the default is applied', () => {
    render(ThemeSettings)
    expect(screen.queryByTestId('tt-settings')).toBeNull()
    expect(document.querySelector('.gcard')).toBeNull()
  })

  it('mounts the pack\'s component in .gcard once the theme is applied, bare of the app\'s words', async () => {
    render(ThemeSettings)
    await fireEvent.click(screen.getByRole('radio', { name: /Settingsy/ }))
    await flush()
    const card = document.querySelector('.gcard')!
    expect(card).not.toBeNull()
    expect(card.querySelector('[data-testid="tt-settings"]')).not.toBeNull()
    expect(card.querySelector('h1,h2,h3,h4')).toBeNull()
    expect(card.querySelector('.gh,.gkey,[role="switch"]')).toBeNull()
    expect(card.textContent?.trim()).toBe('test settings')
  })

  it('is gone on the switch back to the default', async () => {
    render(ThemeSettings)
    await fireEvent.click(screen.getByRole('radio', { name: /Settingsy/ }))
    await flush()
    await fireEvent.click(screen.getByRole('radio', { name: /Atlas II/ }))
    await flush()
    expect(screen.queryByTestId('tt-settings')).toBeNull()
    expect(document.querySelector('.gcard')).toBeNull()
  })

  it('a theme whose parts have no settings gets no card', async () => {
    render(ThemeSettings)
    await fireEvent.click(screen.getByRole('radio', { name: /Nosettings/ }))
    await flush()
    expect(document.documentElement.getAttribute('data-theme')).toBe('tn')
    expect(document.querySelector('.gcard')).toBeNull()
  })
})
