import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test'
import * as library from './library.ts'

/** The store, on a page held in memory: no player is mounted, and nothing answers on the network. */

const saved = new Map<string, string>()
const page = {
  localStorage: {
    getItem: (key: string) => saved.get(key) ?? null,
    setItem: (key: string, value: string) => void saved.set(key, value),
    removeItem: (key: string) => void saved.delete(key),
  },
  location: { hostname: 'regie.maxgfr.fr', pathname: '/', search: '', hash: '' },
  history: { replaceState: () => undefined },
  fetch: async () => {
    throw new TypeError('Failed to fetch')
  },
}
const originals = new Map(
  Object.keys(page).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const),
)
let Store: typeof import('./store.ts').Store

beforeAll(async () => {
  for (const [name, value] of Object.entries(page))
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value })
  ;({ Store } = await import('./store.ts'))
})
afterAll(() => {
  for (const [name, original] of originals) {
    if (original) Object.defineProperty(globalThis, name, original)
    else Reflect.deleteProperty(globalThis, name)
  }
})
beforeEach(() => saved.clear())

test('undoing a cleared or replaced wall leaves the settings of its link out of the preferences', () => {
  const store = new Store()
  store.loadHash('tarik&m=manual')
  store.clear()
  store.undo()
  expect(store.session.audioMode).toBe('manual')
  expect(library.preferences().audioMode ?? 'solo').toBe('solo')
  store.openPreset('shroud')
  store.undo()
  expect(store.session.audioMode).toBe('manual')
  expect(library.preferences().audioMode ?? 'solo').toBe('solo')
  // A setting changed here still becomes one.
  store.session.duck = 0.5
  store.changed()
  expect(library.preferences()).toEqual({ duck: 0.5 })
})
