import http from 'http'
import { AddressInfo } from 'net'
import { randomBytes, timingSafeEqual } from 'crypto'
import { chmodSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import type { HookRequest } from '../shared/textHooks'
import { CALLER_SESSION_HEADER, ControlApiSettings, ControlApiState, DEFAULT_CONTROL_API } from '../shared/types'
import { NOTICE_REPLY_FEATURE } from './NoticeStore'
import { FIRST_PROMPT_FEATURES } from './firstPrompt'
import { ControlApiError, ControlApiService, ControlApiStore } from './ControlApiService'
import { AGENT_STARTING_CODE } from './remoteResume'
import { CRON_MADE_IN_WINDOW, CronChangedError, type CronRunExpectation, type CronService } from './CronService'
import type { StatusService } from './statusCommand'
import { CHECKLIST_ITEM_DUE_FEATURE, CHECKLIST_STAR_FEATURE, CHECKLIST_TAGS_FEATURE } from '../shared/sharedChecklists'
import { CRON_OWNER_BOT_FEATURE, type CronInput } from '../shared/autocron'
import { CRON_SUMMARY_FEATURE } from '../shared/cronSummary'
import { handleMcpBody } from './controlApiMcp'
import { FORWARDED_HEADER } from './RemoteControlApi'
import { ITEM_CHANGED_CODE } from './OwnerCalls'
import { cronRev } from './sharedWorkRows'
import { BOT_PICTURE_SOURCE_MAX_BYTES } from '../shared/bots'
import { HOST_CATALOG_MESSAGE_BYTES } from '../shared/hostCatalog'
import type { TerminalHostLoginState } from '../shared/terminalHostLogin'

const HOST = '127.0.0.1'
const MAX_BODY_BYTES = 1024 * 1024
const HOST_CATALOG_ROUTE = '/v1/host-catalog'
const TOKEN_BYTES = 24
const TOKEN_STORE_KEY = 'controlApiToken'
const DISCOVERY_FILE = 'control-api.json'
const CALLER_SESSION_PATTERN = /^[A-Za-z0-9_-]{1,64}$/
/** `ANY /v1/hosts/:host/api/<the host's own path>` — a call passed on to CLI Manager on that host. */
const HOST_API_PATTERN = /^\/v1\/hosts\/([^/]+)\/api(\/.*)?$/

/** A bot's picture travels in the body as base64: large enough that one past the picture's own limit is told why. */
const BOT_PROFILE_BODY_BYTES = Math.ceil((BOT_PICTURE_SOURCE_MAX_BYTES * 4) / 3) + 64 * 1024
const BOT_PROFILE_PATTERN = /^\/v1\/bots\/[^/]+\/profile$/

function bodyLimitOf(path: string): number {
    if (path === HOST_CATALOG_ROUTE) return HOST_CATALOG_MESSAGE_BYTES
    return BOT_PROFILE_PATTERN.test(path) ? BOT_PROFILE_BODY_BYTES : MAX_BODY_BYTES
}

type JsonHandler = (ctx: RequestContext) => Promise<unknown> | unknown

interface RequestContext {
    body: Record<string, unknown>
    /** Something came with it, also where a body is not read (DELETE). */
    hasBody?: boolean
    query: URLSearchParams
    params: Record<string, string>
    client: string
    signal: AbortSignal
    method?: string
    path?: string
    forwarded: boolean
    caller?: string
}

interface Route {
    method: string
    pattern: RegExp
    keys: string[]
    handler: JsonHandler
}

class Created {
    constructor(readonly value: unknown) {}
}
const created = (value: unknown): Created => new Created(value)

class Accepted {
    constructor(readonly value: unknown) {}
}
const accepted = (value: unknown): Accepted => new Accepted(value)

/** How long a run asked for with `wait: false` is watched before the caller is let go. */
const RUN_REFUSAL_MS = 1_500

const OPEN_FILTER_WORDS = new Set(['1', 'true', '0', 'false'])

function route(method: string, template: string, handler: JsonHandler): Route {
    const keys: string[] = []
    const pattern = new RegExp(
        '^' + template.replace(/:([a-zA-Z]+)/g, (_m, key: string) => {
            keys.push(key)
            return '([^/]+)'
        }) + '$'
    )
    return { method, pattern, keys, handler }
}

/**
 * `?rev=` names the item as the caller saw it (decision 0034): one that differs now is not touched. Checked in the same
 * turn of the event loop the edit starts in, so nothing changes it in between.
 */
function onRev(revNow: (params: Record<string, string>) => string, handler: JsonHandler): JsonHandler {
    return (ctx) => {
        const seen = ctx.query.get('rev')
        if (seen !== null && seen !== revNow(ctx.params)) {
            throw new ControlApiError(409, ITEM_CHANGED_CODE, 'It changed since you last read it. Read it again, then edit.')
        }
        return handler(ctx)
    }
}

function sanitizeClient(value: string | string[] | undefined, fallback: string): string {
    const raw = Array.isArray(value) ? value[0] : value
    const cleaned = (raw ?? '').replace(/[^\w .@-]/g, '').trim().slice(0, 40)
    return cleaned || fallback
}

function parseCaller(value: string | string[] | undefined): string | undefined {
    const raw = (Array.isArray(value) ? value[0] : value)?.trim()
    return raw && CALLER_SESSION_PATTERN.test(raw) ? raw : undefined
}

function optionalString(body: Record<string, unknown>, key: string): string | undefined {
    const value = body[key]
    if (value === undefined || value === null) return undefined
    if (typeof value !== 'string') throw new ControlApiError(400, 'bad_request', `${key} must be a string`)
    return value
}

function optionalNumber(value: unknown, key: string): number | undefined {
    if (value === undefined || value === null || value === '') return undefined
    const n = typeof value === 'string' ? Number(value) : value
    if (typeof n !== 'number' || !Number.isFinite(n)) throw new ControlApiError(400, 'bad_request', `${key} must be a number`)
    return n
}

/** What POST /v1/inbox reads of a body. The MCP tool inbox_notify does not come this way and refuses on its own (controlApiMcp). */
const INBOX_BODY_FIELDS = ['kind', 'text', 'url', 'sessionId'] as const

/** A body key the route does not read is a caller's mistake (a link sent as `link` is silently lost) — refused, like PATCH /v1/settings refuses an unknown setting. */
function rejectUnknownFields(body: Record<string, unknown>, known: readonly string[], path: string): void {
    const unknown = Object.keys(body).filter((key) => !known.includes(key))
    if (unknown.length === 0) return
    throw new ControlApiError(
        400,
        'unknown_field',
        `Unknown field${unknown.length > 1 ? 's' : ''} ${unknown.map((key) => `"${key}"`).join(', ')}. ${path} takes: ${known.join(', ')}.`,
        { fields: unknown, known }
    )
}

function controlledOnly(query: URLSearchParams): boolean {
    const value = query.get('controlledOnly')
    if (value !== null && value !== '1') {
        throw new ControlApiError(400, 'bad_request', 'controlledOnly must be 1 when present.')
    }
    return value === '1'
}

function optionalBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
    const value = body[key]
    if (value === undefined || value === null) return undefined
    if (typeof value !== 'boolean') throw new ControlApiError(400, 'bad_request', `${key} must be a boolean`)
    return value
}

