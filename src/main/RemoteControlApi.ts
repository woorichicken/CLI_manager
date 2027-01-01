import { groupSshArgs, sshControlPath } from './group/groupFiles'
import http from 'http'
import { spawn, type ChildProcess } from 'child_process'
import { mkdirSync } from 'fs'
import { join } from 'path'
import { Duplex, Transform } from 'stream'
import { isValidRemoteHost, shQuote } from '../shared/remoteSession'
import { lastStderrLine, maskSshLine } from './ptyDaemon/remoteTransport'

/** One forwarded call, the token read included. */
export const REMOTE_API_TIMEOUT_MS = 30_000
/** A longer answer than this is not read: the caller gets 502 `remote_too_large`. */
export const REMOTE_API_MAX_RESPONSE_BYTES = 16 * 1024 * 1024
export const REMOTE_API_CONNECT_TIMEOUT_SECONDS = 10
/** How long the ssh connection the token read opens stays up for the calls after it. */
export const REMOTE_API_CONTROL_PERSIST_SECONDS = 120
/** The host prints its discovery file after this line: a shell startup file may print first. */
export const REMOTE_API_SENTINEL = '__CLIM_REMOTE_API__'
const DISCOVERY_MAX_BYTES = 64 * 1024
const STDERR_TAIL_BYTES = 4_096
/** After the HTTP side fails, how long ssh gets to exit and say why on stderr. */
const SSH_EXIT_GRACE_MS = 1_000
const REMOTE_PORT_PATTERN = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/
const REMOTE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{16,256}$/
/**
 * ssh's last words when the host has no listener on the forwarded port (`-W` implies ExitOnForwardFailure): over a
 * connection of its own, and over the one that is kept open.
 */
const FORWARD_REFUSED = /^(stdio forwarding failed|Stdio forwarding request failed: .*)$/
/** How a group's gate on the host ends a connection it does not let in (decision 0035): before anything reaches the API. */
const GATE_REFUSED = 77

/**
 * The last thing ssh says when it never got a session on the host (OpenSSH 9/10): nothing was sent. Earlier lines do not
 * tell — «Load key …: Permission denied» comes before a connection made with another key — and any other end may have
 * come after the request went out. The one exception is below.
 */
const NEVER_CONNECTED = /^(ssh: (connect to host .* port|Could not resolve hostname) .*|\S+@\S+: Permission denied \(.*\)\.?|Host key verification failed\.|kex_exchange_identification: .*|Connection timed out during banner exchange.*)$/
/**
 * A host that took the connection but not the greeting: ssh (10.5) says which of the two it was one line before its last,
 * and the last line alone is also how a connection that was up can end.
 */
const NO_GREETING = /^(kex_exchange_identification: .*|Connection timed out during banner exchange)$/
const CONNECTION_ENDED = /^Connection ((closed|reset) by \S+ port \d+|to \S+ port \d+ timed out)$/
/** What ssh adds, once per hop, when the ssh it goes through (ProxyJump) ended: that one has said why on the lines before. */
const HOP_ENDED = 'Connection closed by UNKNOWN port 65535'
/**
 * What the ssh it goes through says, once per hop, when the one it carried has ended before it (10.5: at LogLevel
 * VERBOSE): that one hangs it up (SIGHUP), so the number is always 1. Another number is an ssh that was ended from
 * outside, maybe after it had sent.
 */
const HOP_HUNG_UP = 'Killed by signal 1.'
/** ssh's exit code for a failure of its own; a forwarding that was open and then closed ends with 0. */
const SSH_FAILED = 255

/** The last two lines ssh said when it failed. Empty when it did not: an earlier way in may have said why it did not work. */
function lastWords(stderr: string, code: number | null): [before: string, last: string] {
    const lines = code === SSH_FAILED ? stderr.split(/\r?\n/).map((line) => line.trim()).filter(Boolean) : []
    while (lines.at(-1) === HOP_ENDED || lines.at(-1) === HOP_HUNG_UP) lines.pop()
    return [lines.at(-2) ?? '', lines.at(-1) ?? '']
}

function forwardRefused(stderr: string, code: number | null): boolean {
    return FORWARD_REFUSED.test(lastWords(stderr, code)[1])
}

