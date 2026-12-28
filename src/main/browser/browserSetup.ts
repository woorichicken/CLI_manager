import { app, BrowserWindow, dialog, ipcMain, session, webContents, type WebContents } from 'electron'
import { ElectronChromeExtensions } from 'electron-chrome-extensions'
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rm } from 'node:fs/promises'
import { createHash, randomUUID } from 'node:crypto'
import { chmodSync, mkdtempSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import { BROWSER_PARTITION, PRIVATE_BROWSER_PARTITION, BROWSER_SUGGESTIONS_MAX, type BrowserExtension, type BrowserExtensionList, type BrowserExtensionPopupAnchor, type ChromeExtensionChoice, isAllowedBrowserUrl, type BrowserLoginHint, type BrowserLoginOutcome, type BrowserLoginProfile, type BrowserOpener } from '../../shared/browser'
import { BrowserError, BrowserService } from './BrowserService'
import { clearExtensionOrigin, EXTENSION_COPY, EXTENSION_ID, extensionIdFor, ExtensionStorage } from './extensionStorage'
import { ExtensionPolicy } from './extensionPolicy'
import { BrowserVisits } from './BrowserVisits'
import { BROWSER_WORLD_ID, popupSizeScript } from './browserScripts'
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
    const storage = new ExtensionStorage(app.getPath('userData'), app.getPath('sessionData'))
    const privateSession = session.fromPartition(PRIVATE_BROWSER_PARTITION)
    for (const partition of [browserSession, privateSession]) {
        partition.setPermissionRequestHandler((_contents, permission, callback) => callback(ALLOWED_PERMISSIONS.has(permission)))
        partition.setPermissionCheckHandler((_contents, permission) => ALLOWED_PERMISSIONS.has(permission))
    }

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
        isBrowserSession: (contents, isPrivate) => contents.session === (isPrivate ? privateSession : browserSession),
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
        if (typeof tabId !== 'string' || service.state().activeId !== tabId || service.tab(tabId).isPrivate || service.tab(tabId).inUse) return null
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
        if (contents.getType() === 'webview') {
            contents.on('will-navigate', event => {
                if (!isAllowedBrowserUrl(event.url)) event.preventDefault()
            })
            contents.on('will-redirect', event => {
                if (!isAllowedBrowserUrl(event.url)) event.preventDefault()
            })
            contents.setWindowOpenHandler(() => ({ action: 'deny' }))
        }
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
            if (contents !== host || (params.partition !== BROWSER_PARTITION && params.partition !== PRIVATE_BROWSER_PARTITION) || !isAllowedBrowserUrl(params.src)) {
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
            webPreferences.partition = params.partition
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
    const extensions = new BrowserExtensions(privateSession, service, deps.mainContents, storage)
    handle('browser-shown', (id) => {
        const shown = typeof id === 'string' ? id : null
        service.shown(shown)
        extensions.select(shown)
    })
    handle('browser-extensions', (action, id, anchor) => extensions.run(action, id, anchor))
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
    handle('browser-attach', (id, contentsId) => {
        const guest = typeof contentsId === 'number' ? webContents.fromId(contentsId) : undefined
        if (!guest || !service.attach(String(id), guest)) return false
        if (guest.session === privateSession) extensions.track(String(id), guest)
        return true
    })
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


const MAX_EXTENSION_BYTES = 128 * 1024 * 1024
const MAX_EXTENSION_FILES = 10000
const MAX_EXTENSION_DEPTH = 24
const MAX_MANIFEST_BYTES = 512 * 1024

function extensionError(message: string): never {
    throw new BrowserError(400, 'extension_error', message)
}

async function checkExtensionFiles(source: string, destination?: string): Promise<string> {
    const hash = createHash('sha256')
    let bytes = 0
    let files = 0
    const visit = async (relative: string, depth: number): Promise<void> => {
        const from = join(source, relative)
        if (!(await lstat(from)).isDirectory()) extensionError('Choose a folder without links.')
        if (depth > MAX_EXTENSION_DEPTH) extensionError('This folder is too deep.')
        if (destination) await mkdir(join(destination, relative), { mode: 0o700 })
        const entries = await readdir(from, { withFileTypes: true })
        for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
            if (entry.name === '_metadata' || entry.name === '.DS_Store') continue
            if (++files > MAX_EXTENSION_FILES) extensionError('This folder has too many files.')
            const file = join(from, entry.name)
            const child = join(relative, entry.name)
            if (entry.isSymbolicLink() || /\.asar$/i.test(entry.name)) extensionError('Choose a folder without links or archives.')
            if (entry.isDirectory()) {
                await visit(child, depth + 1)
                continue
            }
            const info = await lstat(file)
            if (!info.isFile() || info.nlink !== 1) extensionError('Choose a folder without links or special files.')
            bytes += info.size
            if (bytes > MAX_EXTENSION_BYTES) extensionError('The extension exceeds 128 MB.')
            const target = destination ? join(destination, child) : file
            if (destination) await copyFile(file, target)
            hash.update(JSON.stringify([child, info.size]))
            hash.update(await readFile(target))
        }
    }
    await visit('', 0)
    return hash.digest('hex')
}

function extensionAsset(value: unknown): string | undefined {
    if (typeof value !== 'string' || !/^[\w./ -]+$/.test(value) || value.split('/').some(part => !part || part === '..' || part === '.')) return
    return value
}

async function extensionInfo(folder: string, id: string, withIcon = true, chromeId?: string): Promise<BrowserExtension> {
    const file = join(folder, 'manifest.json')
    const info = await lstat(file)
    if (!info.isFile() || info.size > MAX_MANIFEST_BYTES) extensionError('Choose an unpacked extension with a manifest.json file.')
    const manifest = JSON.parse(await readFile(file, 'utf8'))
    if (manifest.manifest_version !== 3 || typeof manifest.name !== 'string' || !manifest.name.trim() ||
        typeof manifest.version !== 'string' || !/^\d+(\.\d+){0,3}$/.test(manifest.version)) {
        extensionError('Choose an unpacked Manifest V3 extension.')
    }
    const strings = (list: unknown): string[] => {
        if (list === undefined) return []
        if (!Array.isArray(list) || !list.every(item => typeof item === 'string')) extensionError('Invalid extension permissions.')
        return list
    }
    const required = strings(manifest.permissions)
    const optional = [...strings(manifest.optional_permissions), ...strings(manifest.optional_host_permissions)]
    const sites = new Set(strings(manifest.host_permissions))
    for (const script of manifest.content_scripts ?? []) for (const site of strings(script.matches)) sites.add(site)
    const unsupported = [...required, ...optional].filter(permission => permission === 'debugger')
    const icons = manifest.action?.default_icon ?? manifest.icons
    const asset = extensionAsset(typeof icons === 'string' ? icons : icons?.[32] ?? icons?.[16] ?? icons?.[48] ?? icons?.[128])
    let icon: string | undefined
    if (withIcon && asset && /\.png$/i.test(asset)) {
        const iconPath = join(folder, asset)
        const stat = await lstat(iconPath).catch(() => null)
        if (stat?.isFile() && stat.size <= MAX_MANIFEST_BYTES) icon = 'data:image/png;base64,' + (await readFile(iconPath)).toString('base64')
    }
    const popup = extensionAsset(manifest.action?.default_popup)
    let name = manifest.name.startsWith('__MSG_') && typeof manifest.short_name === 'string' ? manifest.short_name : manifest.name
    const message = /^__MSG_([a-zA-Z0-9_]+)__$/.exec(name)
    if (message && withIcon && typeof manifest.default_locale === 'string' && /^[a-zA-Z0-9_-]+$/.test(manifest.default_locale)) {
        const messages = join(folder, '_locales', manifest.default_locale, 'messages.json')
        const stat = await lstat(messages).catch(() => null)
        if (stat?.isFile() && stat.size <= MAX_MANIFEST_BYTES) {
            const label = JSON.parse(await readFile(messages, 'utf8'))[message[1]]?.message
            if (typeof label === 'string') name = label
        }
    }
    const blocked = unsupported.length ? 'Unsupported in this Browser: ' + unsupported.join(', ') : undefined
    const destination = join(app.getPath('userData'), 'browser-extensions', id)
    const extensionId = extensionIdFor(manifest.key, destination)
    if (chromeId && manifest.key !== undefined && extensionId !== chromeId) extensionError('The extension ID does not match the Chrome folder.')
    return { id, extensionId, name, version: manifest.version, required, optional, sites: [...sites], popup, icon, enabled: false, blocked }
}

const ONE_PASSWORD = {
    extensionId: 'aeblfdkhhhdcdjpifhhbdiojplfjncoa',
    welcome: 'app/app.html#/page/welcome',
    startupMs: 2500
} as const

const EXTENSION_TOOLBAR_LIMIT = 3
const POPUP_INITIAL_SIZE = { width: 300, height: 190 }
const POPUP_MIN_SIZE = 25
const POPUP_MAX_SIZE = { width: 800, height: 600 }
const POPUP_RIGHT_OVERHANG = 48
const POPUP_GAP = 4

type ToolbarPopupSpace = {
    right: number
    top: number
    width: number
    height: number
}

class BrowserExtensions {
    private readonly root = join(app.getPath('userData'), 'browser-extensions')
    private readonly staging = join(app.getPath('userData'), 'browser-extension-review')
    private readonly ready: Promise<void>
    private readonly active = new Map<string, { extension: Electron.Extension; row: BrowserExtension }>()
    private readonly choices = new Map<string, string>()
    private reviewed?: { id: string; digest: string }
    private pending?: BrowserExtension
    private welcomeReadyAt = 0
    private readonly windows = new Map<BrowserWindow, string>()
    private readonly tabs = new Map<string, WebContents>()
    private readonly bridge: ElectronChromeExtensions
    private shown: string | null = null
    private toolbarPopup?: BrowserWindow
    private busy = false

    constructor(private readonly partition: Electron.Session, private readonly browser: BrowserService, private readonly host: BrowserSetupDeps['mainContents'], private readonly storage: ExtensionStorage) {
        this.bridge = new ElectronChromeExtensions({
            session: partition,
            policy: new ExtensionPolicy(partition),
            isOnToolbar: extensionId => this.isPrivateShown(this.shown) &&
                this.toolbar().some(row => row.extensionId === extensionId),
            canChangeWindow: (window, extensionId) => this.windows.get(window) === extensionId,
            canChangeTab: (guest, extensionId) => {
                if (guest.session !== this.partition) return false
                if (this.idOf(guest)) return true
                const owner = BrowserWindow.fromWebContents(guest)
                return !!owner && owner.webContents === guest && this.windows.get(owner) === extensionId
            },
            requestPermissions: async () => false,
            createTab: details => this.createTab(details.url ?? 'about:blank', details.active !== false),
            createWindow: async details => {
                const urls = Array.isArray(details.url) ? details.url : [details.url ?? 'about:blank']
                if (urls.length !== 1) extensionError('Open one private tab at a time.')
                const [, window] = await this.createTab(urls[0], true)
                return window
            },
            selectTab: guest => {
                const id = this.idOf(guest)
                if (id) this.browser.select(id)
            },
            removeTab: guest => {
                const id = this.idOf(guest)
                if (id) this.browser.close(id)
                else if (!guest.isDestroyed()) {
                    const child = BrowserWindow.fromWebContents(guest)
                    if (child && this.windows.has(child)) child.destroy()
                }
            }
        })
        this.ready = this.restore()
    }

    private idOf(guest: WebContents): string | undefined {
        for (const [id, contents] of this.tabs) if (contents === guest) return id
    }

    track(id: string, guest: WebContents): void {
        if (this.tabs.get(id) === guest || guest.session !== this.partition) return
        const host = this.host()
        const owner = host && BrowserWindow.fromWebContents(host)
        if (!owner) return
        this.tabs.set(id, guest)
        guest.once('destroyed', () => {
            if (this.tabs.get(id) === guest) this.tabs.delete(id)
        })
        this.bridge.addTab(guest, owner)
        if (this.shown === id) this.bridge.selectTab(guest)
    }

    select(id: string | null): void {
        if (this.shown !== id) this.toolbarPopup?.destroy()
        this.shown = id
        const guest = id && this.tabs.get(id)
        if (guest && !guest.isDestroyed()) this.bridge.selectTab(guest)
    }

    private isPrivateShown(id: unknown): boolean {
        return typeof id === 'string' && this.shown === id && this.browser.state().tabs.some(tab => tab.id === id && tab.isPrivate)
    }

    private toolbar(): BrowserExtension[] {
        return Array.from(this.active.values(), ({ row }) => row)
            .filter(row => row.popup)
            .sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id))
            .slice(0, EXTENSION_TOOLBAR_LIMIT)
    }

    private async createTab(raw: string, activate: boolean): Promise<[WebContents, BrowserWindow]> {
        const host = this.host()
        const owner = host && BrowserWindow.fromWebContents(host)
        if (!owner) extensionError('Open the Browser first.')
        if (isAllowedBrowserUrl(raw)) {
            const tab = this.browser.open({ url: raw, opener: { kind: 'person' }, isPrivate: true, activate })
            const guest = await this.browser.guest(tab.id)
            if (guest.session !== this.partition) extensionError('Private tab unavailable.')
            return [guest, owner]
        }
        const url = new URL(raw)
        const extension = this.partition.extensions.getExtension(url.hostname)
        if (!extension || url.protocol !== 'chrome-extension:' || !url.href.startsWith(extension.url)) extensionError('Invalid extension address.')
        const child = await this.openDocument(extension, url)
        return [child.webContents, child]
    }

    private notifyToolbarChanged(): void {
        const host = this.host()
        if (host && !host.isDestroyed()) host.send('browser-extension-toolbar-changed')
    }

    private async load(row: BrowserExtension, folder: string): Promise<void> {
        const extension = await this.partition.extensions.loadExtension(folder, { allowFileAccess: false })
        if (extension.id !== row.extensionId) {
            this.partition.extensions.removeExtension(extension.id)
            extensionError('The extension ID differs from the reviewed ID.')
        }
        this.active.set(row.id, { extension, row: { ...row, enabled: true } })
        this.notifyToolbarChanged()
        if (extension.id === ONE_PASSWORD.extensionId) this.welcomeReadyAt = Date.now() + ONE_PASSWORD.startupMs
    }

    private async restore(): Promise<void> {
        await this.storage.finishRemovals(this.partition, this.root)
        for (const [id, approval] of this.storage.enabled()) {
            try {
                const folder = join(this.root, id)
                if (await checkExtensionFiles(folder) !== approval.digest) continue
                const row = await extensionInfo(folder, id)
                const extensionId = row.extensionId!
                if (row.blocked || this.storage.block(id, extensionId, approval.source)) continue
                if (this.partition.extensions.getExtension(extensionId)) continue
                await this.load(row, folder)
            } catch {
                continue
            }
        }
    }

    private openPrivate(order: number | undefined): void {
        this.browser.open({ url: 'about:blank', opener: { kind: 'person' }, isPrivate: true }, order)
    }

    private async installed(): Promise<BrowserExtension[]> {
        await mkdir(this.root, { recursive: true, mode: 0o700 })
        const rows: BrowserExtension[] = []
        for (const entry of await readdir(this.root, { withFileTypes: true })) {
            if (!entry.isDirectory() || !EXTENSION_COPY.test(entry.name)) continue
            const id = entry.name
            const row: BrowserExtension = await extensionInfo(join(this.root, id), id).catch(() => ({
                id, name: 'Unreadable extension', version: '?', required: [], optional: [], sites: [], enabled: false,
                blocked: 'Remove this copy and choose the original folder again.'
            }))
            if (row.extensionId) this.storage.keepLegacy(id, row.extensionId)
            const record = this.storage.get(id)
            rows.push({ ...row, extensionId: record?.extensionId, source: record?.source, enabled: this.active.has(id), onePassword: record?.extensionId === ONE_PASSWORD.extensionId })
        }
        for (const [id, record] of this.storage.missingCopies(new Set(rows.map(row => row.id)))) {
            rows.push({
                id, extensionId: record.extensionId, source: record.source, enabled: false,
                name: 'Earlier extension data', version: '?', required: [], optional: [], sites: [],
                onePassword: record.extensionId === ONE_PASSWORD.extensionId, blocked: 'Remove this data before importing the extension again.'
            })
        }
        return rows
    }

    private async chromeChoices(): Promise<ChromeExtensionChoice[]> {
        this.choices.clear()
        const root = process.env.CLIMANGER_TEST_USERDATA
            ? process.env.CLIMANAGER_TEST_CHROME_EXTENSIONS
            : join(app.getPath('appData'), 'Google', 'Chrome', 'Default', 'Extensions')
        if (!root) return []
        const choices: ChromeExtensionChoice[] = []
        const folders = await readdir(root, { withFileTypes: true }).catch(() => [])
        for (const folder of folders) {
            if (!folder.isDirectory() || !EXTENSION_ID.test(folder.name)) continue
            const versions = await readdir(join(root, folder.name), { withFileTypes: true }).catch(() => [])
            const latest = versions.filter(v => v.isDirectory() && /^\d+(\.\d+){0,3}_\d+$/.test(v.name))
                .sort((a, b) => b.name.localeCompare(a.name, 'en', { numeric: true }))[0]
            if (!latest) continue
            const source = join(root, folder.name, latest.name)
            const item = await extensionInfo(source, randomUUID(), false).catch(() => null)
            if (!item) continue
            this.choices.set(item.id, source)
            const name = item.name.startsWith('__MSG_') ? folder.name : item.name
            choices.push({ id: item.id, name, version: item.version })
        }
        return choices.sort((a, b) => a.name.localeCompare(b.name))
    }

    private async choose(choiceId: unknown): Promise<BrowserExtension | undefined> {
        let folder: string | undefined
        if (typeof choiceId === 'string') {
            folder = this.choices.get(choiceId)
            if (!folder) extensionError('Choose the extension in Chrome again.')
        } else if (process.env.CLIMANGER_TEST_USERDATA) {
            folder = process.env.CLIMANAGER_TEST_EXTENSION_FOLDER
        } else {
            const result = await dialog.showOpenDialog({ title: 'Choose an unpacked Chrome extension', properties: ['openDirectory'] })
            folder = result.filePaths[0]
        }
        if (!folder) return
        if (!(await lstat(folder)).isDirectory()) extensionError('Choose an extension folder without links.')
        folder = await realpath(folder)
        const manifest = await lstat(join(folder, 'manifest.json')).catch(() => null)
        if (!manifest?.isFile() || manifest.size > MAX_MANIFEST_BYTES) extensionError('Choose a folder containing manifest.json.')
        await extensionInfo(folder, '', false)
        await this.cancel()
        const id = randomUUID()
        await mkdir(this.staging, { recursive: true, mode: 0o700 })
        const target = join(this.staging, id)
        try {
            const digest = await checkExtensionFiles(folder, target)
            const fromChrome = typeof choiceId === 'string'
            const review = await extensionInfo(target, id, true, fromChrome ? basename(dirname(folder)) : undefined)
            const source = fromChrome ? 'Chrome · Default' : 'Folder · ' + folder
            this.pending = { ...review, source, blocked: review.blocked ?? this.storage.block(id, review.extensionId!, source) }
            this.reviewed = { id, digest }
            return this.pending
        } catch (error) {
            await rm(target, { recursive: true, force: true })
            throw error
        }
    }

    private async cancel(): Promise<void> {
        if (this.pending) await rm(join(this.staging, this.pending.id), { recursive: true, force: true })
        this.pending = undefined
        this.reviewed = undefined
    }

    private positionPopup(parent: BrowserWindow, anchor: BrowserExtensionPopupAnchor, zoom: number): ToolbarPopupSpace {
        const content = parent.getContentBounds()
        const right = typeof anchor.right === 'number' ? Math.round(anchor.right * zoom) : NaN
        const bottom = typeof anchor.bottom === 'number' ? Math.round(anchor.bottom * zoom) : NaN
        const top = bottom + POPUP_GAP
        if (!Number.isFinite(right) || !Number.isFinite(bottom) ||
            right < 0 || right > content.width || bottom < 0 || top + POPUP_MIN_SIZE > content.height) {
            extensionError('Could not place this extension popup.')
        }
        const edge = Math.min(right + POPUP_RIGHT_OVERHANG, content.width - POPUP_GAP)
        return {
            right: content.x + edge,
            top: content.y + top,
            width: Math.min(POPUP_MAX_SIZE.width, edge),
            height: content.height - top
        }
    }

    private watchToolbarPopup(window: BrowserWindow, parent: BrowserWindow, placement: ToolbarPopupSpace): void {
        this.toolbarPopup?.destroy()
        this.toolbarPopup = window
        const close = () => { if (!window.isDestroyed()) window.destroy() }
        const escape = (event: Electron.Event, input: Electron.Input) => {
            if (input.type !== 'keyDown' || input.key !== 'Escape' || input.isComposing) return
            event.preventDefault()
            close()
        }
        const outside = (_event: Electron.Event, input: Electron.MouseInputEvent) => {
            if (input.type === 'mouseDown') close()
        }
        const host = parent.webContents
        const guest = this.shown ? this.tabs.get(this.shown) : undefined
        const safeGuest = guest?.isDestroyed() ? undefined : guest
        host.on('before-mouse-event', outside)
        host.on('before-input-event', escape)
        safeGuest?.on('before-mouse-event', outside)
        window.on('blur', close)
        parent.on('resize', close)
        const contents = window.webContents
        contents.on('before-input-event', escape)
        const resize = (preferred: Electron.Size): void => {
            const bounds = window.getBounds()
            const frameHeight = bounds.height - window.getContentBounds().height
            const width = Math.min(placement.width, Math.max(POPUP_MIN_SIZE, preferred.width))
            const contentHeight = Math.min(POPUP_MAX_SIZE.height, Math.max(POPUP_MIN_SIZE, preferred.height))
            const height = Math.min(placement.height, contentHeight + frameHeight)
            if (bounds.width !== width || bounds.height !== height) {
                window.setBounds({ ...bounds, x: bounds.x + bounds.width - width, width, height })
            }
        }
        let hasDocumentSize = false
        const sizeTag = `climanager-popup-${randomUUID()}:`
        contents.on('preferred-size-changed', (_event, preferred) => {
            if (!hasDocumentSize) resize(preferred)
        })
        contents.on('dom-ready', () => {
            hasDocumentSize = false
            void contents.executeJavaScriptInIsolatedWorld(BROWSER_WORLD_ID, [{ code: popupSizeScript(sizeTag) }]).catch(() => undefined)
        })
        contents.on('console-message', details => {
            if (details.frame !== contents.mainFrame || !details.message.startsWith(sizeTag)) return
            const [width, height] = details.message.slice(sizeTag.length).split(':').map(Number)
            if (!Number.isFinite(width) || !Number.isFinite(height)) return
            hasDocumentSize = true
            resize({ width, height })
        })
        window.once('closed', () => {
            if (this.toolbarPopup === window) this.toolbarPopup = undefined
            host.removeListener('before-mouse-event', outside)
            host.removeListener('before-input-event', escape)
            safeGuest?.removeListener('before-mouse-event', outside)
            parent.removeListener('resize', close)
        })
    }

    private async openDocument(extension: Electron.Extension, url: URL, compact = false, anchor?: BrowserExtensionPopupAnchor): Promise<BrowserWindow> {
        const host = this.host()
        if (!host || host.isDestroyed() || !url.href.startsWith(extension.url)) extensionError('Invalid extension address.')
        const parent = BrowserWindow.fromWebContents(host) ?? undefined
        const placement = anchor && parent ? this.positionPopup(parent, anchor, host.getZoomFactor()) : undefined
        const width = placement ? Math.min(POPUP_INITIAL_SIZE.width, placement.width) : compact ? 390 : 960
        const height = placement ? Math.min(POPUP_INITIAL_SIZE.height, placement.height) : compact ? 520 : 720
        const window = new BrowserWindow({
            parent, width, height, show: false, title: extension.name, autoHideMenuBar: true,
            ...(placement && { x: placement.right - width, y: placement.top, movable: false, resizable: false, fullscreenable: false }),
            webPreferences: {
                session: this.partition, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false,
                enablePreferredSizeMode: Boolean(placement)
            }
        })
        this.windows.set(window, extension.id)
        if (parent && placement) this.watchToolbarPopup(window, parent, placement)
        window.webContents.on('will-attach-webview', event => event.preventDefault())
        window.on('closed', () => this.windows.delete(window))
        const openLink = (target: string): void => {
            if (isAllowedBrowserUrl(target) || target.startsWith(extension.url)) void this.createTab(target, true).catch(() => undefined)
        }
        window.webContents.setWindowOpenHandler(({ url: target }) => {
            openLink(target)
            return { action: 'deny' }
        })
        const navigate = (event: Electron.Event & { url: string }): void => {
            if (event.url.startsWith(extension.url)) return
            event.preventDefault()
            openLink(event.url)
        }
        window.webContents.on('will-navigate', navigate)
        window.webContents.on('will-redirect', navigate)
        if (!compact) this.bridge.addTab(window.webContents, window)
        try {
            await window.loadURL(url.href)
            if (!window.isDestroyed() && process.env.CLIMANGER_TEST_HEADLESS !== '1') window.show()
            return window
        } catch {
            if (placement && window.isDestroyed()) return window
            if (!window.isDestroyed()) window.destroy()
            extensionError('Could not open this extension page.')
        }
    }

    async run(action: unknown, id: unknown, anchor?: unknown): Promise<BrowserExtensionList> {
        const order = action === 'enable' || action === 'private' ? this.browser.reserveActivation() : undefined
        await this.ready
        if (action === 'toolbar') return { installed: this.toolbar() }
        if (action === 'popup' && anchor !== undefined) {
            const placement = anchor as BrowserExtensionPopupAnchor | null
            const row = this.toolbar().find(item => item.id === id)
            const extension = row && this.active.get(row.id)?.extension
            if (!placement || !this.isPrivateShown(placement.tabId) || !row?.popup || !extension) {
                extensionError('This extension has no active toolbar popup.')
            }
            await this.openDocument(extension, new URL(row.popup, extension.url), true, placement)
            return { installed: this.toolbar() }
        }
        if (action === 'cancel' && (!this.reviewed || this.reviewed.id !== id)) return { installed: [] }
        if (this.busy) extensionError('An extension operation is already in progress.')
        this.busy = true
        try {
            const rows = await this.installed()
            if (action === 'list') return { installed: rows }
            if (action === 'chrome') return { installed: rows, chrome: await this.chromeChoices() }
            if (action === 'choose') return { installed: rows, review: await this.choose(id) }
            if (action === 'cancel') {
                await this.cancel()
            } else if (action === 'private') this.openPrivate(order)
            else if (action === 'clear-private') {
                const excludeOrigins = rows.flatMap(row => row.extensionId ? ['chrome-extension://' + row.extensionId] : [])
                await this.partition.clearData({
                    dataTypes: ['cookies', 'localStorage', 'indexedDB', 'serviceWorkers'],
                    originMatchingMode: 'origin-in-all-contexts',
                    ...(excludeOrigins.length && { excludeOrigins })
                })
                await this.partition.clearAuthCache()
            } else {
                const pending = this.pending && this.pending.id === id
                const row = pending ? this.pending : rows.find(item => item.id === id)
                if (!row || (pending && action !== 'enable')) extensionError('Review the extension again.')
                const folder = join(this.root, row.id)
                if (action === 'review') {
                    await this.cancel()
                    if (row.blocked) return { installed: rows, review: row }
                    const digest = await checkExtensionFiles(folder)
                    const review = await extensionInfo(folder, row.id)
                    review.source = row.source
                    review.blocked ??= this.storage.block(row.id, review.extensionId!, row.source!)
                    this.reviewed = { id: row.id, digest }
                    return { installed: rows, review }
                }
                if (action === 'enable') {
                    if (row.blocked) extensionError(row.blocked)
                    if (row.enabled || rows.some(other => other.enabled && (other.name === row.name || other.extensionId === row.extensionId))) extensionError('Disable the active copy first.')
                    const source = pending ? join(this.staging, row.id) : folder
                    const digest = await checkExtensionFiles(source)
                    if (this.reviewed?.id !== row.id || this.reviewed.digest !== digest) {
                        extensionError('The extension changed. Review it again.')
                    }
                    const extensionId = (await extensionInfo(source, row.id, false)).extensionId!
                    if (!row.source || row.extensionId !== extensionId) extensionError('The extension ID changed. Remove the earlier copy first.')
                    const blocked = this.storage.block(row.id, extensionId, row.source)
                    if (blocked) extensionError(blocked)
                    const record = { extensionId, source: row.source }
                    this.reviewed = undefined
                    if (pending) {
                        await rename(join(this.staging, row.id), folder)
                        this.pending = undefined
                    }
                    try {
                        if (!this.storage.recognized(extensionId)) await clearExtensionOrigin(this.partition, extensionId)
                        this.storage.save(row.id, record)
                        await this.load(row, folder)
                        this.storage.save(row.id, { ...record, digest })
                    } catch (error) {
                        const loaded = this.active.get(row.id)?.extension
                        if (loaded) {
                            this.partition.extensions.removeExtension(loaded.id)
                            this.active.delete(row.id)
                            this.notifyToolbarChanged()
                        }
                        if (pending && !this.storage.get(row.id)) await rm(folder, { recursive: true, force: true })
                        if (error instanceof BrowserError) throw error
                        extensionError('Could not enable this extension. Check its files and permissions.')
                    }
                    try {
                        this.openPrivate(order)
                    } catch (error) {
                        if (!(error instanceof BrowserError && error.code === 'too_many_tabs')) throw error
                    }
                } else if (action === 'popup' || action === 'welcome') {
                    const extension = this.active.get(row.id)?.extension
                    const welcome = action === 'welcome' && extension?.id === ONE_PASSWORD.extensionId
                    const page = welcome ? ONE_PASSWORD.welcome : row.popup
                    if (!extension || !page) extensionError('This extension has no active popup.')
                    if (welcome && Date.now() < this.welcomeReadyAt) await delay(this.welcomeReadyAt - Date.now())
                    await this.openDocument(extension, new URL(page, extension.url), !welcome)
                } else if (action === 'disable' || action === 'remove') {
                    const loaded = this.active.get(row.id)?.extension
                    const record = this.storage.get(row.id)
                    if (record && action === 'remove' && rows.some(other => other.id !== row.id && other.enabled && other.extensionId === record.extensionId)) {
                        extensionError('Disable the active copy first.')
                    }
                    if (record && (action === 'remove' || loaded)) {
                        this.storage.save(row.id, { ...record, digest: undefined, removing: action === 'remove' })
                    }
                    if (loaded) {
                        for (const [child, owner] of this.windows) {
                            if (owner === loaded.id && !child.isDestroyed()) child.destroy()
                        }
                        this.partition.extensions.removeExtension(loaded.id)
                        this.active.delete(row.id)
                        this.notifyToolbarChanged()
                    }
                    if (action === 'remove') {
                        if (record) await clearExtensionOrigin(this.partition, record.extensionId)
                        await rm(folder, { recursive: true, force: true })
                    }
                } else extensionError('Unknown extension action.')
            }
            return { installed: await this.installed() }
        } catch (error) {
            if (error instanceof BrowserError) throw error
            extensionError('Could not read or save this extension. Check the folder and manifest.')
        } finally {
            this.busy = false
        }
    }
}