export function testRunWithoutIsolatedHome(): boolean {
    return Boolean(process.env.CLIMANGER_TEST_USERDATA && !process.env.CLIMANAGER_HOME)
}

function cronOwnerOf(client: string): string {
    return client === CRON_MADE_IN_WINDOW ? 'api' : client
}

function cronExpectation(value: unknown): CronRunExpectation {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new ControlApiError(400, 'bad_request', 'expect must be an object.')
    }
    const { updatedAt, bot, lastRunId, sessionId, controlledBy, connectedAt } = value as Record<string, unknown>
    if (typeof updatedAt !== 'number' || !Number.isSafeInteger(updatedAt) || updatedAt < 0 ||
        typeof bot !== 'string' || !bot.trim() || typeof lastRunId !== 'string' || !lastRunId.trim() ||
        typeof sessionId !== 'string' || !sessionId.trim() || typeof controlledBy !== 'string' || !controlledBy.trim() ||
        typeof connectedAt !== 'string' || !Number.isFinite(Date.parse(connectedAt)) || new Date(connectedAt).toISOString() !== connectedAt) {
        throw new ControlApiError(400, 'bad_request', 'expect requires updatedAt (milliseconds), bot, lastRunId, sessionId, controlledBy and connectedAt (ISO).')
    }
    return { updatedAt, bot, lastRunId, sessionId, controlledBy, connectedAt }
}

export interface ControlApiServerOptions {
    service: ControlApiService
    crons?: CronService
    queues?: StatusService
    store: ControlApiStore
    appVersion: string
    homeDir?: string
    terminalHostLogin?: () => TerminalHostLoginState
}

export class ControlApiServer {
    private server: http.Server | null = null
    private boundPort: number | null = null
    private lastError: string | undefined
    private readonly routes: Route[]
    private readonly discoveryPath: string

    constructor(private readonly options: ControlApiServerOptions) {
        const home = options.homeDir ?? process.env.CLIMANAGER_HOME ?? join(homedir(), '.climanager')
        this.discoveryPath = join(home, DISCOVERY_FILE)
        this.routes = this.buildRoutes()
    }

    async apply(settings: ControlApiSettings): Promise<ControlApiState> {
        const next = { ...DEFAULT_CONTROL_API, ...settings }
        await this.stop()
        this.lastError = undefined

        if (!next.enabled) return this.state()

        if (testRunWithoutIsolatedHome()) {
            this.lastError = 'Disabled in test mode without CLIMANAGER_HOME'
            return this.state()
        }

        try {
            await this.listen(next.port)
            this.writeDiscovery()
        } catch (error) {
            const code = (error as NodeJS.ErrnoException)?.code
            this.lastError = code === 'EADDRINUSE'
                ? `Port ${next.port} is already in use. Pick another port.`
                : `Could not start: ${(error as Error)?.message ?? error}`
            await this.stop()
        }
        return this.state()
    }

    async stop(): Promise<void> {
        this.options.service.clearOpenedBy()
        this.removeOwnDiscovery()
        const server = this.server
        this.server = null
        this.boundPort = null
        if (!server) return
        await new Promise<void>((resolve) => {
            server.close(() => resolve())
            // Long-poll waits would otherwise hold close() open for minutes.
            server.closeAllConnections?.()
        })
    }

    regenerateToken(): ControlApiState {
        this.options.store.set(TOKEN_STORE_KEY, randomBytes(TOKEN_BYTES).toString('base64url'))
        if (this.server) this.writeDiscovery()
        return this.state()
    }

    state(): ControlApiState {
        const url = this.boundPort ? `http://${HOST}:${this.boundPort}` : null
        return {
            running: this.server !== null,
            port: this.boundPort,
            url,
            mcpUrl: url ? `${url}/mcp` : null,
            token: this.token(),
            discoveryPath: this.discoveryPath,
            ...(this.lastError ? { error: this.lastError } : {})
        }
    }

    private token(): string {
        let token = this.options.store.get(TOKEN_STORE_KEY) as string | undefined
        if (!token) {
            token = randomBytes(TOKEN_BYTES).toString('base64url')
            this.options.store.set(TOKEN_STORE_KEY, token)
        }
        return token
    }

    private listen(port: number): Promise<void> {
        return new Promise((resolve, reject) => {
            const server = http.createServer((req, res) => {
                void this.handle(req, res)
            })
            server.once('error', reject)
            server.listen(port, HOST, () => {
                server.off('error', reject)
                server.on('error', (error) => console.error('[control-api] server error:', error))
                this.server = server
                this.boundPort = (server.address() as AddressInfo).port
                console.log(`[control-api] listening on http://${HOST}:${this.boundPort}`)
                resolve()
            })
        })
    }

    private writeDiscovery(): void {
        if (!this.boundPort) return
        try {
            const dir = join(this.discoveryPath, '..')
            mkdirSync(dir, { recursive: true, mode: 0o700 })
            const url = `http://${HOST}:${this.boundPort}`
            writeFileSync(
                this.discoveryPath,
                JSON.stringify({ url, mcpUrl: `${url}/mcp`, token: this.token(), pid: process.pid }, null, 2) + '\n',
                { mode: 0o600 }
            )
            // writeFileSync keeps the mode of an existing file.
            chmodSync(this.discoveryPath, 0o600)
        } catch (error) {
            console.error('[control-api] could not write discovery file:', error)
        }
    }

    private removeOwnDiscovery(): void {
        try {
            const written = JSON.parse(readFileSync(this.discoveryPath, 'utf-8')) as { pid?: unknown }
            if (written.pid !== process.pid) return
            unlinkSync(this.discoveryPath)
        } catch {
        }
    }

    private isAllowedHost(host: string | undefined): boolean {
        if (!host || !this.boundPort) return false
        return host === `${HOST}:${this.boundPort}` || host === `localhost:${this.boundPort}`
    }

    private isAllowedOrigin(origin: string | undefined): boolean {
        if (!origin) return true
        return origin === `http://${HOST}:${this.boundPort}` || origin === `http://localhost:${this.boundPort}`
    }

    private isAuthorized(header: string | undefined): boolean {
        const match = /^Bearer\s+(.+)$/i.exec(header ?? '')
        if (!match) return false
        const given = Buffer.from(match[1].trim())
        const expected = Buffer.from(this.token())
        return given.length === expected.length && timingSafeEqual(given, expected)
    }

    private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
        const send = (status: number, payload?: unknown, headers: Record<string, string> = {}): void => {
            if (res.headersSent || res.writableEnded) return
            if (payload === undefined) {
                res.writeHead(status, headers)
                res.end()
                return
            }
            const body = JSON.stringify(payload)
            res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', ...headers })
            res.end(body)
        }
        const fail = (status: number, code: string, message: string): void => send(status, { error: { code, message } })

        const abort = new AbortController()
        res.on('close', () => {
            if (!res.writableFinished) abort.abort()
        })

