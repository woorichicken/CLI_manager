import { createHash, randomBytes } from 'crypto'
import type http from 'http'
import path from 'path'
import { remoteChatPath, sameRemoteFile, type RemoteFiles } from '../RemoteFiles'
import { PHONE_API, PHONE_DOC_PREFIX, PHONE_MAX_DOC_BYTES, type PhoneDocOpened, type PhoneSessionsResponse } from '../../shared/phone'
import type { PhoneAccess } from './phoneAccess'
import { askedByThePage } from './phoneApi'
import { bridgeOffset, docContentSecurityPolicy, documentBridge as bridge, DOCUMENT_EXTENSIONS, documentCharset, documentTitle, refuseDocument, TITLE_SCAN_BYTES, tokenBase } from './phoneDoc'
import { describeFile, fileFormat, setRawHeaders, type FileDetails, type PhoneFilesDeps } from './phoneFiles'
import { readJson, send } from './PhoneServer'

const TTL = 30 * 60 * 1000
const MAX_FILES = 8
const MAX_BYTES = 2 * PHONE_MAX_DOC_BYTES
const SEND_IDLE_MS = 10_000
const FRAME_MENTION_MS = 3000
const LIMITS = {
    fetch: { total: 2, perOwner: 1 },
    download: { total: 4, perOwner: 2 },
    preview: { total: 4, perOwner: 2 }
}
const RAW = PHONE_API.remoteFile + '/raw'
const FRAME = /^\/doc\/(r-[\w-]{43})\//

export function isRemoteFrame(route: string): boolean {
    return FRAME.test(route)
}

export function isRemoteFileRoute(route: string): boolean {
    return route === PHONE_API.remoteFile || route === RAW || isRemoteFrame(route)
}

interface Grant {
    owner: string
    access: Extract<PhoneAccess, { level: 'full' }>
}

interface Source extends Grant {
    session: string
    host: string
    raw: string
    resolved: string
}

interface Snapshot extends Source {
    requested: string
    bytes: Buffer
    file: FileDetails
    frame?: string
    mention?: { at: number; result: Promise<boolean> }
    expires: NodeJS.Timeout
}

interface RequestContext extends Grant {
    files: PhoneFilesDeps
    remoteFiles: Pick<RemoteFiles, 'session' | 'fetchPhone' | 'phoneNamed'>
    sessionExists(id: string): boolean
    listSessions(): PhoneSessionsResponse
    stillAllowed(): boolean
}

const missing = (res: http.ServerResponse): void => send(res, 404, { error: 'not_found' })

function recordRefusal(ctx: RequestContext, session: string, reason: string): void {
    if (reason === 'protected' || reason === 'outside_roots' || reason === 'not_mentioned') {
        ctx.files.record(session, `remote file refused (${reason})`)
    }
}

function sendSnapshot(res: http.ServerResponse, ...parts: Buffer[]): void {
    const idle = setTimeout(() => res.destroy(), SEND_IDLE_MS).unref()
    res.once('close', () => clearTimeout(idle))
    let offset = 0
    const write = () => {
        if (res.destroyed) return
        idle.refresh()
        while (parts.length) {
            const part = parts[0]
            const chunk = part.subarray(offset, offset + 32 * 1024)
            offset += chunk.length
            if (offset === part.length) {
                parts.shift()
                offset = 0
            }
            if (chunk.length && !res.write(chunk)) {
                res.once('drain', write)
                return
            }
        }
        res.end()
    }
    write()
}

export class PhoneRemoteFiles {
    private readonly saved = new Map<string, Snapshot>()
    private readonly active = new Set<{
        source: Source
        kind: keyof typeof LIMITS
        res: http.ServerResponse
        stop: (reason?: 'session') => void
    }>()

    frameGrant(path: string): Grant | undefined {
        const token = FRAME.exec(path)?.[1]
        const item = token && this.saved.get(token)
        if (item && item.frame === path) return { owner: item.owner, access: item.access }
    }

    private drop(token: string, replying?: http.ServerResponse): void {
        const item = this.saved.get(token)
        if (!item) return
        clearTimeout(item.expires)
        this.saved.delete(token)
        for (const request of this.active) {
            if (request.kind === 'preview' && request.source === item && request.res !== replying) request.stop()
        }
    }

