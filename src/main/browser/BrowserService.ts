import { randomBytes, randomUUID } from 'crypto'
import { chmodSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { WebContents } from 'electron'
import {
    BROWSER_CLAIM_IDLE_MS,
    BROWSER_TAB_LIMIT,
    type BrowserHistoryStep,
    cleanBrowserName,
    cleanBrowserTags,
    browserZoomKey,
    cleanBrowserZoom,
    isAllowedBrowserUrl,
    normalizeBrowserUrl,
    type BrowserHolder,
    type BrowserOpener,
    type BrowserPick,
    type BrowserState,
    type BrowserTab,
    type BrowserWindowState,
    wheelBrowserZoom
} from '../../shared/browser'
import { CdpProxy, HIDDEN_CAPTURE } from './cdp/cdpProxy'
import { BROWSER_WORLD_ID, CANCEL_PICK_SCRIPT, escapeReturnScript, focusForFillScript, locateScript, PICK_SCRIPT, snapshotScript, zoomWheelScript } from './browserScripts'

const NAVIGATE_WAIT_MS = 10_000
/** Chromium's ERR_ABORTED. */
export const NAVIGATION_ABORTED = -3
/** ERR_FAILED: what `loadURL` gives for a load that stops without a page — a download, a 204, Stop (Electron 39). */
const NAVIGATION_STOPPED = -2

export class BrowserError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) {
        super(message)
    }
}

export interface BrowserServiceDeps {
    /** Tells the window the tabs changed (`browser-state`). */
    send: (channel: string, payload: unknown) => void
    /** Where screenshots and picks are written (0700 folders, 0600 files). */
    dataDir: string
    sessionName: (sessionId: string) => string | undefined
    /** The partition's session, to check a guest really is one of ours. */
    isBrowserSession: (contents: WebContents, isPrivate: boolean) => boolean
    /** The main window's renderer: the only host a tab may attach to. */
    hostContents: () => WebContents | null
    now?: () => number
    attachTimeoutMs?: number
    claimIdleMs?: number
}

export interface OpenTabInput {
    isPrivate?: boolean
    url: string
    opener: BrowserOpener
    sessionId?: string | null
    tags?: unknown
    name?: unknown
    activate?: boolean
}

export interface SnapshotElement {
    ref: string
    tag: string
    name: string
    role?: string
    type?: string
    value?: string
    href?: string
    disabled?: boolean
}

export interface BrowserSnapshot {
    url: string
    title: string
    elements: SnapshotElement[]
    text: string
}

const SNAPSHOT_ELEMENTS = 300
const SNAPSHOT_TEXT = 4000
const ATTACH_TIMEOUT_MS = 15_000
const ESCAPE_SIGNAL_MS = 500
const KEY_CODES = new Set(['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Space'])

export class BrowserService {
    private tabs: BrowserTab[] = []
    private activeId: string | null = null
    private shownId: string | null = null
    private revision = 0
    private activationSequence = 0
    private activeOrder = 0
    private readonly guests = new Map<string, WebContents>()
    private readonly waiting = new Map<string, Array<(contents: WebContents | null) => void>>()
    private readonly now: () => number
    private readonly proxies = new Map<string, CdpProxy>()
    private readonly tokens = new Map<string, { key: string; token: string }>()
    private readonly lastUsed = new Map<string, number>()
    private sweeper: ReturnType<typeof setInterval> | null = null
    /** What a tab's isolated-world wheel listener logs before a zoom delta: the page cannot read it, so it cannot fake one. */
    private readonly wheelTag = `climanager-zoom-${randomBytes(8).toString('hex')}:`
    private readonly escapeInputs = new WeakMap<WebContents, number>()

    constructor(private readonly deps: BrowserServiceDeps) {
        this.now = deps.now ?? Date.now
    }

    shown(id: string | null): void {
        this.shownId = id
        if (id && id === this.activeId) this.applyZoom(id)
    }

    get privateVisible(): boolean {
        return this.tabs.some(tab => tab.id === this.shownId && tab.isPrivate)
    }

