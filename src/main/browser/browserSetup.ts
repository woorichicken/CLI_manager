import { app, ipcMain, session, webContents, type WebContents } from 'electron'
import { BROWSER_PARTITION, BROWSER_SUGGESTIONS_MAX, isAllowedBrowserUrl, type BrowserOpener } from '../../shared/browser'
import { BrowserError, BrowserService } from './BrowserService'
import { BrowserVisits } from './BrowserVisits'
import { cleanDomains, defaultBrowserRoot, listCookieSources, readChromiumCookies, readKeychainPassword } from './cookieImport'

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

    const visits = new BrowserVisits(app.getPath('userData'))
    app.on('before-quit', () => visits.flush())
    const service = new BrowserService({
        send: (channel, payload) => {
            const contents = deps.mainContents()
            if (contents && !contents.isDestroyed()) contents.send(channel, payload)
        },
        dataDir: app.getPath('userData'),
        sessionName: deps.sessionName,
        isBrowserSession: (contents) => contents.session === browserSession,
        hostContents: deps.mainContents,
        ...(testClaimIdleMs() ? { claimIdleMs: testClaimIdleMs()! } : {})
    })

    app.on('web-contents-created', (_event, contents) => {
        // from its creation: a tab's guest is reported to BrowserService only at dom-ready, after its first navigation
        const isBrowserPage = (): boolean => contents.getType() === 'webview' && contents.session === browserSession
        let opened = false
        contents.on('did-navigate', (_navigated, url, httpResponseCode) => {
            opened = httpResponseCode < 400 && isBrowserPage()
            if (opened) visits.note(url)
        })
        contents.on('did-fail-load', (_failed, errorCode, _description, _url, isMainFrame) => {
            if (isMainFrame && errorCode !== NAVIGATION_ABORTED) opened = false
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

    const fromWindow = (event: Electron.IpcMainInvokeEvent): boolean => event.sender === deps.mainContents()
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
    handle('browser-cookie-sources', () => {
        const root = cookieRoot()
        return root ? listCookieSources(root).map((source) => ({ id: source.id, label: source.label })) : []
    })
    handle('browser-import-cookies', async (sourceId, rawDomains) => {
        const root = cookieRoot()
        const source = root ? listCookieSources(root).find((entry) => entry.id === sourceId) : undefined
        if (!source) throw new BrowserError(404, 'no_source', 'That browser profile is not on this Mac.')
        const domains = cleanDomains(Array.isArray(rawDomains) ? rawDomains.filter((entry): entry is string => typeof entry === 'string') : [])
        if (domains.length === 0) throw new BrowserError(400, 'no_domains', 'Name at least one site, like example.com.')
        const password = await cookieKey(source.browser.keychainService, source.browser.keychainAccount)
        const read = readChromiumCookies(source.cookiesPath, password, domains)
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
    })
    handle('browser-clear-cookies', async () => {
        await browserSession.clearStorageData()
        return true
    })
    handle('browser-suggest', (query) => visits.suggest(String(query ?? ''), BROWSER_SUGGESTIONS_MAX))
    handle('browser-clear-visits', () => {
        visits.clear()
        return true
    })
    return service
}

