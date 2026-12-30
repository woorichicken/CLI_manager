import { WebContentsView } from 'electron'
import { getDomain } from 'tldts'

type Extension = Pick<Electron.Extension, 'manifest'>
type Details = Record<string, unknown>

const handlers = new Set([
    'commands.getAll', 'permissions.contains', 'permissions.getAll', 'runtime.openOptionsPage',
    'browserAction.getUserSettings',
    'tabs.get', 'tabs.getCurrent', 'tabs.query', 'tabs.getAllInWindow',
    'tabs.create', 'tabs.update', 'tabs.remove', 'tabs.reload', 'tabs.goBack', 'tabs.goForward',
    'windows.get', 'windows.getCurrent', 'windows.getLastFocused', 'windows.getAll', 'windows.create', 'windows.update', 'windows.remove',
    'webNavigation.getFrame', 'webNavigation.getAllFrames',
    'cookies.get', 'cookies.getAll', 'cookies.set', 'cookies.remove', 'cookies.getAllCookieStores'
])
const events = new Set([
    'tabs.onCreated', 'tabs.onUpdated', 'tabs.onActivated', 'tabs.onRemoved',
    'windows.onCreated', 'windows.onRemoved', 'windows.onFocusChanged', 'windows.onBoundsChanged',
    'webNavigation.onBeforeNavigate', 'webNavigation.onCommitted', 'webNavigation.onCompleted',
    'webNavigation.onCreatedNavigationTarget', 'webNavigation.onDOMContentLoaded',
    'webNavigation.onHistoryStateUpdated', 'cookies.onChanged'
])

function has(extension: Extension, permission: string): boolean {
    const permissions = extension.manifest.permissions
    return Array.isArray(permissions) && permissions.includes(permission)
}

function httpUrl(value: unknown): URL | undefined {
    if (typeof value !== 'string' || !URL.canParse(value)) return
    const url = new URL(value)
    if (url.protocol === 'http:' || url.protocol === 'https:') return url
}

function siteAllowed(extension: Extension, address: unknown, includeSubdomains = false): boolean {
    const url = httpUrl(address)
    const patterns = extension.manifest.host_permissions
    if (!url || !Array.isArray(patterns)) return false
    return patterns.some(pattern => {
        if (pattern === '<all_urls>') return true
        if (typeof pattern !== 'string') return false
        const match = /^(https?|\*):\/\/(\*|(?:\*\.)?[a-zA-Z0-9.-]+|\[[0-9a-fA-F:]+\])\/.*$/.exec(pattern)
        if (!match || (match[1] !== '*' && match[1] + ':' !== url.protocol)) return false
        const host = match[2].toLowerCase()
        return host === '*' || (!includeSubdomains && host === url.hostname) ||
            (host.startsWith('*.') && (url.hostname === host.slice(2) || url.hostname.endsWith(host.slice(1))))
    })
}

function visible(extension: Extension, value: unknown, address?: unknown): unknown {
    if (has(extension, 'tabs')) return value
    if (Array.isArray(value)) return value.map(item => visible(extension, item))
    if (!value || typeof value !== 'object') return value
    const copy: Details = { ...value }
    if (Array.isArray(copy.tabs)) copy.tabs = visible(extension, copy.tabs)
    if (!siteAllowed(extension, address ?? copy.url) || (copy.url !== undefined && !siteAllowed(extension, copy.url))) {
        delete copy.url
        delete copy.title
        delete copy.favIconUrl
        delete copy.pendingUrl
    } else {
        if (!siteAllowed(extension, copy.pendingUrl)) delete copy.pendingUrl
        if (!siteAllowed(extension, copy.favIconUrl)) delete copy.favIconUrl
    }
    return copy
}

function allowed(extension: Extension, name: string): boolean {
    if (name.startsWith('cookies.')) return has(extension, 'cookies')
    if (name.startsWith('webNavigation.')) return has(extension, 'webNavigation')
    return true
}

type PartitionKey = { topLevelSite: string; hasCrossSiteAncestor: boolean }
type Cookie = {
    name: string
    value: string
    domain: string
    path: string
    session: boolean
    secure: boolean
    httpOnly: boolean
    sameSite?: 'Strict' | 'Lax' | 'None'
    expires: number
    partitionKey?: PartitionKey
    partitionKeyOpaque?: boolean
}

function deny(): never {
    throw new Error('Extension request denied')
}

function partitionKey(extension: Extension, raw: unknown): PartitionKey | undefined {
    if (raw === undefined) return
    if (!raw || typeof raw !== 'object') deny()
    const { topLevelSite, hasCrossSiteAncestor = true } = raw as Details
    const url = httpUrl(topLevelSite)
    if (!url || typeof hasCrossSiteAncestor !== 'boolean' || !siteAllowed(extension, topLevelSite)) deny()
    const host = getDomain(url.hostname, { allowPrivateDomains: true }) ?? url.hostname
    const site = url.protocol + '//' + host
    if (!siteAllowed(extension, site)) deny()
    return { topLevelSite: site, hasCrossSiteAncestor }
}