    private get privateSelected(): boolean {
        return this.tabs.some(tab => tab.isPrivate && (tab.id === this.shownId || tab.id === this.activeId))
    }

    agentState(): BrowserState {
        const tabs = this.state().tabs.filter(tab => !tab.isPrivate)
        return { tabs, activeId: tabs.some(tab => tab.id === this.activeId) ? this.activeId : null }
    }

    agentTab(id: string): BrowserTab {
        const tab = this.tab(id)
        if (tab.isPrivate) throw new BrowserError(404, 'tab_not_found', `No browser tab "${id}".`)
        return tab
    }

    state(): BrowserWindowState {
        return {
            tabs: this.tabs.map(tab => ({ ...tab, tags: [...tab.tags], inUse: tab.inUse ? { ...tab.inUse } : null })),
            activeId: this.activeId,
            revision: this.revision
        }
    }

    reserveActivation(): number {
        return ++this.activationSequence
    }

    tab(id: string): BrowserTab {
        const tab = this.tabs.find((entry) => entry.id === id)
        if (!tab) throw new BrowserError(404, 'tab_not_found', `No browser tab "${id}".`)
        return tab
    }

    open(input: OpenTabInput, order = this.reserveActivation()): BrowserTab {
        const url = normalizeBrowserUrl(input.url)
        if (!url) throw new BrowserError(400, 'bad_url', 'Only http and https addresses open in the Browser tab.')
        const isPrivate = input.isPrivate === true
        if (isPrivate && input.opener.kind !== 'person') throw new BrowserError(403, 'not_allowed', 'Only a person can open a private tab.')
        if (this.tabs.filter(tab => !!tab.isPrivate === isPrivate).length >= BROWSER_TAB_LIMIT) throw new BrowserError(409, 'too_many_tabs', `The Browser holds ${BROWSER_TAB_LIMIT} tabs at most — close one first.`)
        const tab: BrowserTab = {
            id: randomUUID().slice(0, 8),
            ...(isPrivate ? { isPrivate: true } : {}),
            url,
            title: url,
            favicon: null,
            loading: true,
            openedBy: input.opener,
            sessionId: input.sessionId ?? (input.opener.kind === 'session' ? input.opener.sessionId : null),
            tags: cleanBrowserTags(input.tags),
            name: cleanBrowserName(input.name),
            canGoBack: false,
            canGoForward: false,
            openedAt: this.now(),
            inUse: null,
            zoom: 1
        }
        this.tabs.push(tab)
        const canActivate = input.opener.kind === 'person' || !this.privateSelected
        if (!this.activeId || (input.activate !== false && canActivate && order >= this.activeOrder)) {
            this.activeId = tab.id
            this.activeOrder = Math.max(order, this.activeOrder)
        }
        this.changed()
        return tab
    }

    close(id: string): void {
        this.tab(id)
        this.tabs = this.tabs.filter((tab) => tab.id !== id)
        this.proxies.get(id)?.stop()
        this.proxies.delete(id)
        this.tokens.delete(id)
        this.lastUsed.delete(id)
        for (const done of this.waiting.get(id) ?? []) done(null)
        this.waiting.delete(id)
        const guest = this.guests.get(id)
        this.guests.delete(id)
        if (guest && !guest.isDestroyed()) guest.close()
        if (this.activeId === id) {
            this.activeId = this.tabs.at(-1)?.id ?? null
            this.activeOrder = this.reserveActivation()
        }
        this.changed()
    }

    select(id: string): void {
        this.tab(id)
        this.activeOrder = this.reserveActivation()
        this.activeId = id
        this.applyZoom(id)
        this.changed()
    }

    setZoom(id: string, factor: unknown): BrowserTab {
        const tab = this.tab(id)
        const zoom = cleanBrowserZoom(factor)
        if (zoom === null) throw new BrowserError(400, 'bad_zoom', 'zoom must be a number from 0.5 to 3.')
        tab.zoom = zoom
        this.applyZoom(id)
        this.changed()
        return tab
    }

