import type { AudioMode, LayoutMode, Session, Source, Tile } from './types.ts'

/**
 * The whole setup lives in the URL hash, so a multiview is shared by copying the address, and easy to write
 * by hand: `#shroud+xqc` (Twitch channels), `#shroud+yt.dQw4w9WgXcQ+kk.xqc&l=focus&a=1`.
 *
 * - Sources are separated by `+` (older links used `|`, still read). The `s=` key is optional when the
 *   sources come first.
 * - A bare name is a live Twitch channel; anything else is `<code>.<id>` (see `CODES`).
 * - Retired keys are ignored, so older links still open, and never reused: `as` and `ar` were ad settings.
 */

const CODES: [string, Source['platform'], Source['kind']][] = [
  ['tw', 'twitch', 'live'],
  ['twv', 'twitch', 'vod'],
  ['twc', 'twitch', 'clip'],
  ['yt', 'youtube', 'vod'],
  ['ytl', 'youtube', 'live'],
  ['kk', 'kick', 'live'],
  ['kkv', 'kick', 'vod'],
  ['tt', 'tiktok', 'post'],
  ['ttl', 'tiktok', 'unembeddable'],
  ['vm', 'vimeo', 'vod'],
  ['vml', 'vimeo', 'live'],
  ['dm', 'dailymotion', 'vod'],
  ['v', 'video', 'vod'],
  ['vl', 'video', 'live'],
  ['w', 'iframe', 'live'],
]

const LAYOUTS: LayoutMode[] = ['grid', 'focus', 'theater']
const AUDIO_MODES: AudioMode[] = ['solo', 'mix', 'manual']

export function defaultSession(): Session {
  return {
    tiles: [],
    layout: 'grid',
    focusId: null,
    audioId: null,
    audioMode: 'solo',
    duck: 0.2,
    master: 1,
    chatOpen: false,
    liveChat: false,
    antiSpoiler: true,
    transition: 'cut',
    keywords: [],
    autoDirector: false,
    autoAdd: false,
  }
}

/** Twitch logins: letters, digits and underscores, never a dot (so they can't be read as a code). */
const TWITCH_LOGIN = /^[A-Za-z0-9_]{2,25}$/

/** A tile of the address: its source, then its settings (`encodeTile`). Only the end counts: a link may hold a `~`. */
const TILE_FLAGS = /^(.*?)((?:~(?:m|[vda]-?\d+(?:\.\d+)?))*)$/

/**
 * `|` separates the sources of older links. After a web address, which may hold one itself, it does only before
 * what reads as a source: a code, or a bare Twitch channel up to the next source.
 */
const PIPE = /\|(?=[a-z]{1,3}\.|[A-Za-z0-9_]{2,25}(?:~[^|\s]*)?(?:[|\s]|$))/

export function encodeSource(source: Source): string {
  if (source.platform === 'twitch' && source.kind === 'live' && TWITCH_LOGIN.test(source.id)) return source.id
  const code = CODES.find(([, platform, kind]) => platform === source.platform && kind === source.kind)?.[0] ?? 'w'
  // An address that ends like a start time or a tile setting, or holds what looks like the next source of an
  // older link, is written so that it isn't read as one.
  const tilde = TILE_FLAGS.exec(source.id)?.[2] ? source.id.replaceAll('~', '%7E') : source.id
  const id = tilde.replace(new RegExp(PIPE, 'g'), '%7C')
  const start = Math.floor(source.start ?? 0)
  return `${code}.${id}${start || /@\d+$/.test(id) ? `@${start}` : ''}`
}

export function decodeSource(text: string): Source | null {
  if (TWITCH_LOGIN.test(text)) return { platform: 'twitch', kind: 'live', id: text }
  const dot = text.indexOf('.')
  if (dot < 1) return null
  const code = text.slice(0, dot)
  let rest = text.slice(dot + 1)
  const entry = CODES.find(([c]) => c === code)
  if (!entry || !rest) return null
  const [, platform, kind] = entry
  let start: number | undefined
  const at = rest.lastIndexOf('@')
  // URLs may contain `@` (TikTok handles), so only a trailing `@<digits>` is a start time.
  if (at > 0 && /^\d+$/.test(rest.slice(at + 1))) {
    start = Number(rest.slice(at + 1)) || undefined
    rest = rest.slice(0, at)
  }
  // A video may come from this computer or its network, over plain http (`parseSource`).
  if (platform === 'video' && !/^https?:\/\//.test(rest)) return null
  if ((platform === 'iframe' || kind === 'unembeddable') && !/^https:\/\//.test(rest)) return null
  return start ? { platform, kind, id: rest, start } : { platform, kind, id: rest }
}

const num = (value: string | null, fallback: number, min: number, max: number) => {
  const parsed = value === null ? Number.NaN : Number(value)
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, parsed)) : fallback
}

/** A tile's own settings: `~v0.8` volume, `~m` muted, `~d4.2` delay, `~a1.5` lead. */
function encodeTile(tile: Tile): string {
  let flags = ''
  if (tile.volume !== 1) flags += `~v${round(tile.volume)}`
  if (tile.muted) flags += '~m'
  if (tile.delay) flags += `~d${round(tile.delay)}`
  if (tile.ahead) flags += `~a${round(tile.ahead)}`
  return encodeSource(tile.source) + flags
}

