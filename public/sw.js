// Offline shell: the page and its files are cached; streams always come from the network.
//
// A page and its files are kept together or not at all. The newest page is used once every file it names has
// arrived; until then, or when the network takes too long, the last complete one is.
const CACHE = 'regie-v4'
// Cache Storage belongs to the origin, which many apps shared before the site had its own domain: this worker
// only ever touches the caches named after this app.
const OURS = 'regie-'
/** How long a page may take before the kept one is shown instead. */
const PATIENCE = 3000

const SCOPE = self.registration.scope
/**
 * Not the app, so the network answers and nothing is kept: the page that copies the data of the site's old
 * address, the about pages, and what search engines and link previews read.
 */
const APART = /^(?:about(?:\/.*)?|move\.html|robots\.txt|sitemap\.xml|og\.png)$/
const isApart = (url) => APART.test(url.slice(SCOPE.length).split(/[?#]/)[0])
/** Bundled files carry a content hash in their name: the same address never changes. */
const isBundle = (url) => /\/chunk-[a-z0-9]+\.(js|css)$/.test(url)
/** Font files never change either. */
const isImmutable = (url) => isBundle(url) || url.endsWith('.woff2')

/**
 * What an earlier version of this worker kept, until this one has a page of its own: an update cut short must
 * not cost the copy that works.
 */
async function earlier(url) {
  for (const key of await caches.keys()) {
    if (!key.startsWith(OURS) || key === CACHE) continue
    const kept = await (await caches.open(key)).match(url)
    if (kept) return kept
  }
  return undefined
}

/** Keeps a page with every file it names. Throws, and keeps nothing of it, when one is missing. */
async function keep(response) {
  const cache = await caches.open(CACHE)
  const html = await response.clone().text()
  const before = await cache.match(SCOPE)
  if (before && (await before.text()) === html) return
  const files = [...html.matchAll(/\s(?:src|href)="([^"]+)"/g)]
    .map((match) => new URL(match[1], SCOPE).href)
    .filter((url) => url.startsWith(SCOPE) && url !== SCOPE && !isApart(url))
  await Promise.all(
    files.map(async (url) => {
      if (isImmutable(url) && (await cache.match(url))) return
      const file = await fetch(url)
      if (!file.ok) throw new Error(`${url}: ${file.status}`)
      await cache.put(url, file)
    }),
  )
  await cache.put(SCOPE, response)
  // What earlier versions left behind, only now that this one is complete.
  for (const request of await cache.keys()) {
    if (isBundle(request.url) && !files.includes(request.url)) await cache.delete(request)
  }
  for (const key of await caches.keys()) {
    if (key.startsWith(OURS) && key !== CACHE) await caches.delete(key)
  }
}

self.addEventListener('install', (event) => {
  self.skipWaiting()
  // The page of the first visit loaded before this worker: it is kept from here, so the second visit can be offline.
  event.waitUntil(
    fetch(SCOPE, { cache: 'no-cache' })
      .then((response) => (response.ok ? keep(response) : undefined))
      .catch(() => undefined),
  )
})
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()))

async function page(event) {
  const cache = await caches.open(CACHE)
  const kept = (await cache.match(SCOPE)) ?? (await earlier(SCOPE))
  const fresh = fetch(event.request).then(async (response) => {
    if (response.status >= 500 && kept) throw new Error(String(response.status))
    if (!response.ok) return response
    const stored = keep(response.clone())
    // With nothing to fall back on, the page doesn't wait for its own files.
    if (kept) await stored
    else event.waitUntil(stored.catch(() => undefined))
    return response
  })
  event.waitUntil(fresh.catch(() => undefined))
  if (!kept) return fresh
  const patience = new Promise((resolve) => setTimeout(() => resolve(kept.clone()), PATIENCE))
  return Promise.race([fresh.catch(() => kept.clone()), patience])
}

async function file(event) {
  const { request } = event
  const cache = await caches.open(CACHE)
  const kept = (await cache.match(request.url)) ?? (await earlier(request.url))
  if (kept && isImmutable(request.url)) return kept
  const fresh = fetch(request).then((response) => {
    if (response.ok) event.waitUntil(cache.put(request.url, response.clone()))
    return response
  })
  if (!kept) return fresh.catch(() => Response.error())
  // The page draws nothing before its font list: the one kept with it is used at once, and refreshed behind.
  event.waitUntil(fresh.catch(() => undefined))
  return kept
}

self.addEventListener('fetch', (event) => {
  const { request } = event
  if (request.method !== 'GET' || !request.url.startsWith(SCOPE) || isApart(request.url)) return
  event.respondWith(request.mode === 'navigate' ? page(event) : file(event))
})