    /** Chromium keeps one zoom per host for every tab: the tab's own goes back on when it shows or loads a page. */
    private applyZoom(id: string): void {
        const tab = this.tabs.find((entry) => entry.id === id)
        const guest = this.guests.get(id)
        if (!tab || !guest || guest.isDestroyed()) return
        if (Math.abs(guest.getZoomFactor() - tab.zoom) > 0.001) guest.setZoomFactor(tab.zoom)
    }

    assign(id: string, sessionId: string | null): BrowserTab {
        const tab = this.tab(id)
        tab.sessionId = sessionId
        this.changed()
        return tab
    }

    rename(id: string, name: unknown): BrowserTab {
        const tab = this.tab(id)
        tab.name = cleanBrowserName(name)
        this.changed()
        return tab
    }

    setTags(id: string, tags: unknown): BrowserTab {
        const tab = this.tab(id)
        tab.tags = cleanBrowserTags(tags)
        this.changed()
        return tab
    }

    async navigate(id: string, raw: string, holder?: BrowserHolder): Promise<BrowserTab> {
        const url = normalizeBrowserUrl(raw)
        if (!url) throw new BrowserError(400, 'bad_url', 'Only http and https addresses open in the Browser tab.')
        const guest = holder ? await this.held(id, holder) : await this.guest(id)
        const tab = this.tab(id)
        const loading = guest.loadURL(url)
        if (!holder) void loading.catch(() => undefined)
        else {
            await this.opened(loading, url)
            if (this.tabs.includes(tab)) this.stillHeld(id, holder)
        }
        return tab
    }

    private async opened(loading: Promise<void>, url: string): Promise<void> {
        let limit: ReturnType<typeof setTimeout> | undefined
        const failed = await Promise.race([
            loading.then(() => null, (error: { errno?: number; code?: string }) => (error.errno === NAVIGATION_ABORTED || error.errno === NAVIGATION_STOPPED ? null : error.code || 'unknown error')),
            new Promise<null>((resolve) => { limit = setTimeout(() => resolve(null), NAVIGATE_WAIT_MS) })
        ])
        clearTimeout(limit)
        if (failed) throw new BrowserError(409, 'page_not_loaded', `${url} did not open: ${failed}.`)
    }

    async history(id: string, direction: BrowserHistoryStep): Promise<void> {
        const guest = await this.guest(id)
        const nav = guest.navigationHistory
        if (direction === 'back' && nav.canGoBack()) nav.goBack()
        else if (direction === 'forward' && nav.canGoForward()) nav.goForward()
        else if (direction === 'reload') guest.reload()
        else if (direction === 'stop') guest.stop()
    }

    /** Any session may use any tab, one at a time: a holder keeps it until release, idle or its session ends. */
    claim(id: string, holder: BrowserHolder): BrowserTab {
        const tab = this.agentTab(id)
        this.expire(tab)
        if (tab.inUse && tab.inUse.key !== holder.key) {
            throw new BrowserError(409, 'tab_in_use', `${tab.inUse.label} is using this tab. Try again when it is done, or ask the person to release it.`)
        }
        if (!tab.inUse) {
            const guest = this.guests.get(id)
            if (guest) this.escapeInputs.delete(guest)
            tab.inUse = { key: holder.key, label: holder.label, sessionId: holder.sessionId, since: this.now(), cdp: false }
            this.changed()
        }
        this.lastUsed.set(id, this.now())
        this.startSweeper()
        return tab
    }

    /** Claims, waits for the guest, then checks the hold again: another holder may have taken the tab while this waited. */
    private async held(id: string, holder: BrowserHolder): Promise<WebContents> {
        this.claim(id, holder)
        const contents = await this.guest(id)
        this.stillHeld(id, holder)
        return contents
    }

    private stillHeld(id: string, holder: BrowserHolder): void {
        const tab = this.tab(id)
        if (tab.inUse?.key !== holder.key) {
            throw new BrowserError(409, 'tab_in_use', tab.inUse ? `${tab.inUse.label} took this tab while the call waited.` : 'The tab was released while the call waited — call again.')
        }
    }

