import { expect, type Page, test } from '@playwright/test'

/** What a viewer set up is kept, comes back when it was removed by mistake, and works from the keyboard. */

/** Every other site is replaced by a blank page. Twitch's public endpoint says who is live, or doesn't answer. */
async function offline(page: Page, net = { live: [] as string[], down: false }) {
  await page.route(/^https?:\/\/(?!localhost)/, (route) => {
    const headers = { 'access-control-allow-origin': '*' }
    if (!route.request().url().startsWith('https://gql.twitch.tv')) {
      return route.fulfill({ status: 200, contentType: 'text/html', body: '<!doctype html><title>stub</title>' })
    }
    if (net.down) return route.abort()
    const { variables } = route.request().postDataJSON() as { variables: { l?: string[] } }
    const users = (variables.l ?? []).map((login) => ({
      login,
      displayName: login,
      stream: net.live.includes(login) ? { viewersCount: 1 } : null,
    }))
    return route.fulfill({ status: 200, headers, json: { data: { users } } })
  })
  return net
}

interface Regie {
  session: {
    audioId: string
    layout: string
    tiles: { id: string; volume: number; muted: boolean; delay: number; source: { id: string } }[]
  }
  ui: { listenId: string | null; liveAlerts: { id: string }[] }
  chatLog: unknown[]
  add(source: { platform: string; kind: string; id: string }): void
  savePreset(name: string): void
  setLayout(layout: string): void
  watchFavorites(): Promise<void>
}
type Regied = { regie: Regie }

const names = (page: Page) =>
  page.evaluate(() => (window as unknown as Regied).regie.session.tiles.map((tile) => tile.source.id))
const undo = (page: Page) => page.getByRole('button', { name: 'Undo' }).click({ timeout: 3000 })
const openLibrary = async (page: Page, tab: string) => {
  await page.getByRole('button', { name: 'Library' }).click()
  await page.getByRole('tab', { name: tab }).click()
}
const importFile = (page: Page, content: object) =>
  page.locator('input[type=file]').setInputFiles({
    name: 'regie.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify({ app: 'regie', version: 1, ...content })),
  })
const savedPreferences = (page: Page) =>
  page.evaluate(() => JSON.parse(localStorage.getItem('regie:preferences') ?? '{}') as Record<string, unknown>)