        try {
            if (!this.isAllowedHost(req.headers.host)) return fail(403, 'forbidden_host', 'Host not allowed')
            if (!this.isAllowedOrigin(req.headers.origin)) return fail(403, 'forbidden_origin', 'Origin not allowed')
            if (!this.isAuthorized(req.headers.authorization)) {
                return send(401, { error: { code: 'unauthorized', message: 'Missing or wrong bearer token' } }, { 'WWW-Authenticate': 'Bearer' })
            }

            const url = new URL(req.url ?? '/', `http://${HOST}`)
            const method = req.method ?? 'GET'
            const caller = parseCaller(req.headers[CALLER_SESSION_HEADER])
            const forwarded = req.headers[FORWARDED_HEADER.toLowerCase()] !== undefined

            const hostApi = HOST_API_PATTERN.exec(url.pathname)
            if (hostApi) {
                let ref: string
                try {
                    ref = decodeURIComponent(hostApi[1])
                } catch {
                    return fail(400, 'bad_path', 'A path segment has a broken %-escape')
                }
                const raw = await this.readRawBody(req, BOT_PROFILE_PATTERN.test(hostApi[2] ?? '') ? BOT_PROFILE_BODY_BYTES : MAX_BODY_BYTES)
                const contentType = req.headers['content-type']
                const answer = await this.options.service.forwardToHost(ref, {
                    method,
                    path: `${hostApi[2] ?? ''}${url.search}`,
                    body: raw.length ? raw : undefined,
                    contentType: typeof contentType === 'string' ? contentType : undefined,
                    client: sanitizeClient(req.headers['x-client-name'], 'api'),
                    signal: abort.signal,
                    forwarded
                })
                if (res.headersSent || res.writableEnded) return
                res.writeHead(answer.status, { ...answer.headers, 'Content-Length': String(answer.body.length) })
                res.end(answer.body)
                return
            }

            if (url.pathname === '/mcp') {
                if (method !== 'POST') return send(405, undefined, { Allow: 'POST' })
                const raw = await this.readBody(req)
                const client = sanitizeClient(req.headers['x-client-name'], 'mcp')
                const response = await handleMcpBody(this.options.service, raw, this.options.appVersion, client, abort.signal, caller, forwarded)
                return response === null ? send(202) : send(200, response)
            }

            for (const r of this.routes) {
                if (r.method !== method) continue
                const match = r.pattern.exec(url.pathname)
                if (!match) continue

                const params: Record<string, string> = {}
                try {
                    r.keys.forEach((key, i) => (params[key] = decodeURIComponent(match[i + 1])))
                } catch (error) {
                    if (error instanceof URIError) return fail(400, 'bad_path', 'A path segment has a broken %-escape')
                    throw error
                }

                let body: Record<string, unknown> = {}
                if (method === 'POST' || method === 'PATCH') {
                    const raw = await this.readBody(req, bodyLimitOf(url.pathname))
                    if (raw.trim()) {
                        try {
                            const parsed = JSON.parse(raw)
                            if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error()
                            body = parsed
                        } catch {
                            return fail(400, 'bad_json', 'Body must be a JSON object')
                        }
                    }
                }

                const result = await r.handler({
                    body,
                    hasBody: Number(req.headers['content-length'] ?? 0) > 0 || req.headers['transfer-encoding'] !== undefined,
                    query: url.searchParams,
                    params,
                    client: sanitizeClient(req.headers['x-client-name'], 'api'),
                    signal: abort.signal,
                    method: String(method),
                    path: url.pathname,
                    forwarded,
                    caller
                })
                if (result instanceof Created) return send(201, result.value)
                if (result instanceof Accepted) return send(202, result.value)
                return send(200, result ?? { ok: true })
            }

            return fail(404, 'no_route', `No route for ${method} ${url.pathname}`)
        } catch (error) {
            if (error instanceof ControlApiError) return send(error.status, { error: { code: error.code, message: error.message, ...error.details } })
            console.error('[control-api] request failed:', error)
            return fail(500, 'internal', String((error as Error)?.message ?? error))
        }
    }

    private async readBody(req: http.IncomingMessage, limit = MAX_BODY_BYTES): Promise<string> {
        return (await this.readRawBody(req, limit)).toString('utf-8')
    }

    private readRawBody(req: http.IncomingMessage, limit = MAX_BODY_BYTES): Promise<Buffer> {
        return new Promise((resolve, reject) => {
            const chunks: Buffer[] = []
            let size = 0
            req.on('data', (chunk: Buffer) => {
                size += chunk.length
                if (size > limit) {
                    reject(new ControlApiError(413, 'too_large', `Request body is limited to ${Math.round(limit / 1024 / 1024)} MB`))
                    req.destroy()
                    return
                }
                chunks.push(chunk)
            })
            req.on('end', () => resolve(Buffer.concat(chunks)))
            req.on('error', reject)
        })
    }

    private buildRoutes(): Route[] {
        const service = this.options.service
        const hookChange = (change: HookRequest['change']): JsonHandler => async ({ params, query, body, client, caller, forwarded, hasBody }) => {
            if (change === 'remove' && hasBody) throw new ControlApiError(400, 'bad_request', 'Pass ownerId and rev in the query string for DELETE.')
            for (const key of ['ownerId', 'rev']) {
                const value = query.get(key)
                if (value === null) continue
                if (query.getAll(key).length > 1 || key in body) throw new ControlApiError(400, 'bad_request', `Give ${key} once.`)
                body[key] = value
            }
            const answer = await service.changeTextHook(change, params.hook, body, client, caller, forwarded)
            return change === 'create' ? created(answer) : answer
        }
        const loopNow = ({ loop }: Record<string, string>): string => service.loopRev(loop)
        const checklistNow = ({ checklist }: Record<string, string>): string => service.checklistRev(checklist)
        // a checklist of another Mac: the same call there, once
        const orOwner = (handler: JsonHandler): JsonHandler => async (ctx) => {
            // an empty revision is none, on the Mac that has it and on the one that passes the call on
            ctx.query.delete('rev', '')
            const method = ctx.method as 'GET' | 'POST' | 'DELETE'
            const rest = (ctx.path ?? '').split('/').slice(4).join('/')
            const there = await service.onChecklistOwner(ctx.params.checklist, (id) => ({
                method, client: ctx.client, path: `/v1/checklists/${id}${rest ? `/${rest}` : ''}`,
                ...(method === 'POST' ? { body: ctx.body.ask && ctx.caller ? { ...ctx.body, ...service.askerHere(ctx.caller) } : ctx.body } : {}), ...(ctx.query.has('rev') ? { rev: ctx.query.get('rev')! } : {})
            }), ctx.forwarded)
            return there ? there.body : handler(ctx)
        }
        const itemNow = ({ checklist, item }: Record<string, string>): string => service.checklistItemRev(checklist, item)
        return [
            route('GET', '/v1/health', () => ({
                ok: true, app: 'CLI Manager', version: this.options.appVersion, terminalHostLogin: this.options.terminalHostLogin?.() ?? 'unknown', features: ['cron-run-expect', CHECKLIST_TAGS_FEATURE, CHECKLIST_STAR_FEATURE, CHECKLIST_ITEM_DUE_FEATURE, CRON_OWNER_BOT_FEATURE, CRON_SUMMARY_FEATURE, 'input-require-agent', NOTICE_REPLY_FEATURE, ...FIRST_PROMPT_FEATURES]
            })),
            route('POST', HOST_CATALOG_ROUTE, ({ body }) => service.exchangeHostCatalog(body)),
            route('GET', '/v1/workspaces', ({ query }) => service.listWorkspaces(query.get('query') ?? undefined)),
            route('DELETE', '/v1/workspaces/:id', ({ params }) => {
                service.unregisterWorkspace(params.id)
                return { ok: true }
            }),
            route('GET', '/v1/templates', () => service.listTemplates()),
            route('GET', '/v1/sessions', ({ query }) => {
                const scope = query.get('scope') ?? undefined
                if (scope !== undefined && scope !== 'ai' && scope !== 'all') {
                    throw new ControlApiError(400, 'bad_request', 'scope must be "ai" or "all"')
                }
                if (scope === 'all' && query.get('view') === 'host-metadata') return service.listHostMetadata()
                if (scope === 'all' && query.get('view') === 'catalog') return service.listCatalog()
                const role = query.get('role')
                return service.markAgentGone(service.listSessions({
                    scope,
                    query: query.get('query') ?? undefined,
                    role: role ? service.checkRole(role) ?? undefined : undefined,
                    tag: query.get('tag') || undefined
                }))
            }),
            route('POST', '/v1/sessions', ({ body, client, caller, signal }) =>
                service.openSession({
                    path: optionalString(body, 'path'),
                    workspaceId: optionalString(body, 'workspaceId'),
                    template: optionalString(body, 'template'),
                    command: optionalString(body, 'command'),
                    name: optionalString(body, 'name'),
                    prompt: optionalString(body, 'prompt'),
                    deferNotices: optionalBoolean(body, 'deferNotices'),
                    refuseDraft: optionalBoolean(body, 'refuseDraft') && !optionalBoolean(body, 'force'),
                    focus: optionalBoolean(body, 'focus'),
                    folder: optionalString(body, 'folder'),
                    sessionFolder: optionalString(body, 'sessionFolder'),
                    ephemeral: optionalBoolean(body, 'ephemeral'),
                    role: body.role,
                    tags: body.tags,
                    host: optionalString(body, 'host'),
                    remoteCwd: optionalString(body, 'remoteCwd'),
                    sendCode: optionalBoolean(body, 'sendCode'),
                    signal,
                    client,
                    caller
                })
            ),
            route('GET', '/v1/sessions/:id', async ({ params }) => (await service.markAgentGone([service.getSession(params.id)]))[0]),
            route('GET', '/v1/sessions/:id/conversations', ({ params }) => service.listAgentConversations(params.id)),
            route('POST', '/v1/sessions/:id/conversation', ({ params, body, client, caller }) => service.connectAgentConversation(params.id, {
                agent: optionalString(body, 'agent') as 'claude' | 'codex',
                id: optionalString(body, 'id'),
                resume: optionalBoolean(body, 'resume'),
                force: optionalBoolean(body, 'force')
            }, client, caller)),
            route('GET', '/v1/sessions/:id/output', ({ params, query, client, caller }) => {
                const mode = query.get('mode') ?? undefined
                if (mode !== undefined && mode !== 'screen' && mode !== 'tail') {
                    throw new ControlApiError(400, 'bad_request', 'mode must be "screen" or "tail"')
                }
                return service.readOutput(params.id, { mode, controlledOnly: controlledOnly(query), lines: optionalNumber(query.get('lines'), 'lines'), client, caller })
            }),
            route('GET', '/v1/sessions/:id/turns', ({ params, query, client, caller }) =>
                service.readTurns(params.id, {
                    controlledOnly: controlledOnly(query), limit: optionalNumber(query.get('limit'), 'limit'),
                    before: optionalNumber(query.get('before'), 'before'), client, caller
                })
            ),
            route('GET', '/v1/loops', () => service.listLoops()),
            route('POST', '/v1/loops', async ({ body }) => created({ loop: await service.createLoop({ project: body.project, prompt: body.prompt }) })),
            route('GET', '/v1/loops/:loop', ({ params }) => ({ loop: service.getLoop(params.loop) })),
            route('POST', '/v1/loops/:loop/start', onRev(loopNow, async ({ params, body }) => ({ loop: await service.startLoop(params.loop, { prompt: body.prompt }) }))),
            route('POST', '/v1/loops/:loop/restart', onRev(loopNow, async ({ params, body }) => ({ loop: await service.startLoop(params.loop, { prompt: body.prompt, restart: true }) }))),
            route('DELETE', '/v1/loops/:loop', onRev(loopNow, ({ params }) => {
                service.removeLoop(params.loop)
                return { ok: true }
            })),
            route('GET', '/v1/usage', () => service.getUsage()),
            route('GET', '/v1/plugins', () => service.listPlugins()),
            // the in-app Browser (decision 0026): any session uses any tab, one at a time
            route('GET', '/v1/browser/tabs', ({ caller, client }) => service.listBrowserTabs(caller, client)),
            route('POST', '/v1/browser/tabs', async ({ body, client, caller }) =>
                created(await service.openBrowserTab({ url: body.url, tags: body.tags, name: body.name, activate: body.activate, client, caller }))
            ),
            route('GET', '/v1/browser/tabs/:tab/snapshot', ({ params, caller, client }) => service.browserSnapshot(params.tab, caller, client)),
            route('GET', '/v1/browser/tabs/:tab/screenshot', ({ params, caller, client }) => service.browserScreenshot(params.tab, caller, client)),
            route('POST', '/v1/browser/tabs/:tab/cdp', ({ params, caller, client }) => service.browserCdp(params.tab, caller, client)),
            route('POST', '/v1/browser/tabs/:tab/navigate', ({ params, body, caller, client }) => service.browserTabAction(params.tab, { kind: 'navigate', url: body.url }, caller, client)),
            route('POST', '/v1/browser/tabs/:tab/click', ({ params, body, caller, client }) => service.browserTabAction(params.tab, { kind: 'click', ref: body.ref }, caller, client)),
            route('POST', '/v1/browser/tabs/:tab/fill', ({ params, body, caller, client }) => service.browserTabAction(params.tab, { kind: 'fill', ref: body.ref, text: body.text }, caller, client)),
            route('POST', '/v1/browser/tabs/:tab/press', ({ params, body, caller, client }) => service.browserTabAction(params.tab, { kind: 'press', key: body.key }, caller, client)),
            route('POST', '/v1/browser/tabs/:tab/tags', ({ params, body, caller, client }) => service.browserTabAction(params.tab, { kind: 'tags', tags: body.tags }, caller, client)),
            route('POST', '/v1/browser/tabs/:tab/name', ({ params, body, caller, client }) => service.browserTabAction(params.tab, { kind: 'name', name: body.name }, caller, client)),
            route('DELETE', '/v1/browser/tabs/:tab/claim', ({ params, caller, client }) => service.browserTabAction(params.tab, { kind: 'release' }, caller, client)),
            route('DELETE', '/v1/browser/tabs/:tab', ({ params, caller, client }) => service.browserTabAction(params.tab, { kind: 'close' }, caller, client)),
            route('POST', '/v1/plugin-installs', ({ body, client, forwarded }) => service.pluginInstalls(body, client, forwarded)),
            route('POST', '/v1/plugins/install', async ({ body, query }) => {
                if (query.size) throw new ControlApiError(400, 'install_source_only', 'Give only folder or repo in the request body.')
                return accepted(await service.requestPluginInstall(body))
            }),
            route('POST', '/v1/plugins/:id/restart', ({ params }) => service.restartPlugin(params.id)),
            route('POST', '/v1/plugins/:id/enable', ({ params }) => service.setPluginEnabled(params.id, true)),
            route('POST', '/v1/plugins/:id/disable', ({ params }) => service.setPluginEnabled(params.id, false)),
            route('GET', '/v1/plugins/:id/log', ({ params, query }) =>
                service.getPluginLog(params.id, { lines: optionalNumber(query.get('lines'), 'lines') })
            ),
            route('GET', '/v1/plugins/:id/feedback', ({ params, query }) => {
                const open = query.get('open')
                if (open !== null && !['1', '0', 'true', 'false', ''].includes(open)) throw new ControlApiError(400, 'bad_request', 'open must be 1 or 0')
                return service.listPluginFeedback(params.id, { open: open === '1' || open === 'true' })
            }),
            route('POST', '/v1/plugins/:id/feedback/:fid/working', ({ params, client, caller }) =>
                service.markPluginFeedbackWorking(params.id, params.fid, client, caller)
            ),
            route('POST', '/v1/plugins/:id/feedback/:fid/done', ({ params, body, client, caller }) =>
                service.markPluginFeedbackDone(params.id, params.fid, body.note, client, caller)
            ),
            route('POST', '/v1/sessions/:id/input', ({ params, body, client, caller }) => {
                if (body.controlledOnly !== undefined && body.controlledOnly !== true) {
                    throw new ControlApiError(400, 'bad_request', 'controlledOnly must be true when present.')
                }
                const keys = body.keys
                if (keys !== undefined && (!Array.isArray(keys) || keys.some((k) => typeof k !== 'string'))) {
                    throw new ControlApiError(400, 'bad_request', 'keys must be an array of strings')
                }
                return service.sendInput(params.id, {
                    text: optionalString(body, 'text'),
                    submit: optionalBoolean(body, 'submit'),
                    keys: keys as string[] | undefined,
                    force: optionalBoolean(body, 'force'),
                    controlledOnly: body.controlledOnly,
                    refuseDraft: optionalBoolean(body, 'refuseDraft'),
                    mayStartShell: true,
                    ...(optionalBoolean(body, 'requireAgent') ? { requireForeground: 'not-shell' as const, holdFromShell: 'known' as const } : {}),
                    client,
                    caller
                })
            }),
            route('POST', '/v1/sessions/:id/wait', ({ params, body, signal, client, caller }) =>
                service.waitForIdle(params.id, {
                    timeoutMs: optionalNumber(body.timeoutMs, 'timeoutMs'),
                    quietMs: optionalNumber(body.quietMs, 'quietMs'),
                    lines: optionalNumber(body.lines, 'lines'),
                    signal,
                    client,
                    caller
                })
            ),
            route('POST', '/v1/sessions/:id/focus', ({ params, client, caller }) => service.focusSession(params.id, client, caller)),
            route('POST', '/v1/sessions/:id/rename', ({ params, body, forwarded }) => {
                const name = optionalString(body, 'name')
                if (name === undefined) throw new ControlApiError(400, 'bad_request', 'name is required')
                return service.renameSession(params.id, name, { forwarded })
            }),
            route('POST', '/v1/sessions/:id/pin', ({ params, body }) => service.pinSession(params.id, body.pinned)),
            route('POST', '/v1/sessions/:id/labels', ({ params, body, forwarded }) => {
                if (body.role === undefined && body.tags === undefined) {
                    throw new ControlApiError(400, 'bad_request', 'Give role, tags or both.')
                }
                return service.setSessionLabels(params.id, { role: body.role, tags: body.tags }, forwarded)
            }),
            route('POST', '/v1/sessions/:id/memo', ({ params, body, client, forwarded }) => service.writeMemoFromAnotherMac(params.id, body, client, forwarded)),
            route('POST', '/v1/sessions/:id/size', ({ params, body, client, forwarded }) => service.sizeForAnotherMac(params.id, body, client, forwarded)),
            route('POST', '/v1/sessions/:id/bot', ({ params, body }) => {
                if (!('bot' in body)) throw new ControlApiError(400, 'bad_request', 'Give bot: null to clear it.')
                return service.setSessionBot(params.id, body.bot)
            }),
            route('GET', '/v1/webhooks', () => service.botWebhooks()),
            route('POST', '/v1/webhooks', ({ body }) => service.changeBotWebhooks(body)),
            route('GET', '/v1/bots/:name/webhooks', ({ params }) => service.listBotWebhooks(params.name)),
            route('GET', '/v1/bot-copies', ({ forwarded }) => service.listBotCopies(forwarded)),
            route('GET', '/v1/bot-copies/:mac/:name', ({ params, forwarded }) => service.botCopy(params.mac, params.name, forwarded)),
            route('GET', '/v1/bots', () => service.listBots()),
            route('POST', '/v1/bots', ({ body }) => created(service.createBot(body))),
            route('POST', '/v1/bots/:name/wake', ({ params, body, client, caller, forwarded }) =>
                service.wakeBot(params.name, body.prompt, { client, caller }, forwarded && body.byPerson === true)),
            route('POST', '/v1/bots/:name/open', ({ params, client, caller }) => service.openBot(params.name, { client, caller })),
            route('GET', '/v1/bots/:name', ({ params, forwarded }) => service.botDetails(params.name, forwarded)),
            route('POST', '/v1/bots/:name/files/:file', ({ params, body }) => service.saveBotText(params.name, params.file, { text: body.text, revision: body.revision })),
            route('POST', '/v1/bots/:name/command', ({ params, body }) => service.saveBotCommand(params.name, { command: body.command, revision: body.revision })),
            route('POST', '/v1/bots/:name/profile', ({ params, body }) => service.saveBotProfile(params.name, body)),
            route('GET', '/v1/bots/:name/picture', ({ params }) => service.botPicture(params.name)),
            route('GET', '/v1/bots/:name/memory', ({ params }) => service.botMemory(params.name)),
            route('POST', '/v1/bots/:name/memory/tidy', ({ params, body, query }) => {
                const dry = query.get('dry')
                if (dry !== null && dry !== '1' && dry !== '0' && dry !== 'true' && dry !== 'false') {
                    throw new ControlApiError(400, 'bad_request', 'dry is 1 or 0.')
                }
                return service.tidyBotMemory(params.name, { ...('draft' in body ? { draft: body.draft } : {}), dry: dry === '1' || dry === 'true' })
            }),
            route('POST', '/v1/bots/:name/memory/undo', ({ params }) => service.undoBotMemoryTidy(params.name)),
            route('POST', '/v1/sessions/:id/release', ({ params }) => {
                service.releaseSession(params.id)
                return { ok: true }
            }),
            route('POST', '/v1/sessions/:id/close-owned-work', ({ params, caller }) => service.closeOwnedWorkAtRest(params.id, caller)),
            route('DELETE', '/v1/sessions/:id', async ({ params, query }) => {
                const handTo = query.get('handTo') ?? undefined
                const result = query.get('refuseDraft') === '1'
                    ? await service.closeSessionUnlessDraft(params.id, handTo)
                    : service.closeSession(params.id, handTo)
                return { ok: true, ...result }
            }),
            route('GET', '/v1/sessions/:id/api-inputs', ({ params }) => service.listApiInputs(params.id)),
            route('POST', '/v1/sessions/:id/api-inputs', ({ params, body, client, forwarded }) => {
                rejectUnknownFields(body, ['macId', 'entry'], '/v1/sessions/:id/api-inputs')
                return service.receiveApiInput(params.id, body, client, forwarded)
            }),
            route('GET', '/v1/sessions/:id/relations', ({ params }) => service.sessionRelations(params.id)),
            route('POST', '/v1/sessions/:id/relations', ({ params, body }) => {
                const result = service.addRelation(params.id, body.child)
                return result.added ? created(result) : result
            }),
            route('DELETE', '/v1/sessions/:id/relations/:other', ({ params }) => service.removeRelation(params.id, params.other)),
            route('POST', '/v1/sessions/:id/fork', async ({ params, body, client, caller }) =>
                created(
                    await service.forkSession(params.id, {
                        scope: body.scope,
                        message: optionalString(body, 'message'),
                        quote: optionalBoolean(body, 'quote'),
                        turnIndex: optionalNumber(body.turnIndex, 'turnIndex'),
                        client,
                        caller
                    })
                )
            ),
            route('POST', '/v1/sessions/:id/session-folder', ({ params, body }) => {
                const folder = body.folder
                if (folder !== null && typeof folder !== 'string') {
                    throw new ControlApiError(400, 'bad_request', 'folder must be a folder id or name, or null to take the session out.')
                }
                return service.moveSessionToFolder(params.id, folder)
            }),
            route('GET', '/v1/session-folders', () => ({ folders: service.listSessionFolders() })),
            route('POST', '/v1/session-folders', ({ body }) => {
                const name = optionalString(body, 'name')
                if (name === undefined) throw new ControlApiError(400, 'bad_request', 'name is required')
                const result = service.createSessionFolder(name)
                return result.created ? created(result) : result
            }),
            route('POST', '/v1/session-folders/:folder/rename', ({ params, body }) => {
                const name = optionalString(body, 'name')
                if (name === undefined) throw new ControlApiError(400, 'bad_request', 'name is required')
                return service.renameSessionFolder(params.folder, name)
            }),
            route('DELETE', '/v1/session-folders/:folder', ({ params }) => service.deleteSessionFolder(params.folder)),
            route('POST', '/v1/inbox', ({ body, client, caller }) => {
                rejectUnknownFields(body, INBOX_BODY_FIELDS, 'POST /v1/inbox')
                return service.notifyInbox({
                    kind: body.kind,
                    text: body.text,
                    url: body.url,
                    sessionId: optionalString(body, 'sessionId'),
                    client,
                    caller
                })
            }),
            route('GET', '/v1/hosts', () => service.listRemoteHosts()),
            route('POST', '/v1/hosts', ({ body }) => created(service.addRemoteHost(body))),
            route('POST', '/v1/hosts/:host', ({ params, body }) => service.updateRemoteHost(params.host, body)),
            route('DELETE', '/v1/hosts/:host', ({ params }) => service.removeRemoteHost(params.host)),
            route('POST', '/v1/hosts/:host/check', ({ params }) => service.checkRemoteHost(params.host)),
            route('GET', '/v1/group', () => service.macGroup()),
            route('POST', '/v1/group/macs', async ({ body, forwarded }) => created(await service.addToMacGroup(body, forwarded))),
            route('GET', '/v1/group/macs/:mac/removal', ({ params }) => service.macRemoval(params.mac)),
            route('DELETE', '/v1/group/macs/:mac', ({ params, query, hasBody, forwarded }) => {
                // a caller that means «only look» must not take the Mac out
                if (query.size || hasBody) throw new ControlApiError(400, 'bad_request', 'This call takes nothing else. GET /v1/group/macs/:mac/removal says what it would do.')
                return service.removeFromMacGroup(params.mac, forwarded)
            }),
            route('GET', '/v1/closed-here', () => ({ sessions: service.listClosedHere() })),
            route('POST', '/v1/closed-here', ({ body }) => {
                rejectUnknownFields(body, ['id', 'mac'], '/v1/closed-here')
                return service.restoreClosedHere(body.id, body.mac)
            }),
            route('GET', '/v1/sessions-from-other-macs', () => service.sessionsFromOtherMacs()),
            route('POST', '/v1/sessions-from-other-macs', ({ body }) => service.setSessionsFromOtherMacs(body)),
            route('GET', '/v1/settings', ({ forwarded }) => service.getSettings(forwarded)),
            route('PATCH', '/v1/settings', ({ body, forwarded }) => service.updateSettings(body, forwarded)),
            route('POST', '/v1/settings', ({ body, forwarded }) => service.updateSettings(body, forwarded)),
            route('GET', '/v1/chat-visibility', () => service.chatVisibility()),
            route('GET', '/v1/chat-visibility/:kind', ({ params }) => service.chatVisibility(params.kind)),
            route('PATCH', '/v1/chat-visibility/:kind', ({ params, body }) => service.setChatVisibility(params.kind, body)),
            route('POST', '/v1/chat-visibility/preview', ({ body }) => service.previewChatVisibility(body)),
            route('GET', '/v1/hide-rules', () => service.hideRules()),
            route('GET', '/v1/hide-rules/:id', ({ params }) => service.hideRules(params.id)),
            route('POST', '/v1/hide-rules', ({ body }) => {
                const result = service.changeHideRule('add', undefined, body)
                return result.created ? created(result) : result
            }),
            route('PATCH', '/v1/hide-rules/:id', ({ params, query, body }) => {
                const rev = query.get('rev')
                if (rev !== null && 'rev' in body && rev !== body.rev) throw new ControlApiError(400, 'bad_request', 'Send just one revision.')
                return service.changeHideRule('update', params.id, { ...body, rev: rev ?? body.rev })
            }),
            route('DELETE', '/v1/hide-rules/:id', ({ params, query }) => service.changeHideRule('remove', params.id, { rev: query.get('rev') })),
            route('GET', '/v1/quick-replies', () => service.quickReplies()),
            route('POST', '/v1/quick-replies', ({ body }) => created(service.addQuickReply(body))),
            route('PATCH', '/v1/quick-replies/:reply', ({ params, body }) => service.updateQuickReply(params.reply, body)),
            route('POST', '/v1/quick-replies/:reply', ({ params, body }) => service.updateQuickReply(params.reply, body)),
            route('DELETE', '/v1/quick-replies/:reply', ({ params }) => service.removeQuickReply(params.reply)),
            route('GET', '/v1/quick-reply-source', () => service.quickReplySource()),
            route('PATCH', '/v1/quick-reply-source', ({ body, forwarded }) => service.quickReplySource(body, forwarded)),
            route('GET', '/v1/keyboard-shortcuts', () => service.keyboardShortcuts()),
            route('GET', '/v1/keyboard-shortcuts/:action', ({ params }) => service.keyboardShortcut(params.action)),
            route('PATCH', '/v1/keyboard-shortcuts/:action', ({ params, body }) => service.setKeyboardShortcut(params.action, body)),
            route('POST', '/v1/keyboard-shortcuts/:action', ({ params, body }) => service.setKeyboardShortcut(params.action, body)),
            route('DELETE', '/v1/keyboard-shortcuts/:action', ({ params }) => service.setKeyboardShortcut(params.action, null)),
            route('GET', '/v1/claude-account', () => service.localClaudeAccount()),
            route('POST', '/v1/claude-account', ({ body }) => service.setLocalClaudeAccount(body)),
            route('GET', '/v1/inbox', ({ query }) => {
                const unread = query.get('unread')
                return service.listInbox({ unreadOnly: unread === '1' || unread === 'true' })
            }),
            route('POST', '/v1/inbox/read', ({ body }) => service.readInboxSeen(body.requests)),
            route('POST', '/v1/inbox/:id/read', ({ params }) => service.readInbox(params.id)),
            route('GET', '/v1/notices', ({ query, caller }) => {
                const mine = query.get('mine')
                const session = query.get('session') ?? undefined
                if (mine === '1' || mine === 'true') {
                    if (!caller) {
                        throw new ControlApiError(400, 'session_required', 'mine=1 reads the notices of the session that calls: send X-Caller-Session (the CLIMANAGER_SESSION_ID of your terminal), or pass session=<id>.')
                    }
                    return service.listNotices({ session: caller })
                }
                return service.listNotices(session !== undefined ? { session } : {})
            }),
            route('POST', '/v1/notices', ({ body, client, caller }) => created(service.createNotice(body, client, caller))),
            route('GET', '/v1/notices/:notice', ({ params }) => ({ notice: service.getNotice(params.notice) })),
            route('PATCH', '/v1/notices/:notice', ({ params, body }) => service.changeNotice(params.notice, 'update', body)),
            route('POST', '/v1/notices/:notice', ({ params, body }) => service.changeNotice(params.notice, 'update', body)),
            route('POST', '/v1/notices/:notice/release', ({ params, body }) => service.changeNotice(params.notice, 'release', body)),
            route('POST', '/v1/notice-copies', ({ body }) => service.keepNoticeCopies(body)),
            route('POST', '/v1/notice-copies/:notice', ({ params, body }) => service.receiveNotice(params.notice, body)),
            route('DELETE', '/v1/notices/:notice', ({ params }) => service.changeNotice(params.notice, 'remove')),
            route('POST', '/v1/hook-copies', ({ body, client, forwarded }) => service.hookCopies(body, client, forwarded)),
            route('GET', '/v1/hooks', ({ forwarded }) => service.listTextHooks(forwarded)),
            route('POST', '/v1/hooks', hookChange('create')),
            route('POST', '/v1/hooks/receive', hookChange('receive')),
            route('POST', '/v1/hooks/recover', hookChange('recover')),
            route('POST', '/v1/hooks/:hook/mute', hookChange('mute')),
            route('PATCH', '/v1/hooks/:hook', hookChange('update')),
            route('POST', '/v1/hooks/:hook', hookChange('update')),
            route('POST', '/v1/hooks/:hook/undo', hookChange('undo')),
            route('DELETE', '/v1/hooks/:hook', hookChange('remove')),
            route('GET', '/v1/checklists', ({ query }) => {
                const status = query.get('status') ?? undefined
                if (status !== undefined && status !== 'open' && status !== 'done' && status !== 'all') {
                    throw new ControlApiError(400, 'bad_request', 'status must be "open", "done" or "all"')
                }
                return service.listChecklists({ status, project: query.get('project') ?? undefined, tag: query.get('tag') ?? undefined })
            }),
            route('POST', '/v1/checklists', ({ body, client, caller }) => {
                const result = service.createChecklist({
                    title: body.title,
                    tags: body.tags,
                    starred: body.starred,
                    due: body.due,
                    project: body.project,
                    items: body.items,
                    client,
                    caller
                })
                return result.created ? created(result) : result
            }),
            ...[
                route('GET', '/v1/checklists/:checklist', ({ params }) => service.checklistWithRevs(params.checklist)),
                route('POST', '/v1/checklists/:checklist', onRev(({ checklist }) => service.checklistHeadRev(checklist), ({ params, body }) => {
                    const checklist = service.updateChecklist(params.checklist, { title: body.title, tags: body.tags, starred: body.starred, due: body.due, project: body.project })
                    return { checklist, headRev: service.checklistHeadRev(checklist.id) }
                })),
                route('DELETE', '/v1/checklists/:checklist', onRev(checklistNow, ({ params }) => {
                    service.removeChecklist(params.checklist)
                    return { ok: true }
                })),
                route('POST', '/v1/checklists/:checklist/items', ({ params, body }) =>
                    service.addChecklistItems(
                        params.checklist,
                        body.items ?? (typeof body.text === 'string' ? { text: body.text, assignee: body.assignee, doneMeans: body.doneMeans, due: body.due } : body.text)
                    )
                ),
                route('POST', '/v1/checklists/:checklist/items/:item', onRev(itemNow, ({ params, body, caller, forwarded }) => {
                    const checklist = service.updateChecklistItem(
                        params.checklist,
                        params.item,
                        { text: body.text, done: body.done, assignee: body.assignee, status: body.status, doneMeans: body.doneMeans, wait: body.wait, due: body.due, ask: body.ask },
                        forwarded ? service.askerElsewhere(body.askedBy, body.askedOn) : caller
                    )
                    return { checklist, itemRev: service.checklistItemRev(checklist.id, params.item) }
                })),
                route('POST', '/v1/checklists/:checklist/items/:item/answer', onRev(itemNow, ({ params, body, client, caller }) => {
                    service.answerChecklistItem(params.checklist, params.item, body.text, client, { itemId: body.itemId, askId: body.askId })
                    const { wake } = service.startWakeAfterAnswer(params.checklist, typeof body.itemId === 'string' ? body.itemId : params.item, client, caller)
                    return { checklist: service.getChecklist(params.checklist), wake }
                })),
                route('POST', '/v1/checklists/:checklist/items/:item/read', ({ params, body, caller }) => {
                    const checklist = service.markChecklistQuestionRead(params.checklist, params.item, { read: body.read, itemId: body.itemId, askId: body.askId }, caller)
                    return { checklist }
                }),
                route('DELETE', '/v1/checklists/:checklist/items/:item', onRev(itemNow, ({ params }) => ({
                    checklist: service.removeChecklistItem(params.checklist, params.item)
                })))
            ].map((entry) => ({ ...entry, handler: orOwner(entry.handler) })),
            route('GET', '/v1/checklist-items', ({ query }) => {
                const open = query.get('open')
                if (open !== null && !OPEN_FILTER_WORDS.has(open)) {
                    throw new ControlApiError(400, 'bad_request', 'open must be 1, true, 0 or false')
                }
                return service.listChecklistItems({
                    assignee: query.get('assignee') ?? undefined,
                    status: query.get('status') ?? undefined,
                    open: open === '1' || open === 'true'
                })
            }),
            ...this.cronRoutes(),
            ...this.queueRoutes(),
            ...this.resourceRoutes()
        ]
    }

    private cronRoutes(): Route[] {
        const crons = (): CronService => {
            if (!this.options.crons) throw new ControlApiError(404, 'not_found', 'Autocron is not available in this build.')
            return this.options.crons
        }
        const missingJob = (ref: string) => new ControlApiError(404, 'cron_not_found', `No autocron job "${ref}".`)
        const job = (decodedRef: string) => {
            const found = crons().get(decodedRef)
            if (!found) throw missingJob(decodedRef)
            return found
        }
        const checked = <T>(result: ({ ok: true } & T) | { ok: false; message: string }): T => {
            if (!result.ok) throw new ControlApiError(400, 'bad_request', result.message)
            return result
        }
        const jobNow = ({ cron }: Record<string, string>): string => cronRev(job(cron))
        const input = (body: Record<string, unknown>): CronInput => ({
            name: body.name, summary: body.summary, schedule: body.schedule, mode: body.mode, agent: body.agent, template: body.template,
            cwd: body.cwd, loopProjectId: body.loopProjectId, bot: body.bot, ownerBot: body.ownerBot, task: body.task, prompt: body.prompt, missed: body.missed, enabled: body.enabled
        })
        return [
            route('GET', '/v1/crons', () => crons().state()),
            route('POST', '/v1/crons', async ({ body, client }) => {
                if (body.runNow !== undefined && typeof body.runNow !== 'boolean') {
                    throw new ControlApiError(400, 'bad_request', 'runNow must be true or false.')
                }
                const { cron } = checked(crons().create(input(body), cronOwnerOf(client)))
                if (body.runNow !== true) return created({ cron })
                const run = await crons().runNow(cron.id).catch((error) => {
                    if (error instanceof ControlApiError && error.code === AGENT_STARTING_CODE) return crons().runs(cron.id)?.[0]
                    throw error
                })
                return created({ cron: crons().get(cron.id) ?? cron, run })
            }),
            route('GET', '/v1/crons/:cron', ({ params }) => ({ cron: job(params.cron) })),
            route('POST', '/v1/crons/:cron', onRev(jobNow, ({ params, body }) => {
                const now = job(params.cron)
                if (body.summarySeen !== undefined && (body.summarySeen ?? '') !== (now.summary ?? '')) {
                    throw new ControlApiError(409, ITEM_CHANGED_CODE, 'Its summary changed since you last read it. Read it again, then edit.')
                }
                return { cron: checked(crons().update(now.id, input(body))).cron }
            })),
            route('DELETE', '/v1/crons/:cron', onRev(jobNow, ({ params }) => ({ removed: crons().remove(job(params.cron).id) }))),
            route('GET', '/v1/crons/:cron/runs', ({ params }) => ({ runs: crons().runs(job(params.cron).id) ?? [] })),
            route('POST', '/v1/crons/:cron/run', onRev(jobNow, async ({ params, body }) => {
                if (body.wait === false && !('expect' in body)) {
                    // a refusal comes at once; past that the run's own row says how it went
                    const run = crons().runNow(job(params.cron).id)
                    run.catch((error) => console.warn('[autocron] a run started for another caller failed:', error))
                    const early = await Promise.race([run, new Promise<null>((resolve) => setTimeout(resolve, RUN_REFUSAL_MS, null))])
                    return early ? { run: early } : accepted({ started: true })
                }
                if (!('expect' in body)) return { run: await crons().runNow(job(params.cron).id) }
                const expected = cronExpectation(body.expect)
                try {
                    const run = await crons().runExpected(params.cron, expected, (prompt, checkJob) =>
                        this.options.service.sendExpectedCron(expected, prompt, checkJob))
                    if (!run) throw missingJob(params.cron)
                    return { run }
                } catch (error) {
                    if (error instanceof CronChangedError) {
                        throw new ControlApiError(409, 'cron_changed', error.message, error.typed ? { typed: true } : undefined)
                    }
                    throw error
                }
            })),
            // another Mac shows a run's session: opened again when Autocron closed it, and no window comes forward here
            route('POST', '/v1/crons/:cron/open', async ({ params, body }) => {
                if (typeof body.runId !== 'string') throw new ControlApiError(400, 'bad_request', 'runId is required.')
                const sessionId = await crons().openForOtherMac(job(params.cron).id, body.runId)
                if (!sessionId) throw new ControlApiError(409, 'session_closed', 'That run\'s session is closed, and no conversation was kept to open again.')
                return { sessionId }
            }),
            route('POST', '/v1/crons/:cron/pause', onRev(jobNow, ({ params }) => ({ cron: checked(crons().update(job(params.cron).id, { enabled: false })).cron }))),
            route('POST', '/v1/crons/:cron/resume', onRev(jobNow, ({ params }) => ({ cron: checked(crons().update(job(params.cron).id, { enabled: true })).cron })))
        ]
    }

    private resourceRoutes(): Route[] {
        const { service } = this.options
        const asked = (query: URLSearchParams): Record<string, string> => Object.fromEntries(query)
        return [
            route('GET', '/v1/resources', () => service.resources()),
            route('GET', '/v1/resources/history', ({ query }) => service.resourceHistory(asked(query))),
            route('GET', '/v1/resources/at', ({ query }) => service.resourcesAt(asked(query)))
        ]
    }

    private queueRoutes(): Route[] {
        const queues = (): StatusService => {
            if (!this.options.queues) throw new ControlApiError(404, 'not_found', 'Queues are not available in this build.')
            return this.options.queues
        }
        return [
            route('GET', '/v1/queues', async () => {
                const result = await queues().report()
                if (!result.configured) throw new ControlApiError(404, 'not_configured', 'No status command in Settings › General.')
                if (!result.ok) throw new ControlApiError(502, 'status_command_failed', result.error)
                return { report: result.report, actionsEnabled: result.actionsEnabled, durationMs: result.durationMs }
            }),
            route('POST', '/v1/queues/:source/:item/:action', async ({ params }) => {
                const result = await queues().act(params.source, params.item, params.action)
                if (!result.ok) throw new ControlApiError(result.status, result.code, result.message)
                return result
            })
        ]
    }
}
