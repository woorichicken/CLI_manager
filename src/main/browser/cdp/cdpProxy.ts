// Ported from Orca (stablyai/orca @04039cd, MIT) src/main/browser/cdp/transport/ (cdp-ws-proxy, cdp-target-discovery,
// cdp-synthetic-session-registry, cdp-client-command) and debugger/cdp-debugger-channel — the parts a page-level client
// (agent-browser, Playwright connectOverCDP) needs. Not ported: screencast, paint holds, focus replay, frame input routing.
import { createServer, type Server } from 'http'
import type { AddressInfo } from 'net'
import { WebSocketServer, WebSocket } from 'ws'
import type { WebContents } from 'electron'
import { isAllowedBrowserUrl } from '../../../shared/browser'
import { BROWSER_WORLD_ID } from '../browserScripts'
import { acquireDebugger, type DebuggerLease } from './debuggerLease'
import { admitCdpRequest } from './loopbackGuard'

interface ClientCommand {
    id: number
    method: string
    params?: Record<string, unknown>
    sessionId?: string
}

const MAX_BUFFERED_BYTES = 64 * 1024 * 1024
/** Electron's documented way to draw a hidden page for a capture (Orca uses it for its hidden views). */
export const HIDDEN_CAPTURE = { stayHidden: true }

/** Orca guest-renderer-text-insertion: a tab in the back has no native focus, so text goes in as the editor's insertText. */
function insertTextScript(text: string): string {
    return `(() => {
  let field = document.activeElement
  while (field && field.shadowRoot && field.shadowRoot.activeElement) field = field.shadowRoot.activeElement
  if (!field || field.disabled || field.readOnly) return 'unavailable'
  const editable = field.isContentEditable || field.tagName === 'TEXTAREA' ||
    (field.tagName === 'INPUT' && ['text', 'search', 'url', 'tel', 'email', 'password', 'number', ''].includes(field.type))
  if (!editable) return 'unavailable'
  const text = ${JSON.stringify(text)}
  if (!field.dispatchEvent(new InputEvent('beforeinput', { bubbles: true, composed: true, cancelable: true, inputType: 'insertText', data: text }))) return 'cancelled'
  return document.execCommand('insertText', false, text) ? 'inserted' : 'unavailable'
})()`
}

/**
 * Browser-level commands a tab's client has no business with: other targets, the download folder, and the partition's
 * cookies — reading them (a navigate puts any site's HttpOnly login in `Network.getCookies`) or wiping an imported
 * login. `Target.sendMessageToTarget` carries a command inside a string, past this list, so it goes too.
 */
export const REFUSED_CDP_METHODS: ReadonlySet<string> = new Set([
    'Target.createTarget',
    'Target.createBrowserContext',
    'Target.disposeBrowserContext',
    'Target.closeTarget',
    'Target.sendMessageToTarget',
    'Target.exposeDevToolsProtocol',
    'Browser.close',
    'Browser.crash',
    'Browser.setDownloadBehavior',
    'Page.setDownloadBehavior',
    'Network.getCookies',
    'Network.getAllCookies',
    'Network.clearBrowserCookies',
    'Network.deleteCookies',
    'Storage.getCookies',
    'Storage.clearCookies'
])

function parseCommand(value: unknown): { command: ClientCommand } | { command: null; invalidId: number | null } {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) return { command: null, invalidId: null }
    const { id, method, params, sessionId } = value as Record<string, unknown>
    if (typeof id !== 'number' || !Number.isFinite(id)) return { command: null, invalidId: null }
    if (typeof method !== 'string' || !method) return { command: null, invalidId: id }
    const cleanParams = params ?? undefined
    const cleanSession = sessionId ?? undefined
    if (cleanParams !== undefined && (typeof cleanParams !== 'object' || Array.isArray(cleanParams))) return { command: null, invalidId: id }
    if (cleanSession !== undefined && typeof cleanSession !== 'string') return { command: null, invalidId: id }
    return { command: { id, method, params: cleanParams as Record<string, unknown> | undefined, sessionId: cleanSession as string | undefined } }
}

/** agent-browser filters events by the session id it got from Target.attachToTarget; Electron sends root events with none. */
class SyntheticSessions {
    private root: string | undefined
    private readonly pages = new Set<string>()
    private readonly browsers = new Set<string>()
    private pageOrdinal = 0
    private browserOrdinal = 0

