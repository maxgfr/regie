import { afterEach, beforeEach, expect, test } from 'bun:test'
import { decodeSession } from '../core/session.ts'
import type { Source } from '../core/types.ts'
import * as library from './library.ts'

const original = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
let saved: Map<string, string>
let full: boolean

const use = (descriptor: PropertyDescriptor) =>
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, ...descriptor })

beforeEach(() => {
  saved = new Map()
  full = false
  use({
    value: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (full) throw new DOMException('full', 'QuotaExceededError')
        saved.set(key, value)
      },
      removeItem: (key: string) => void saved.delete(key),
    },
  })
})
afterEach(() => {
  if (original) Object.defineProperty(globalThis, 'localStorage', original)
  else Reflect.deleteProperty(globalThis, 'localStorage')
})

const backup = (extra: Record<string, unknown>) => ({ app: 'regie', version: 1, ...extra })
const twitch = (id: string): Source => ({ platform: 'twitch', kind: 'live', id })

test('every saved setup is kept, however many there are', () => {
  for (let n = 1; n <= 60; n++) library.savePreset(`Setup ${n}`, `tw.channel_${n}`)
  expect(library.presets()).toHaveLength(60)
  expect(library.presets().at(-1)?.name).toBe('Setup 1')
})

test('importing a setup of the same name keeps both', () => {
  library.savePreset('Finals', 'mine_a+mine_b')
  const theirs = backup({ presets: [{ name: 'Finals', hash: 'theirs' }] })
  library.importBackup(theirs)
  expect(library.presets().map((preset) => [preset.name, preset.hash])).toEqual([
    ['Finals (2)', 'theirs'],
    ['Finals', 'mine_a+mine_b'],
  ])
  // The same file again brings nothing new, nor does a backup of what is here.
  expect(library.importBackup(theirs)).toBe(0)
  expect(library.importBackup(library.exportBackup())).toBe(0)
  expect(library.presets()).toHaveLength(2)
})

test('a backup of one wall saved under two names brings both back', () => {
  library.savePreset('Finals', 'tarik')
  library.savePreset('Finals (2)', 'tarik')
  const file = library.exportBackup()
  saved.clear()
  expect(library.importBackup(file)).toBe(2)
  expect(library.presets().map((preset) => preset.name)).toContain('Finals')
  expect(library.presets().map((preset) => preset.name)).toContain('Finals (2)')
  expect(library.importBackup(file)).toBe(0)
})

test('a backup brings the setups back in their order', () => {
  for (const name of ['First', 'Second', 'Third']) library.savePreset(name, name.toLowerCase())
  const file = library.exportBackup()
  saved.clear()
  library.importBackup(file)
  expect(library.presets().map((preset) => preset.name)).toEqual(['Third', 'Second', 'First'])
})

test('bringing back a deleted setup keeps the one saved under its name since', () => {
  library.savePreset('Finals', 'mine')
  const deleted = library.presets()[0] as library.Preset
  library.deletePreset('Finals')
  // Meanwhile, in another tab.
  library.savePreset('Finals', 'theirs')
  const setups = () => library.presets().map((preset) => [preset.name, preset.hash])
  library.restorePreset(deleted)
  expect(setups()).toEqual([
    ['Finals (2)', 'mine'],
    ['Finals', 'theirs'],
  ])
  // Undoing an overwrite puts back the old one in the place of the new one, and only that one.
  library.restorePreset({ ...deleted, hash: 'before' }, 'theirs')
  expect(setups()).toEqual([
    ['Finals', 'before'],
    ['Finals (2)', 'mine'],
  ])
})