test.describe('nothing is lost', () => {
  test.beforeEach(async ({ page }) => {
    await offline(page)
  })

  test('a stream removed by mistake comes back in its place, with its settings', async ({ page }) => {
    await page.goto('/#s=kk.one~v0.4+kk.two')
    await page.locator('[data-tile]').first().getByRole('button', { name: 'Remove', exact: true }).click()
    await expect(page.locator('[data-tile]')).toHaveCount(1)
    await undo(page)
    await expect(page.locator('[data-tile] iframe')).toHaveCount(2)
    expect(await names(page)).toEqual(['one', 'two'])
    await expect(page).toHaveURL(/#s=kk\.one%7Ev0\.4\+kk\.two$|#s=kk\.one~v0\.4\+kk\.two$/)
  })

  test('a wall cleared by mistake comes back', async ({ page }) => {
    await page.goto('/#s=kk.one+kk.two&l=focus')
    await openLibrary(page, 'Setups')
    await page.getByRole('button', { name: 'Clear the wall' }).click()
    await expect(page.locator('#empty-input')).toBeVisible()
    await undo(page)
    await expect(page.locator('[data-tile] iframe')).toHaveCount(2)
    await expect(page).toHaveURL(/l=focus/)
  })

  test('the wall a setup replaced comes back, and so does a deleted setup', async ({ page }) => {
    await page.goto('/#s=kk.one')
    await page.evaluate(() => (window as unknown as Regied).regie.savePreset('Finals'))
    await page.goto('/#s=kk.two+kk.three')
    await openLibrary(page, 'Setups')
    await page.getByRole('button', { name: /^Finals/ }).click()
    expect(await names(page)).toEqual(['one'])
    await undo(page)
    expect(await names(page)).toEqual(['two', 'three'])
    await openLibrary(page, 'Setups')
    await page.getByRole('button', { name: 'Delete Finals' }).click()
    await expect(page.getByRole('button', { name: /^Finals/ })).toHaveCount(0)
    await undo(page)
    await expect(page.getByRole('button', { name: /^Finals/ })).toBeVisible()
  })

  test('a stream added just before a reload is still there', async ({ page }) => {
    await page.goto('/#s=kk.one')
    // The new page is waited for: the one before the reload has both streams in any case.
    const reloaded = page.waitForEvent('load')
    await page.evaluate(() => {
      ;(window as unknown as Regied).regie.add({ platform: 'kick', kind: 'live', id: 'two' })
      setTimeout(() => location.reload(), 0)
    })
    await reloaded
    expect(await names(page)).toEqual(['one', 'two'])
  })

  test('a layout chosen just before a reload is still there', async ({ page }) => {
    await page.goto('/#s=kk.one+kk.two')
    const reloaded = page.waitForEvent('load')
    await page.evaluate(() => {
      ;(window as unknown as Regied).regie.setLayout('theater')
      setTimeout(() => location.reload(), 0)
    })
    await reloaded
    expect(await page.evaluate(() => (window as unknown as Regied).regie.session.layout)).toBe('theater')
  })

  test('imported preferences survive the next change, and so does their reset', async ({ page }) => {
    await page.goto('/#s=kk.one')
    await openLibrary(page, 'Data')
    await importFile(page, { preferences: { audioMode: 'manual', keywords: ['ace'] } })
    await expect(page.getByText(/^Imported/)).toBeVisible()
    await page.getByRole('button', { name: 'Theater' }).click()
    await expect(page).toHaveURL(/l=theater/)
    expect(await savedPreferences(page)).toMatchObject({ audioMode: 'manual', keywords: ['ace'] })
    await page.getByRole('button', { name: 'Reset preferences' }).click()
    await page.getByRole('button', { name: 'Grid' }).click()
    await expect(page).not.toHaveURL(/l=theater/)
    expect((await savedPreferences(page)).audioMode ?? 'solo').toBe('solo')
  })

  test('another tab keeps the preferences imported here when it adds a stream', async ({ page, context }) => {
    const other = await context.newPage()
    await offline(other)
    await other.goto('/#s=kk.one')
    await page.goto('/#s=kk.one')
    await openLibrary(page, 'Data')
    await importFile(page, { preferences: { audioMode: 'manual' } })
    await expect(page.getByText(/^Imported/)).toBeVisible()
    await other.evaluate(() => (window as unknown as Regied).regie.add({ platform: 'kick', kind: 'live', id: 'two' }))
    await expect(other).toHaveURL(/kk\.two/)
    expect((await savedPreferences(page)).audioMode).toBe('manual')
  })

  test('a setup the browser refused to keep is not announced as saved', async ({ page }) => {
    await page.goto('/#s=kk.one')
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException('full', 'QuotaExceededError')
      }
      ;(window as unknown as Regied).regie.savePreset('Finals')
    })
    await expect(page.getByText('refused to keep it')).toBeVisible()
  })

  test('a reset the browser refused is not announced as done', async ({ page }) => {
    await page.goto('/#s=kk.one&m=manual')
    await openLibrary(page, 'Data')
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException('full', 'QuotaExceededError')
      }
    })
    await page.getByRole('button', { name: 'Reset preferences' }).click()
    await expect(page.getByText('refused to keep it')).toBeVisible()
    await expect(page.getByText('Preferences reset')).toHaveCount(0)
  })

  test('Regie opens in a browser that blocks the storage', async ({ page }) => {
    await page.addInitScript(() =>
      Object.defineProperty(window, 'localStorage', {
        get() {
          throw new DOMException('denied', 'SecurityError')
        },
      }),
    )
    await page.goto('/#s=kk.one')
    await expect(page.locator('[data-tile]')).toHaveCount(1)
  })

  test('a Kick replay is not replaced by the live channel, and says what it needs', async ({ page }) => {
    await page.goto('/')
    await page.locator('#empty-input').fill('https://kick.com/eray/videos/0f1e2d3c-4b5a-6978-8091-a2b3c4d5e6f7')
    await page.locator('#empty-input').press('Enter')
    await expect(page).toHaveURL(/#s=kkv\.0f1e2d3c-4b5a-6978-8091-a2b3c4d5e6f7$/)
    await expect(page.getByText('Kick replays play here through the relay')).toBeVisible()
  })

  test('a link that can’t be read is said where it can be seen', async ({ page }) => {
    await page.goto('/#s=kk.one')
    // Any https page can be shown, so only a page known to hold no video is refused.
    await page.locator('#source-input').fill('https://www.youtube.com/feed/subscriptions')
    await page.locator('#source-input').press('Enter')
    await expect(page.getByText('Regie can’t play this link.')).toBeInViewport()
  })
})

test('favourites that were already live are not announced again after a network cut', async ({ page }) => {
  const net = await offline(page, { live: ['one'], down: false })
  await page.addInitScript(() => {
    const favorite = (id: string) => ({ source: { platform: 'twitch', kind: 'live', id }, name: id, addedAt: 1 })
    localStorage.setItem('regie:favorites', JSON.stringify([favorite('one'), favorite('idle')]))
  })
  await page.goto('/#s=kk.wall')
  const alerts = () =>
    page.evaluate(async () => {
      const { regie } = window as unknown as Regied
      await regie.watchFavorites()
      return regie.ui.liveAlerts.map((creator) => creator.id)
    })
  expect(await alerts()).toEqual([])
  net.down = true
  await alerts()
  net.down = false
  expect(await alerts()).toEqual([])
  net.live.push('idle')
  expect(await alerts()).toEqual(['idle'])
})