    clear(): void {
        this.root = undefined
        this.pages.clear()
        this.browsers.clear()
        this.pageOrdinal = 0
        this.browserOrdinal = 0
    }

    attachPage(): string {
        this.pageOrdinal += 1
        const id = this.pageOrdinal === 1 ? 'climanager-session' : `climanager-session-${this.pageOrdinal}`
        this.pages.add(id)
        this.root ??= id
        return id
    }

    attachBrowser(): string {
        this.browserOrdinal += 1
        const id = this.browserOrdinal === 1 ? 'climanager-browser-session' : `climanager-browser-session-${this.browserOrdinal}`
        this.browsers.add(id)
        return id
    }

    detach(id: unknown): void {
        if (typeof id !== 'string') return
        this.pages.delete(id)
        this.browsers.delete(id)
        if (id === this.root) this.root = this.pages.values().next().value
    }

    rootEventSession(): string | undefined {
        return this.root
    }

    /** A synthetic id means the tab itself; a real one (an OOPIF the client attached to) goes to the debugger. */
    debuggerSession(id?: string): string | undefined {
        return id && !this.pages.has(id) && !this.browsers.has(id) ? id : undefined
    }
}

export interface CdpProxyEvents {
    /** A client connected (true) or left (false). */
    onClient: (connected: boolean) => void
}

/**
 * One tab's CDP endpoint on 127.0.0.1. The token changes with each claim; changing it drops the connected client.
 * One client at a time — the claim's holder.
 */
export class CdpProxy {
    private server: Server | null = null
    private wss: WebSocketServer | null = null
    private port = 0
    private token: string | null = null
    private client: WebSocket | null = null
    private lease: DebuggerLease | null = null
    private onMessage: ((...args: unknown[]) => void) | null = null
    private onDetach: (() => void) | null = null
    private readonly sessions = new SyntheticSessions()
    private readonly responseSessions = new Map<number, string>()

    constructor(
        private readonly targetId: string,
        private readonly contents: () => WebContents | null,
        private readonly events: CdpProxyEvents
    ) {}

    private starting: Promise<void> | null = null

    /** Two callers at once share one listener; a stop() while it starts closes what it opened. */
    start(): Promise<void> {
        if (this.server) return Promise.resolve()
        this.starting ??= this.listen().finally(() => { this.starting = null })
        return this.starting
    }

    private async listen(): Promise<void> {
        this.stopped = false
        const server = createServer((req, res) => {
            const admission = admitCdpRequest(req, this.port, this.token)
            if ('status' in admission) {
                res.writeHead(admission.status)
                res.end()
                return
            }
            this.discovery(admission.path, res)
        })
        const wss = new WebSocketServer({
            server,
            verifyClient: ({ req }, done) => {
                const admission = admitCdpRequest(req, this.port, this.token)
                done(!('status' in admission), 'status' in admission ? admission.status : undefined)
            }
        })
        wss.on('connection', (socket) => this.connect(socket))
        await new Promise<void>((resolve, reject) => {
            server.once('error', reject)
            server.listen(0, '127.0.0.1', () => {
                server.removeListener('error', reject)
                this.port = (server.address() as AddressInfo).port
                resolve()
            })
        })
        if (this.stopped) {
            wss.close()
            server.close()
            return
        }
        this.server = server
        this.wss = wss
    }

    /** A new holder's token; null closes the door. The client of the previous token is dropped. */
    setToken(token: string | null): void {
        if (token === this.token) return
        this.token = token
        this.dropClient()
    }

    endpoint(): string | null {
        return this.server && this.token ? `ws://127.0.0.1:${this.port}/${this.token}` : null
    }

    httpEndpoint(): string | null {
        return this.server && this.token ? `http://127.0.0.1:${this.port}/${this.token}` : null
    }

    hasClient(): boolean {
        return this.client?.readyState === WebSocket.OPEN
    }

    private stopped = false

    stop(): void {
        this.stopped = true
        this.token = null
        this.dropClient()
        this.wss?.close()
        this.server?.close()
        this.wss = null
        this.server = null
    }

