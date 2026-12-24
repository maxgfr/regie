import { decodeSource, encodeSource } from '../core/session.ts'
import type { AudioMode, Session, Source } from '../core/types.ts'
import { savedLocale, saveLocale } from '../i18n/index.ts'

/**
 * What Regie keeps in this browser, and nowhere else: favourite channels, recently watched sources,
 * named setups and default settings. Everything can be exported to a file and imported back.
 */

export interface Favorite {
  source: Source
  name: string
  addedAt: number
}

export interface Recent {
  source: Source
  name: string
  at: number
}

export interface Preset {
  name: string
  hash: string
  savedAt: number
}

/** Settings a new session starts with. A shared link still wins: it carries its own. */
export interface Preferences {
  audioMode: AudioMode
  transition: 'cut' | 'mix'
  duck: number
  liveChat: boolean
  antiSpoiler: boolean
  autoDirector: boolean
  chatOpen: boolean
  keywords: string[]
  autoAdd: boolean
  /** Address of the viewer's relay. Specific to this machine: kept here, never in a shared link. */
  relayUrl: string
  /** The relay's optional key. */
  relayKey: string
}

export interface Backup {
  app: 'regie'
  version: 1
  exportedAt: string
  favorites: Favorite[]
  recents: Recent[]
  presets: Preset[]
  preferences: Partial<Preferences>
  locale?: string
}

const KEYS = {
  favorites: 'regie:favorites',
  recents: 'regie:recents',
  presets: 'regie:presets',
  preferences: 'regie:preferences',
}

const MAX_RECENTS = 40

function read<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch {
    return fallback
  }
}

function readList<T>(key: string): T[] {
  const list = read<unknown>(key, [])
  return Array.isArray(list) ? list : []
}

/** Storage full or disabled: the session still works, it just isn't remembered. Returns whether it is. */
function write(key: string, value: unknown): boolean {
  try {
    localStorage.setItem(key, JSON.stringify(value))
    return true
  } catch {
    return false
  }
}

/** Writes every value or none: when the storage refuses one, those already written get back what they held. */
function writeAll(entries: [string, unknown][]): boolean {
  const written: [string, string | null][] = []
  for (const [key, value] of entries) {
    try {
      const before = localStorage.getItem(key)
      localStorage.setItem(key, JSON.stringify(value))
      written.push([key, before])
    } catch {
      for (const [done, before] of written) {
        if (before === null) localStorage.removeItem(done)
        else localStorage.setItem(done, before)
      }
      return false
    }
  }
  return true
}

const sameSource = (a: Source, b: Source) => a.platform === b.platform && a.kind === b.kind && a.id === b.id

/** A source Regie could have saved: an imported file may hold anything, a `javascript:` address included. */
function isSource(value: unknown): value is Source {
  const source = value as Source
  if (!source || typeof source.id !== 'string') return false
  const read = decodeSource(encodeSource({ platform: source.platform, kind: source.kind, id: source.id }))
  return read !== null && read.platform === source.platform && read.kind === source.kind
}

export function favorites(): Favorite[] {
  return readList<Favorite>(KEYS.favorites).filter((f) => isSource(f?.source))
}

export function isFavorite(source: Source): boolean {
  return favorites().some((favorite) => sameSource(favorite.source, source))
}

/** Returns whether it is a favourite now, or null when the browser refused to keep the change. */
export function toggleFavorite(source: Source, name: string): boolean | null {
  const list = favorites()
  const exists = list.some((favorite) => sameSource(favorite.source, source))
  const saved = write(
    KEYS.favorites,
    exists ? list.filter((f) => !sameSource(f.source, source)) : [{ source, name, addedAt: Date.now() }, ...list],
  )
  return saved ? !exists : null
}

export function recents(): Recent[] {
  return readList<Recent>(KEYS.recents).filter((r) => isSource(r?.source))
}

export function rememberRecent(source: Source, name: string) {
  const list = recents().filter((recent) => !sameSource(recent.source, source))
  write(KEYS.recents, [{ source, name, at: Date.now() }, ...list].slice(0, MAX_RECENTS))
}

export function clearRecents() {
  write(KEYS.recents, [])
}

/** Puts a cleared history back, under what was added since. */
export function restoreRecents(list: Recent[]) {
  const added = recents()
  const older = list.filter((old) => !added.some((recent) => sameSource(recent.source, old.source)))
  write(KEYS.recents, [...added, ...older].slice(0, MAX_RECENTS))
}

export function presets(): Preset[] {
  return readList<Preset>(KEYS.presets).filter((p) => typeof p?.name === 'string' && typeof p?.hash === 'string')
}

/** `name`, numbered when another setup has it: two setups of the same name both stay. */
function freeName(name: string, sets: Preset[]): string {
  let free = name
  for (let n = 2; sets.some((p) => p.name === free); n++) free = `${name} (${n})`
  return free
}

/**
 * Puts a setup back after it was deleted, or overwritten by `replacement`. One saved under its name since, in
 * another tab for example, stays beside it.
 */
export function restorePreset(preset: Preset, replacement?: string): boolean {
  const others = presets().filter((p) => p.name !== preset.name || (p.hash !== preset.hash && p.hash !== replacement))
  return write(KEYS.presets, [{ ...preset, name: freeName(preset.name, others) }, ...others])
}