function domainAllowed(extension: Extension, domain: string, secure: boolean): boolean {
    const host = domain.replace(/^\./, '')
    if (!host || !/^(?:[a-zA-Z0-9.-]+|\[[0-9a-fA-F:]+\])$/.test(host)) return false
    return (secure ? ['https://'] : ['http://', 'https://']).some(scheme =>
        siteAllowed(extension, scheme + host, domain.startsWith('.')))
}

function cookieAllowed(extension: Extension, cookie: Cookie): boolean {
    return !cookie.partitionKeyOpaque && domainAllowed(extension, cookie.domain, cookie.secure) &&
        (!cookie.partitionKey || siteAllowed(extension, cookie.partitionKey.topLevelSite))
}

function asChromeCookie(cookie: Cookie) {
    const { name, value, domain, path, secure, httpOnly, session, partitionKey } = cookie
    return {
        name, value, domain, path, secure, httpOnly, session, hostOnly: !domain.startsWith('.'), storeId: '0',
        sameSite: cookie.sameSite === 'None' ? 'no_restriction' : cookie.sameSite?.toLowerCase() ?? 'unspecified',
        ...(!session && { expirationDate: cookie.expires }), ...(partitionKey && { partitionKey })
    }
}

function matchesUrl(cookie: Cookie, url: URL): boolean {
    if (cookie.secure && url.protocol !== 'https:') return false
    const host = cookie.domain.replace(/^\./, '')
    if (host !== url.hostname && !(cookie.domain.startsWith('.') && url.hostname.endsWith(cookie.domain))) return false
    return url.pathname === cookie.path || url.pathname.startsWith(cookie.path.endsWith('/') ? cookie.path : cookie.path + '/')
}

function identity(cookie: Cookie): string {
    return JSON.stringify([cookie.name, cookie.domain, cookie.path, cookie.partitionKey?.topLevelSite, cookie.partitionKey?.hasCrossSiteAncestor])
}

export class ExtensionPolicy {
    private view?: WebContentsView
    private requests = 0
    private previous?: Map<string, Cookie>
    private refresh = Promise.resolve()
    private refreshQueued = false

    constructor(private readonly session: Electron.Session) {}

    supports(name: string): boolean {
        return handlers.has(name)
    }

    accepts(extension: Extension, name: string): boolean {
        return events.has(name) && allowed(extension, name)
    }

    result(extension: Extension, name: string, result: unknown): unknown {
        return /^(tabs|windows|webNavigation)\./.test(name) ? visible(extension, result) : result
    }

    event(extension: Extension, name: string, args: unknown[]): unknown[] | undefined {
        if (!this.accepts(extension, name)) return
        if (name === 'cookies.onChanged') return cookieAllowed(extension, (args[0] as { cookie: Cookie }).cookie) ? args : undefined
        if (name === 'tabs.onUpdated') {
            const [id, change, tab] = args
            return [id, visible(extension, change, (tab as Details).url), visible(extension, tab)]
        }
        return args.map(item => visible(extension, item))
    }

    async invoke(extension: Extension, name: string, args: unknown[], run: () => Promise<unknown>): Promise<unknown> {
        if (!handlers.has(name) || !allowed(extension, name)) deny()
        try {
            if (name.startsWith('cookies.') && name !== 'cookies.getAllCookieStores') {
                return await this.cookie(extension, name, args[0] as Details)
            }
            return this.result(extension, name, await run())
        } catch {
            deny()
        }
    }

    private async network(command: 'Network.getAllCookies' | 'Network.setCookie', params?: Details) {
        const stale = this.view?.webContents
        if (stale && !stale.isDestroyed() && (stale.getURL() || stale.isLoadingMainFrame())) {
            this.view = undefined
            stale.close()
        }
        if (!this.view || this.view.webContents.isDestroyed()) {
            this.view = new WebContentsView({
                webPreferences: { session: this.session, sandbox: true, contextIsolation: true, nodeIntegration: false }
            })
            const contents = this.view.webContents
            contents.setWindowOpenHandler(() => ({ action: 'deny' }))
            contents.on('will-navigate', event => event.preventDefault())
            contents.once('did-start-navigation', () => {
                if (!contents.isDestroyed()) contents.close()
            })
        }
        const contents = this.view.webContents
        this.requests++
        try {
            if (contents.session !== this.session || contents.getURL()) deny()
            if (!contents.debugger.isAttached()) contents.debugger.attach()
            return await contents.debugger.sendCommand(command, params)
        } finally {
            if (--this.requests === 0) {
                const last = this.view
                this.view = undefined
                if (last && !last.webContents.isDestroyed()) last.webContents.close()
            }
        }
    }

    private async read(): Promise<Cookie[]> {
        const { cookies } = await this.network('Network.getAllCookies')
        return cookies
    }

    private async write(params: Details): Promise<void> {
        const result = await this.network('Network.setCookie', params)
        if (!result.success) deny()
    }