function neverConnected(stderr: string, code: number | null): boolean {
    const [before, last] = lastWords(stderr, code)
    return NEVER_CONNECTED.test(last) || (CONNECTION_ENDED.test(last) && NO_GREETING.test(before))
}

const CLIENT_NAME_MAX = 40
const CLIENT_MAC_MAX = 24
/** How long ssh's process group has after SIGTERM before SIGKILL. */
const KILL_GRACE_MS = 2_000
/**
 * Set on every call this Mac passes on. The host's server refuses to pass such a call on again (no second hop, no
 * loop); a caller cannot set it on the call it makes here, and cannot keep it from being set.
 */
export const FORWARDED_HEADER = 'X-Climanager-Forwarded'

/**
 * Hop-by-hop headers (RFC 9110 §7.6.1), the length this side writes again, and what would send the caller somewhere
 * else or leave state in it: a client that follows `Location` re-sends this Mac's token, method and body to the new
 * place — this Mac's own API when the path is relative.
 */
const DROPPED_RESPONSE_HEADERS = new Set([
    'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization', 'proxy-connection',
    'te', 'trailer', 'transfer-encoding', 'upgrade', 'content-length',
    'location', 'content-location', 'refresh', 'set-cookie'
])

export interface RemoteApiRequest {
    method: string
    /** `/v1/...` with its query string, as the host's API takes it. */
    path: string
    body?: Buffer
    contentType?: string
    /** Who called this Mac's API; the host sees `<client>@<this Mac>`. */
    client: string
    signal?: AbortSignal
}

export interface RemoteApiResponse {
    status: number
    headers: Record<string, string>
    body: Buffer
}

/**
 * A forwarding failure on this side, with the Control API status and code it answers with. `mayHaveReached`: the request
 * could have been carried out on the host although no answer came back.
 */
export class RemoteApiError extends Error {
    constructor(readonly status: number, readonly code: string, message: string, readonly details?: Record<string, unknown>, readonly mayHaveReached = false, readonly appStopped = false) {
        super(message)
    }
}

/** What a host's API said in an answer that is not a success. */
export function remoteAnswerError(body: Buffer, status: number): { code: string; message: string; details?: Record<string, unknown> } {
    try {
        const parsed = JSON.parse(body.toString('utf-8')) as { error?: { code?: unknown; message?: unknown } }
        const { code: rawCode, message: rawMessage, ...details } = parsed.error ?? {}
        const code = typeof rawCode === 'string' ? rawCode : ''
        const message = typeof rawMessage === 'string' ? rawMessage.slice(0, 300) : `HTTP ${status}`
        return { code, message, details }
    } catch {
        return { code: '', message: `HTTP ${status}` }
    }
}

interface Credentials {
    port: number
    token: string
}

type SendOutcome = { kind: 'response'; response: RemoteApiResponse } | { kind: 'refused' }

export interface RemoteControlApiOptions {
    sshBinary?: string
    /** ssh's ControlPath folder — the one RemoteTranscripts keeps its connections in. */
    controlDir: string
    /** This Mac's name, in the `X-Client-Name` the host sees. */
    thisMac: string
    timeoutMs?: number
    maxResponseBytes?: number
    /** The destinations a token may stay in memory for (entries that are on); others are forgotten. */
    liveDestinations?: () => string[]
    /** SIGTERM → SIGKILL grace for ssh's process group. */
    killGraceMs?: number
}

/** What follows the sentinel's line: a shell's startup file there may print before it. */
function afterSentinel(): Transform {
    const mark = Buffer.from(`\n${REMOTE_API_SENTINEL}\n`)
    let held: Buffer | null = Buffer.alloc(0)
    return new Transform({
        transform(chunk: Buffer, _encoding, done) {
            if (!held) return done(null, chunk)
            held = Buffer.concat([held, chunk])
            const at = held.indexOf(mark)
            if (at < 0) return done()
            const rest = held.subarray(at + mark.length)
            held = null
            done(null, rest)
        }
    })
}