const round = (value: number) => Math.round(value * 100) / 100

/** Whoever opens a shared link or a saved setup may have chosen any sound mode for theirs: the link says its own. */
export const ANYONE: Partial<Session> = { ...defaultSession(), audioMode: undefined }

/**
 * Writes a session. Only what isn't a default is written, or isn't what `reader`, who opens the link, would have
 * without it (their saved preferences).
 */
export function encodeSession(session: Session, reader: Partial<Session> = defaultSession()): string {
  const defaults = defaultSession()
  const says = (key: keyof Session) =>
    String(session[key]) !== String(defaults[key]) || String(session[key]) !== String(reader[key])
  const params = new URLSearchParams()
  // Joined with spaces, which the address writes as `+`.
  if (session.tiles.length) params.set('s', session.tiles.map(encodeTile).join(' '))
  const index = (id: string | null) => session.tiles.findIndex((tile) => tile.id === id)
  if (session.layout !== 'grid') params.set('l', session.layout)
  if (index(session.focusId) > 0) params.set('f', String(index(session.focusId)))
  if (index(session.audioId) > 0) params.set('a', String(index(session.audioId)))
  if (says('audioMode')) params.set('m', session.audioMode)
  if (says('duck')) params.set('d', String(round(session.duck)))
  if (session.master !== 1) params.set('v', String(round(session.master)))
  const on = (value: boolean) => (value ? '1' : '0')
  if (says('chatOpen')) params.set('c', on(session.chatOpen))
  if (says('liveChat')) params.set('lc', on(session.liveChat))
  if (says('antiSpoiler')) params.set('sp', on(session.antiSpoiler))
  if (says('transition')) params.set('x', session.transition)
  if (says('keywords')) params.set('k', session.keywords.join(','))
  if (says('autoDirector')) params.set('ad', on(session.autoDirector))
  if (says('autoAdd')) params.set('aa', on(session.autoAdd))
  return params.toString()
}

let nextId = 0
export function newTileId(): string {
  nextId += 1
  return `t${Date.now().toString(36)}${nextId}`
}

export function newTile(source: Source): Tile {
  return { id: newTileId(), source, volume: 1, muted: false, delay: 0, ahead: 0 }
}

/** Reads a session from the URL hash. Settings the link doesn't carry come from `base` (saved preferences). */
export function decodeSession(hash: string, base: Session = defaultSession()): Session {
  const session: Session = { ...base, tiles: [], keywords: [...base.keywords] }
  let query = hash.replace(/^#/, '')
  // `#shroud+xqc&l=focus`: sources first, without `s=`.
  const first = query.split('&')[0] ?? ''
  if (first && !first.includes('=')) query = `s=${query}`
  const params = new URLSearchParams(query)
  const sources = params.get('s') ?? ''
  // `+` reads as a space; `|` is the separator of older links (`PIPE`). An encoded `%2B` stays a `+` inside an id.
  for (const part of sources
    .split(sources.includes('://') ? new RegExp(`\\s+|${PIPE.source}`) : /[|\s]+/)
    .filter(Boolean)
    .slice(0, 16)) {
    const [, head = '', settings = ''] = TILE_FLAGS.exec(part) ?? []
    const flags = settings.split('~').slice(1)
    const source = decodeSource(head)
    if (!source) continue
    const tile = newTile(source)
    for (const flag of flags) {
      const value = Number(flag.slice(1))
      if (flag === 'm') tile.muted = true
      else if (flag[0] === 'v' && Number.isFinite(value)) tile.volume = Math.min(1, Math.max(0, value))
      else if (flag[0] === 'd' && Number.isFinite(value)) tile.delay = Math.min(600, Math.max(0, value))
      else if (flag[0] === 'a' && Number.isFinite(value)) tile.ahead = Math.min(600, Math.max(-600, value))
    }
    session.tiles.push(tile)
  }
  const pick = (key: string) => session.tiles[num(params.get(key), 0, 0, 99)]?.id ?? session.tiles[0]?.id ?? null
  session.focusId = pick('f')
  session.audioId = pick('a')
  const layout = params.get('l') as LayoutMode
  if (LAYOUTS.includes(layout)) session.layout = layout
  const mode = params.get('m') as AudioMode
  if (AUDIO_MODES.includes(mode)) session.audioMode = mode
  session.duck = num(params.get('d'), base.duck, 0, 1)
  session.master = num(params.get('v'), base.master, 0, 1)
  const flag = (key: string, on: string, current: boolean) => (params.has(key) ? params.get(key) === on : current)
  session.chatOpen = flag('c', '1', base.chatOpen)
  session.liveChat = flag('lc', '1', base.liveChat)
  session.antiSpoiler = flag('sp', '1', base.antiSpoiler)
  session.autoDirector = flag('ad', '1', base.autoDirector)
  session.autoAdd = flag('aa', '1', base.autoAdd)
  const transition = params.get('x')
  if (transition === 'mix' || transition === 'cut') session.transition = transition
  if (params.has('k')) {
    session.keywords = (params.get('k') ?? '')
      .split(',')
      .map((word) => word.trim())
      .filter(Boolean)
      .slice(0, 20)
  }
  return session
}