    /** `holderKey` given: only that holder may let go. Absent: the person releases whoever holds it. */
    release(id: string, holderKey?: string): BrowserTab {
        const tab = holderKey ? this.agentTab(id) : this.tab(id)
        if (!tab.inUse) return tab
        if (holderKey && tab.inUse.key !== holderKey) throw new BrowserError(409, 'tab_in_use', `${tab.inUse.label} is using this tab — only it or the person can release it.`)
        tab.inUse = null
        this.tokens.delete(id)
        this.lastUsed.delete(id)
        this.proxies.get(id)?.setToken(null)
        this.changed()
        return tab
    }

    /** A CDP endpoint for the holder (Orca's per-tab proxy): a fresh token per claim, one client at a time. */
    async cdp(id: string, holder: BrowserHolder): Promise<{ tab: BrowserTab; endpoint: string; httpEndpoint: string }> {
        await this.held(id, holder)
        let proxy = this.proxies.get(id)
        if (!proxy) {
            proxy = new CdpProxy(`climanager-tab-${id}`, () => this.guests.get(id) ?? null, { onClient: (connected) => this.cdpClient(id, connected) })
            this.proxies.set(id, proxy)
        }
        await proxy.start()
        if (this.proxies.get(id) !== proxy) {
            proxy.stop()
            throw new BrowserError(404, 'not_found', 'The tab closed while the endpoint was starting.')
        }
        this.stillHeld(id, holder)
        const held = this.tokens.get(id)
        if (!held || held.key !== holder.key) {
            const token = randomBytes(24).toString('hex')
            this.tokens.set(id, { key: holder.key, token })
            proxy.setToken(token)
        }
        return { tab: this.tab(id), endpoint: proxy.endpoint()!, httpEndpoint: proxy.httpEndpoint()! }
    }

    private cdpClient(id: string, connected: boolean): void {
        const tab = this.tabs.find((entry) => entry.id === id)
        if (!tab?.inUse || tab.inUse.cdp === connected) return
        tab.inUse.cdp = connected
        this.lastUsed.set(id, this.now())
        this.changed()
    }

    private expire(tab: BrowserTab): boolean {
        if (!tab.inUse || tab.inUse.cdp) return false
        const idle = this.deps.claimIdleMs ?? BROWSER_CLAIM_IDLE_MS
        if (this.now() - (this.lastUsed.get(tab.id) ?? tab.inUse.since) < idle) return false
        this.release(tab.id)
        return true
    }

    private startSweeper(): void {
        if (this.sweeper) return
        const every = Math.max(250, Math.min(5_000, (this.deps.claimIdleMs ?? BROWSER_CLAIM_IDLE_MS) / 4))
        this.sweeper = setInterval(() => {
            for (const tab of [...this.tabs]) this.expire(tab)
            if (!this.tabs.some((tab) => tab.inUse) && this.sweeper) {
                clearInterval(this.sweeper)
                this.sweeper = null
            }
        }, every)
        this.sweeper.unref?.()
    }

    /** The window reports a tab's guest. Only a `<webview>` in our partition, inside the main window, counts. */
    attach(id: string, contents: WebContents | undefined): boolean {
        const tab = this.tabs.find((entry) => entry.id === id)
        const host = this.deps.hostContents()
        if (!tab || !contents || contents.isDestroyed() || contents.getType() !== 'webview' || !host || contents.hostWebContents !== host || !this.deps.isBrowserSession(contents, !!tab.isPrivate)) {
            return false
        }
        if (this.guests.get(id) === contents) return true
        this.guests.set(id, contents)
        this.watch(tab.id, contents)
        if (id === this.activeId) this.applyZoom(id)
        // the page may have set its title before the window could report the guest
        const title = contents.getTitle()
        const url = contents.getURL()
        if (url) tab.url = url
        if (title && title !== url) tab.title = title.slice(0, 300)
        tab.loading = contents.isLoading()
        this.changed()
        for (const resolve of this.waiting.get(id) ?? []) resolve(contents)
        this.waiting.delete(id)
        return true
    }