/** The script the host runs to hand over its discovery file — `none` when its Control API is off. */
export function remoteDiscoveryCommand(): string {
    const script = [
        'f="${CLIMANAGER_HOME:-$HOME/.climanager}/control-api.json"',
        `printf '%s\\n' '${REMOTE_API_SENTINEL}'`,
        `if [ -f "$f" ]; then head -c ${DISCOVERY_MAX_BYTES} "$f"; else echo none; fi`
    ].join('; ')
    // ssh gives the command to the user's shell with -c; /bin/sh reads it the same whatever that shell is
    return `exec /bin/sh -c ${shQuote(script)}`
}

/** Reads the port and token out of the host's answer, or says why not. Exported for the unit tests. */
export function parseRemoteDiscovery(stdout: string): Credentials | 'off' | 'missing' | 'bad' {
    const lines = stdout.split('\n')
    const start = lines.findIndex((line) => line.trim() === REMOTE_API_SENTINEL)
    if (start < 0) return 'missing'
    const rest = lines.slice(start + 1).join('\n').trim()
    if (rest === 'none') return 'off'
    try {
        const parsed = JSON.parse(rest) as { url?: unknown; token?: unknown }
        const port = typeof parsed.url === 'string' ? REMOTE_PORT_PATTERN.exec(parsed.url)?.[1] : undefined
        if (!port || Number(port) > 65535) return 'bad'
        if (typeof parsed.token !== 'string' || !REMOTE_TOKEN_PATTERN.test(parsed.token)) return 'bad'
        return { port: Number(port), token: parsed.token }
    } catch {
        return 'bad'
    }
}

/** `<client>@<this Mac>`, in the characters the host's API keeps in a client name — the Mac's name is kept whole first. */
export function remoteClientName(client: string, thisMac: string): string {
    const clean = (value: string): string => value.replace(/[^\w .@-]/g, '').trim()
    const tail = `@${clean(thisMac).slice(0, CLIENT_MAC_MAX).trim() || 'mac'}`
    return `${clean(client).slice(0, CLIENT_NAME_MAX - tail.length).trim() || 'api'}${tail}`
}

function responseHeaders(raw: http.IncomingHttpHeaders): Record<string, string> {
    const headers: Record<string, string> = {}
    // a header the answer's own Connection names is hop-by-hop too (RFC 9110 §7.6.1)
    const named = new Set(String(raw.connection ?? '').split(',').map((token) => token.trim().toLowerCase()).filter(Boolean))
    for (const [name, value] of Object.entries(raw)) {
        if (value === undefined || DROPPED_RESPONSE_HEADERS.has(name) || named.has(name)) continue
        headers[name] = Array.isArray(value) ? value.join(', ') : value
    }
    return headers
}

/**
 * Ends ssh's process group — ssh and a ProxyCommand helper it started: SIGTERM, then SIGKILL after a grace for
 * whatever ignored it (as the host Check does).
 */
function endGroup(child: ChildProcess, graceMs: number): void {
    const pid = child.pid
    if (!pid) return
    const signal = (name: NodeJS.Signals): void => {
        try {
            process.kill(-pid, name)
        } catch {
            // the group is gone already
        }
    }
    signal('SIGTERM')
    setTimeout(() => signal('SIGKILL'), graceMs).unref()
}

function isRedirect(status: number): boolean {
    return status >= 300 && status <= 399
}

function redirectRefused(status: number, label: string): RemoteApiError {
    return new RemoteApiError(502, 'remote_redirect', `${label} answered with a redirect (${status}); it is not passed on.`, { remoteStatus: status }, true)
}

/** The host's API never redirects; a 3xx from it is not passed on, so no client follows it here (`remote_redirect`). */
function notRedirect(response: RemoteApiResponse, label: string): RemoteApiResponse {
    if (!isRedirect(response.status)) return response
    throw redirectRefused(response.status, label)
}

const aborted = (sending = false): RemoteApiError =>
    new RemoteApiError(499, 'aborted', sending ? 'The caller went away before the host answered.' : 'The caller went away; nothing was sent to the host.', undefined, sending)

/**
 * Calls CLI Manager's Control API on another Mac over ssh, with no port listening on either side: the host's port
 * and token come from its discovery file and stay in memory; each call is one `ssh -W 127.0.0.1:<port>` whose
 * stdin and stdout carry one HTTP request.
 */
export class RemoteControlApi {
    private readonly credentials = new Map<string, Credentials>()
    /** Bumped whenever kept tokens are dropped: a read that started before is not kept when it ends. */
    private generation = 0

