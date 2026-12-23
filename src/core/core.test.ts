import { describe, expect, test } from 'bun:test'
import { mixAudio, standIn } from './audio.ts'
import { adblockSuspect, BLOCKED_AFTER_MS, shouldWake } from './embed.ts'
import { decayHype, initialHype, recordMessage, spike } from './hype.ts'
import { ANYONE, decodeSession, defaultSession, encodeSession, newTile } from './session.ts'
import { chatHold, planSync } from './sync.ts'

const tile = (id: string, extra: Partial<{ volume: number; muted: boolean; hype: number; idle: boolean }> = {}) => ({
  id,
  volume: 1,
  muted: false,
  hype: 0,
  ...extra,
})

describe('mixAudio', () => {
  const base = { mode: 'solo' as const, listenId: null, duck: 0.2, master: 1 }

  test('solo: only the tile on air is audible', () => {
    const out = mixAudio({ ...base, tiles: [tile('a'), tile('b')], audioId: 'b' })
    expect(out).toEqual({ onAir: 'b', covering: false, volumes: { a: 0, b: 1 } })
  })

  test('mix: the others are ducked, the master scales everything', () => {
    const out = mixAudio({ ...base, mode: 'mix', master: 0.5, tiles: [tile('a'), tile('b')], audioId: 'a' })
    expect(out.volumes).toEqual({ a: 0.5, b: 0.1 })
  })

  test('listening to a tile wins over the one on air', () => {
    const out = mixAudio({ ...base, tiles: [tile('a'), tile('b')], audioId: 'a', listenId: 'b' })
    expect(out.onAir).toBe('b')
  })

  test('the stand-in is the hottest chat when there is one', () => {
    expect(standIn([tile('a', { idle: true }), tile('b'), tile('c', { hype: 3 })], 'a')).toBe('c')
  })

  test('a tile on air that the platform stopped hands the sound to one that plays', () => {
    const tiles = [tile('a', { idle: true }), tile('b', { idle: true }), tile('c')]
    expect(mixAudio({ ...base, tiles, audioId: 'a' })).toEqual({
      onAir: 'c',
      covering: true,
      volumes: { a: 0, b: 0, c: 1 },
    })
    // Nothing plays: the choice stays.
    const stopped = [tile('a', { idle: true }), tile('b', { idle: true })]
    expect(mixAudio({ ...base, tiles: stopped, audioId: 'a' }).onAir).toBe('a')
    // The stand-in is never another stopped tile, nor a muted one.
    expect(standIn([tile('a', { idle: true }), tile('b', { idle: true }), tile('c')], 'a')).toBe('c')
    expect(standIn([tile('a', { idle: true }), tile('b', { muted: true }), tile('c')], 'a')).toBe('c')
  })

  test('manual: each fader counts, muted tiles stay silent', () => {
    const tiles = [tile('a', { volume: 0.3 }), tile('b', { volume: 0.7, muted: true })]
    expect(mixAudio({ ...base, mode: 'manual', tiles, audioId: 'a' }).volumes).toEqual({ a: 0.3, b: 0 })
  })
})

describe('planSync', () => {
  test('seekable streams are delayed to the slowest one, live Twitch keeps its lead', () => {
    const plan = planSync([
      { id: 'twitch', mark: 1000, canDelay: false, delay: 0 },
      { id: 'yt', mark: 3000, canDelay: true, delay: 0 },
      { id: 'vod', mark: 5000, canDelay: true, delay: 0 },
    ])
    expect(plan.delays).toEqual({ twitch: 0, yt: 2, vod: 0 })
    expect(plan.ahead).toEqual({ twitch: 4, yt: 0, vod: 0 })
  })

  test('a delay already applied is accounted for', () => {
    const plan = planSync([
      { id: 'a', mark: 4000, canDelay: true, delay: 2 },
      { id: 'b', mark: 3000, canDelay: false, delay: 0 },
    ])
    // a would show it at 2 s without the delay, b at 3 s: a only needs 1 s.
    expect(plan.delays.a).toBe(1)
    expect(plan.ahead.b).toBe(0)
  })

  test('needs at least two marks', () => {
    const plan = planSync([
      { id: 'a', mark: 1000, canDelay: true, delay: 3 },
      { id: 'b', canDelay: true, delay: 0 },
    ])
    expect(plan.delays).toEqual({ a: 3, b: 0 })
  })

  test('chat is held back by latency, delay and lead', () => {
    expect(chatHold(3, 2, 1.5)).toBe(6.5)
    expect(chatHold(undefined, 0, 0)).toBe(0)
  })
})