/** A YouTube player that plays at once from 100 s, and moves when asked. */
const FAKE_YOUTUBE = `window.__players = []
window.YT = { Player: class {
  constructor(frame, options) {
    this.time = 100
    window.__players.push(this)
    setTimeout(() => { options.events.onReady(); options.events.onStateChange({ data: 1 }) }, 20)
  }
  seekTo(time) { this.time = time }
  getCurrentTime() { return this.time }
  getPlayerState() { return 1 } getVolume() { return 100 } isMuted() { return true }
  setVolume() {} mute() {} unMute() {} playVideo() {} pauseVideo() {} destroy() {}
} }
setTimeout(() => window.onYouTubeIframeAPIReady?.(), 20)`

test('the delays a link carries are given to the players', async ({ page }) => {
  await offline(page)
  await page.route('https://www.youtube.com/iframe_api', (route) =>
    route.fulfill({ status: 200, contentType: 'text/javascript', body: FAKE_YOUTUBE }),
  )
  // The script of the players comes after the page: until then there is none.
  const times = () =>
    page.evaluate(() => (window as unknown as { __players?: { time: number }[] }).__players?.map((p) => p.time) ?? [])
  await page.goto('/#s=ytl.jfKfPfyJRdk~d4.5+ytl.4xDzrJKXOOY')
  // Live: the delayed one goes back.
  await expect.poll(times).toEqual([95.5, 100])
  // Replays: one can't go before its start, so the other goes forward.
  await page.goto('about:blank')
  await page.goto('/#s=yt.jfKfPfyJRdk~d4.5+yt.4xDzrJKXOOY')
  await expect.poll(times).toEqual([100, 104.5])
  // A player that can't be moved isn't said to be late.
  await page.goto('about:blank')
  await page.goto('/#s=kk.one~d4.5')
  await expect(page.locator('[data-tile] iframe')).toHaveCount(1)
  await expect.poll(() => page.evaluate(() => (window as unknown as Regied).regie.session.tiles[0]?.delay)).toBe(0)
})

test.describe('from the keyboard', () => {
  test.beforeEach(async ({ page }) => {
    await offline(page)
    await page.goto('/#s=kk.one+kk.two')
    await expect(page.locator('[data-tile] iframe')).toHaveCount(2)
  })

  test('letting go of Alt in another window ends the listening', async ({ page }) => {
    const listening = () => page.evaluate(() => (window as unknown as Regied).regie.ui.listenId !== null)
    await page.locator('[data-tile]').nth(1).hover()
    await page.keyboard.down('Alt')
    expect(await listening()).toBe(true)
    await page.evaluate(() => window.dispatchEvent(new Event('blur')))
    expect(await listening()).toBe(false)
  })

  test('the shortcuts still work after a fader was moved', async ({ page }) => {
    await page.getByRole('slider', { name: 'Master' }).click()
    await page.keyboard.press('2')
    await expect(page.locator('[data-tile][data-tally="pgm"]')).toHaveAttribute('aria-label', /^2\./)
  })

  test('a shortcut acts on the stream that has the focus', async ({ page }) => {
    await page.locator('[data-tile]').nth(1).getByRole('button', { name: 'Remove', exact: true }).focus()
    await page.keyboard.press('m')
    const muted = await page.evaluate(() => (window as unknown as Regied).regie.session.tiles.map((tile) => tile.muted))
    expect(muted).toEqual([false, true])
  })

  test('the focus goes into a panel that opens, and back to its key', async ({ page }) => {
    const help = page.getByRole('button', { name: 'Help', exact: true })
    await help.focus()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('dialog')).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(help).toBeFocused()
  })
})

test.describe('on a phone', () => {
  test.use({ viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true })

  test('a panel leaves the wall its width, and fields don’t make the page zoom', async ({ page }) => {
    await offline(page)
    await page.goto('/#s=kk.one+kk.two')
    await openLibrary(page, 'Setups')
    const wall = await page.locator('main.wall').boundingBox()
    expect(wall?.width).toBe(360)
    expect(wall?.height).toBeGreaterThan(120)
    const size = await page.locator('#preset-name').evaluate((field) => getComputedStyle(field).fontSize)
    expect(Number.parseFloat(size)).toBeGreaterThanOrEqual(16)
  })
})

test('a Twitch channel is found by its name when Twitch refuses to search', async ({ page }) => {
  await offline(page)
  await page.route('https://gql.twitch.tv/**', (route) => {
    const { variables } = route.request().postDataJSON() as { variables: { q?: string } }
    if (variables.q === undefined) return route.fallback()
    const errors = [{ message: 'failed integrity check', extensions: { code: 'IntegrityCheckFailed' } }]
    const headers = { 'access-control-allow-origin': '*' }
    return route.fulfill({ status: 200, headers, json: { errors, data: { searchFor: null } } })
  })
  await page.goto('/#s=kk.one')
  await openLibrary(page, 'Find')
  await page.getByLabel('Search Twitch and Kick channels').fill('ZeratoR')
  await expect(page.getByText('Twitch no longer lets anyone search without an account.')).toBeVisible()
  await page.getByRole('button', { name: 'Add zerator', exact: true }).click()
  expect(await names(page)).toEqual(['one', 'zerator'])
})