    constructor(private readonly options: RemoteControlApiOptions) {}

    async forward(destination: string, label: string, request: RemoteApiRequest): Promise<RemoteApiResponse> {
        if (!isValidRemoteHost(destination)) throw new RemoteApiError(409, 'bad_remote', 'The host entry does not hold a valid ssh destination.')
        if (request.signal?.aborted) throw aborted()
        this.retainLive()
        const deadline = Date.now() + (this.options.timeoutMs ?? REMOTE_API_TIMEOUT_MS)
        const cached = this.credentials.get(destination)
        let credentials = cached ?? await this.read(destination, label, deadline, request.signal)
        let outcome = await this.send(destination, label, credentials, request, deadline)
        if (outcome.kind === 'response' && outcome.response.status !== 401) return notRedirect(outcome.response, label)

        // the host's app restarted (new port) or regenerated its token: read the file once more
        this.credentials.delete(destination)
        if (cached || outcome.kind === 'response') {
            credentials = await this.read(destination, label, deadline, request.signal)
            outcome = await this.send(destination, label, credentials, request, deadline)
        }
        if (outcome.kind === 'refused') {
            this.credentials.delete(destination)
            throw new RemoteApiError(409, 'remote_api_off', `CLI Manager's Control API on ${label} is not answering: the app is not running there, or its Control API is off.`, undefined, false, true)
        }
        if (outcome.response.status === 401) {
            this.credentials.delete(destination)
            throw new RemoteApiError(502, 'remote_token_rejected', `CLI Manager on ${label} refused the token in its own control-api.json.`)
        }
        return notRedirect(outcome.response, label)
    }

    /** Drops every kept token (the Control API was switched off). */
    clear(): void {
        this.generation++
        this.credentials.clear()
    }

    /**
     * The host list changed (an entry edited, turned off or on, removed): tokens of hosts no longer on go now, and a
     * read under way is not kept — even one for a host turned off and on again before it ended.
     */
    hostsChanged(): void {
        this.generation++
        this.retainLive()
    }

    /**
     * The address may be an old one, in words of ssh not known here: the next call reads it again. This call is not made
     * again, and what another call has read since stays.
     */
    private forget(destination: string, used: Credentials): void {
        if (this.credentials.get(destination) === used) this.credentials.delete(destination)
    }

    /** Drops the tokens of hosts no longer on (`liveDestinations`). */
    private retainLive(): void {
        if (!this.options.liveDestinations) return
        const live = new Set(this.options.liveDestinations())
        let dropped = false
        for (const destination of this.credentials.keys()) {
            if (!live.has(destination)) {
                this.credentials.delete(destination)
                dropped = true
            }
        }
        if (dropped) this.generation++
    }

    /** The destinations a token is kept for (never the tokens). */
    heldDestinations(): string[] {
        return [...this.credentials.keys()]
    }

    private isLive(destination: string): boolean {
        return !this.options.liveDestinations || this.options.liveDestinations().includes(destination)
    }

    private killGraceMs(): number {
        return this.options.killGraceMs ?? KILL_GRACE_MS
    }

    private spawnSsh(args: string[], stdin: 'ignore' | 'pipe'): ChildProcess {
        return spawn(this.options.sshBinary ?? 'ssh', args, { stdio: [stdin, 'pipe', 'pipe'], detached: true })
    }

