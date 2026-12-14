/*
 * CLI Manager phone page — service worker. Shows the Mac's alerts (a session asks a
 * question, a turn ended) and opens that session's Chat when one is tapped: an open
 * page is told where to go, otherwise a new window opens there.
 *
 * Follows ovis public/sw.js (MIT, Copyright (c) 2026 devswha) — push → notification,
 * notificationclick → focus an open client or open one — plus a small cached offline
 * fallback page so a phone whose Mac is off can move to the next Mac in order.
 */
const CACHE_NAME = 'climanager-phone-v1'
const OFFLINE_URL = '/phone/offline.html'
const OFFLINE_ASSETS = [OFFLINE_URL, '/phone/offline.js', '/phone/icon-192.png']
const NAV_TIMEOUT_MS = 5000
const ASSET_TIMEOUT_MS = 1500

self.addEventListener('install', (event) => {
    event.waitUntil(
        caches
            .open(CACHE_NAME)
            .then((cache) => cache.addAll(OFFLINE_ASSETS))
            .catch(() => undefined)
            .then(() => self.skipWaiting())
    )
})

self.addEventListener('activate', (event) => {
    event.waitUntil(
        caches
            .keys()
            .then((keys) => Promise.all(keys.filter((key) => key !== CACHE_NAME).map((key) => caches.delete(key))))
            .catch(() => undefined)
            .then(() => self.clients.claim())
    )
})

function fetchNavigationOrOffline(request) {
    let timer = null
    const network = fetch(request).then((response) => {
        if (timer !== null) clearTimeout(timer)
        // tailscale serve answers 502–504 when the Mac is on but CLI Manager is closed
        if (response.status >= 502 && response.status <= 504) {
            return caches.match(OFFLINE_URL).then((cached) => cached || response)
        }
        return response
    })
    const timedOut = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
            caches
                .match(OFFLINE_URL)
                .then((cached) => {
                    // no offline page cached: keep waiting for the Mac rather than failing a slow but live load
                    if (cached) resolve(cached)
                })
                .catch(() => undefined)
        }, NAV_TIMEOUT_MS)
    })
    network.catch(() => undefined)
    return Promise.race([
        network.catch((error) => {
            if (timer !== null) clearTimeout(timer)
            return caches.match(OFFLINE_URL).then((cached) => {
                if (cached) return cached
                throw error
            })
        }),
        timedOut
    ])
}

function fetchAssetNetworkFirst(request, cacheKey) {
    let timer = null
    const network = fetch(request).then((response) => {
        if (timer !== null) clearTimeout(timer)
        if (response && response.ok) {
            const copy = typeof response.clone === 'function' ? response.clone() : response
            void caches
                .open(CACHE_NAME)
                .then((cache) => cache.put(cacheKey, copy))
                .catch(() => undefined)
            return response
        }
        return caches.match(cacheKey).then((cached) => cached || response)
    })
    const timedOut = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
            caches
                .match(cacheKey)
                .then((cached) => {
                    if (cached) resolve(cached)
                })
                .catch(() => undefined)
        }, ASSET_TIMEOUT_MS)
    })
    network.catch(() => undefined)
    return Promise.race([
        network.catch((error) => {
            if (timer !== null) clearTimeout(timer)
            return caches.match(cacheKey).then((cached) => {
                if (cached) return cached
                throw error
            })
        }),
        timedOut
    ])
}

self.addEventListener('fetch', (event) => {
    if (event.request.method !== 'GET') return
    const url = new URL(event.request.url)
    if (url.origin !== self.location.origin) return

    if (url.pathname === OFFLINE_URL || url.pathname === '/phone/offline.js' || (url.pathname === '/phone/icon-192.png' && url.search === '')) {
        event.respondWith(fetchAssetNetworkFirst(event.request, url.pathname))
        return
    }

    if (event.request.mode === 'navigate' && (url.pathname === '/' || url.pathname === '/index.html' || url.pathname === '/phone.html')) {
        event.respondWith(fetchNavigationOrOffline(event.request))
    }
})

self.addEventListener('push', (event) => {
    let payload = { title: 'CLI Manager', body: '', url: '/', tag: 'climanager' }
    try {
        payload = { ...payload, ...event.data.json() }
    } catch {
        // a push without JSON still shows something
    }
    event.waitUntil((async () => {
        const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
        // the page in front already shows it — but a test alert is asked for to be seen (G4)
        const inFront = windows.some((client) => client.focused && client.visibilityState === 'visible')
        if (inFront && payload.tag !== 'climanager-test') return
        await self.registration.showNotification(payload.title, {
            body: payload.body,
            tag: payload.tag,
            renotify: true,
            icon: '/phone/icon-192.png',
            badge: '/phone/icon-192.png',
            data: { url: payload.url }
        })
    })())
})

self.addEventListener('notificationclick', (event) => {
    event.notification.close()
    const target = new URL(event.notification.data?.url || '/', self.location.origin)
    if (target.origin !== self.location.origin) return
    event.waitUntil((async () => {
        const windows = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
        for (const client of windows) {
            if (new URL(client.url).origin !== self.location.origin) continue
            client.postMessage({ type: 'open', url: target.pathname + target.search })
            if ('focus' in client) return client.focus()
        }
        return self.clients.openWindow(target.href)
    })())
})
