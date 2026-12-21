// Ported from Orca (stablyai/orca @04039cd, MIT) src/main/browser/cdp/transport/cdp-loopback-request-guard.ts
import type { IncomingMessage } from 'http'
import { timingSafeEqual } from 'crypto'

/** A web page sends an Origin; a rebound DNS name sends another Host. Neither is a CDP client of ours. */
function isLoopbackClient(req: IncomingMessage, port: number): boolean {
    if (req.headers.origin !== undefined) return false
    const host = req.headers.host?.toLowerCase()
    return host === `127.0.0.1:${port}` || host === `localhost:${port}`
}

/** Every local process can reach the port: each request starts with `/<token>`. Answers the path after it. */
function pathAfterToken(url: string | undefined, token: string): string | null {
    const path = url ?? ''
    const end = path.indexOf('/', 1)
    const segment = Buffer.from(end === -1 ? path.slice(1) : path.slice(1, end))
    const expected = Buffer.from(token)
    if (!path.startsWith('/') || segment.length !== expected.length || !timingSafeEqual(segment, expected)) return null
    return end === -1 ? '/' : path.slice(end)
}

export function admitCdpRequest(req: IncomingMessage, port: number, token: string | null): { path: string } | { status: 403 | 404 } {
    if (!isLoopbackClient(req, port)) return { status: 403 }
    const path = token ? pathAfterToken(req.url, token) : null
    return path === null ? { status: 404 } : { path }
}
