import { app, ipcMain, session, webContents, type WebContents } from 'electron'
import { randomUUID } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import { BROWSER_PARTITION, BROWSER_SUGGESTIONS_MAX, isAllowedBrowserUrl, type BrowserLoginHint, type BrowserLoginOutcome, type BrowserLoginProfile, type BrowserOpener } from '../../shared/browser'
import { BrowserError, BrowserService } from './BrowserService'
import { BrowserVisits } from './BrowserVisits'
import {
    cleanDomains, cleanStaleCookieSnapshots, CookieSnapshotChangedError, createCookieSnapshotDirectory, defaultBrowserRoot,
    defaultLoginDomain, hasLoginCookie, isGoogleHost, listCookieSources, readChromiumCookies, readKeychainPassword,
    removeCookieSnapshotDirectory, type CookieSource
} from './cookieImport'
import type { ChromeLoginLookup, ChromeLoginLookupResult } from './cookieHintWorker'

/** Tests point at a fake browser folder and key; in test mode without them nothing of the real browsers is read. */
function cookieRoot(): string | null {
    if (process.env.CLIMANGER_TEST_USERDATA) return process.env.CLIMANAGER_TEST_BROWSER_COOKIE_ROOT || null
    return defaultBrowserRoot()
}

function cookieKey(service: string, account: string): Promise<string> {
    if (process.env.CLIMANGER_TEST_USERDATA) {
        const key = process.env.CLIMANAGER_TEST_BROWSER_KEY
        return key ? Promise.resolve(key) : Promise.reject(new Error('No Keychain in test mode.'))
    }
    return readKeychainPassword(service, account)
}

/** Permissions a page in the Browser tab gets without asking: none that reach the camera, microphone, location or files. */
const ALLOWED_PERMISSIONS = new Set(['clipboard-sanitized-write', 'fullscreen'])

/** Chromium's ERR_ABORTED: a download or a cancelled navigation, the page on screen stays. */
const NAVIGATION_ABORTED = -3
const LOGIN_CHECK_TIMEOUT_MS = 2_000
const LOGIN_LOOKUP_TIMEOUT_MS = 5_000
const LOGIN_RELOAD_TIMEOUT_MS = 15_000
const LOGIN_ROUTE = /(?:^|\/)(?:sign[-_]?in|log[-_]?in|sessions?\/new)(?=\/|$)/i
const VISIBLE_PASSWORD = `Array.from(document.querySelectorAll('input[type="password"]')).some(
    input => input.autocomplete !== 'new-password' && !input.disabled &&
        input.getClientRects().length > 0 && input.checkVisibility({ opacityProperty: true, visibilityProperty: true })
)`

interface LoginPage {
    tabId: string
    guest: WebContents
    url: URL
    version: number
    response: number | null
}

interface LoginOffer {
    page: LoginPage
    hint: BrowserLoginHint
    preferenceVersion: number
}

function readLoginPreferences(file: string): { enabled: boolean; dismissed: Set<string> } {
    try {
        const saved = JSON.parse(readFileSync(file, 'utf8')) as { enabled?: unknown; dismissed?: unknown }
        return {
            enabled: saved.enabled !== false,
            dismissed: new Set(Array.isArray(saved.dismissed)
                ? saved.dismissed.filter((host): host is string => typeof host === 'string' && /^(?:[a-z0-9.-]{1,253}|\[[a-f0-9:]+\])$/.test(host))
                : [])
        }
    } catch {
        return { enabled: true, dismissed: new Set() }
    }
}

async function asksForLogin(page: LoginPage): Promise<boolean | null> {
    if (page.response === 401) return true
    if (page.response === null) return null
    if (LOGIN_ROUTE.test(page.url.pathname) || (page.url.hash.startsWith('#/') && LOGIN_ROUTE.test(page.url.hash.slice(1).split('?')[0]))) return true
    try {
        const password = await Promise.race([
            page.guest.executeJavaScriptInIsolatedWorld(7126, [{ code: VISIBLE_PASSWORD }], false) as Promise<boolean>,
            delay(LOGIN_CHECK_TIMEOUT_MS, null, { ref: false })
        ])
        return password === false && page.response >= 400 ? null : password
    } catch {
        return null
    }
}

function reloadForLogin(guest: WebContents): Promise<boolean> {
    return new Promise((resolve) => {
        const finish = (loaded: boolean): void => {
            clearTimeout(timer)
            guest.off('did-stop-loading', stopped)
            guest.off('destroyed', destroyed)
            resolve(loaded)
        }
        const stopped = (): void => finish(true)
        const destroyed = (): void => finish(false)
        const timer = setTimeout(destroyed, LOGIN_RELOAD_TIMEOUT_MS)
        guest.once('did-stop-loading', stopped)
        guest.once('destroyed', destroyed)
        guest.reload()
    })
}