    forget(matches: (source: Source) => boolean, reason?: 'session'): void {
        for (const request of this.active) if (matches(request.source)) request.stop(reason)
        for (const [token, file] of this.saved) if (matches(file)) this.drop(token)
    }

    private save(token: string, entry: Omit<Snapshot, 'expires'>): void {
        let total = entry.bytes.length
        for (const saved of this.saved.values()) total += saved.bytes.length
        for (const [key, saved] of this.saved) {
            if (this.saved.size < MAX_FILES && total <= MAX_BYTES) break
            total -= saved.bytes.length
            this.drop(key)
        }
        const expires = setTimeout(() => this.drop(token), TTL).unref()
        this.saved.set(token, { ...entry, expires })
    }

    private track(kind: keyof typeof LIMITS, source: Source, res: http.ServerResponse): AbortSignal | null {
        const active = [...this.active].filter((entry) => entry.kind === kind)
        const limit = LIMITS[kind]
        if (active.length >= limit.total || active.filter((entry) => entry.source.owner === source.owner).length >= limit.perOwner) return null
        const controller = new AbortController()
        const stop = (reason?: 'session') => {
            controller.abort()
            if (reason === 'session' && kind === 'fetch' && !res.headersSent && !res.destroyed) refuseDocument(res, 'unknown_session')
            else res.destroy()
        }
        const request = { source, kind, res, stop }
        this.active.add(request)
        res.once('close', () => {
            this.active.delete(request)
            controller.abort()
        })
        return controller.signal
    }

    private invalid(source: Source, ctx: RequestContext) {
        if (!ctx.stillAllowed()) return 'revoked'
        const remote = ctx.remoteFiles.session(source.session)
        if (!remote || !ctx.sessionExists(source.session)) return 'unknown_session'
        if (!sameRemoteFile(remote, source.host, source.raw, source.resolved)) return 'session_changed'
        return null
    }

    async handle(req: http.IncomingMessage, res: http.ServerResponse, url: URL, ctx: RequestContext): Promise<void> {
        if (!isRemoteFrame(url.pathname) && !askedByThePage(req)) return refuseDocument(res, 'cross_site')
        try {
            if (url.pathname === PHONE_API.remoteFile) {
                if (req.method !== 'POST') return send(res, 405, { error: 'method' })
                return await this.open(req, res, ctx)
            }
            if (req.method !== 'GET' && req.method !== 'HEAD') return send(res, 405, { error: 'method' })
            await this.serve(req, res, url, ctx)
        } catch {
            if (res.writableEnded || res.destroyed) return
            if (res.headersSent) res.destroy()
            else send(res, 503, { error: 'internal' })
        }
    }

    private async open(req: http.IncomingMessage, res: http.ServerResponse, ctx: RequestContext): Promise<void> {
        const body = await readJson(req)
        if (!ctx.stillAllowed() || res.destroyed) return refuseDocument(res, 'revoked')
        if (typeof body?.session !== 'string' || typeof body.path !== 'string' || typeof body.document !== 'boolean') return refuseDocument(res, 'bad_path')
        const { session, path: raw, document } = body
        const remote = ctx.remoteFiles.session(session)
        if (!remote || !ctx.sessionExists(session)) return refuseDocument(res, 'unknown_session')
        const source = { owner: ctx.owner, access: ctx.access, session, host: remote.host, raw, resolved: remoteChatPath(raw, remote.cwd) }
        const signal = this.track('fetch', source, res)
        if (!signal) return refuseDocument(res, 'busy')
        const result = await ctx.remoteFiles.fetchPhone(session, raw, signal)
        if (signal.aborted) return
        const changed = this.invalid(source, ctx)
        if (changed) return refuseDocument(res, changed)
        if (!result.ok) {
            recordRefusal(ctx, session, result.reason)
            return refuseDocument(res, result.reason)
        }
        const { bytes, requested, name, extension, modifiedAt } = result
        const size = bytes.length
        const file: FileDetails = { name, modifiedAt, size, language: extension || null, ...await fileFormat(extension, async (limit) => bytes.subarray(0, limit)) }
        const token = 'r-' + randomBytes(32).toString('base64url')
        const rawUrl = RAW + '?token=' + token
        const frame = document ? PHONE_DOC_PREFIX + token + '/' + encodeURIComponent(name) : undefined
        let opened: PhoneDocOpened | undefined
        if (frame) {
            const head = bytes.subarray(0, TITLE_SCAN_BYTES)
            if (!DOCUMENT_EXTENSIONS.has(extension) || documentCharset(head) === null) return refuseDocument(res, 'not_html')
            const row = ctx.listSessions().sessions.find((candidate) => candidate.id === session)
            if (!row?.agent) return refuseDocument(res, 'unknown_session')
            opened = {
                status: 'ok', url: frame, title: documentTitle(head) ?? name, rel: name,
                displayRoot: path.dirname(remote.hostOwned ? raw : requested), size, modifiedAt, rawUrl,
                storeKey: createHash('sha256').update(JSON.stringify([ctx.owner, session, remote.host, requested])).digest('hex').slice(0, 32),
                target: { id: session, name: row.name, agent: row.agent }
            }
        }
        const answer = opened ?? await describeFile(file, rawUrl, ctx.files, async () => bytes)
        const named = await ctx.remoteFiles.phoneNamed(session, requested)
        if (signal.aborted) return
        const invalid = this.invalid(source, ctx)
        if (invalid) return refuseDocument(res, invalid)
        if (!named) {
            recordRefusal(ctx, session, 'not_mentioned')
            return refuseDocument(res, 'not_mentioned')
        }
        this.save(token, { ...source, requested, file, frame, bytes })
        ctx.files.record(session, `remote file opened (${file.kind}, ${size} bytes)`)
        res.setTimeout(SEND_IDLE_MS, () => res.destroy())
        send(res, 200, answer)
    }

