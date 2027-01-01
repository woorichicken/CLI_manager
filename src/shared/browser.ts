/** The in-app Browser tab (decision 0026): what main and the window share. */

/** Its own cookie store: nothing the app, a document frame (0013) or a plugin (0016) keeps is in it. */
export const BROWSER_PARTITION = 'persist:climanager-browser'
export const PRIVATE_BROWSER_PARTITION = 'persist:climanager-browser-private'

export const BROWSER_TAB_LIMIT = 20
/** A claim with no CDP client lasts this long after its last command. */
export const BROWSER_CLAIM_IDLE_MS = 60_000

export type BrowserOpener = { kind: 'person' } | { kind: 'session'; sessionId: string; name: string } | { kind: 'api'; client: string }

export interface BrowserTab {
    isPrivate?: boolean
    id: string
    url: string
    failedUrl?: string
    title: string
    favicon: string | null
    loading: boolean
    openedBy: BrowserOpener
    /** The session the tab is for: a pick goes there first. Any session may use any tab, one at a time (`inUse`). */
    sessionId: string | null
    tags: string[]
    /** A name the person or an agent gave the tab; the tab row shows it instead of the page title. */
    name: string | null
    canGoBack: boolean
    canGoForward: boolean
    openedAt: number
    inUse: BrowserTabUse | null
    /**
     * The page zoom the person set on this tab (1 = 100%), kept while the app runs. Chromium shares a zoom between the
     * pages of one host, so the tab gets its own again whenever it comes to the front or loads a page.
     */
    zoom: number
}

/** Who is using the tab now: others are refused until it is released, its CDP client leaves and it idles, or its session ends. */
export type BrowserHistoryStep = 'back' | 'forward' | 'reload' | 'stop'

export interface BrowserTabUse {
    /** `session:<id>` or `api:<client>`. */
    key: string
    label: string
    sessionId: string | null
    since: number
    /** A CDP client is connected. */
    cdp: boolean
}

export interface BrowserHolder {
    key: string
    label: string
    sessionId: string | null
}

export interface BrowserExtension {
    id: string
    name: string
    version: string
    required: string[]
    optional: string[]
    sites: string[]
    icon?: string
    popup?: string
    extensionId?: string
    source?: string
    onePassword?: boolean
    enabled: boolean
    blocked?: string
}

export type ChromeExtensionChoice = Pick<BrowserExtension, 'id' | 'name' | 'version'>

export interface BrowserExtensionList {
    installed: BrowserExtension[]
    review?: BrowserExtension
    chrome?: ChromeExtensionChoice[]
}

export interface BrowserExtensionPopupAnchor {
    tabId: string
    right: number
    bottom: number
}

export type ExtensionAction = 'toolbar' | 'list' | 'chrome' | 'choose' | 'review' | 'cancel' | 'enable' | 'disable' | 'remove' | 'popup' | 'welcome' | 'private' | 'clear-private'

export interface BrowserState {
    tabs: BrowserTab[]
    activeId: string | null
}

export interface BrowserWindowState extends BrowserState {
    revision: number
}

export interface BrowserPick {
    url: string
    title: string
    selector: string
    tag: string
    text: string
    rect: { x: number; y: number; width: number; height: number }
    style: { color: string; background: string; font: string }
    screenshotPath: string | null
}

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:'])

/**
 * What the address bar and the API accept: http(s) only. A bare host or `localhost:5173` becomes http(s); anything
 * else (file:, javascript:, climanager-*:, data:) is null.
 */
export function normalizeBrowserUrl(raw: string): string | null {
    const text = raw.trim()
    if (!text || text.length > 4096 || /[\u0000-\u001f]/.test(text)) return null
    if (/^about:blank$/i.test(text)) return 'about:blank'
    const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(text) && !/^(localhost|[\w.-]+):\d+/i.test(text)
    const candidate = hasScheme ? text : `${/^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(text) ? 'http' : 'https'}://${text}`
    try {
        const url = new URL(candidate)
        if (!ALLOWED_PROTOCOLS.has(url.protocol) || !url.hostname) return null
        return url.toString()
    } catch {
        return null
    }
}

export function isAllowedBrowserUrl(raw: string): boolean {
    if (raw === 'about:blank') return true
    try {
        return ALLOWED_PROTOCOLS.has(new URL(raw).protocol)
    } catch {
        return false
    }
}

export function browserLoginHostname(url: string | undefined): string {
    if (!url) return ''
    try {
        const { protocol, hostname } = new URL(url)
        return ALLOWED_PROTOCOLS.has(protocol) ? hostname : ''
    } catch {
        return ''
    }
}

