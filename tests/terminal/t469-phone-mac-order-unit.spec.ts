import { test, expect } from '@playwright/test'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import { parseTailscaleMacPeers } from '../../src/main/phone/phoneAccess'
import { currentMacDisplayName, macsForPhoneMe, normalizePhoneMacUrl, resolvePhoneMacOrder, sanitizeSavedMacOrder } from '../../src/main/phone/phoneMacOrder'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import { docContentSecurityPolicy } from '../../src/main/phone/phoneDoc'
import { PhonePush } from '../../src/main/phone/PhonePush'
import { PhoneServer } from '../../src/main/phone/PhoneServer'
import { TailscaleStatus } from '../../src/main/phone/tailscaleStatus'
import { candidateFallbackMacs, fallbackTargetUrl, isAllowedPhoneMacUrl, PHONE_MACS_STORAGE_KEY, pickFirstReachableMac, readStoredPhoneMacs, writeStoredPhoneMacs } from '../../src/renderer/src/phone/macFallback'
import type { PhoneMac } from '../../src/shared/phone'

test.describe('T469 phone Mac order unit', () => {
    test('parseTailscaleMacPeers picks self and same-user untagged macOS peers only (including >2^53 UserID)', () => {
        // Tailscale user IDs exceed Number.MAX_SAFE_INTEGER; the last digit differs only as a string.
        const raw = `{
            "BackendState": "Running",
            "Self": {
                "UserID": 15633668397603135,
                "HostName": "MacBook\\u00a0Pro (3)",
                "DNSName": "macbook-pro-3.taile83671.ts.net.",
                "OS": "macOS",
                "Online": true
            },
            "Peer": {
                "k1": {
                    "UserID": 15633668397603135,
                    "HostName": "정경훈의 Mac\\u00a0mini",
                    "DNSName": "macmini-1.taile83671.ts.net.",
                    "OS": "macOS",
                    "Online": true
                },
                "k2": {
                    "UserID": 15633668397603135,
                    "HostName": "",
                    "DNSName": "alpha-mac.taile83671.ts.net.",
                    "OS": "macOS",
                    "Online": false
                },
                "k3": {
                    "UserID": 15633668397603136,
                    "HostName": "Teammate Mac",
                    "DNSName": "teammate.taile83671.ts.net.",
                    "OS": "macOS",
                    "Online": true
                },
                "k4": {
                    "UserID": 15633668397603135,
                    "HostName": "My iPhone",
                    "DNSName": "iphone.taile83671.ts.net.",
                    "OS": "iOS",
                    "Online": true
                },
                "k5": {
                    "UserID": 15633668397603135,
                    "HostName": "Tagged Mini",
                    "DNSName": "tagged-mini.taile83671.ts.net.",
                    "OS": "macOS",
                    "Tags": ["tag:office"],
                    "Online": true
                },
                "k6": {
                    "UserID": 15633668397603135,
                    "HostName": "Shared Mac",
                    "DNSName": "shared-mac.taile83671.ts.net.",
                    "OS": "macOS",
                    "ShareeNode": true,
                    "Online": true
                },
                "k7": {
                    "UserID": 15633668397603135,
                    "HostName": "Dup Self",
                    "DNSName": "macbook-pro-3.taile83671.ts.net.",
                    "OS": "macOS",
                    "Online": true
                }
            }
        }`

        const parsed = parseTailscaleMacPeers(raw)
        expect(parsed.self).toEqual({
            name: 'MacBook Pro (3)',
            url: 'https://macbook-pro-3.taile83671.ts.net/',
            dnsName: 'macbook-pro-3.taile83671.ts.net',
            online: true
        })
        expect(parsed.peers).toEqual([
            { name: 'alpha-mac', url: 'https://alpha-mac.taile83671.ts.net/', dnsName: 'alpha-mac.taile83671.ts.net', online: false },
            { name: '정경훈의 Mac mini', url: 'https://macmini-1.taile83671.ts.net/', dnsName: 'macmini-1.taile83671.ts.net', online: true }
        ])

        const taggedSelf = parseTailscaleMacPeers(JSON.stringify({
            Self: { UserID: 42, Tags: ['tag:office'], HostName: 'Office', DNSName: 'office.ts.net.', OS: 'macOS' },
            Peer: { p1: { UserID: 42, HostName: 'Mini', DNSName: 'mini.ts.net.', OS: 'macOS' } }
        }))
        expect(taggedSelf.self?.url).toBe('https://office.ts.net/')
        expect(taggedSelf.peers).toEqual([])
        expect(parseTailscaleMacPeers(null)).toEqual({ self: null, peers: [] })
        expect(parseTailscaleMacPeers('{bad')).toEqual({ self: null, peers: [] })
    })

    test('normalizePhoneMacUrl and sanitizeSavedMacOrder reject unsafe URLs and defend malformed input', () => {
        expect(normalizePhoneMacUrl('https://macmini-1.taile83671.ts.net/foo?x=1#y')).toBe('https://macmini-1.taile83671.ts.net/')
        // review: a tailnet IP is refused — the page's img-src allows *.ts.net only, so it could never be probed
        expect(normalizePhoneMacUrl('https://100.101.102.103/')).toBeNull()
        for (const lookalike of ['https://x.ts.net.evil.com/', 'https://evilts.net/', 'https://192.168.1.1/', 'http://macbook.taile83671.ts.net/', 'https://user@macbook.taile83671.ts.net/']) {
            expect(normalizePhoneMacUrl(lookalike), lookalike).toBeNull()
            expect(isAllowedPhoneMacUrl(lookalike), lookalike).toBeNull()
        }
        // control: the real form passes both
        expect(normalizePhoneMacUrl('https://macmini-1.taile83671.ts.net/')).toBe('https://macmini-1.taile83671.ts.net/')
        expect(isAllowedPhoneMacUrl('https://macmini-1.taile83671.ts.net/')).toBe('https://macmini-1.taile83671.ts.net/')
        expect(normalizePhoneMacUrl('http://127.0.0.1:47830/abc')).toBe('http://127.0.0.1:47830/')
        expect(normalizePhoneMacUrl('http://localhost:47831')).toBe('http://localhost:47831/')

        expect(normalizePhoneMacUrl('http://macmini-1.taile83671.ts.net/')).toBeNull()
        expect(normalizePhoneMacUrl('https://evil.example/')).toBeNull()
        expect(normalizePhoneMacUrl('javascript:alert(1)')).toBeNull()
        expect(normalizePhoneMacUrl('data:text/html,hi')).toBeNull()
        expect(normalizePhoneMacUrl('https://user:pass@mac.ts.net/')).toBeNull()
        expect(normalizePhoneMacUrl('')).toBeNull()
        expect(normalizePhoneMacUrl(123)).toBeNull()

        expect(sanitizeSavedMacOrder('not-an-array')).toEqual([])
        expect(sanitizeSavedMacOrder([
            null,
            { url: 'javascript:alert(1)', name: 'bad', enabled: true },
            { url: 'https://macmini-1.taile83671.ts.net/path', name: '  Mac\u00a0mini  ', enabled: false },
            { url: 'https://macmini-1.taile83671.ts.net/', name: 'Duplicate', enabled: true },
            { url: 'https://studio.taile83671.ts.net/', name: '' }
        ])).toEqual([
            { url: 'https://macmini-1.taile83671.ts.net/', name: 'Mac mini', enabled: false },
            { url: 'https://studio.taile83671.ts.net/', name: 'studio', enabled: true }
        ])
    })

    test('resolvePhoneMacOrder merges defaults, saved order, disabled flags, and new peers', () => {
        const discovered = {
            self: { name: 'MacBook', url: 'https://macbook.taile83671.ts.net/', dnsName: 'macbook.taile83671.ts.net', online: true },
            peers: [
                { name: 'Mac mini', url: 'https://macmini-1.taile83671.ts.net/', dnsName: 'macmini-1.taile83671.ts.net', online: true },
                { name: 'Mac Studio', url: 'https://studio.taile83671.ts.net/', dnsName: 'studio.taile83671.ts.net', online: false }
            ]
        }

        const defaults = resolvePhoneMacOrder(undefined, discovered)
        expect(defaults.map((m) => [m.name, m.self, m.enabled])).toEqual([
            ['MacBook', true, true],
            ['Mac mini', false, true],
            ['Mac Studio', false, true]
        ])

        const merged = resolvePhoneMacOrder(
            [
                { url: 'https://macmini-1.taile83671.ts.net/', name: 'Old Mini Name', enabled: true },
                { url: 'https://macbook.taile83671.ts.net/', name: 'MacBook', enabled: true },
                { url: 'http://localhost:47831/', name: 'Local Test', enabled: false }
            ],
            discovered
        )
        expect(merged.map((m) => ({ url: m.url, name: m.name, self: m.self, enabled: m.enabled, fromTailscale: m.fromTailscale }))).toEqual([
            { url: 'https://macmini-1.taile83671.ts.net/', name: 'Mac mini', self: false, enabled: true, fromTailscale: true },
            { url: 'https://macbook.taile83671.ts.net/', name: 'MacBook', self: true, enabled: true, fromTailscale: true },
            { url: 'http://localhost:47831/', name: 'Local Test', self: false, enabled: false, fromTailscale: false },
            { url: 'https://studio.taile83671.ts.net/', name: 'Mac Studio', self: false, enabled: true, fromTailscale: true }
        ])

        expect(macsForPhoneMe(merged)).toEqual([
            { name: 'Mac mini', url: 'https://macmini-1.taile83671.ts.net/' },
            { name: 'MacBook', url: 'https://macbook.taile83671.ts.net/', self: true },
            { name: 'Mac Studio', url: 'https://studio.taile83671.ts.net/' }
        ])

        expect(currentMacDisplayName(discovered.self, 'MacBook.local')).toBe('MacBook')
        expect(currentMacDisplayName(null, 'MacBook.local')).toBe('MacBook')
        expect(currentMacDisplayName(null, '   ')).toBe('This Mac')
    })

    test('phone fallback helpers validate URLs, filter current origin, preserve route, and honor priority order', async () => {
        expect(isAllowedPhoneMacUrl('https://macmini-1.taile83671.ts.net/')).toBe('https://macmini-1.taile83671.ts.net/')
        expect(isAllowedPhoneMacUrl('http://localhost:47831/')).toBe('http://localhost:47831/')
        expect(isAllowedPhoneMacUrl('http://macmini-1.taile83671.ts.net/')).toBeNull()
        expect(isAllowedPhoneMacUrl('https://evil.example/')).toBeNull()
        expect(isAllowedPhoneMacUrl('javascript:alert(1)')).toBeNull()

        const bag = new Map<string, string>()
        const storage = {
            getItem: (k: string) => bag.get(k) ?? null,
            setItem: (k: string, v: string) => void bag.set(k, v)
        }
        writeStoredPhoneMacs(storage, 'MacBook', [
            { name: 'MacBook', url: 'https://macbook.taile83671.ts.net/', self: true },
            { name: 'Bad', url: 'javascript:alert(1)' },
            { name: 'Mac mini', url: 'https://macmini-1.taile83671.ts.net/' }
        ])
        expect(readStoredPhoneMacs(storage)).toEqual({
            currentName: 'MacBook',
            macs: [
                { name: 'MacBook', url: 'https://macbook.taile83671.ts.net/', self: true },
                { name: 'Mac mini', url: 'https://macmini-1.taile83671.ts.net/' }
            ]
        })

        bag.set(PHONE_MACS_STORAGE_KEY, '{broken json')
        expect(readStoredPhoneMacs(storage)).toEqual({ currentName: null, macs: [] })

        const list: PhoneMac[] = [
            { name: 'MacBook', url: 'https://macbook.taile83671.ts.net/', self: true },
            { name: 'Mini 1', url: 'https://macmini-1.taile83671.ts.net/' },
            { name: 'Mini 2', url: 'https://macmini-2.taile83671.ts.net/' }
        ]
        expect(candidateFallbackMacs(list, 'https://macbook.taile83671.ts.net')).toEqual([
            { name: 'Mini 1', url: 'https://macmini-1.taile83671.ts.net/' },
            { name: 'Mini 2', url: 'https://macmini-2.taile83671.ts.net/' }
        ])
        // review: a page opened over USB (loopback origin) still leaves out its own Mac, marked self
        expect(candidateFallbackMacs(list, 'http://127.0.0.1:47830').map((m) => m.name)).toEqual(['Mini 1', 'Mini 2'])

        expect(fallbackTargetUrl('https://macmini-1.taile83671.ts.net/', '?session=s1&view=chat&other=drop')).toBe(
            'https://macmini-1.taile83671.ts.net/?session=s1&view=chat'
        )
        expect(fallbackTargetUrl('https://macmini-1.taile83671.ts.net/', '')).toBe('https://macmini-1.taile83671.ts.net/')
        expect(fallbackTargetUrl('javascript:alert(1)', '?session=s1')).toBe('')

        // Priority order wins even when a lower-priority Mac answers faster
        const picked1 = await pickFirstReachableMac(
            [
                { name: 'First', url: 'https://first.taile83671.ts.net/' },
                { name: 'Second', url: 'https://second.taile83671.ts.net/' }
            ],
            async (mac) => {
                await new Promise((r) => setTimeout(r, mac.name === 'First' ? 40 : 5))
                return true
            }
        )
        expect(picked1?.name).toBe('First')

        // Failing first Mac falls through to second without waiting for a slow third
        const started = Date.now()
        const picked2 = await pickFirstReachableMac(
            [
                { name: 'Down', url: 'https://down.taile83671.ts.net/' },
                { name: 'Up', url: 'https://up.taile83671.ts.net/' },
                { name: 'Slow', url: 'https://slow.taile83671.ts.net/' }
            ],
            async (mac) => {
                if (mac.name === 'Down') throw new Error('offline')
                if (mac.name === 'Up') return true
                await new Promise((r) => setTimeout(r, 2000))
                return true
            }
        )
        expect(picked2?.name).toBe('Up')
        expect(Date.now() - started).toBeLessThan(500)

        expect(await pickFirstReachableMac([{ name: 'Down', url: 'https://down.taile83671.ts.net/' }], async () => false)).toBeNull()
        expect(await pickFirstReachableMac([], async () => true)).toBeNull()
    })

    test('sw.js caches offline assets, prunes old caches, and falls back on navigation error or 502 only', async () => {
        const code = fs.readFileSync(path.join(__dirname, '../../src/renderer/public/phone/sw.js'), 'utf8')
        const handlers = new Map<string, (event: any) => void>()
        const cacheStore = new Map<string, Map<string, unknown>>([['climanager-phone-v0', new Map()]])
        let skipped = false
        let claimed = false

        const fakeCaches = {
            open: async (name: string) => {
                if (!cacheStore.has(name)) cacheStore.set(name, new Map())
                const map = cacheStore.get(name)!
                return {
                    addAll: async (urls: string[]) => {
                        for (const u of urls) map.set(u, { cached: u, status: 200, ok: true })
                    },
                    put: async (key: string, value: unknown) => {
                        map.set(key, value)
                    }
                }
            },
            keys: async () => [...cacheStore.keys()],
            delete: async (name: string) => cacheStore.delete(name),
            match: async (key: string) => {
                for (const map of cacheStore.values()) {
                    if (map.has(key)) return map.get(key)
                }
                return undefined
            }
        }

        let nextFetch: (req: any) => Promise<any> = async () => ({ status: 200, live: true })
        const fakeSelf = {
            addEventListener: (type: string, handler: (event: any) => void) => handlers.set(type, handler),
            skipWaiting: () => {
                skipped = true
            },
            clients: {
                claim: async () => {
                    claimed = true
                },
                matchAll: async () => []
            },
            registration: { showNotification: async () => undefined },
            location: { origin: 'https://macbook.taile83671.ts.net' }
        }

        new Function('self', 'caches', 'fetch', code)(fakeSelf, fakeCaches, (req: any) => nextFetch(req))

        let installDone: Promise<unknown> = Promise.resolve()
        handlers.get('install')!({ waitUntil: (p: Promise<unknown>) => (installDone = p) })
        await installDone
        expect(skipped).toBe(true)
        expect([...cacheStore.get('climanager-phone-v1')!.keys()]).toEqual(['/phone/offline.html', '/phone/offline.js', '/phone/icon-192.png'])

        let activateDone: Promise<unknown> = Promise.resolve()
        handlers.get('activate')!({ waitUntil: (p: Promise<unknown>) => (activateDone = p) })
        await activateDone
        expect(claimed).toBe(true)
        expect(cacheStore.has('climanager-phone-v0')).toBe(false)
        expect(cacheStore.has('climanager-phone-v1')).toBe(true)

        const dispatchFetch = async (request: { method: string; mode: string; url: string }) => {
            let responded: Promise<any> | null = null
            handlers.get('fetch')!({ request, respondWith: (p: Promise<any>) => (responded = p) })
            return responded ? await responded : null
        }

        // Main-page navigation online → live response
        nextFetch = async () => ({ status: 200, live: true })
        expect(await dispatchFetch({ method: 'GET', mode: 'navigate', url: 'https://macbook.taile83671.ts.net/' })).toEqual({ status: 200, live: true })

        // Main-page navigation network failure → cached offline page
        nextFetch = async () => {
            throw new Error('ECONNREFUSED')
        }
        expect(await dispatchFetch({ method: 'GET', mode: 'navigate', url: 'https://macbook.taile83671.ts.net/?session=abc' })).toEqual({
            cached: '/phone/offline.html',
            status: 200,
            ok: true
        })

        // Main-page navigation HTTP 502 (tailscale serve up, CLI Manager closed) → cached offline page
        nextFetch = async () => ({ status: 502, ok: false })
        expect(await dispatchFetch({ method: 'GET', mode: 'navigate', url: 'https://macbook.taile83671.ts.net/' })).toEqual({
            cached: '/phone/offline.html',
            status: 200,
            ok: true
        })

        // Sandboxed /doc/ frame navigation, /api/, and cross-origin probes are NOT intercepted
        expect(await dispatchFetch({ method: 'GET', mode: 'navigate', url: 'https://macbook.taile83671.ts.net/doc/tok/report.html' })).toBeNull()
        expect(await dispatchFetch({ method: 'GET', mode: 'cors', url: 'https://macbook.taile83671.ts.net/api/phone/me' })).toBeNull()
        expect(await dispatchFetch({ method: 'GET', mode: 'no-cors', url: 'https://macmini-1.taile83671.ts.net/phone/icon-192.png?t=1' })).toBeNull()

        // /phone/offline.js is network-first and updates cache via cache.put when online; falls back to cache on error or 502
        const freshAsset = { status: 200, ok: true, version: 2, clone: () => ({ status: 200, ok: true, version: 2 }) }
        nextFetch = async () => freshAsset
        expect(await dispatchFetch({ method: 'GET', mode: 'no-cors', url: 'https://macbook.taile83671.ts.net/phone/offline.js' })).toBe(freshAsset)
        await new Promise((r) => setTimeout(r, 10))
        expect(cacheStore.get('climanager-phone-v1')!.get('/phone/offline.js')).toEqual({ status: 200, ok: true, version: 2 })

        nextFetch = async () => {
            throw new Error('ECONNREFUSED')
        }
        expect(await dispatchFetch({ method: 'GET', mode: 'no-cors', url: 'https://macbook.taile83671.ts.net/phone/offline.js' })).toEqual({
            status: 200,
            ok: true,
            version: 2
        })

        nextFetch = async () => ({ status: 502, ok: false })
        expect(await dispatchFetch({ method: 'GET', mode: 'no-cors', url: 'https://macbook.taile83671.ts.net/phone/offline.js' })).toEqual({
            status: 200,
            ok: true,
            version: 2
        })

        // review: 503 and 504 are the same «Mac on, app gone» answers; 404 and 500 come from the app and pass through
        for (const status of [503, 504]) {
            nextFetch = async () => ({ status, ok: false })
            expect(await dispatchFetch({ method: 'GET', mode: 'navigate', url: 'https://macbook.taile83671.ts.net/' })).toEqual({ cached: '/phone/offline.html', status: 200, ok: true })
        }
        for (const status of [404, 500]) {
            nextFetch = async () => ({ status, ok: false, live: true })
            expect(await dispatchFetch({ method: 'GET', mode: 'navigate', url: 'https://macbook.taile83671.ts.net/' })).toEqual({ status, ok: false, live: true })
        }
        expect(await dispatchFetch({ method: 'POST', mode: 'navigate', url: 'https://macbook.taile83671.ts.net/' })).toBeNull()
        expect(await dispatchFetch({ method: 'GET', mode: 'navigate', url: 'https://macbook.taile83671.ts.net/phone.html' })).not.toBeNull()

        // review: a Mac that is slow but live (6 s) with no offline page cached is waited for, not failed at 5 s
        const slowLive = { status: 200, live: true, slow: true }
        nextFetch = () => new Promise((resolve) => setTimeout(() => resolve(slowLive), 6_000))
        cacheStore.clear()
        expect(await dispatchFetch({ method: 'GET', mode: 'navigate', url: 'https://macbook.taile83671.ts.net/' })).toBe(slowLive)
        // and with the offline page cached, a hung load is answered with it after the 5 s wait
        cacheStore.set('climanager-phone-v1', new Map([['/phone/offline.html', { cached: '/phone/offline.html', status: 200, ok: true }]]))
        nextFetch = () => new Promise(() => undefined)
        const started = Date.now()
        expect(await dispatchFetch({ method: 'GET', mode: 'navigate', url: 'https://macbook.taile83671.ts.net/' })).toEqual({ cached: '/phone/offline.html', status: 200, ok: true })
        expect(Date.now() - started).toBeGreaterThanOrEqual(4_900)
    })

    test('offline.js probes self in saved order, retries self once via sessionStorage, stops loop on second try, and fails over when self is down', async () => {
        const code = fs.readFileSync(path.join(__dirname, '../../src/renderer/public/phone/offline.js'), 'utf8')
        const selfUrl = 'https://macbook.taile83671.ts.net/'
        const miniUrl = 'https://macmini-1.taile83671.ts.net/'

        async function runOffline(opts: {
            aliveOrigins: string[]
            retriedBefore?: boolean
            macs?: Array<{ name: string; url: string }>
            search?: string
        }) {
            const localMap = new Map<string, string>([
                [
                    PHONE_MACS_STORAGE_KEY,
                    JSON.stringify({
                        currentName: 'MacBook',
                        macs: opts.macs ?? [
                            { name: 'MacBook', url: selfUrl },
                            { name: 'Mac mini', url: miniUrl }
                        ]
                    })
                ]
            ])
            const sessionMap = new Map<string, string>(
                opts.retriedBefore ? [['climanager-phone-offline-self-retried', '1']] : []
            )
            const makeEl = (tag = 'div') => {
                const el: any = {
                    tag,
                    _text: '',
                    get textContent() {
                        return this._text
                    },
                    set textContent(value: string) {
                        this._text = value
                        if (value === '') this.children = []
                    },
                    className: '',
                    href: '',
                    children: [] as any[],
                    attrs: {} as Record<string, string>,
                    appendChild(child: any) {
                        this.children.push(child)
                    },
                    setAttribute(k: string, v: string) {
                        this.attrs[k] = v
                    },
                    addEventListener: () => undefined
                }
                return el
            }
            const elements: Record<string, any> = {
                title: makeEl('h1'),
                status: makeEl('p'),
                macs: makeEl('div'),
                retry: makeEl('button')
            }
            const actions: string[] = []
            const fakeWindow = {
                location: {
                    origin: 'https://macbook.taile83671.ts.net',
                    hostname: 'macbook.taile83671.ts.net',
                    href: selfUrl + (opts.search ?? ''),
                    search: opts.search ?? '',
                    replace: (url: string) => actions.push(`replace:${url}`),
                    reload: () => actions.push('reload')
                },
                localStorage: {
                    getItem: (k: string) => localMap.get(k) ?? null,
                    setItem: (k: string, v: string) => void localMap.set(k, v)
                },
                sessionStorage: {
                    getItem: (k: string) => sessionMap.get(k) ?? null,
                    setItem: (k: string, v: string) => void sessionMap.set(k, v),
                    removeItem: (k: string) => void sessionMap.delete(k)
                },
                setTimeout,
                clearTimeout,
                addEventListener: () => undefined
            }
            const fakeDocument = {
                visibilityState: 'visible',
                getElementById: (id: string) => elements[id] ?? null,
                createElement: (tag: string) => makeEl(tag),
                addEventListener: () => undefined
            }
            class FakeImage {
                onload: (() => void) | null = null
                onerror: (() => void) | null = null
                naturalWidth = 0
                set src(value: string) {
                    if (!value) return
                    const origin = new URL(value).origin
                    const ok = opts.aliveOrigins.includes(origin)
                    setTimeout(() => {
                        if (ok) {
                            this.naturalWidth = 192
                            this.onload?.()
                        } else {
                            this.onerror?.()
                        }
                    }, 5)
                }
            }

            new Function('window', 'document', 'Image', code)(fakeWindow, fakeDocument, FakeImage)
            await new Promise((r) => setTimeout(r, 40))
            return {
                actions,
                status: elements.status.textContent as string,
                links: elements.macs.children.map((c: any) => c.href as string),
                retriedFlag: sessionMap.get('climanager-phone-offline-self-retried') ?? null
            }
        }

        // 1. Slow LTE triggered SW timeout while MacBook is still alive: self is #1 and answers → reloads MacBook once
        const firstSelf = await runOffline({ aliveOrigins: ['https://macbook.taile83671.ts.net', 'https://macmini-1.taile83671.ts.net'] })
        expect(firstSelf.actions).toEqual(['reload'])
        expect(firstSelf.retriedFlag).toBe('1')

        // 2. Second time self answers with sessionStorage flag already set → no loop, shows list instead
        const secondSelf = await runOffline({
            aliveOrigins: ['https://macbook.taile83671.ts.net', 'https://macmini-1.taile83671.ts.net'],
            retriedBefore: true
        })
        expect(secondSelf.actions).toEqual([])
        expect(secondSelf.links).toEqual([selfUrl, miniUrl])
        expect(secondSelf.status).toContain('MacBook answered')

        // 3. MacBook is actually down while Mac mini answers → redirects to Mac mini and clears retry flag
        const failover = await runOffline({
            aliveOrigins: ['https://macmini-1.taile83671.ts.net'],
            retriedBefore: true
        })
        expect(failover.actions).toEqual([`replace:${miniUrl}?hop=1`])
        expect(failover.retriedFlag).toBeNull()

        // review: the session and a known view go along; another view does not; links the person taps carry no hop mark
        const withSession = await runOffline({ aliveOrigins: ['https://macmini-1.taile83671.ts.net'], search: '?session=s-1&view=chat' })
        expect(withSession.actions).toEqual([`replace:${miniUrl}?session=s-1&view=chat&hop=1`])
        expect(withSession.links).toEqual([`${selfUrl}?session=s-1&view=chat`, `${miniUrl}?session=s-1&view=chat`])
        const oddView = await runOffline({ aliveOrigins: ['https://macmini-1.taile83671.ts.net'], search: '?session=s-1&view=evil' })
        expect(oddView.actions).toEqual([`replace:${miniUrl}?session=s-1&hop=1`])

        // review: a page reached by an automatic hop does not hop on (two slow Macs listing each other first would bounce)
        const afterHop = await runOffline({ aliveOrigins: ['https://macmini-1.taile83671.ts.net'], search: '?hop=1' })
        expect(afterHop.actions).toEqual([])
        expect(afterHop.status).toContain('Mac mini answers')
        // control: the same page without the mark does move
        expect(failover.actions.length).toBe(1)

        // nothing answers: the list stays with a reason, no move
        const none = await runOffline({ aliveOrigins: [] })
        expect(none.actions).toEqual([])
        expect(none.status).toContain('None of your Macs answered')
    })

    test('PhoneServer omits macs from unauthenticated /me and serves offline assets with safe CSP', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t469-'))
        const staticDir = path.join(dir, 'static')
        fs.mkdirSync(path.join(staticDir, 'phone'), { recursive: true })
        fs.writeFileSync(path.join(staticDir, 'phone.html'), '<!doctype html><p>phone</p>')
        fs.writeFileSync(path.join(staticDir, 'phone/offline.html'), fs.readFileSync(path.join(__dirname, '../../src/renderer/public/phone/offline.html')))
        fs.writeFileSync(path.join(staticDir, 'phone/offline.js'), fs.readFileSync(path.join(__dirname, '../../src/renderer/public/phone/offline.js')))
        const statusFile = path.join(dir, 'ts.json')
        fs.writeFileSync(statusFile, JSON.stringify({
            BackendState: 'Running',
            Self: { UserID: 42, HostName: 'MacBook', DNSName: 'macbook.taile83671.ts.net.', OS: 'macOS' },
            User: { '42': { LoginName: 'owner@example.com' } },
            Peer: {
                p1: { UserID: 42, HostName: 'Mac mini', DNSName: 'macmini-1.taile83671.ts.net.', OS: 'macOS', Online: true }
            }
        }))
        const prevUserData = process.env.CLIMANGER_TEST_USERDATA
        const prevStatus = process.env.CLIMANAGER_PHONE_TAILSCALE_STATUS
        process.env.CLIMANGER_TEST_USERDATA = dir
        process.env.CLIMANAGER_PHONE_TAILSCALE_STATUS = statusFile

        const devices = new PhoneDevices(path.join(dir, 'devices.json'))
        const push = new PhonePush({ keysFile: path.join(dir, 'vapid.json'), subscriptionsFile: path.join(dir, 'push.json'), macInUse: () => false, session: () => null })
        const tailscale = new TailscaleStatus()
        let orderMode: 'known' | 'unknown' | 'none' = 'known'
        const server = new PhoneServer({
            devices,
            push,
            tailscale,
            staticDir,
            onStateChange: () => undefined,
            statusPoller: { start: () => undefined, stop: () => undefined },
            listSessions: () => ({ sessions: [], sessionFolders: [] }),
            sessionExists: () => false,
            conversation: {} as any,
            saveAttachment: () => { throw new Error('unused') },
            maskLine: (s) => s,
            maskLines: (s) => s,
            recordPhoneInput: () => undefined,
            terminals: {} as any,
            subscribeConversation: () => () => undefined,
            macOrder: () => {
                const ts = tailscale.peek()
                const items = resolvePhoneMacOrder(undefined, { self: ts?.selfMac ?? null, peers: ts?.peers ?? [] })
                const enabled = orderMode === 'unknown' ? null : orderMode === 'none' ? [] : macsForPhoneMe(items)
                return { macName: currentMacDisplayName(ts?.selfMac ?? null, 'MacBook'), items, enabled }
            }
        })

        try {
            const state = await server.apply({ enabled: true, port: 0 })
            expect(state.running).toBe(true)
            const base = state.localUrl!.replace(/\/$/, '')

            // Unauthenticated /me leaks zero Mac names or URLs
            const anon = await (await fetch(`${base}/api/phone/me`)).json()
            expect(anon).toEqual({ access: 'none', reason: 'pairing_required' })
            expect('macs' in anon).toBe(false)
            expect('macName' in anon).toBe(false)

            // Authenticated /me includes macName and ordered enabled macs
            const ownerRes = await fetch(`${base}/api/phone/me`, {
                headers: { 'Tailscale-User-Login': 'owner@example.com', 'X-Forwarded-For': '100.101.102.103' }
            })
            const ownerMe = await ownerRes.json()
            expect(ownerMe.access).toBe('full')
            expect(ownerMe.macName).toBe('MacBook')
            expect(ownerMe.macs).toEqual([
                { name: 'MacBook', url: 'https://macbook.taile83671.ts.net/', self: true },
                { name: 'Mac mini', url: 'https://macmini-1.taile83671.ts.net/' }
            ])

            // Codex review: «not known yet» leaves macs out (the phone keeps its list); «all turned off» sends [] (the phone drops it)
            const owner = { 'Tailscale-User-Login': 'owner@example.com', 'X-Forwarded-For': '100.101.102.103' }
            orderMode = 'unknown'
            const unknownMe = await (await fetch(`${base}/api/phone/me`, { headers: owner })).json()
            expect(unknownMe.access).toBe('full')
            expect('macs' in unknownMe).toBe(false)
            orderMode = 'none'
            expect((await (await fetch(`${base}/api/phone/me`, { headers: owner })).json()).macs).toEqual([])
            orderMode = 'known'

            // Offline static files served with tight CSP (connect-src 'self', img-src allows *.ts.net)
            const offlineHtml = await fetch(`${base}/phone/offline.html`)
            expect(offlineHtml.status).toBe(200)
            const directives = (header: string | null): Record<string, string> =>
                Object.fromEntries((header ?? '').split(';').map((part) => part.trim()).filter(Boolean).map((part) => {
                    const [name, ...values] = part.split(/\s+/)
                    return [name, values.join(' ')]
                }))
            // review: per directive, on both pages — only img-src widens, and only to *.ts.net (plus loopback when served on loopback)
            const pageCsp = directives((await fetch(`${base}/`)).headers.get('content-security-policy'))
            const csp = directives(offlineHtml.headers.get('content-security-policy'))
            for (const each of [pageCsp, csp]) {
                expect(each['connect-src']).toBe("'self'")
                expect(each['script-src']).toBe("'self'")
                expect(each['default-src']).toBe("'self'")
                expect(each['img-src']).toBe("'self' data: blob: https://*.ts.net http://127.0.0.1:* http://localhost:*")
            }
            // fetch() drops a Host header; http.request sends it as tailscale serve would
            const tailnetHeader = await new Promise<string | null>((resolve, reject) => {
                const req = http.request(`${base}/`, { headers: { Host: 'macbook.taile83671.ts.net' } }, (res) => {
                    res.resume()
                    resolve((res.headers['content-security-policy'] as string | undefined) ?? null)
                })
                req.on('error', reject)
                req.end()
            })
            const tailnetCsp = directives(tailnetHeader)
            expect(tailnetCsp['img-src']).toBe("'self' data: blob: https://*.ts.net")

            const offlineJs = await fetch(`${base}/phone/offline.js`)
            expect(offlineJs.status).toBe(200)

            // Sandboxed /doc/ CSP (0011) must stay locked to its token folder — never widened with *.ts.net
            const docCsp = docContentSecurityPolicy(`${base}/doc/tok/`)
            expect(docCsp).toContain("connect-src 'none'")
            expect(docCsp).not.toContain('ts.net')
            expect(docCsp).not.toContain('127.0.0.1:*')
        } finally {
            await server.stop()
            if (prevUserData === undefined) delete process.env.CLIMANGER_TEST_USERDATA
            else process.env.CLIMANGER_TEST_USERDATA = prevUserData
            if (prevStatus === undefined) delete process.env.CLIMANAGER_PHONE_TAILSCALE_STATUS
            else process.env.CLIMANAGER_PHONE_TAILSCALE_STATUS = prevStatus
            fs.rmSync(dir, { recursive: true, force: true })
        }
    })
})