    private async frameNamed(item: Snapshot, ctx: RequestContext): Promise<boolean> {
        const at = Date.now()
        const recent = item.mention
        if (recent && at >= recent.at && at - recent.at < FRAME_MENTION_MS) return recent.result
        const check = { at, result: ctx.remoteFiles.phoneNamed(item.session, item.requested) }
        item.mention = check
        try {
            return await check.result
        } catch (error) {
            if (item.mention === check) item.mention = undefined
            throw error
        }
    }

    private async serve(req: http.IncomingMessage, res: http.ServerResponse, url: URL, ctx: RequestContext): Promise<void> {
        const frame = FRAME.exec(url.pathname)
        const token = frame?.[1] ?? url.searchParams.get('token') ?? ''
        const item = this.saved.get(token)
        if (!item || item.owner !== ctx.owner) return missing(res)
        if (frame && (item.frame !== url.pathname || url.search)) return missing(res)
        if (!frame && !/^\?token=[\w-]+(&download=1)?$/.test(url.search)) return missing(res)
        if (this.invalid(item, ctx)) {
            this.drop(token, res)
            return missing(res)
        }
        const download = url.searchParams.get('download') === '1'
        const preview = frame || (!download && item.file.kind === 'image')
        if (!this.track(preview ? 'preview' : 'download', item, res)) return refuseDocument(res, 'busy')
        const named = frame && req.method === 'GET'
            ? await this.frameNamed(item, ctx)
            : await ctx.remoteFiles.phoneNamed(item.session, item.requested)
        if (res.destroyed) return
        if (this.saved.get(token) !== item || this.invalid(item, ctx) || !named) {
            if (!named && this.saved.get(token) === item) recordRefusal(ctx, item.session, 'not_mentioned')
            this.drop(token, res)
            return missing(res)
        }
        const { file, bytes } = item
        if (!frame) {
            setRawHeaders(res, file, download)
            if (req.method === 'HEAD') return void res.end()
            return sendSnapshot(res, bytes)
        }
        const head = bytes.subarray(0, TITLE_SCAN_BYTES)
        const charset = documentCharset(head)
        if (!charset) return missing(res)
        res.setHeader('Content-Security-Policy', docContentSecurityPolicy(tokenBase(req, token)))
        res.setHeader('Cache-Control', 'no-store')
        res.setHeader('Content-Type', `text/html; charset=${charset}`)
        res.setHeader('Content-Length', String(bytes.length + bridge.length))
        if (req.method === 'HEAD') return void res.end()
        const offset = bridgeOffset(head)
        sendSnapshot(res, bytes.subarray(0, offset), bridge, bytes.subarray(offset))
    }
}