    private watch(id: string, contents: WebContents): void {
        const escapeTag = `climanager-escape-${randomBytes(16).toString('hex')}`
        const installInputListeners = (): void => {
            this.escapeInputs.delete(contents)
            this.listenForWheelZoom(contents)
            if (!contents.isDestroyed()) void this.run(contents, escapeReturnScript(escapeTag)).catch(() => undefined)
        }
        const update = (change: Partial<BrowserTab>): void => {
            const tab = this.tabs.find((entry) => entry.id === id)
            if (!tab || this.guests.get(id) !== contents) return
            Object.assign(tab, change)
            this.changed()
        }
        contents.on('page-title-updated', (_event, title) => update({ title: title.slice(0, 300) }))
        contents.on('page-favicon-updated', (_event, favicons) => {
            const icon = favicons.find((value) => /^https?:/i.test(value))
            update({ favicon: icon ?? null })
        })
        const history = (): Pick<BrowserTab, 'canGoBack' | 'canGoForward'> => ({
            canGoBack: contents.navigationHistory.canGoBack(),
            canGoForward: contents.navigationHistory.canGoForward()
        })
        contents.on('did-navigate', (_event, url) => {
            update({ url, failedUrl: undefined, ...history() })
            if (id === this.activeId) this.applyZoom(id)
        })
        contents.on('dom-ready', installInputListeners)
        installInputListeners()
        contents.on('before-input-event', (event, input) => {
            if (input.key === 'Escape' && input.type === 'keyDown') {
                const tab = this.tabs.find((entry) => entry.id === id)
                if (id === this.activeId && tab && !tab.inUse && !input.isAutoRepeat && !input.isComposing) {
                    this.escapeInputs.set(contents, this.now())
                } else this.escapeInputs.delete(contents)
                return
            }
            // a key pressed in the page reaches the guest's own event, not the window's (Electron 39, measured: T651)
            const key = browserZoomKey(input, process.platform === 'darwin')
            if (!key || this.tabs.find((entry) => entry.id === id)?.inUse) return
            event.preventDefault()
            if (input.type === 'keyDown') this.deps.send('browser-zoom-key', { id, key })
        })
        contents.on('console-message', (details) => {
            const message = details.message
            if (message === escapeTag) {
                const pressedAt = this.escapeInputs.get(contents)
                const tab = this.tabs.find((entry) => entry.id === id)
                this.escapeInputs.delete(contents)
                if (pressedAt !== undefined && this.now() - pressedAt <= ESCAPE_SIGNAL_MS &&
                    id === this.activeId && tab && !tab.inUse && this.guests.get(id) === contents && details.frame === contents.mainFrame) {
                    this.deps.send('browser-escape', id)
                }
                return
            }
            if (typeof message !== 'string' || !message.startsWith(this.wheelTag)) return
            const deltaY = Number(message.slice(this.wheelTag.length))
            const tab = this.tabs.find((entry) => entry.id === id)
            if (!tab || !Number.isFinite(deltaY) || this.guests.get(id) !== contents) return
            const zoom = wheelBrowserZoom(tab.zoom, deltaY)
            if (zoom === tab.zoom) return
            tab.zoom = zoom
            this.applyZoom(id)
            this.changed()
        })
        contents.on('did-navigate-in-page', (_event, url, isMainFrame) => { if (isMainFrame) update({ url, ...history() }) })
        contents.on('did-start-navigation', (details) => {
            const tab = this.tabs.find((entry) => entry.id === id)
            if (details.isMainFrame && !details.isSameDocument && tab?.failedUrl) update({ failedUrl: undefined })
        })
        contents.on('did-fail-load', (_event, code, _description, url, isMainFrame) => {
            if (isMainFrame && code !== NAVIGATION_ABORTED && code !== NAVIGATION_STOPPED) update({ failedUrl: url })
        })
        contents.on('did-start-loading', () => update({ loading: true }))
        contents.on('did-stop-loading', () => update({ loading: false, ...history() }))
        contents.on('will-navigate', (event) => { if (!isAllowedBrowserUrl(event.url)) event.preventDefault() })
        contents.on('will-redirect', (event) => { if (!isAllowedBrowserUrl(event.url)) event.preventDefault() })
        contents.setWindowOpenHandler(({ url }) => {
            const tab = this.tabs.find((entry) => entry.id === id)
            if (tab && isAllowedBrowserUrl(url) && url !== 'about:blank') {
                try {
                    this.open({
                        url, isPrivate: tab.isPrivate, opener: tab.openedBy, sessionId: tab.sessionId, tags: tab.tags,
                        activate: tab.isPrivate || !this.privateSelected
                    })
                } catch {
                    // too many tabs: the popup is simply not opened
                }
            }
            return { action: 'deny' }
        })
        contents.once('destroyed', () => {
            if (this.guests.get(id) !== contents) return
            this.guests.delete(id)
            this.proxies.get(id)?.dropClient()
        })
    }