    private read(destination: string, label: string, deadline: number, signal?: AbortSignal): Promise<Credentials> {
        mkdirSync(this.options.controlDir, { recursive: true, mode: 0o700 })
        const generation = this.generation
        return new Promise((resolve, reject) => {
            let stdout = ''
            let stderr = ''
            let settled = false
            const child = this.spawnSsh([
                ...groupSshArgs(destination),
                '-o', 'BatchMode=yes',
                '-o', `ConnectTimeout=${REMOTE_API_CONNECT_TIMEOUT_SECONDS}`,
                '-o', 'ControlMaster=auto',
                '-o', `ControlPath=${sshControlPath(destination, this.options.controlDir)}`,
                '-o', `ControlPersist=${REMOTE_API_CONTROL_PERSIST_SECONDS}`,
                destination,
                remoteDiscoveryCommand()
            ], 'ignore')
            const settle = (run: () => void, end = false): void => {
                if (settled) return
                settled = true
                clearTimeout(timer)
                signal?.removeEventListener('abort', onAbort)
                if (end) endGroup(child, this.killGraceMs())
                run()
            }
            const onAbort = (): void => settle(() => reject(aborted()), true)
            const timer = setTimeout(() => settle(() => reject(new RemoteApiError(504, 'remote_timeout', `No answer from ${label} in time.`)), true), Math.max(0, deadline - Date.now()))
            child.once('error', (error) => settle(() => reject(new RemoteApiError(502, 'ssh_failed', `Could not run ssh: ${lastStderrLine(error.message)}`)), true))
            if (!child.stdout || !child.stderr) return
            signal?.addEventListener('abort', onAbort, { once: true })
            child.stdout.setEncoding('utf8')
            child.stdout.on('data', (chunk: string) => {
                if (stdout.length < DISCOVERY_MAX_BYTES * 2) stdout += chunk
            })
            child.stderr.setEncoding('utf8')
            child.stderr.on('data', (chunk: string) => {
                stderr = (stderr + chunk).slice(-STDERR_TAIL_BYTES)
            })
            child.on('close', (code) => {
                const parsed = parseRemoteDiscovery(stdout)
                if (parsed === 'off') {
                    settle(() => reject(new RemoteApiError(409, 'remote_api_off', `CLI Manager's Control API is off on ${label} (no control-api.json there).`)))
                } else if (parsed === 'bad') {
                    settle(() => reject(new RemoteApiError(502, 'remote_bad_discovery', `The control-api.json on ${label} has no usable address or token.`)))
                } else if (parsed === 'missing') {
                    settle(() => reject(this.sshFailure(label, stderr, code)))
                } else {
                    // only a read that has not already ended (abort, timeout) keeps what it read
                    settle(() => {
                        if (generation === this.generation && this.isLive(destination)) this.credentials.set(destination, parsed)
                        resolve(parsed)
                    })
                }
            })
        })
    }

    private sshFailure(label: string, stderr: string, code: number | null, sending = false): RemoteApiError {
        const last = lastStderrLine(stderr)
        const why = last ? maskSshLine(last) : code === SSH_FAILED ? 'ssh could not connect.' : `ssh ended (exit ${code ?? 'signal'}).`
        return new RemoteApiError(502, 'ssh_failed', `Could not reach ${label}: ${why}`, undefined, sending && code !== GATE_REFUSED && !neverConnected(stderr, code))
    }

