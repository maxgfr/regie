import { expect, test } from 'bun:test'
import { searchCreators, searchTwitch } from './directory.ts'

/** What Twitch answers to a search without an account since December 2026, with HTTP 200. */
const REFUSAL = {
  errors: [{ message: 'failed integrity check', path: ['searchFor'], extensions: { code: 'IntegrityCheckFailed' } }],
  data: { searchFor: null },
  extensions: { challenge: { type: 'integrity' }, durationMilliseconds: 5 },
}
const twitchUser = (login: string, stream: object | null = null) => ({
  login,
  displayName: login.toUpperCase(),
  stream,
})

/** Runs `run` with every request answered here, and returns the names that Twitch was asked for one by one. */
async function answered(search: object, run: () => Promise<void>): Promise<string[]> {
  const real = globalThis.fetch
  const named: string[] = []
  globalThis.fetch = (async (input: unknown, init?: { body?: unknown }) => {
    if (String(input).startsWith('https://kick.com/'))
      return Response.json({ channels: [{ slug: 'Zera-Kick', is_live: true }] })
    const { variables } = JSON.parse(String(init?.body)) as { variables: { q?: string; l?: string[] } }
    if (variables.q !== undefined) return Response.json(search)
    named.push(...(variables.l ?? []))
    return Response.json({ data: { users: (variables.l ?? []).map((l) => (l === 'nobody' ? null : twitchUser(l))) } })
  }) as unknown as typeof fetch
  try {
    await run()
  } finally {
    globalThis.fetch = real
  }
  return named
}

test('a Twitch search that is refused is not a search without results', async () => {
  await answered(REFUSAL, async () => {
    expect(await searchTwitch('valorant')).toBe('refused')
  })
  await answered({ data: { searchFor: { channels: { items: [] } } } }, async () => {
    expect(await searchTwitch('valorant')).toEqual([])
  })
})

test('a Twitch search that is answered is read as before', async () => {
  const items = [twitchUser('zerator', { viewersCount: 7 }), null]
  const named = await answered({ data: { searchFor: { channels: { items } } } }, async () => {
    const { creators, twitchRefused } = await searchCreators('zera')
    expect(twitchRefused).toBe(false)
    expect(creators.map((c) => `${c.platform}:${c.id}`)).toEqual(['twitch:zerator', 'kick:zera-kick'])
  })
  expect(named).toEqual([])
})

test('when Twitch refuses to search, the exact name of a channel still finds it', async () => {
  const found = async (query: string) => {
    let ids: string[] = []
    const named = await answered(REFUSAL, async () => {
      const { creators, twitchRefused } = await searchCreators(query)
      expect(twitchRefused).toBe(true)
      ids = creators.map((c) => `${c.platform}:${c.id}`)
    })
    return { ids, named }
  }
  const zerator = { ids: ['twitch:zerator', 'kick:zera-kick'], named: ['zerator'] }
  expect(await found('ZeratoR')).toEqual(zerator)
  expect(await found('https://www.twitch.tv/zerator')).toEqual(zerator)
  expect(await found('nobody')).toEqual({ ids: ['kick:zera-kick'], named: ['nobody'] })
  // Not a channel name: nothing to look up.
  expect(await found('world cup final')).toEqual({ ids: ['kick:zera-kick'], named: [] })
})