    /** The tab's guest, waiting a little for the window to draw it (an agent can open a tab while the page is in the back). */
    guest(id: string): Promise<WebContents> {
        this.tab(id)
        const ready = this.guests.get(id)
        if (ready && !ready.isDestroyed()) return Promise.resolve(ready)
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                const list = this.waiting.get(id)?.filter((entry) => entry !== done) ?? []
                if (list.length) this.waiting.set(id, list)
                else this.waiting.delete(id)
                reject(new BrowserError(409, 'tab_not_ready', 'The Browser tab has not loaded yet — try again in a moment.'))
            }, this.deps.attachTimeoutMs ?? ATTACH_TIMEOUT_MS)
            const done = (contents: WebContents | null): void => {
                clearTimeout(timer)
                if (contents) resolve(contents)
                else reject(new BrowserError(409, 'tab_not_ready', 'The Browser tab closed.'))
            }
            this.waiting.set(id, [...(this.waiting.get(id) ?? []), done])
        })
    }

    /**
     * ⌘ or a pinch on the wheel. On macOS Chromium never turns a wheel into a zoom (no `zoom-changed`) and Electron
     * keeps the pinch's visual zoom off, so a listener in our isolated world takes the wheel the page left alone.
     */
    private listenForWheelZoom(contents: WebContents): void {
        if (contents.isDestroyed()) return
        void this.run(contents, zoomWheelScript(this.wheelTag)).catch(() => undefined)
    }

    private async run<T>(contents: WebContents, code: string): Promise<T> {
        return (await contents.executeJavaScriptInIsolatedWorld(BROWSER_WORLD_ID, [{ code }], false)) as T
    }

    async snapshot(id: string, holder: BrowserHolder): Promise<BrowserSnapshot & { tab: BrowserTab }> {
        const contents = await this.held(id, holder)
        const snapshot = await this.run<BrowserSnapshot>(contents, snapshotScript(SNAPSHOT_ELEMENTS, SNAPSHOT_TEXT))
        return { tab: this.tab(id), ...snapshot }
    }

    private async locate(contents: WebContents, ref: string): Promise<{ x: number; y: number }> {
        const found = await this.run<{ x: number; y: number } | { error: string }>(contents, locateScript(ref))
        if ('error' in found) throw new BrowserError(409, found.error, found.error === 'stale_ref' ? 'That ref is gone — take a new snapshot.' : 'That element is not visible.')
        return found
    }

    async click(id: string, ref: string, holder: BrowserHolder): Promise<BrowserTab> {
        const contents = await this.held(id, holder)
        const { x, y } = await this.locate(contents, ref)
        this.stillHeld(id, holder)
        // the page measures in CSS pixels; input lands in the view's, which a zoomed page scales
        const scale = contents.getZoomFactor()
        const at = { x: Math.round(x * scale), y: Math.round(y * scale) }
        contents.sendInputEvent({ type: 'mouseMove', ...at })
        contents.sendInputEvent({ type: 'mouseDown', ...at, button: 'left', clickCount: 1 })
        contents.sendInputEvent({ type: 'mouseUp', ...at, button: 'left', clickCount: 1 })
        return this.tab(id)
    }

    async fill(id: string, ref: string, text: string, holder: BrowserHolder): Promise<BrowserTab> {
        const contents = await this.held(id, holder)
        const result = await this.run<{ ok: true } | { error: string }>(contents, focusForFillScript(ref))
        if ('error' in result) throw new BrowserError(409, result.error, result.error === 'stale_ref' ? 'That ref is gone — take a new snapshot.' : 'That element does not take text.')
        this.stillHeld(id, holder)
        if (text) await contents.insertText(text)
        else contents.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' })
        return this.tab(id)
    }

    async press(id: string, key: string, holder: BrowserHolder): Promise<BrowserTab> {
        if (!KEY_CODES.has(key)) throw new BrowserError(400, 'bad_key', `key must be one of: ${[...KEY_CODES].join(', ')}`)
        const contents = await this.held(id, holder)
        contents.sendInputEvent({ type: 'keyDown', keyCode: key })
        if (key === 'Enter') contents.sendInputEvent({ type: 'char', keyCode: '\r' })
        contents.sendInputEvent({ type: 'keyUp', keyCode: key })
        return this.tab(id)
    }

    async screenshot(id: string, holder: BrowserHolder): Promise<{ tab: BrowserTab; path: string; width: number; height: number }> {
        const contents = await this.held(id, holder)
        const image = await contents.capturePage(undefined, HIDDEN_CAPTURE)
        if (image.isEmpty()) throw new BrowserError(409, 'not_drawn', 'The tab has not drawn anything yet.')
        const path = this.writeImage('browser-shots', `${id}-${this.now()}.png`, image.toPNG())
        const size = image.getSize()
        return { tab: this.tab(id), path, width: size.width, height: size.height }
    }

    /** The person points at an element; null when they pressed Esc or the pick was cancelled. */
    async pick(id: string): Promise<BrowserPick | null> {
        if (this.tab(id).isPrivate) throw new BrowserError(403, 'private_tab', 'Pick is off in private tabs.')
        const contents = await this.guest(id)
        contents.focus()
        const picked = await this.run<Omit<BrowserPick, 'screenshotPath'> | null>(contents, PICK_SCRIPT)
        if (!picked) return null
        let screenshotPath: string | null = null
        try {
            const scale = contents.getZoomFactor()
            const rect = {
                x: Math.max(0, Math.floor(picked.rect.x * scale)),
                y: Math.max(0, Math.floor(picked.rect.y * scale)),
                width: Math.max(1, Math.ceil(picked.rect.width * scale)),
                height: Math.max(1, Math.ceil(picked.rect.height * scale))
            }
            const image = await contents.capturePage(rect)
            if (!image.isEmpty()) screenshotPath = this.writeImage('browser-picks', `${randomUUID().slice(0, 8)}.png`, image.toPNG())
        } catch {
            screenshotPath = null
        }
        return { ...picked, screenshotPath }
    }

    async cancelPick(id: string): Promise<void> {
        const contents = this.guests.get(id)
        if (contents && !contents.isDestroyed()) await this.run(contents, CANCEL_PICK_SCRIPT).catch(() => undefined)
    }

    /** A closed session's tabs stay open; what it was using is released. */
    forgetSession(sessionId: string): void {
        let changed = false
        for (const tab of this.tabs) {
            if (tab.inUse?.sessionId === sessionId) this.release(tab.id)
            if (tab.sessionId === sessionId) {
                tab.sessionId = null
                changed = true
            }
        }
        if (changed) this.changed()
    }

    sessionLabel(sessionId: string): string {
        return this.deps.sessionName(sessionId) ?? sessionId.slice(0, 8)
    }

    private writeImage(folder: string, name: string, bytes: Buffer): string {
        const dir = join(this.deps.dataDir, folder)
        mkdirSync(dir, { recursive: true, mode: 0o700 })
        const path = join(dir, name)
        writeFileSync(path, bytes, { mode: 0o600 })
        chmodSync(path, 0o600)
        return path
    }

    private changed(): void {
        this.revision++
        this.deps.send('browser-state', this.state())
    }
}