    private async cookie(extension: Extension, name: string, details: Details) {
        const { url: raw, domain, path, name: key, storeId, secure, session } = details
        if (storeId !== undefined && storeId !== '0') deny()
        const url = httpUrl(raw)
        if (raw !== undefined && (!url || !siteAllowed(extension, raw))) deny()
        if (name !== 'cookies.getAll' && !url) deny()
        if (name !== 'cookies.getAll' && name !== 'cookies.set' && typeof key !== 'string') deny()
        const partition = partitionKey(extension, details.partitionKey)
        const scope = partition ? { partitionKey: partition } : {}
        if (name === 'cookies.set' && url) {
            if ((secure || partition) && url.protocol !== 'https:') deny()
            if (partition && secure !== true) deny()
            const args: Details = { url: url.href, name: key ?? '', value: details.value ?? '', ...scope }
            if (domain !== undefined) {
                if (typeof domain !== 'string') deny()
                const parent = domain.toLowerCase().replace(/^\./, '')
                if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*$/.test(parent) ||
                    !siteAllowed(extension, url.protocol + '//' + parent, true) ||
                    (parent !== url.hostname && !url.hostname.endsWith('.' + parent))) deny()
                args.domain = '.' + parent
            }
            if (path !== undefined) args.path = path
            if (secure !== undefined) args.secure = secure
            if (details.httpOnly !== undefined) args.httpOnly = details.httpOnly
            if (details.expirationDate !== undefined) args.expires = details.expirationDate
            if (details.sameSite === 'no_restriction') args.sameSite = 'None'
            else if (details.sameSite === 'lax') args.sameSite = 'Lax'
            else if (details.sameSite === 'strict') args.sameSite = 'Strict'
            await this.write(args)
        }
        const matching = (await this.read()).filter(cookie => {
            if (!cookieAllowed(extension, cookie)) return false
            if (cookie.partitionKey?.topLevelSite !== partition?.topLevelSite ||
                cookie.partitionKey?.hasCrossSiteAncestor !== partition?.hasCrossSiteAncestor) return false
            if (url && !matchesUrl(cookie, url)) return false
            if (name !== 'cookies.getAll') return cookie.name === (key ?? '')
            if (key !== undefined && cookie.name !== key) return false
            if (typeof domain === 'string') {
                const host = cookie.domain.replace(/^\./, '')
                const filter = domain.replace(/^\./, '').toLowerCase()
                if (host !== filter && !host.endsWith('.' + filter)) return false
            }
            return (path === undefined || path === cookie.path) && (secure === undefined || secure === cookie.secure) &&
                (session === undefined || session === cookie.session)
        }).sort((a, b) => b.path.length - a.path.length)
        if (name === 'cookies.getAll') return matching.map(asChromeCookie)
        const first = matching[0]
        if (!first) return null
        if (name !== 'cookies.remove') return asChromeCookie(first)
        await this.write({
            url: url!.href, name: first.name, path: first.path, value: '', secure: first.secure, httpOnly: first.httpOnly,
            ...(first.domain.startsWith('.') && { domain: first.domain }), expires: 1, ...scope
        })
        return { url: url!.href, name: first.name, storeId: '0', ...scope }
    }

    watch(notify: (change: unknown) => void): void {
        let observing = false
        const update = (cause: string) => {
            if (cause && this.refreshQueued) return
            this.refreshQueued = true
            this.refresh = this.refresh.then(async () => {
                this.refreshQueued = false
                const observers = this.session.extensions.getAllExtensions().filter(ext => has(ext, 'cookies'))
                observing = observers.length > 0
                if (!observing) {
                    this.previous = undefined
                    if (this.view && !this.view.webContents.isDestroyed()) this.view.webContents.close()
                    this.view = undefined
                    return
                }
                const current = new Map<string, Cookie>()
                for (const cookie of await this.read()) {
                    if (observers.some(ext => cookieAllowed(ext, cookie))) current.set(identity(cookie), cookie)
                }
                const previous = this.previous
                this.previous = current
                if (!previous || !cause) return
                for (const [key, cookie] of previous) {
                    const next = current.get(key)
                    if (!next || JSON.stringify(next) !== JSON.stringify(cookie)) {
                        notify({ cookie: asChromeCookie(cookie), removed: true, cause: next ? 'overwrite' : cause })
                    }
                }
                for (const [key, cookie] of current) {
                    if (JSON.stringify(previous.get(key)) !== JSON.stringify(cookie)) {
                        notify({ cookie: asChromeCookie(cookie), removed: false, cause: 'explicit' })
                    }
                }
            }).catch(() => { this.previous = undefined })
        }
        this.session.extensions.on('extension-loaded', (_, ext) => { if (has(ext, 'cookies')) update('') })
        this.session.extensions.on('extension-unloaded', (_, ext) => { if (has(ext, 'cookies')) update('') })
        this.session.cookies.on('changed', (_, _cookie, cause) => {
            if (!observing) return
            // One refresh can include removals as well as the insertion that triggered it.
            if (cause.startsWith('inserted')) update('explicit')
            else update(cause === 'expired-overwrite' ? 'expired_overwrite' : cause)
        })
    }
}