    private send(destination: string, label: string, credentials: Credentials, request: RemoteApiRequest, deadline: number): Promise<SendOutcome> {
        return new Promise((resolve, reject) => {
            // the caller may have gone while the token was read: then nothing reaches the host
            if (request.signal?.aborted) {
                reject(aborted())
                return
            }
            let stderr = ''
            let settled = false
            let req: http.ClientRequest | undefined
            let pipe: Duplex | undefined
            const group = groupSshArgs(destination)
            const child = this.spawnSsh([
                ...group,
                '-o', 'BatchMode=yes',
                '-o', `ConnectTimeout=${REMOTE_API_CONNECT_TIMEOUT_SECONDS}`,
                // a client of the kept connection when there is one; never a master itself
                '-o', 'ControlMaster=no',
                '-o', `ControlPath=${sshControlPath(destination, this.options.controlDir)}`,
                // the app's own line for a member allows no forwarding: a forward would pass the gate unseen (decision 0035)
                ...(group.length ? [destination, `echo; echo ${REMOTE_API_SENTINEL}; exec /usr/bin/nc 127.0.0.1 ${credentials.port}`] : ['-W', `127.0.0.1:${credentials.port}`, destination])
            ], 'pipe')
            const finish = (run: () => void): void => {
                if (settled) return
                settled = true
                clearTimeout(timer)
                request.signal?.removeEventListener('abort', onAbort)
                req?.destroy()
                pipe?.destroy()
                endGroup(child, this.killGraceMs())
                run()
            }
            const onAbort = (): void => finish(() => reject(aborted(true)))
            const timer = setTimeout(() => finish(() => reject(new RemoteApiError(504, 'remote_timeout', `No answer from ${label} in time.`, undefined, true))), Math.max(0, deadline - Date.now()))
            child.once('error', (error) => finish(() => reject(new RemoteApiError(502, 'ssh_failed', `Could not run ssh: ${lastStderrLine(error.message)}`))))
            if (!child.stdout || !child.stdin || !child.stderr) return
            pipe = Duplex.from({ readable: group.length ? child.stdout.pipe(afterSentinel()) : child.stdout, writable: child.stdin })
            pipe.on('error', () => undefined)
            const closed = new Promise<number | null>((done) => child.once('close', (code) => done(code)))
            child.stderr.setEncoding('utf8')
            child.stderr.on('data', (chunk: string) => {
                stderr = (stderr + chunk).slice(-STDERR_TAIL_BYTES)
            })

            const headers: Record<string, string> = {
                // the host's server takes only its own address (decision 0005's DNS-rebinding check); no Origin
                Host: `127.0.0.1:${credentials.port}`,
                Authorization: `Bearer ${credentials.token}`,
                'X-Client-Name': remoteClientName(request.client, this.options.thisMac),
                [FORWARDED_HEADER]: '1',
                Accept: 'application/json',
                Connection: 'close'
            }
            if (request.body) {
                headers['Content-Type'] = request.contentType ?? 'application/json'
                headers['Content-Length'] = String(request.body.length)
            }
            const connection = pipe
            req = http.request({
                method: request.method,
                path: request.path,
                headers,
                createConnection: () => connection as unknown as import('net').Socket
            }, (res) => {
                const status = res.statusCode ?? 502
                if (isRedirect(status)) {
                    finish(() => reject(redirectRefused(status, label)))
                    return
                }
                const chunks: Buffer[] = []
                let size = 0
                res.on('data', (chunk: Buffer) => {
                    size += chunk.length
                    if (size > (this.options.maxResponseBytes ?? REMOTE_API_MAX_RESPONSE_BYTES)) {
                        finish(() => reject(new RemoteApiError(502, 'remote_too_large', `The answer from ${label} is larger than this API passes on.`, undefined, true)))
                        return
                    }
                    chunks.push(chunk)
                })
                res.on('end', () => finish(() => resolve({
                    kind: 'response',
                    response: { status, headers: responseHeaders(res.headers), body: Buffer.concat(chunks) }
                })))
                res.on('error', () => undefined)
            })
            request.signal?.addEventListener('abort', onAbort, { once: true })
            req.on('error', () => {
                if (settled) return
                // the HTTP side broke before an answer: what ssh said decides why
                void Promise.race([closed, new Promise((done) => setTimeout(done, SSH_EXIT_GRACE_MS))]).then(() => {
                    // nc says nothing when the port is closed, and ends with 1; ssh's own failure is 255, the gate's 77
                    if (group.length ? child.exitCode === 1 : forwardRefused(stderr, child.exitCode)) finish(() => resolve({ kind: 'refused' }))
                    else finish(() => {
                        this.forget(destination, credentials)
                        reject(this.sshFailure(label, stderr, child.exitCode, true))
                    })
                })
            })
            req.end(request.body)
        })
    }
}

export const REMOTE_API_METHODS = new Set(['GET', 'POST', 'PATCH', 'PUT', 'DELETE'])
const NESTED_FORWARD = /^\/v1\/hosts\/[^/]+\/api(\/|$)/i

/**
 * The path a forwarded call may take on the host, normalized (`..` resolved), with its query — or null. Only the
 * host's REST API (`/v1/…`): not `/mcp`, whose `host_api` would pass the call on again, and not `/v1/hosts/:host/api/…`.
 */
export function remoteApiPath(raw: unknown): string | null {
    // an escaped slash or backslash would make a segment the host's router reads differently from this check
    if (typeof raw !== 'string' || !raw.startsWith('/') || raw.startsWith('//') || /[\s\0]|%2f|%5c/i.test(raw)) return null
    let url: URL
    try {
        url = new URL(raw, 'http://127.0.0.1')
    } catch {
        return null
    }
    const path = url.pathname
    if (!path.startsWith('/v1/')) return null
    if (NESTED_FORWARD.test(path)) return null
    return path + url.search
}