export interface BrowserSetupDeps {
    mainContents: () => WebContents | null
    sessionName: (sessionId: string) => string | undefined
}

/**
 * The in-app Browser (decision 0026). Electron's webview checklist: the window may attach a `<webview>` only in our
 * partition, only at an http(s) address, with no preload and with the sandbox on — whatever the window asked for.
 */
function testClaimIdleMs(): number | null {
    const value = Number(process.env.CLIMANAGER_TEST_BROWSER_CLAIM_MS)
    return process.env.CLIMANGER_TEST_USERDATA && value > 0 ? value : null
}

export function setupBrowser(deps: BrowserSetupDeps): BrowserService {
    const browserSession = session.fromPartition(BROWSER_PARTITION)
    browserSession.setPermissionRequestHandler((_contents, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)))
    browserSession.setPermissionCheckHandler((_contents, permission) => ALLOWED_PERMISSIONS.has(permission))

    const dataDir = app.getPath('userData')
    const visits = new BrowserVisits(dataDir)
    app.on('before-quit', () => visits.flush())
    const service = new BrowserService({
        send: (channel, payload) => {
            const contents = deps.mainContents()
            if (contents && !contents.isDestroyed()) contents.send(channel, payload)
        },
        dataDir,
        sessionName: deps.sessionName,
        isBrowserSession: (contents) => contents.session === browserSession,
        hostContents: deps.mainContents,
        ...(testClaimIdleMs() ? { claimIdleMs: testClaimIdleMs()! } : {})
    })

    const loginFile = join(dataDir, 'browser-login-hints.json')
    const loginPreferences = readLoginPreferences(loginFile)
    const documents = new WeakMap<WebContents, { version: number; response: number | null }>()
    const offers = new WeakMap<WebContents, LoginOffer>()
    let preferenceVersion = 0
    let changingCookies = false
    let lookupId = 0
    let loginWorker: { thread: Worker; directory: string } | null = null
    let snapshotDirectory: string | null = null
    const lookups = new Map<number, (profiles: BrowserLoginProfile[]) => void>()

    try {
        cleanStaleCookieSnapshots(dataDir)
    } catch {
        console.warn('[browser-logins] Could not clean up temporary cookie snapshots.')
    }
    const snapshots = (): string => (snapshotDirectory ??= createCookieSnapshotDirectory(dataDir))
    const cleanupSnapshots = (directory: string): void => {
        try {
            removeCookieSnapshotDirectory(directory)
        } catch {
            console.warn('[browser-logins] Could not remove temporary cookie snapshots.')
        }
    }
    const saveLoginPreferences = (): void => {
        const temporary = `${loginFile}.${process.pid}.tmp`
        writeFileSync(temporary, JSON.stringify({ enabled: loginPreferences.enabled, dismissed: [...loginPreferences.dismissed] }), { mode: 0o600 })
        chmodSync(temporary, 0o600)
        renameSync(temporary, loginFile)
    }
    const stopLoginWorker = (): void => {
        const stopped = loginWorker
        loginWorker = null
        for (const done of lookups.values()) done([])
        if (stopped) {
            cleanupSnapshots(stopped.directory)
            void stopped.thread.terminate().catch(() => undefined).finally(() => cleanupSnapshots(stopped.directory))
        }
    }
    app.on('before-quit', stopLoginWorker)
    app.on('quit', () => {
        stopLoginWorker()
        if (snapshotDirectory) cleanupSnapshots(snapshotDirectory)
    })

    const lookupLogins = async (root: string, url: URL): Promise<BrowserLoginProfile[]> => {
        if (!loginWorker) {
            let directory: string | undefined
            try {
                directory = mkdtempSync(join(snapshots(), 'worker-'))
                const worker = new Worker(join(__dirname, 'browserCookieHint.js'), { workerData: directory })
                const lost = (): void => { if (loginWorker?.thread === worker) stopLoginWorker() }
                worker.on('error', lost)
                worker.on('exit', lost)
                worker.on('message', ({ id, profiles }: ChromeLoginLookupResult) => {
                    if (loginWorker?.thread === worker) lookups.get(id)?.(profiles)
                })
                worker.unref()
                loginWorker = { thread: worker, directory }
            } catch {
                if (directory) cleanupSnapshots(directory)
                return []
            }
        }
        const worker = loginWorker.thread
        const id = ++lookupId
        return new Promise((resolve) => {
            const timer = setTimeout(() => { if (loginWorker?.thread === worker) stopLoginWorker() }, LOGIN_LOOKUP_TIMEOUT_MS)
            lookups.set(id, (profiles) => {
                clearTimeout(timer)
                lookups.delete(id)
                resolve(profiles)
            })
            try {
                const query: ChromeLoginLookup = { id, root, url: url.origin + url.pathname }
                worker.postMessage(query)
            } catch {
                stopLoginWorker()
            }
        })
    }

    const activeLoginPage = async (tabId: unknown): Promise<LoginPage | null> => {
        if (typeof tabId !== 'string' || service.state().activeId !== tabId || service.tab(tabId).inUse) return null
        try {
            const guest = await service.guest(tabId)
            if (guest.isDestroyed() || guest.isLoadingMainFrame()) return null
            const document = documents.get(guest)
            const raw = guest.getURL()
            if (!document || raw === 'about:blank' || !isAllowedBrowserUrl(raw)) return null
            const url = new URL(raw)
            if (url.username || url.password || isGoogleHost(url.hostname)) return null
            return { tabId, guest, url, ...document }
        } catch {
            return null
        }
    }

    const stillHere = (page: LoginPage): boolean =>
        service.state().activeId === page.tabId && !service.tab(page.tabId).inUse &&
        !page.guest.isDestroyed() && !page.guest.isLoadingMainFrame() &&
        documents.get(page.guest)?.version === page.version && page.guest.getURL() === page.url.href

    const currentOffer = async (tabId: unknown, hintId: unknown): Promise<LoginOffer> => {
        const page = await activeLoginPage(tabId)
        const offer = page && offers.get(page.guest)
        if (!offer || hintId !== offer.hint.id || offer.preferenceVersion !== preferenceVersion ||
            !loginPreferences.enabled || loginPreferences.dismissed.has(offer.hint.host) || !stillHere(offer.page)) {
            throw new BrowserError(409, 'login_offer_ended', 'This Chrome login suggestion is no longer available.')
        }
        return offer
    }

    const changeCookies = async <T>(work: () => Promise<T>): Promise<T> => {
        if (changingCookies) throw new BrowserError(409, 'cookie_change_in_progress', 'Another Browser login change is in progress.')
        changingCookies = true
        try {
            return await work()
        } finally {
            changingCookies = false
        }
    }

    const readSelectedCookies = async (source: CookieSource, target: string[] | URL, beforeRead?: () => Promise<void>) => {
        const password = await cookieKey(source.browser.keychainService, source.browser.keychainAccount)
        await beforeRead?.()
        try {
            return readChromiumCookies(source.cookiesPath, password, target, snapshots())
        } catch (error) {
            if (error instanceof CookieSnapshotChangedError) throw new BrowserError(409, 'cookie_store_changing', error.message)
            throw new BrowserError(409, 'cookie_store_unavailable', 'The browser profile’s cookies could not be read.')
        }
    }

    app.on('web-contents-created', (_event, contents) => {
        // from its creation: a tab's guest is reported to BrowserService only at dom-ready, after its first navigation
        const isBrowserPage = (): boolean => contents.getType() === 'webview' && contents.session === browserSession
        let opened = false
        contents.on('did-start-navigation', (details) => {
            if (!details.isMainFrame || !isBrowserPage()) return
            const before = documents.get(contents)
            documents.set(contents, { version: (before?.version ?? 0) + 1, response: details.isSameDocument ? before?.response ?? null : null })
            offers.delete(contents)
        })
        contents.on('did-navigate', (_navigated, url, httpResponseCode) => {
            if (isBrowserPage()) documents.set(contents, { version: documents.get(contents)?.version ?? 0, response: httpResponseCode })
            opened = httpResponseCode < 400 && isBrowserPage()
            if (opened) visits.note(url)
        })
        contents.on('did-fail-load', (_failed, errorCode, _description, _url, isMainFrame) => {
            if (isMainFrame && errorCode !== NAVIGATION_ABORTED) {
                opened = false
                const page = documents.get(contents)
                if (page) page.response = null
            }
        })
        contents.on('page-title-updated', (_titled, title) => {
            if (opened) visits.title(contents.getURL(), title)
        })
        contents.on('will-attach-webview', (event, webPreferences, params) => {
            const host = deps.mainContents()
            if (contents !== host || params.partition !== BROWSER_PARTITION || !isAllowedBrowserUrl(params.src)) {
                event.preventDefault()
                return
            }
            delete webPreferences.preload
            webPreferences.nodeIntegration = false
            webPreferences.nodeIntegrationInSubFrames = false
            webPreferences.contextIsolation = true
            webPreferences.sandbox = true
            webPreferences.webSecurity = true
            webPreferences.allowRunningInsecureContent = false
            webPreferences.partition = BROWSER_PARTITION
        })
    })

    const fromWindow = (event: Electron.IpcMainInvokeEvent): boolean => event.sender === deps.mainContents() && event.senderFrame === event.sender.mainFrame
    const handle = (channel: string, work: (...args: unknown[]) => unknown): void => {
        ipcMain.handle(channel, async (event, ...args) => {
            if (!fromWindow(event)) return { error: 'not_allowed' }
            try {
                return { ok: await work(...args) }
            } catch (error) {
                return { error: error instanceof BrowserError ? error.message : String(error) }
            }
        })
    }
    const person: BrowserOpener = { kind: 'person' }
    handle('browser-state', () => service.state())
    handle('browser-open', (url) => service.open({ url: String(url ?? ''), opener: person }))
    handle('browser-close', (id) => service.close(String(id)))
    handle('browser-select', (id) => service.select(String(id)))
    handle('browser-navigate', (id, url) => service.navigate(String(id), String(url ?? '')))
    handle('browser-history', (id, direction) => {
        if (direction !== 'back' && direction !== 'forward' && direction !== 'reload' && direction !== 'stop') throw new BrowserError(400, 'bad_request', 'direction')
        return service.history(String(id), direction)
    })
    handle('browser-assign', (id, sessionId) => service.assign(String(id), typeof sessionId === 'string' && sessionId ? sessionId : null))
    handle('browser-tags', (id, tags) => service.setTags(String(id), tags))
    handle('browser-rename', (id, name) => service.rename(String(id), name))
    handle('browser-release', (id) => service.release(String(id)))
    handle('browser-attach', (id, contentsId) => service.attach(String(id), typeof contentsId === 'number' ? webContents.fromId(contentsId) : undefined))
    handle('browser-pick', (id) => service.pick(String(id)))
    handle('browser-cancel-pick', (id) => service.cancelPick(String(id)))
    handle('browser-zoom', (id, factor) => service.setZoom(String(id), factor))
    handle('browser-cookie-sources', (hostname) => {
        const root = cookieRoot()
        const sources = root ? listCookieSources(root).map((source) => ({ id: source.id, label: source.label })) : []
        return { sources, defaultHost: typeof hostname === 'string' ? defaultLoginDomain(hostname) : '' }
    })
    handle('browser-import-cookies', (sourceId, rawDomains) => changeCookies(async () => {
        const entries = Array.isArray(rawDomains) ? rawDomains.filter((entry): entry is string => typeof entry === 'string') : []
        const domains = cleanDomains(entries, (host) => {
            throw new BrowserError(400, 'public_suffix', `${host} is too broad. Enter a specific site, like example.${host}.`)
        })
        if (domains.length === 0) throw new BrowserError(400, 'no_domains', 'Name at least one site, like example.com.')
        const root = cookieRoot()
        const source = root ? listCookieSources(root).find((entry) => entry.id === sourceId) : undefined
        if (!source) throw new BrowserError(404, 'no_source', 'That browser profile is not on this Mac.')
        const read = await readSelectedCookies(source, domains)
        let imported = 0
        const hosts = new Set<string>()
        for (const cookie of read.cookies) {
            try {
                await browserSession.cookies.set(cookie)
                imported++
                hosts.add((cookie.domain ?? new URL(cookie.url).hostname).replace(/^\./, ''))
            } catch {
                read.undecryptable++
            }
        }
        const movedDomains = domains.filter((domain) => [...hosts].some((host) => host === domain || host.endsWith(`.${domain}`)))
        return { imported, domains, movedDomains, skippedGoogle: read.skippedGoogle, failed: read.undecryptable }
    }))
    handle('browser-login-hint-settings', () => loginPreferences.enabled)
    handle('browser-login-hint-enabled', (enabled) => {
        if (typeof enabled !== 'boolean') throw new BrowserError(400, 'bad_request', 'Choose whether to suggest Chrome logins.')
        const previous = loginPreferences.enabled
        if (enabled === previous) return enabled
        const previousDismissed = loginPreferences.dismissed
        loginPreferences.enabled = enabled
        if (enabled) loginPreferences.dismissed = new Set()
        try {
            saveLoginPreferences()
        } catch {
            loginPreferences.enabled = previous
            loginPreferences.dismissed = previousDismissed
            throw new BrowserError(500, 'preferences_unavailable', 'Could not save Chrome login suggestions.')
        }
        preferenceVersion++
        if (!enabled) stopLoginWorker()
        return enabled
    })
    handle('browser-login-hint', async (tabId): Promise<BrowserLoginHint | null> => {
        const root = cookieRoot()
        if (!loginPreferences.enabled || changingCookies || !root) return null
        const version = preferenceVersion
        const page = await activeLoginPage(tabId)
        if (!page || loginPreferences.dismissed.has(page.url.hostname) || !await asksForLogin(page) || !stillHere(page)) return null
        const profiles = await lookupLogins(root, page.url)
        if (!profiles.length || changingCookies || version !== preferenceVersion || loginPreferences.dismissed.has(page.url.hostname) || !stillHere(page)) return null
        const hint = { id: randomUUID(), host: page.url.hostname, profiles }
        offers.set(page.guest, { page, hint, preferenceVersion: version })
        return hint
    })
    handle('browser-login-hint-dismiss', async (tabId, hintId) => {
        const { page, hint } = await currentOffer(tabId, hintId)
        loginPreferences.dismissed.add(hint.host)
        offers.delete(page.guest)
        try {
            saveLoginPreferences()
        } catch {
            loginPreferences.dismissed.delete(hint.host)
            throw new BrowserError(500, 'preferences_unavailable', 'Could not save Chrome login suggestions.')
        }
        return true
    })
    handle('browser-login-hint-use', (tabId, hintId, sourceId) => changeCookies(async (): Promise<BrowserLoginOutcome> => {
        const offer = await currentOffer(tabId, hintId)
        const { hint, page } = offer
        const profile = hint.profiles.find((entry) => entry.id === sourceId)
        const root = cookieRoot()
        const source = profile && root ? listCookieSources(root, 'chrome').find((entry) => entry.id === profile.id) : undefined
        if (!profile || !source) throw new BrowserError(404, 'no_source', 'That Chrome profile is no longer available.')
        if (!await asksForLogin(page)) throw new BrowserError(409, 'login_offer_ended', 'This page no longer appears to need a login.')
        await currentOffer(tabId, hintId)
        const read = await readSelectedCookies(source, page.url, async () => {
            await currentOffer(tabId, hintId)
            if (!await asksForLogin(page)) throw new BrowserError(409, 'login_offer_ended', 'This page no longer appears to need a login.')
            await currentOffer(tabId, hintId)
        })
        await currentOffer(tabId, hintId)
        offers.delete(page.guest)
        const hasNewDomain = read.cookies.some((cookie) => cookie.domain && !profile.sharedDomains.includes(cookie.domain.slice(1).toLowerCase()))
        if (hasNewDomain || !hasLoginCookie(read.cookies)) {
            throw new BrowserError(409, 'login_changed', 'The Chrome login changed. Reopen the page and choose it again.')
        }
        let copied = 0
        for (const cookie of read.cookies) {
            if (!stillHere(page) || preferenceVersion !== offer.preferenceVersion) break
            try {
                await browserSession.cookies.set(cookie)
                copied++
            } catch {
                continue
            }
        }
        if (!copied) throw new BrowserError(409, 'login_not_copied', 'The Chrome login could not be copied.')
        if (!stillHere(page) || !await reloadForLogin(page.guest)) return 'could-not-verify'
        const loaded = await activeLoginPage(page.tabId)
        if (!loaded || loaded.guest !== page.guest || loaded.version === page.version) return 'could-not-verify'
        const stillAsks = await asksForLogin(loaded)
        if (!stillHere(loaded)) return 'could-not-verify'
        if (stillAsks) {
            loginPreferences.dismissed.add(page.url.hostname)
            try {
                saveLoginPreferences()
            } catch {
                console.warn('[browser-logins] Could not persist a suggestion dismissal.')
            }
            return 'still-sign-in'
        }
        return stillAsks === false && loaded.url.hostname === page.url.hostname ? 'loaded' : 'could-not-verify'
    }))
    handle('browser-clear-cookies', () => changeCookies(async () => {
        await browserSession.clearStorageData()
        preferenceVersion++
        return true
    }))
    handle('browser-suggest', (query) => visits.suggest(String(query ?? ''), BROWSER_SUGGESTIONS_MAX))
    handle('browser-clear-visits', () => {
        visits.clear()
        return true
    })
    return service
}

