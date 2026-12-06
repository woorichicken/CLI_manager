import http from 'http'
import { AddressInfo } from 'net'
import { randomBytes, timingSafeEqual } from 'crypto'
import { chmodSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import { CALLER_SESSION_HEADER, ControlApiSettings, ControlApiState, DEFAULT_CONTROL_API } from '../shared/types'
import { ControlApiError, ControlApiService } from './ControlApiService'
import { CRON_MADE_IN_WINDOW, type CronService } from './CronService'
import type { StatusService } from './statusCommand'
import type { CronInput } from '../shared/autocron'
import { handleMcpBody } from './controlApiMcp'

/**
 * Local HTTP server for the Control API: REST under /v1 and MCP at /mcp.
 *
 * Safety model — the API can type commands into a shell, so every layer is closed by default:
 *   - off until the user turns it on in Settings > Agents
 *   - bound to 127.0.0.1 only
 *   - every request needs `Authorization: Bearer <token>`
 *   - Host must be 127.0.0.1/localhost (defeats DNS rebinding) and a browser
 *     Origin other than our own is rejected (a web page cannot drive it)
 *   - while on, it reaches every session; the AI mark is a label, not a permission (decision 0006)
 *   - the service only unregisters workspaces the API itself registered
 *
 * X-Caller-Session is self-reported by whoever holds the token, so it only
 * changes how the sidebar draws a session — never what the caller may do.
 */

const HOST = '127.0.0.1'
const MAX_BODY_BYTES = 1024 * 1024
const TOKEN_BYTES = 24
const TOKEN_STORE_KEY = 'controlApiToken'
const DISCOVERY_FILE = 'control-api.json'
/** Session ids are UUIDs; this is looser so an unexpected-but-harmless id is not an error. */
const CALLER_SESSION_PATTERN = /^[A-Za-z0-9_-]{1,64}$/

type JsonHandler = (ctx: RequestContext) => Promise<unknown> | unknown

interface RequestContext {
    body: Record<string, unknown>
    query: URLSearchParams
    params: Record<string, string>
    client: string
    signal: AbortSignal
    caller?: string
}

interface Route {
    method: string
    pattern: RegExp
    keys: string[]
    handler: JsonHandler
}

/** A handler returns this to answer 201 instead of 200. */
class Created {
    constructor(readonly value: unknown) {}
}
const created = (value: unknown): Created => new Created(value)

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

function sanitizeClient(value: string | string[] | undefined, fallback: string): string {
    const raw = Array.isArray(value) ? value[0] : value
    const cleaned = (raw ?? '').replace(/[^\w .@-]/g, '').trim().slice(0, 40)
    return cleaned || fallback
}

/** A malformed header is ignored, not rejected: it is a display hint, and old clients must keep working. */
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

function optionalBoolean(body: Record<string, unknown>, key: string): boolean | undefined {
    const value = body[key]
    if (value === undefined || value === null) return undefined
    if (typeof value !== 'boolean') throw new ControlApiError(400, 'bad_request', `${key} must be a boolean`)
    return value
}

export interface ControlApiServerOptions {
    /** Started/stopped with the server, so mirroring costs nothing while it is off. */
    service: ControlApiService
    /** Autocron — `/v1/crons`. Absent in setups without a scheduler (the routes answer 404). */
    crons?: CronService
    /** Status panel queues — `/v1/queues`. Absent in setups without it (the routes answer 404). */
    queues?: StatusService
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    store: any
    appVersion: string
    /** Directory for the discovery file. CLIMANAGER_HOME in tests. */
    homeDir?: string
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

    // ------------------------------------------------------------------
    // Lifecycle
    // ------------------------------------------------------------------

    /** Brings the server in line with `settings`. Never throws: failures land in `state().error`. */
    async apply(settings: ControlApiSettings): Promise<ControlApiState> {
        const next = { ...DEFAULT_CONTROL_API, ...settings }
        await this.stop()
        this.lastError = undefined

        if (!next.enabled) return this.state()

        // Tests run the real app. Without an isolated CLIMANAGER_HOME a test
        // would overwrite the user's discovery file (and token) in ~/.climanager.
        if (process.env.CLIMANGER_TEST_USERDATA && !process.env.CLIMANAGER_HOME) {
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
        this.options.service.clearOrchestrators()
        this.removeDiscovery()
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

    // ------------------------------------------------------------------
    // Internals
    // ------------------------------------------------------------------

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

    /** Lets local tools find the server without the user pasting a token around. Owner-only. */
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

    /**
     * Only the process that wrote the file may delete it. A dev build or a test
     * instance shares the same path, and when it quit it used to delete the file
     * of the app still running — leaving tools thinking the API was off.
     */
    private removeDiscovery(): void {
        try {
            const written = JSON.parse(readFileSync(this.discoveryPath, 'utf-8')) as { pid?: unknown }
            if (written.pid !== process.pid) return
            unlinkSync(this.discoveryPath)
        } catch {
            // Missing or unreadable: not ours to clean up.
        }
    }

    private isAllowedHost(host: string | undefined): boolean {
        if (!host || !this.boundPort) return false
        return host === `${HOST}:${this.boundPort}` || host === `localhost:${this.boundPort}`
    }

    private isAllowedOrigin(origin: string | undefined): boolean {
        if (!origin) return true  // CLI clients send none; browsers always do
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

        // Abort long waits when the client goes away.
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
            if (caller) this.options.service.noteCaller(caller)

            if (url.pathname === '/mcp') {
                if (method !== 'POST') return send(405, undefined, { Allow: 'POST' })
                const raw = await this.readBody(req)
                const client = sanitizeClient(req.headers['x-client-name'], 'mcp')
                const response = await handleMcpBody(this.options.service, raw, this.options.appVersion, client, abort.signal, caller)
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
                    // a broken %-escape in a path piece (`/v1/crons/%E0%A4%A`) is the caller's mistake, not ours
                    if (error instanceof URIError) return fail(400, 'bad_path', 'A path segment has a broken %-escape')
                    throw error
                }

                let body: Record<string, unknown> = {}
                if (method === 'POST') {
                    const raw = await this.readBody(req)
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
                    query: url.searchParams,
                    params,
                    client: sanitizeClient(req.headers['x-client-name'], 'api'),
                    signal: abort.signal,
                    caller
                })
                if (result instanceof Created) return send(201, result.value)
                return send(200, result ?? { ok: true })
            }

            return fail(404, 'no_route', `No route for ${method} ${url.pathname}`)
        } catch (error) {
            if (error instanceof ControlApiError) return send(error.status, { error: { code: error.code, message: error.message, ...error.details } })
            console.error('[control-api] request failed:', error)
            return fail(500, 'internal', String((error as Error)?.message ?? error))
        }
    }

    private readBody(req: http.IncomingMessage): Promise<string> {
        return new Promise((resolve, reject) => {
            const chunks: Buffer[] = []
            let size = 0
            req.on('data', (chunk: Buffer) => {
                size += chunk.length
                if (size > MAX_BODY_BYTES) {
                    reject(new ControlApiError(413, 'too_large', 'Request body is limited to 1 MB'))
                    req.destroy()
                    return
                }
                chunks.push(chunk)
            })
            req.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')))
            req.on('error', reject)
        })
    }

    private buildRoutes(): Route[] {
        const service = this.options.service
        return [
            route('GET', '/v1/health', () => ({ ok: true, app: 'CLI Manager', version: this.options.appVersion })),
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
                const role = query.get('role')
                return service.listSessions({
                    scope,
                    query: query.get('query') ?? undefined,
                    // An empty role means no filter; a misspelt one is refused like on a write.
                    role: role ? service.checkRole(role) ?? undefined : undefined,
                    tag: query.get('tag') || undefined
                })
            }),
            route('POST', '/v1/sessions', ({ body, client, caller }) =>
                service.openSession({
                    path: optionalString(body, 'path'),
                    workspaceId: optionalString(body, 'workspaceId'),
                    template: optionalString(body, 'template'),
                    command: optionalString(body, 'command'),
                    name: optionalString(body, 'name'),
                    prompt: optionalString(body, 'prompt'),
                    focus: optionalBoolean(body, 'focus'),
                    folder: optionalString(body, 'folder'),
                    sessionFolder: optionalString(body, 'sessionFolder'),
                    ephemeral: optionalBoolean(body, 'ephemeral'),
                    role: body.role,
                    tags: body.tags,
                    host: optionalString(body, 'host'),
                    remoteCwd: optionalString(body, 'remoteCwd'),
                    client,
                    caller
                })
            ),
            route('GET', '/v1/sessions/:id', ({ params }) => service.getSession(params.id)),
            route('GET', '/v1/sessions/:id/conversations', ({ params }) => service.listAgentConversations(params.id)),
            route('POST', '/v1/sessions/:id/conversation', ({ params, body, client, caller }) => service.connectAgentConversation(params.id, {
                agent: optionalString(body, 'agent') as 'claude' | 'codex',
                id: optionalString(body, 'id') ?? '',
                resume: optionalBoolean(body, 'resume'),
                force: optionalBoolean(body, 'force')
            }, client, caller)),
            route('GET', '/v1/sessions/:id/output', ({ params, query, client, caller }) => {
                const mode = query.get('mode') ?? undefined
                if (mode !== undefined && mode !== 'screen' && mode !== 'tail') {
                    throw new ControlApiError(400, 'bad_request', 'mode must be "screen" or "tail"')
                }
                return service.readOutput(params.id, { mode, lines: optionalNumber(query.get('lines'), 'lines'), client, caller })
            }),
            route('GET', '/v1/sessions/:id/turns', ({ params, query, client, caller }) =>
                service.readTurns(params.id, { limit: optionalNumber(query.get('limit'), 'limit'), client, caller })
            ),
            route('GET', '/v1/loops', () => service.listLoops()),
            route('GET', '/v1/usage', () => service.getUsage()),
            route('GET', '/v1/plugins', () => service.listPlugins()),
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
                const keys = body.keys
                if (keys !== undefined && (!Array.isArray(keys) || keys.some((k) => typeof k !== 'string'))) {
                    throw new ControlApiError(400, 'bad_request', 'keys must be an array of strings')
                }
                return service.sendInput(params.id, {
                    text: optionalString(body, 'text'),
                    submit: optionalBoolean(body, 'submit'),
                    keys: keys as string[] | undefined,
                    force: optionalBoolean(body, 'force'),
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
            route('POST', '/v1/sessions/:id/rename', ({ params, body }) => {
                const name = optionalString(body, 'name')
                if (name === undefined) throw new ControlApiError(400, 'bad_request', 'name is required')
                return service.renameSession(params.id, name)
            }),
            route('POST', '/v1/sessions/:id/labels', ({ params, body }) => {
                if (body.role === undefined && body.tags === undefined) {
                    throw new ControlApiError(400, 'bad_request', 'Give role, tags or both.')
                }
                return service.setSessionLabels(params.id, { role: body.role, tags: body.tags })
            }),
            route('POST', '/v1/sessions/:id/release', ({ params }) => {
                service.releaseSession(params.id)
                return { ok: true }
            }),
            route('DELETE', '/v1/sessions/:id', ({ params, query }) => {
                const handTo = query.get('handTo') ?? undefined
                return { ok: true, ...service.closeSession(params.id, handTo) }
            }),
            route('GET', '/v1/sessions/:id/relations', ({ params }) => service.sessionRelations(params.id)),
            // decision 0020: the relation edit API — `:id` becomes the parent of `child`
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
            route('POST', '/v1/inbox', ({ body, client, caller }) =>
                service.notifyInbox({
                    kind: body.kind,
                    text: body.text,
                    url: body.url,
                    sessionId: optionalString(body, 'sessionId'),
                    client,
                    caller
                })
            ),
            // Settings › Remote hosts (decision 0021): read, Check, and (2026-12-05) add · edit · delete — the API
            // edits and deletes only the entries it added (403 added_by_user for the person's)
            route('GET', '/v1/hosts', () => service.listRemoteHosts()),
            route('POST', '/v1/hosts', ({ body }) => created(service.addRemoteHost(body))),
            route('POST', '/v1/hosts/:host', ({ params, body }) => service.updateRemoteHost(params.host, body)),
            route('DELETE', '/v1/hosts/:host', ({ params }) => service.removeRemoteHost(params.host)),
            route('POST', '/v1/hosts/:host/check', ({ params }) => service.checkRemoteHost(params.host)),
            route('GET', '/v1/inbox', ({ query }) => {
                const unread = query.get('unread')
                return service.listInbox({ unreadOnly: unread === '1' || unread === 'true' })
            }),
            route('POST', '/v1/inbox/:id/read', ({ params }) => service.readInbox(params.id)),
            route('GET', '/v1/checklists', ({ query }) => {
                const status = query.get('status') ?? undefined
                if (status !== undefined && status !== 'open' && status !== 'done' && status !== 'all') {
                    throw new ControlApiError(400, 'bad_request', 'status must be "open", "done" or "all"')
                }
                return service.listChecklists({ status, project: query.get('project') ?? undefined })
            }),
            route('POST', '/v1/checklists', ({ body, client, caller }) => {
                const result = service.createChecklist({
                    title: body.title,
                    due: body.due,
                    project: body.project,
                    items: body.items,
                    client,
                    caller
                })
                return result.created ? created(result) : result
            }),
            route('GET', '/v1/checklists/:checklist', ({ params }) => ({ checklist: service.getChecklist(params.checklist) })),
            route('POST', '/v1/checklists/:checklist', ({ params, body }) => ({
                checklist: service.updateChecklist(params.checklist, { title: body.title, due: body.due, project: body.project })
            })),
            route('DELETE', '/v1/checklists/:checklist', ({ params }) => {
                service.removeChecklist(params.checklist)
                return { ok: true }
            }),
            route('POST', '/v1/checklists/:checklist/items', ({ params, body }) =>
                service.addChecklistItems(params.checklist, body.items ?? body.text)
            ),
            route('POST', '/v1/checklists/:checklist/items/:item', ({ params, body }) => ({
                checklist: service.updateChecklistItem(params.checklist, params.item, { text: body.text, done: body.done })
            })),
            route('DELETE', '/v1/checklists/:checklist/items/:item', ({ params }) => ({
                checklist: service.removeChecklistItem(params.checklist, params.item)
            })),
            ...this.cronRoutes(),
            ...this.queueRoutes()
        ]
    }

    /**
     * Autocron: the same jobs the Loop tab's Autocron shows. A job is named by id or name.
     * Edits are POST to the job (like checklists); pause/resume are shorthands for `enabled`.
     */
    private cronRoutes(): Route[] {
        const crons = (): CronService => {
            if (!this.options.crons) throw new ControlApiError(404, 'not_found', 'Autocron is not available in this build.')
            return this.options.crons
        }
        const job = (ref: string) => {
            // the router already decoded path parameters — decoding again reads `foo%20bar` as `foo bar`
            const found = crons().get(ref)
            if (!found) throw new ControlApiError(404, 'cron_not_found', `No autocron job "${ref}".`)
            return found
        }
        const checked = <T>(result: ({ ok: true } & T) | { ok: false; message: string }): T => {
            if (!result.ok) throw new ControlApiError(400, 'bad_request', result.message)
            return result
        }
        const input = (body: Record<string, unknown>): CronInput => ({
            name: body.name, schedule: body.schedule, mode: body.mode, agent: body.agent, template: body.template,
            cwd: body.cwd, loopProjectId: body.loopProjectId, prompt: body.prompt, missed: body.missed, enabled: body.enabled
        })
        return [
            route('GET', '/v1/crons', () => crons().state()),
            // A client calling itself «app» must not pass for the window: API-made jobs stop while the API is off.
            route('POST', '/v1/crons', async ({ body, client }) => {
                // `runNow: true` runs the new job once right away — the same first check the window's
                // «Save & run now» gives. Checked before anything is saved, so a bad value saves nothing.
                if (body.runNow !== undefined && typeof body.runNow !== 'boolean') {
                    throw new ControlApiError(400, 'bad_request', 'runNow must be true or false.')
                }
                const { cron } = checked(crons().create(input(body), client === CRON_MADE_IN_WINDOW ? 'api' : client))
                if (body.runNow !== true) return created({ cron })
                const run = await crons().runNow(cron.id)
                return created({ cron: crons().get(cron.id) ?? cron, run })
            }),
            route('GET', '/v1/crons/:cron', ({ params }) => ({ cron: job(params.cron) })),
            route('POST', '/v1/crons/:cron', ({ params, body }) => ({ cron: checked(crons().update(job(params.cron).id, input(body))).cron })),
            route('DELETE', '/v1/crons/:cron', ({ params }) => ({ removed: crons().remove(job(params.cron).id) })),
            route('GET', '/v1/crons/:cron/runs', ({ params }) => ({ runs: crons().runs(job(params.cron).id) ?? [] })),
            route('POST', '/v1/crons/:cron/run', async ({ params }) => ({ run: await crons().runNow(job(params.cron).id) })),
            route('POST', '/v1/crons/:cron/pause', ({ params }) => ({ cron: checked(crons().update(job(params.cron).id, { enabled: false })).cron })),
            route('POST', '/v1/crons/:cron/resume', ({ params }) => ({ cron: checked(crons().update(job(params.cron).id, { enabled: true })).cron }))
        ]
    }

    /**
     * Queues: the Status panel's report, read (GET) or acted on (POST) — decision 0014. Every row says
     * what it offers; an empty `actions` means read only, and only an offered action ever runs.
     */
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