describe('embeds', () => {
  test('a player that was asked to play and still never started is suspected of being ad-blocked', () => {
    expect(adblockSuspect({ since: 0, retried: true }, BLOCKED_AFTER_MS + 1)).toBe(true)
    // Not yet: no play() retry sent, or still playing, or offline, or too soon.
    expect(adblockSuspect({ since: 0, retried: false }, BLOCKED_AFTER_MS + 1)).toBe(false)
    expect(adblockSuspect({ since: 0, played: true, retried: true }, BLOCKED_AFTER_MS + 1)).toBe(false)
    expect(adblockSuspect({ since: 0, retried: true, offline: true }, BLOCKED_AFTER_MS + 1)).toBe(false)
    expect(adblockSuspect({ since: 0, retried: true }, BLOCKED_AFTER_MS)).toBe(false)
    expect(adblockSuspect({}, BLOCKED_AFTER_MS + 1)).toBe(false)
  })

  test('back on the page, a player Twitch stopped in the background is woken', () => {
    expect(shouldWake({ played: true, state: 'paused' })).toBe(true)
    expect(shouldWake({ played: true, state: 'buffering' })).toBe(true)
    // Playing its stream: nothing to do.
    expect(shouldWake({ played: true, state: 'playing' })).toBe(false)
    // Never started (autoplay refused, waiting its turn), paused by the viewer, or nothing to play.
    expect(shouldWake({ played: false, state: 'paused' })).toBe(false)
    expect(shouldWake({ played: true, state: 'paused', pausedByViewer: true })).toBe(false)
    expect(shouldWake({ played: true, state: 'offline' })).toBe(false)
    expect(shouldWake({ played: true, state: 'ended' })).toBe(false)
  })
})

describe('hype', () => {
  test('a burst over a calm baseline spikes, a steady big chat does not', () => {
    let calm = initialHype(0)
    for (let t = 0; t < 300_000; t += 2000) calm = decayHype(recordMessage(calm, t), t)
    const now = 300_000
    for (let i = 0; i < 40; i++) calm = recordMessage(calm, now + i * 100)
    expect(spike(calm, now + 4000)).toBeGreaterThan(2.5)

    let busy = initialHype(0)
    for (let t = 0; t < 300_000; t += 100) busy = recordMessage(busy, t)
    busy = decayHype(busy, 300_000)
    expect(spike(busy, 300_000)).toBeLessThan(1.5)
  })
})