    private connect(socket: WebSocket): void {
        this.dropClient()
        const contents = this.contents()
        if (!contents || contents.isDestroyed()) {
            socket.close(1011, 'tab not available')
            return
        }
        try {
            this.attachDebugger(contents)
        } catch {
            socket.close(1011, 'could not attach the debugger — DevTools may be open on this tab')
            return
        }
        this.client = socket
        // Orca enablePageFocusEmulation: a tab in the back must still take DOM focus and key input
        void contents.debugger.sendCommand('Emulation.setFocusEmulationEnabled', { enabled: true }).catch(() => undefined)
        socket.on('error', () => socket.terminate())
        socket.on('message', (data) => this.handle(socket, data.toString()))
        socket.on('close', () => {
            if (this.client !== socket) return
            this.client = null
            this.release()
            this.events.onClient(false)
        })
        this.events.onClient(true)
    }

    dropClient(): void {
        const client = this.client
        if (!client) return
        this.client = null
        this.release()
        client.close()
        this.events.onClient(false)
    }

    private attachDebugger(contents: WebContents): void {
        this.lease = acquireDebugger(contents)
        const debuggerHandle = contents.debugger
        this.onMessage = (_event: unknown, ...rest: unknown[]) => {
            const [method, params, sessionId] = rest as [string, Record<string, unknown>, string | undefined]
            this.send({ method, params, sessionId: sessionId || this.sessions.rootEventSession() })
        }
        this.onDetach = () => this.dropClient()
        debuggerHandle.on('message', this.onMessage)
        debuggerHandle.on('detach', this.onDetach)
    }

    private release(): void {
        const contents = this.contents()
        if (contents && !contents.isDestroyed()) {
            if (this.onMessage) contents.debugger.removeListener('message', this.onMessage)
            if (this.onDetach) contents.debugger.removeListener('detach', this.onDetach)
        }
        this.onMessage = null
        this.onDetach = null
        this.lease?.release()
        this.lease = null
        this.sessions.clear()
        this.responseSessions.clear()
    }

    private send(payload: Record<string, unknown>): void {
        const client = this.client
        if (!client || client.readyState !== WebSocket.OPEN) return
        if (client.bufferedAmount > MAX_BUFFERED_BYTES) {
            client.terminate()
            return
        }
        if (typeof payload.id === 'number') {
            const sessionId = this.responseSessions.get(payload.id)
            this.responseSessions.delete(payload.id)
            if (sessionId) payload = { ...payload, sessionId }
        }
        client.send(JSON.stringify(payload))
    }

    private result(id: number, result: unknown): void {
        this.send({ id, result })
    }

    private error(id: number, message: string): void {
        this.send({ id, error: { code: -32000, message } })
    }

    private targetInfo(): Record<string, unknown> {
        const contents = this.contents()
        const live = contents && !contents.isDestroyed()
        return { targetId: this.targetId, type: 'page', title: live ? contents.getTitle() : '', url: live ? contents.getURL() : '', attached: true, canAccessOpener: false }
    }

    private discovery(path: string, res: import('http').ServerResponse): void {
        const chrome = `Chrome/${process.versions.chrome ?? '134.0.0.0'}`
        const json = (body: unknown): void => {
            res.writeHead(200, { 'Content-Type': 'application/json' })
            res.end(JSON.stringify(body))
        }
        if (path === '/json/version' || path === '/json/version/') return json({ Browser: chrome, 'Protocol-Version': '1.3', webSocketDebuggerUrl: this.endpoint() })
        if (['/json', '/json/', '/json/list', '/json/list/'].includes(path)) return json([{ ...this.targetInfo(), id: this.targetId, webSocketDebuggerUrl: this.endpoint() }])
        res.writeHead(404)
        res.end()
    }

