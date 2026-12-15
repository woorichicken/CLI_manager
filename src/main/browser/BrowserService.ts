import { randomUUID } from 'crypto'
import { chmodSync, mkdirSync, writeFileSync } from 'fs'
import { join } from 'path'
import type { WebContents } from 'electron'
import {
    BROWSER_TAB_LIMIT,
    cleanBrowserTags,
    isAllowedBrowserUrl,
    normalizeBrowserUrl,
    type BrowserOpener,
    type BrowserPick,
    type BrowserState,
    type BrowserTab
} from '../../shared/browser'
import { BROWSER_WORLD_ID, CANCEL_PICK_SCRIPT, focusForFillScript, locateScript, PICK_SCRIPT, snapshotScript } from './browserScripts'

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
    isBrowserSession: (contents: WebContents) => boolean
    /** The main window's renderer: the only host a tab may attach to. */
    hostContents: () => WebContents | null
    now?: () => number
    attachTimeoutMs?: number
}

export interface OpenTabInput {
    url: string
    opener: BrowserOpener
    sessionId?: string | null
    tags?: unknown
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
const KEY_CODES = new Set(['Enter', 'Tab', 'Escape', 'Backspace', 'Delete', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Space'])

/**
 * The in-app Browser's tabs (decision 0025). Main holds the list; the window draws one `<webview>` per tab and reports
 * its guest here. Agents drive a tab through the Control API only when the tab is theirs: opened by their session, or
 * given to it by the person.
 */
export class BrowserService {
    private tabs: BrowserTab[] = []
    private activeId: string | null = null
    private readonly guests = new Map<string, WebContents>()
    private readonly waiting = new Map<string, Array<(contents: WebContents | null) => void>>()
    private readonly now: () => number

    constructor(private readonly deps: BrowserServiceDeps) {
        this.now = deps.now ?? Date.now
    }

    state(): BrowserState {
        return { tabs: this.tabs.map((tab) => ({ ...tab, tags: [...tab.tags] })), activeId: this.activeId }
    }

    tab(id: string): BrowserTab {
        const tab = this.tabs.find((entry) => entry.id === id)
        if (!tab) throw new BrowserError(404, 'tab_not_found', `No browser tab "${id}".`)
        return tab
    }

    open(input: OpenTabInput): BrowserTab {
        const url = normalizeBrowserUrl(input.url)
        if (!url) throw new BrowserError(400, 'bad_url', 'Only http and https addresses open in the Browser tab.')
        if (this.tabs.length >= BROWSER_TAB_LIMIT) throw new BrowserError(409, 'too_many_tabs', `The Browser holds ${BROWSER_TAB_LIMIT} tabs at most — close one first.`)
        const tab: BrowserTab = {
            id: randomUUID().slice(0, 8),
            url,
            title: url,
            favicon: null,
            loading: true,
            openedBy: input.opener,
            sessionId: input.sessionId ?? (input.opener.kind === 'session' ? input.opener.sessionId : null),
            tags: cleanBrowserTags(input.tags),
            openedAt: this.now()
        }
        this.tabs.push(tab)
        if (input.activate !== false || !this.activeId) this.activeId = tab.id
        this.changed()
        return tab
    }

    close(id: string): void {
        this.tab(id)
        this.tabs = this.tabs.filter((tab) => tab.id !== id)
        const guest = this.guests.get(id)
        this.guests.delete(id)
        if (guest && !guest.isDestroyed()) guest.close()
        if (this.activeId === id) this.activeId = this.tabs.at(-1)?.id ?? null
        this.changed()
    }

    select(id: string): void {
        this.tab(id)
        this.activeId = id
        this.changed()
    }

    assign(id: string, sessionId: string | null): BrowserTab {
        const tab = this.tab(id)
        tab.sessionId = sessionId
        this.changed()
        return tab
    }

    setTags(id: string, tags: unknown): BrowserTab {
        const tab = this.tab(id)
        tab.tags = cleanBrowserTags(tags)
        this.changed()
        return tab
    }

    async navigate(id: string, raw: string): Promise<BrowserTab> {
        const url = normalizeBrowserUrl(raw)
        if (!url) throw new BrowserError(400, 'bad_url', 'Only http and https addresses open in the Browser tab.')
        const guest = await this.guest(id)
        void guest.loadURL(url).catch(() => undefined)
        return this.tab(id)
    }

    async history(id: string, direction: 'back' | 'forward' | 'reload'): Promise<void> {
        const guest = await this.guest(id)
        const nav = guest.navigationHistory
        if (direction === 'back' && nav.canGoBack()) nav.goBack()
        else if (direction === 'forward' && nav.canGoForward()) nav.goForward()
        else if (direction === 'reload') guest.reload()
    }

    /** A session that started a session-bound tab, or the person gave it the tab. Callers without a session may only drive tabs the API opened without one. */
    canDrive(tab: BrowserTab, caller?: string): boolean {
        if (caller) return tab.sessionId === caller
        return tab.openedBy.kind === 'api' && tab.sessionId === null
    }

    driven(id: string, caller?: string): BrowserTab {
        const tab = this.tab(id)
        if (!this.canDrive(tab, caller)) {
            throw new BrowserError(409, 'not_your_tab', 'This tab belongs to the person or another session. Open your own tab, or ask the person to give this one to your session.')
        }
        return tab
    }

    /** The window reports a tab's guest. Only a `<webview>` in our partition, inside the main window, counts. */
    attach(id: string, contents: WebContents | undefined): boolean {
        const tab = this.tabs.find((entry) => entry.id === id)
        const host = this.deps.hostContents()
        if (!tab || !contents || contents.isDestroyed() || contents.getType() !== 'webview' || !host || contents.hostWebContents !== host || !this.deps.isBrowserSession(contents)) {
            return false
        }
        if (this.guests.get(id) === contents) return true
        this.guests.set(id, contents)
        this.watch(tab.id, contents)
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
        contents.on('did-navigate', (_event, url) => update({ url }))
        contents.on('did-navigate-in-page', (_event, url, isMainFrame) => { if (isMainFrame) update({ url }) })
        contents.on('did-start-loading', () => update({ loading: true }))
        contents.on('did-stop-loading', () => update({ loading: false }))
        contents.on('will-navigate', (event) => { if (!isAllowedBrowserUrl(event.url)) event.preventDefault() })
        contents.on('will-redirect', (event) => { if (!isAllowedBrowserUrl(event.url)) event.preventDefault() })
        contents.setWindowOpenHandler(({ url }) => {
            const tab = this.tabs.find((entry) => entry.id === id)
            if (tab && isAllowedBrowserUrl(url) && url !== 'about:blank') {
                try {
                    this.open({ url, opener: tab.openedBy, sessionId: tab.sessionId, tags: tab.tags })
                } catch {
                    // too many tabs: the popup is simply not opened
                }
            }
            return { action: 'deny' }
        })
        contents.once('destroyed', () => {
            if (this.guests.get(id) === contents) this.guests.delete(id)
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

    private async run<T>(contents: WebContents, code: string): Promise<T> {
        return (await contents.executeJavaScriptInIsolatedWorld(BROWSER_WORLD_ID, [{ code }], false)) as T
    }

    async snapshot(id: string, caller?: string): Promise<BrowserSnapshot & { tab: BrowserTab }> {
        this.driven(id, caller)
        const contents = await this.guest(id)
        const snapshot = await this.run<BrowserSnapshot>(contents, snapshotScript(SNAPSHOT_ELEMENTS, SNAPSHOT_TEXT))
        return { tab: this.tab(id), ...snapshot }
    }

    private async locate(contents: WebContents, ref: string): Promise<{ x: number; y: number }> {
        const found = await this.run<{ x: number; y: number } | { error: string }>(contents, locateScript(ref))
        if ('error' in found) throw new BrowserError(409, found.error, found.error === 'stale_ref' ? 'That ref is gone — take a new snapshot.' : 'That element is not visible.')
        return found
    }

    async click(id: string, ref: string, caller?: string): Promise<BrowserTab> {
        this.driven(id, caller)
        const contents = await this.guest(id)
        const { x, y } = await this.locate(contents, ref)
        const at = { x: Math.round(x), y: Math.round(y) }
        contents.sendInputEvent({ type: 'mouseMove', ...at })
        contents.sendInputEvent({ type: 'mouseDown', ...at, button: 'left', clickCount: 1 })
        contents.sendInputEvent({ type: 'mouseUp', ...at, button: 'left', clickCount: 1 })
        return this.tab(id)
    }

    async fill(id: string, ref: string, text: string, caller?: string): Promise<BrowserTab> {
        this.driven(id, caller)
        const contents = await this.guest(id)
        const result = await this.run<{ ok: true } | { error: string }>(contents, focusForFillScript(ref))
        if ('error' in result) throw new BrowserError(409, result.error, result.error === 'stale_ref' ? 'That ref is gone — take a new snapshot.' : 'That element does not take text.')
        if (text) await contents.insertText(text)
        else contents.sendInputEvent({ type: 'keyDown', keyCode: 'Backspace' })
        return this.tab(id)
    }

    async press(id: string, key: string, caller?: string): Promise<BrowserTab> {
        this.driven(id, caller)
        if (!KEY_CODES.has(key)) throw new BrowserError(400, 'bad_key', `key must be one of: ${[...KEY_CODES].join(', ')}`)
        const contents = await this.guest(id)
        contents.sendInputEvent({ type: 'keyDown', keyCode: key })
        if (key === 'Enter') contents.sendInputEvent({ type: 'char', keyCode: '\r' })
        contents.sendInputEvent({ type: 'keyUp', keyCode: key })
        return this.tab(id)
    }

    async screenshot(id: string, caller?: string): Promise<{ tab: BrowserTab; path: string; width: number; height: number }> {
        this.driven(id, caller)
        const contents = await this.guest(id)
        const image = await contents.capturePage()
        if (image.isEmpty()) throw new BrowserError(409, 'not_drawn', 'The tab has not drawn anything yet.')
        const path = this.writeImage('browser-shots', `${id}-${this.now()}.png`, image.toPNG())
        const size = image.getSize()
        return { tab: this.tab(id), path, width: size.width, height: size.height }
    }

    /** The person points at an element; null when they pressed Esc or the pick was cancelled. */
    async pick(id: string): Promise<BrowserPick | null> {
        const contents = await this.guest(id)
        contents.focus()
        const picked = await this.run<Omit<BrowserPick, 'screenshotPath'> | null>(contents, PICK_SCRIPT)
        if (!picked) return null
        let screenshotPath: string | null = null
        try {
            const rect = {
                x: Math.max(0, Math.floor(picked.rect.x)),
                y: Math.max(0, Math.floor(picked.rect.y)),
                width: Math.max(1, Math.ceil(picked.rect.width)),
                height: Math.max(1, Math.ceil(picked.rect.height))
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

    /** A closed session's tabs stay open but belong to nobody. */
    forgetSession(sessionId: string): void {
        let changed = false
        for (const tab of this.tabs) {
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
        this.deps.send('browser-state', this.state())
    }
}