export function cleanBrowserTags(raw: unknown): string[] {
    if (!Array.isArray(raw)) return []
    const seen = new Set<string>()
    const tags: string[] = []
    for (const value of raw) {
        if (typeof value !== 'string') continue
        const tag = value.replace(/^#+/, '').replace(/\s+/g, ' ').trim().slice(0, 32)
        if (!tag || seen.has(tag.toLowerCase())) continue
        seen.add(tag.toLowerCase())
        tags.push(tag)
        if (tags.length >= 8) break
    }
    return tags
}

/** A page opened in the Browser tab before. */
export interface BrowserVisit {
    url: string
    title: string
    count: number
    /** The last time it was opened. */
    at: number
}

export const BROWSER_SUGGESTIONS_MAX = 8
const PORT_SUGGESTIONS_MAX = 4
/** A page not opened for this long counts half. */
const VISIT_HALF_LIFE_MS = 14 * 24 * 60 * 60 * 1000

const wordsOf = (query: string): string[] => query.toLowerCase().split(/\s+/).filter(Boolean)

/** Every word in the title or the address; most used and most recent first. */
export function rankVisits(visits: readonly BrowserVisit[], query: string, limit: number, now: number): BrowserVisit[] {
    const words = wordsOf(query)
    const weight = (visit: BrowserVisit): number => visit.count * 0.5 ** (Math.max(0, now - visit.at) / VISIT_HALF_LIFE_MS)
    return visits
        .filter((visit) => {
            const text = `${visit.title} ${visit.url}`.toLowerCase()
            return words.every((word) => text.includes(word))
        })
        .sort((a, b) => weight(b) - weight(a) || b.at - a.at)
        .slice(0, limit)
}

/** This Mac's listening servers that belong to a folder, less those already offered as a visited page. */
export function portSuggestions(ports: readonly { port: number; command: string; cwd?: string }[], query: string, visits: readonly BrowserVisit[]): { url: string; label: string; detail: string }[] {
    const words = wordsOf(query)
    const offered = new Set(visits.map((visit) => new URL(visit.url).host))
    const seen = new Set<number>()
    return ports
        .filter(({ port, cwd }) => {
            if (!cwd || cwd === '/' || seen.has(port) || offered.has(`localhost:${port}`) || offered.has(`127.0.0.1:${port}`)) return false
            seen.add(port)
            return true
        })
        .map(({ port, command, cwd }) => ({ url: `http://localhost:${port}/`, label: `localhost:${port}`, detail: `${command} · ${cwd!.split('/').filter(Boolean).at(-1)}` }))
        .filter((entry) => {
            const text = `${entry.url} ${entry.label} ${entry.detail}`.toLowerCase()
            return words.every((word) => text.includes(word))
        })
        .slice(0, PORT_SUGGESTIONS_MAX)
}

export const BROWSER_NAME_MAX = 80

export function cleanBrowserName(raw: unknown): string | null {
    if (typeof raw !== 'string') return null
    const name = raw.replace(/\s+/g, ' ').trim().slice(0, BROWSER_NAME_MAX)
    return name || null
}

export function browserTabAddress(tab: Pick<BrowserTab, 'url' | 'failedUrl'>): string {
    return tab.failedUrl ?? tab.url
}

/** What the tab row calls a tab: its name, else the page title, else the address. */
export function browserTabLabel(tab: Pick<BrowserTab, 'name' | 'title' | 'url' | 'failedUrl' | 'isPrivate'>): string {
    if (tab.isPrivate) return 'Private tab'
    if (tab.name) return tab.name
    if (tab.failedUrl) return tab.failedUrl
    if (!tab.url || tab.url === 'about:blank') return 'New tab'
    return tab.title || tab.url
}

export function openerLabel(opener: BrowserOpener): string {
    if (opener.kind === 'person') return 'you'
    if (opener.kind === 'session') return opener.name
    return opener.client || 'API'
}

/** The words that go into a session's input box for a pick — not sent; the person presses Enter. */
export function pickMessage(pick: BrowserPick, comment: string): string {
    const lines = [
        `From the in-app browser — ${pick.url}`,
        `Element: ${pick.tag}${pick.text ? ` "${pick.text}"` : ''}  (${pick.selector})`,
        `Size: ${Math.round(pick.rect.width)}×${Math.round(pick.rect.height)} at (${Math.round(pick.rect.x)}, ${Math.round(pick.rect.y)}) · color ${pick.style.color} on ${pick.style.background} · font ${pick.style.font}`
    ]
    if (pick.screenshotPath) lines.push(`Screenshot: ${pick.screenshotPath}`)
    const words = comment.trim()
    if (words) lines.push('', ...words.split('\n').map((line) => `> ${line}`))
    return `${lines.join('\n')}\n`
}

export type BrowserResult<T> = { ok: T; error?: undefined } | { ok?: undefined; error: string }

/** The window's side of the Browser tab (preload `window.api.browser`). */
/** The document zoom's ends (Chrome's 50%–300%): the keys step between them, the wheel and a pinch stay inside them. */
export const BROWSER_ZOOM_MIN = 0.5
export const BROWSER_ZOOM_MAX = 3
/** ⌘ or a pinch on the wheel: the Map's rate — a mouse notch (deltaY ±100) is ×0.82 or ×1.22, a pinch is smooth. */
const BROWSER_WHEEL_RATE = 0.002

/** A zoom the window or the API asks for: a number within the ends, rounded to a whole percent; null otherwise. */
export function cleanBrowserZoom(value: unknown): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null
    const rounded = Math.round(value * 100) / 100
    return rounded >= BROWSER_ZOOM_MIN && rounded <= BROWSER_ZOOM_MAX ? rounded : null
}