    private handle(socket: WebSocket, raw: string): void {
        if (socket !== this.client) return
        let parsed: unknown
        try {
            parsed = JSON.parse(raw)
        } catch {
            return
        }
        const envelope = parseCommand(parsed)
        if (!envelope.command) {
            if (envelope.invalidId !== null) this.error(envelope.invalidId, 'Invalid CDP request')
            return
        }
        const { id, method, params = {}, sessionId } = envelope.command
        if (sessionId) this.responseSessions.set(id, sessionId)
        switch (method) {
            case 'Target.getTargets':
                return this.result(id, { targetInfos: [this.targetInfo()] })
            case 'Target.getTargetInfo':
                return this.result(id, { targetInfo: this.targetInfo() })
            case 'Target.setDiscoverTargets':
                return this.result(id, {})
            case 'Target.detachFromTarget':
                this.sessions.detach(params.sessionId)
                return this.result(id, {})
            case 'Target.attachToBrowserTarget':
                return this.result(id, { sessionId: this.sessions.attachBrowser() })
            case 'Target.attachToTarget':
                return this.result(id, { sessionId: this.sessions.attachPage() })
            case 'Browser.getVersion':
                return this.result(id, { protocolVersion: '1.3', product: `Chrome/${process.versions.chrome ?? '134.0.0.0'}`, userAgent: '', jsVersion: '' })
            case 'Page.bringToFront':
            case 'Target.activateTarget':
                return this.result(id, {})
            case 'Page.captureScreenshot':
                return void this.screenshot(id, params)
        }
        if (REFUSED_CDP_METHODS.has(method)) return this.error(id, `${method} is not available on an in-app Browser tab.`)
        if (method === 'Page.navigate' && !isAllowedBrowserUrl(String(params.url ?? ''))) return this.error(id, 'Only http and https addresses open in the Browser tab.')
        if (method === 'Input.insertText' && !this.sessions.debuggerSession(sessionId)) return void this.insertText(id, String(params.text ?? ''))
        const forwarded = method === 'Target.setAutoAttach' ? { ...params, waitForDebuggerOnStart: false } : params
        void this.forward(id, method, forwarded, this.sessions.debuggerSession(sessionId))
    }

    private async forward(id: number, method: string, params: Record<string, unknown>, sessionId: string | undefined): Promise<void> {
        const contents = this.contents()
        if (!contents || contents.isDestroyed()) return this.error(id, 'Browser tab is no longer available')
        try {
            const result = sessionId ? await contents.debugger.sendCommand(method, params, sessionId) : await contents.debugger.sendCommand(method, params)
            this.result(id, result ?? {})
        } catch (failure) {
            this.error(id, failure instanceof Error ? failure.message : String(failure))
        }
    }

    private async insertText(id: number, text: string): Promise<void> {
        const contents = this.contents()
        if (!contents || contents.isDestroyed()) return this.error(id, 'Browser tab is no longer available')
        try {
            const outcome = await contents.executeJavaScriptInIsolatedWorld(BROWSER_WORLD_ID, [{ code: insertTextScript(text) }], false)
            if (outcome === 'inserted' || outcome === 'cancelled') return this.result(id, {})
            await contents.debugger.sendCommand('Input.insertText', { text })
            this.result(id, {})
        } catch (failure) {
            this.error(id, failure instanceof Error ? failure.message : String(failure))
        }
    }

    /** Orca: a guest's raw Page.captureScreenshot can hang; capturePage draws the same pixels. */
    private async screenshot(id: number, params: Record<string, unknown>): Promise<void> {
        const contents = this.contents()
        if (!contents || contents.isDestroyed()) return this.error(id, 'Browser tab is no longer available')
        try {
            const clip = params.clip as { x?: number; y?: number; width?: number; height?: number } | undefined
            // CDP's clip is in CSS pixels; capturePage's rect is in the view's, which a zoomed page scales
            const scale = contents.getZoomFactor()
            const rect = clip && [clip.x, clip.y, clip.width, clip.height].every((value) => typeof value === 'number')
                ? {
                    x: Math.max(0, Math.floor(clip.x! * scale)),
                    y: Math.max(0, Math.floor(clip.y! * scale)),
                    width: Math.max(1, Math.ceil(clip.width! * scale)),
                    height: Math.max(1, Math.ceil(clip.height! * scale))
                }
                : undefined
            const image = await (rect ? contents.capturePage(rect, HIDDEN_CAPTURE) : contents.capturePage(undefined, HIDDEN_CAPTURE))
            const jpeg = params.format === 'jpeg'
            const quality = typeof params.quality === 'number' ? Math.max(0, Math.min(100, params.quality)) : 80
            this.result(id, { data: (jpeg ? image.toJPEG(quality) : image.toPNG()).toString('base64') })
        } catch (failure) {
            this.error(id, failure instanceof Error ? failure.message : String(failure))
        }
    }
}