test('a favourite Regie could not have saved is refused', () => {
  const sources = [
    { platform: 'iframe', kind: 'live', id: 'javascript:alert(1)' },
    { platform: 'tiktok', kind: 'unembeddable', id: 'javascript:alert(1)' },
    { platform: 'myspace', kind: 'live', id: 'tom' },
    twitch('tarik'),
  ]
  library.importBackup(
    backup({
      favorites: sources.map((source) => ({ source, name: 'x' })),
      recents: sources.map((source) => ({ source })),
    }),
  )
  expect(library.favorites().map((favorite) => favorite.source)).toEqual([twitch('tarik')])
  expect(library.recents()).toEqual([{ source: twitch('tarik'), name: '', at: 0 }])
})

test('a file that cannot be read whole changes nothing', () => {
  const presets = [{ name: 'Finals', hash: 'tarik' }]
  // An entry without a platform is left out, like any other Regie could not have saved.
  expect(library.importBackup(backup({ presets, recents: [{ source: { id: 'tarik' } }] }))).toBe(1)
  expect(library.recents()).toEqual([])
  saved.clear()
  // A name that has no text form.
  const recents = [{ source: twitch('tarik'), name: { toString: 1 } }]
  expect(() => library.importBackup(backup({ presets, recents }))).toThrow()
  expect(saved.size).toBe(0)
})

test('a storage that refuses is reported, not taken for saved', () => {
  full = true
  expect(library.savePreset('Finals', 'tarik')).toBe(false)
  expect(library.toggleFavorite(twitch('tarik'), 'tarik')).toBeNull()
  expect(library.importBackup(backup({ favorites: [{ source: twitch('tarik'), name: 'tarik' }] }))).toBe('refused')
  expect(library.clearPreferences()).toBe(false)
})

test('an import the browser cannot keep whole changes nothing', () => {
  library.savePreferences(decodeSession('#tarik&m=manual'))
  library.savePreset('Finals', 'mine')
  const before = new Map(saved)
  // Room for the favourites, not for the setups.
  use({
    value: {
      getItem: (key: string) => saved.get(key) ?? null,
      setItem: (key: string, value: string) => {
        if (value.length > 400) throw new DOMException('full', 'QuotaExceededError')
        saved.set(key, value)
      },
      removeItem: (key: string) => void saved.delete(key),
    },
  })
  const presets = Array.from({ length: 20 }, (_, n) => ({ name: `Setup ${n}`, hash: `tw.channel_${n}` }))
  const favorites = [{ source: twitch('tarik'), name: 'tarik' }]
  const whole = backup({ favorites, presets, preferences: { audioMode: 'solo' }, locale: 'fr' })
  expect(library.importBackup(whole)).toBe('refused')
  expect(saved).toEqual(before)
})

test('a browser that blocks the storage can still export and reset', () => {
  use({
    get: () => {
      throw new DOMException('denied', 'SecurityError')
    },
  })
  expect(library.exportBackup()).toMatchObject({ app: 'regie', favorites: [] })
  expect(() => library.clearPreferences()).not.toThrow()
})

test('a cleared history comes back under what was watched since', () => {
  library.rememberRecent(twitch('old_one'), 'old_one')
  const cleared = library.recents()
  library.clearRecents()
  library.rememberRecent(twitch('new_one'), 'new_one')
  library.restoreRecents(cleared)
  expect(library.recents().map((recent) => recent.source.id)).toEqual(['new_one', 'old_one'])
})

test('a change in one tab leaves the preferences another tab saved since', () => {
  // This tab started when everything was at its default.
  const session = decodeSession('#tarik')
  const known = library.preferencesOf(session)
  library.importBackup(backup({ preferences: { audioMode: 'manual', keywords: ['ace'] } }))
  library.savePreferences({ ...session, chatOpen: true }, known)
  expect(library.preferences()).toEqual({ audioMode: 'manual', keywords: ['ace'], chatOpen: true })
})

test('resetting the preferences keeps the relay', () => {
  library.saveRelay('http://localhost:7878', '')
  library.savePreferences(decodeSession('#tarik&m=mix'))
  library.clearPreferences()
  expect(library.preferences()).toEqual({ relayUrl: 'http://localhost:7878', relayKey: '' })
})
