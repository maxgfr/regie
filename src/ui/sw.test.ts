import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

/** The service worker, run as the browser runs it, with a cache and a network held in memory. */

const SCOPE = 'https://regie.maxgfr.fr/'
const code = readFileSync(new URL('../../public/sw.js', import.meta.url), 'utf8')

type Handler = (event: unknown) => void
type Asked = string | URL | { url: string }

const pageOf = (version: string) =>
  `<link rel="stylesheet" href="./chunk-${version}css.css"><script type="module" src="./chunk-${version}.js"></script><link rel="icon" href="./icon.svg">`

function browser() {
  const stores = new Map<string, Map<string, Response>>()
  const keyOf = (asked: Asked) =>
    new URL(typeof asked === 'string' ? asked : 'url' in asked ? asked.url : asked.href, SCOPE).href
  const network = { files: new Map<string, string>(), down: false, hangs: false }
  const fetcher = async (asked: Asked): Promise<Response> => {
    if (network.hangs) return new Promise(() => undefined)
    if (network.down) throw new TypeError('Failed to fetch')
    const body = network.files.get(keyOf(asked))
    return body === undefined ? new Response('missing', { status: 404 }) : new Response(body)
  }
  const open = async (name: string) => {
    const store = stores.get(name) ?? new Map<string, Response>()
    stores.set(name, store)
    return {
      match: async (asked: Asked) => store.get(keyOf(asked))?.clone(),
      put: async (asked: Asked, response: Response) => void store.set(keyOf(asked), response),
      delete: async (asked: Asked) => store.delete(keyOf(asked)),
      keys: async () => [...store.keys()].map((url) => ({ url })),
    }
  }
  const caches = {
    open,
    keys: async () => [...stores.keys()],
    delete: async (name: string) => stores.delete(name),
    match: async (asked: Asked) => {
      for (const store of stores.values()) if (store.has(keyOf(asked))) return store.get(keyOf(asked))?.clone()
      return undefined
    },
  }
  const handlers = new Map<string, Handler>()
  const self = {
    location: new URL(`${SCOPE}sw.js`),
    registration: { scope: SCOPE },
    addEventListener: (type: string, handler: Handler) => handlers.set(type, handler),
    skipWaiting: () => undefined,
    clients: { claim: async () => undefined },
  }
  // The worker's own patience runs out at once here.
  const setTimeout = (run: () => void) => queueMicrotask(run)
  new Function('self', 'caches', 'fetch', 'setTimeout', code)(self, caches, fetcher, setTimeout)

  const fire = async (type: string, request?: { url: string; mode: string }) => {
    const waiting: unknown[] = []
    let answer: Promise<Response> | undefined
    handlers.get(type)?.({
      request: request && { method: 'GET', ...request },
      waitUntil: (work: unknown) => waiting.push(work),
      respondWith: (response: Promise<Response>) => {
        answer = response
      },
    })
    const stuck = Bun.sleep(50).then(() => undefined)
    const response = await Promise.race([answer?.catch(() => undefined), stuck])
    const text = response ? await response.text() : undefined
    if (!network.hangs) await Promise.all(waiting)
    // The writes the worker doesn't wait for.
    await Bun.sleep(1)
    return { text, handled: answer !== undefined }
  }
  return {
    network,
    stores,
    publish: (version: string) => {
      network.files.clear()
      network.files.set(SCOPE, pageOf(version))
      network.files.set(`${SCOPE}chunk-${version}.js`, `code ${version}`)
      network.files.set(`${SCOPE}chunk-${version}css.css`, `style ${version}`)
      network.files.set(`${SCOPE}icon.svg`, '<svg/>')
    },
    install: async () => {
      await fire('install')
      await fire('activate')
    },
    visit: () => fire('fetch', { url: SCOPE, mode: 'navigate' }),
    load: (path: string) => fire('fetch', { url: new URL(path, SCOPE).href, mode: 'cors' }),
  }
}