/** The zoom after a ⌘ wheel or pinch step of `deltaY` (pixels), held within the ends. */
export function wheelBrowserZoom(zoom: number, deltaY: number): number {
    const next = Math.min(BROWSER_ZOOM_MAX, Math.max(BROWSER_ZOOM_MIN, zoom * Math.exp(-deltaY * BROWSER_WHEEL_RATE)))
    return Math.round(next * 100) / 100
}

/**
 * The zoom key of an input inside a tab's page, or null: ⌘ alone with `=` `-` `0`, or ⌘ (with ⇧ or not) and `+`
 * (Ctrl elsewhere). Any other modifier (⌥⌘-, ⌃⌘=) is the page's.
 */
export function browserZoomKey(input: { key: string; meta: boolean; control: boolean; alt: boolean; shift: boolean }, mac: boolean): string | null {
    const primary = mac ? input.meta : input.control
    const other = mac ? input.control : input.meta
    if (!primary || other || input.alt) return null
    if (input.key === '+') return '+'
    return !input.shift && (input.key === '=' || input.key === '-' || input.key === '0') ? input.key : null
}

/** ⌘+ / ⌘- / ⌘0 pressed inside a tab's page: main hands the key to the window, which steps the zoom like a document's. */
export interface BrowserZoomKey {
    id: string
    key: string
}

export interface BrowserWindowApi {
    shown: (id: string | null) => Promise<BrowserResult<void>>
    extensions: (action: ExtensionAction, id?: string, anchor?: BrowserExtensionPopupAnchor) => Promise<BrowserResult<BrowserExtensionList>>
    onExtensionToolbarChanged: (listener: () => void) => () => void
    state: () => Promise<BrowserResult<BrowserWindowState>>
    onState: (listener: (state: BrowserWindowState) => void) => () => void
    open: (url: string) => Promise<BrowserResult<BrowserTab>>
    close: (id: string) => Promise<BrowserResult<void>>
    select: (id: string) => Promise<BrowserResult<void>>
    navigate: (id: string, url: string) => Promise<BrowserResult<BrowserTab>>
    history: (id: string, direction: BrowserHistoryStep) => Promise<BrowserResult<void>>
    assign: (id: string, sessionId: string | null) => Promise<BrowserResult<BrowserTab>>
    /** The person takes the tab back from whoever is using it. */
    release: (id: string) => Promise<BrowserResult<BrowserTab>>
    setTags: (id: string, tags: string[]) => Promise<BrowserResult<BrowserTab>>
    /** An empty name clears it: the tab is called by its page title again. */
    rename: (id: string, name: string) => Promise<BrowserResult<BrowserTab>>
    attach: (id: string, webContentsId: number) => Promise<BrowserResult<boolean>>
    pick: (id: string) => Promise<BrowserResult<BrowserPick | null>>
    cancelPick: (id: string) => Promise<BrowserResult<void>>
    /** Sets the tab's page zoom (1 = 100%). */
    zoom: (id: string, factor: number) => Promise<BrowserResult<BrowserTab>>
    onZoomKey: (listener: (request: BrowserZoomKey) => void) => () => void
    onEscape: (listener: (id: string) => void) => () => void
    cookieSources: (hostname: string) => Promise<BrowserResult<{ sources: BrowserCookieSource[]; defaultHost: string }>>
    importCookies: (sourceId: string, domains: string[]) => Promise<BrowserResult<BrowserCookieImport>>
    clearCookies: () => Promise<BrowserResult<boolean>>
    loginHint: (tabId: string) => Promise<BrowserResult<BrowserLoginHint | null>>
    loginHintSettings: () => Promise<BrowserResult<boolean>>
    setLoginHintEnabled: (enabled: boolean) => Promise<BrowserResult<boolean>>
    dismissLoginHint: (tabId: string, hintId: string) => Promise<BrowserResult<boolean>>
    useLoginHint: (tabId: string, hintId: string, sourceId: string) => Promise<BrowserResult<BrowserLoginOutcome>>
    /** Pages opened before that hold every word of the query. */
    suggest: (query: string) => Promise<BrowserResult<BrowserVisit[]>>
    clearVisits: () => Promise<BrowserResult<boolean>>
}

export interface BrowserLoginProfile {
    id: string
    label: string
    sharedDomains: string[]
}

export interface BrowserLoginHint {
    id: string
    host: string
    profiles: BrowserLoginProfile[]
}

export type BrowserLoginOutcome = 'loaded' | 'still-sign-in' | 'could-not-verify'

export interface BrowserCookieSource {
    id: string
    label: string
}

export interface BrowserCookieImport {
    imported: number
    domains: string[]
    /** The asked-for sites that got at least one cookie. */
    movedDomains: string[]
    skippedGoogle: number
    failed: number
}