/** Returns false when the browser refused to keep it. */
export function savePreset(name: string, hash: string): boolean {
  return write(KEYS.presets, [{ name, hash, savedAt: Date.now() }, ...presets().filter((p) => p.name !== name)])
}

export function deletePreset(name: string) {
  write(
    KEYS.presets,
    presets().filter((preset) => preset.name !== name),
  )
}

export function preferences(): Partial<Preferences> {
  return read<Partial<Preferences> | null>(KEYS.preferences, {}) ?? {}
}

/** The relay settings saved in this browser. */
export function relaySettings(): { url: string; key: string } {
  const { relayUrl, relayKey } = preferences()
  return {
    url: typeof relayUrl === 'string' ? relayUrl.slice(0, 500) : '',
    key: typeof relayKey === 'string' ? relayKey.slice(0, 500) : '',
  }
}

export function saveRelay(url: string, key: string) {
  write(KEYS.preferences, { ...preferences(), relayUrl: url, relayKey: key })
}

/** The part of a session that is a preference. */
export function preferencesOf(session: Session): Omit<Preferences, 'relayUrl' | 'relayKey'> {
  const { audioMode, transition, duck, liveChat, antiSpoiler, autoDirector, chatOpen, keywords, autoAdd } = session
  return { audioMode, transition, duck, liveChat, antiSpoiler, autoDirector, chatOpen, keywords, autoAdd }
}

/**
 * Saves the settings that changed since `known`, and only those: another tab may have saved the others since.
 * Returns false when the browser refused to keep them.
 */
export function savePreferences(session: Session, known: Partial<Preferences> = {}): boolean {
  const changed = Object.entries(preferencesOf(session)).filter(
    ([key, value]) => JSON.stringify(value) !== JSON.stringify(known[key as keyof Preferences]),
  )
  return !changed.length || write(KEYS.preferences, { ...preferences(), ...Object.fromEntries(changed) })
}

function relayPreferences(): Partial<Preferences> {
  const { url, key } = relaySettings()
  return url || key ? { relayUrl: url, relayKey: key } : {}
}

/**
 * Forgets the default settings. The relay is this machine's setup, not a preference: it stays. Returns false
 * when the browser refused to.
 */
export function clearPreferences(): boolean {
  return write(KEYS.preferences, relayPreferences())
}

export function exportBackup(): Backup {
  return {
    app: 'regie',
    version: 1,
    exportedAt: new Date().toISOString(),
    favorites: favorites(),
    recents: recents(),
    presets: presets(),
    preferences: preferences(),
    locale: savedLocale() ?? undefined,
  }
}

/**
 * Merges a backup into this browser; nothing already there is replaced. Returns the number of items it
 * brought, null if it isn't a backup, or 'refused' when the browser didn't keep it. The whole file is read
 * before anything is saved: one that can't be read changes nothing.
 */
export function importBackup(data: unknown): number | null | 'refused' {
  const backup = data as Partial<Backup>
  if (backup?.app !== 'regie' || backup.version !== 1) return null
  let count = 0
  const favs = favorites()
  for (const favorite of Array.isArray(backup.favorites) ? backup.favorites : []) {
    if (!isSource(favorite?.source) || favs.some((f) => sameSource(f.source, favorite.source))) continue
    favs.push({
      source: favorite.source,
      name: String(favorite.name ?? favorite.source.id),
      addedAt: Number(favorite.addedAt) || Date.now(),
    })
    count++
  }
  const here = presets()
  const sets = [...here]
  // From the last one: each goes on top, as a setup just saved does.
  for (const preset of Array.isArray(backup.presets) ? [...backup.presets].reverse() : []) {
    if (typeof preset?.name !== 'string' || typeof preset?.hash !== 'string') continue
    // Already here, maybe under the number an earlier import gave it.
    const known = (p: Preset) =>
      p.name === preset.name || (p.name.startsWith(`${preset.name} (`) && /\(\d+\)$/.test(p.name))
    if (here.some((p) => p.hash === preset.hash && known(p))) continue
    if (sets.some((p) => p.hash === preset.hash && p.name === preset.name)) continue
    sets.unshift({
      name: freeName(preset.name, sets),
      hash: preset.hash,
      savedAt: Number(preset.savedAt) || Date.now(),
    })
    count++
  }
  const merged = [...recents()]
  for (const recent of Array.isArray(backup.recents) ? backup.recents : []) {
    if (isSource(recent?.source) && !merged.some((r) => sameSource(r.source, recent.source)))
      merged.push({ source: recent.source, name: String(recent.name ?? ''), at: Number(recent.at) || 0 })
  }
  const entries: [string, unknown][] = [
    [KEYS.favorites, favs],
    [KEYS.presets, sets],
    [KEYS.recents, merged.sort((a, b) => b.at - a.at).slice(0, MAX_RECENTS)],
  ]
  // A backup without relay settings keeps this browser's relay.
  if (backup.preferences && typeof backup.preferences === 'object')
    entries.push([KEYS.preferences, { ...relayPreferences(), ...backup.preferences }])
  if (!writeAll(entries)) return 'refused'
  if (backup.locale === 'en' || backup.locale === 'fr') saveLocale(backup.locale)
  return count
}