test('opens offline after a single visit', async () => {
  const b = browser()
  b.publish('one')
  // The first page loads without the worker, which is installed afterwards.
  await b.install()
  b.network.down = true
  expect((await b.visit()).text).toBe(pageOf('one'))
  expect((await b.load('./chunk-one.js')).text).toBe('code one')
})

test('shows the kept page when the network never answers', async () => {
  const b = browser()
  b.publish('one')
  await b.install()
  await b.visit()
  b.network.hangs = true
  expect((await b.visit()).text).toBe(pageOf('one'))
  // Nor does a file of that page, or the page stays blank until it comes.
  expect((await b.load('./icon.svg')).text).toBe('<svg/>')
})

test('never leaves a new page with the files of the old one', async () => {
  const b = browser()
  b.publish('one')
  await b.install()
  await b.visit()
  await b.load('./chunk-one.js')
  // The new page is out and its script isn't there yet.
  b.publish('two')
  b.network.files.delete(`${SCOPE}chunk-two.js`)
  await b.visit()
  b.network.down = true
  expect((await b.visit()).text).toBe(pageOf('one'))
  expect((await b.load('./chunk-one.js')).text).toBe('code one')
})

test('an update cut short does not cost the copy an earlier worker kept', async () => {
  const b = browser()
  b.stores.set(
    'regie-v3',
    new Map([
      [SCOPE, new Response(pageOf('one'))],
      [`${SCOPE}chunk-one.js`, new Response('code one')],
      [`${SCOPE}icon.svg`, new Response('<svg/>')],
    ]),
  )
  b.publish('two')
  b.network.files.delete(`${SCOPE}chunk-two.js`)
  await b.install()
  b.network.down = true
  expect((await b.visit()).text).toBe(pageOf('one'))
  expect((await b.load('./chunk-one.js')).text).toBe('code one')
  expect((await b.load('./icon.svg')).text).toBe('<svg/>')
  // Once the update is complete, the old copy goes.
  b.network.down = false
  b.publish('two')
  await b.visit()
  expect([...b.stores.keys()]).toEqual(['regie-v4'])
  expect((await b.visit()).text).toBe(pageOf('two'))
})

test('a complete update is used, and the old files are let go', async () => {
  const b = browser()
  b.publish('one')
  await b.install()
  await b.visit()
  b.publish('two')
  await b.visit()
  const kept = [...b.stores.values()].flatMap((store) => [...store.keys()])
  expect(kept).toContain(`${SCOPE}chunk-two.js`)
  expect(kept).not.toContain(`${SCOPE}chunk-one.js`)
})

test('the about pages and what search engines read come from the network, and are not kept', async () => {
  const b = browser()
  b.publish('one')
  // The real page names its about page and its own address: neither is a file it needs.
  const page = readFileSync(new URL('../../index.html', import.meta.url), 'utf8')
  for (const tag of [/<title>/g, /name="description"/g, /rel="canonical"/g, /"og:title"/g])
    expect(page.match(tag)).toHaveLength(1)
  const named = [...page.matchAll(/<(?:link rel="canonical"|a) [^>]*>/g)].map((match) => match[0]).join('')
  expect(named).toContain('./about/')
  b.network.files.set(SCOPE, pageOf('one') + named)
  await b.install()
  b.network.down = true
  expect((await b.visit()).text).toBe(pageOf('one') + named)
  for (const path of ['./about/', './about/fr/', './robots.txt', './sitemap.xml', './og.png'])
    expect((await b.load(path)).handled).toBe(false)
})

test('the move page is neither answered by the app nor kept in its place', async () => {
  const b = browser()
  b.publish('one')
  await b.install()
  expect((await b.load('./move.html')).handled).toBe(false)
})

test('the caches and pages of other sites are left alone', async () => {
  const b = browser()
  b.stores.set('cursus-v3', new Map([['https://maxgfr.github.io/cursus/', new Response('cursus')]]))
  b.stores.set('regie-v3', new Map())
  b.publish('one')
  await b.install()
  await b.visit()
  expect([...b.stores.keys()].sort()).toEqual(['cursus-v3', 'regie-v4'])
  expect((await b.load('https://maxgfr.github.io/cursus/app.js')).handled).toBe(false)
})