describe('session', () => {
  test('round trip through the URL hash', () => {
    const session = defaultSession()
    const a = newTile({ platform: 'twitch', kind: 'live', id: 'shroud' })
    const b = {
      ...newTile({ platform: 'youtube', kind: 'vod', id: 'dQw4w9WgXcQ', start: 42 }),
      volume: 0.5,
      delay: 2.5,
    }
    const c = { ...newTile({ platform: 'video', kind: 'live', id: 'https://example.com/a@b/live.m3u8' }), muted: true }
    Object.assign(session, {
      tiles: [a, b, c],
      layout: 'focus',
      focusId: b.id,
      audioId: c.id,
      audioMode: 'mix',
      duck: 0.35,
      liveChat: true,
      keywords: ['ace', 'clutch'],
      autoDirector: true,
    })
    const decoded = decodeSession(`#${encodeSession(session)}`)
    expect(decoded.tiles.map((t) => t.source)).toEqual([a.source, b.source, c.source])
    expect(decoded.tiles[1]).toMatchObject({ volume: 0.5, delay: 2.5 })
    expect(decoded.tiles[2]?.muted).toBe(true)
    expect(decoded.focusId).toBe(decoded.tiles[1]?.id ?? '')
    expect(decoded.audioId).toBe(decoded.tiles[2]?.id ?? '')
    expect(decoded).toMatchObject({ layout: 'focus', audioMode: 'mix', duck: 0.35, liveChat: true, autoDirector: true })
    expect(decoded.keywords).toEqual(['ace', 'clutch'])
  })

  test('settings the link does not carry come from the saved preferences', () => {
    const base = { ...defaultSession(), liveChat: true, audioMode: 'mix' as const, keywords: ['gg'] }
    const decoded = decodeSession('#s=tw.a', base)
    expect(decoded).toMatchObject({ liveChat: true, audioMode: 'mix', keywords: ['gg'] })
    expect(decodeSession('#s=tw.a&lc=0&m=solo&k=', base)).toMatchObject({
      liveChat: false,
      audioMode: 'solo',
      keywords: [],
    })
  })

  test('a shared wall keeps its sound mode, whatever the viewer who opens it prefers', () => {
    const session = defaultSession()
    session.tiles = [newTile({ platform: 'twitch', kind: 'live', id: 'shroud' })]
    const viewer = { ...defaultSession(), audioMode: 'manual' as const, chatOpen: true, keywords: ['gg'] }
    const shared = decodeSession(encodeSession(session, ANYONE), viewer)
    // The rest is the viewer's own, as before.
    expect(shared).toMatchObject({ audioMode: 'solo', chatOpen: true, keywords: ['gg'] })
    // Their own address, read again with other preferences saved since, gives the same wall.
    expect(decodeSession(encodeSession(session, viewer), viewer)).toMatchObject({
      audioMode: 'solo',
      chatOpen: false,
      keywords: [],
    })
  })

  test('links are easy to write by hand: bare Twitch channels joined with +', () => {
    const twitch = (id: string) => ({ platform: 'twitch' as const, kind: 'live' as const, id })
    expect(decodeSession('#giuseppemdr+slash_ftv').tiles.map((t) => t.source)).toEqual([
      twitch('giuseppemdr'),
      twitch('slash_ftv'),
    ])
    const mixed = decodeSession('#shroud+yt.dQw4w9WgXcQ+kk.xqc&l=focus&a=2')
    expect(mixed.tiles.map((t) => `${t.source.platform}:${t.source.id}`)).toEqual([
      'twitch:shroud',
      'youtube:dQw4w9WgXcQ',
      'kick:xqc',
    ])
    expect(mixed.layout).toBe('focus')
    expect(mixed.audioId).toBe(mixed.tiles[2]?.id ?? '')
    // Older links keep working.
    expect(decodeSession('#s=tw.giuseppemdr%7Ctw.slash_ftv').tiles.map((t) => t.source.id)).toEqual([
      'giuseppemdr',
      'slash_ftv',
    ])
    expect(decodeSession('#s=tw.a|tw.b~m').tiles.map((t) => [t.source.id, t.muted])).toEqual([
      ['a', false],
      ['b', true],
    ])
  })

  test('the address it writes is the short form', () => {
    const session = defaultSession()
    session.tiles = [
      newTile({ platform: 'twitch', kind: 'live', id: 'giuseppemdr' }),
      newTile({ platform: 'twitch', kind: 'live', id: 'slash_ftv' }),
      newTile({ platform: 'youtube', kind: 'vod', id: 'dQw4w9WgXcQ' }),
    ]
    expect(encodeSession(session)).toBe('s=giuseppemdr+slash_ftv+yt.dQw4w9WgXcQ')
  })

  test('the default session encodes to nothing', () => {
    expect(encodeSession(defaultSession())).toBe('')
  })

  test('links from before the ad settings were retired still open, the flags ignored', () => {
    // `as` (leave ads) and `ar` (reload for ads) were session flags; `ad` is the auto-director.
    const old = decodeSession('#s=tw.a+tw.b&l=focus&as=0&ar=1&ad=1&a=1')
    expect(old.tiles.map((t) => t.source.id)).toEqual(['a', 'b'])
    expect(old).toMatchObject({ layout: 'focus', autoDirector: true })
    expect(old.audioId).toBe(old.tiles[1]?.id ?? '')
    expect(Object.keys(old).sort()).toEqual(Object.keys(defaultSession()).sort())
    expect(encodeSession(old)).toBe(encodeSession(decodeSession('#s=tw.a+tw.b&l=focus&ad=1&a=1')))
    expect(encodeSession(old)).not.toMatch(/(^|&)(as|ar)=/)
  })

  test('any address of a web page or a video comes back whole after a reload', () => {
    const ids = [
      'https://example.com/~v2/live',
      'https://example.com/live~m',
      'https://example.com/a|b?x=1',
      'https://example.com/a|tw.b',
      'https://example.com/a|b_c',
      'https://www.tiktok.com/@1234',
      'https://example.com/a+b?c=d&e=f#g',
    ]
    for (const id of ids) {
      const session = defaultSession()
      const page = newTile({ platform: 'iframe', kind: 'live', id })
      page.volume = 0.5
      session.tiles = [page, newTile({ platform: 'video', kind: 'vod', id, start: 90 })]
      const [first, second] = decodeSession(`#${encodeSession(session)}`).tiles
      // A `~` or a `|` that would be read as something else is written `%7E` or `%7C`: the same address.
      const same = (read = '') => read.replaceAll('%7E', '~').replaceAll('%7C', '|')
      expect(same(first?.source.id)).toBe(id)
      expect(first?.volume).toBe(0.5)
      expect(first?.source.start).toBeUndefined()
      expect(same(second?.source.id)).toBe(id)
      expect(second?.source.start).toBe(90)
    }
  })

  test('older links mixing bare channels and web addresses keep every stream', () => {
    const ids = (hash: string) => decodeSession(hash).tiles.map((t) => t.source.id)
    const page = 'https://example.com/room'
    expect(ids(`#s=shroud|xqc|w.${page}`)).toEqual(['shroud', 'xqc', page])
    expect(ids(`#s=w.${page}|xqc|shroud~v0.5`)).toEqual([page, 'xqc', 'shroud'])
    // The `|` of an address stays in it.
    expect(ids(`#s=w.${page}|a?x=1|kk.xqc`)).toEqual([`${page}|a?x=1`, 'xqc'])
  })

  test('a video of this network, over plain http, is still there after a reload', () => {
    const session = defaultSession()
    session.tiles = [newTile({ platform: 'video', kind: 'vod', id: 'http://192.168.1.20/match.mp4' })]
    expect(decodeSession(`#${encodeSession(session)}`).tiles.map((t) => t.source)).toEqual(
      session.tiles.map((t) => t.source),
    )
    // A page embedded over plain http stays refused.
    expect(decodeSession('#s=w.http://example.com/').tiles).toEqual([])
  })

  test('garbage is ignored', () => {
    const decoded = decodeSession('#s=zz.foo|v.javascript:alert(1)|tw.ok&l=nope&v=9')
    expect(decoded.tiles.map((t) => t.source.id)).toEqual(['ok'])
    expect(decoded.layout).toBe('grid')
    expect(decoded.master).toBe(1)
  })
})
