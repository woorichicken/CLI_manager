import type http from 'http'
import { gzipSync } from 'zlib'
import { sameOrigin } from './phoneAccess'

export const REMOTE_FRAME_ROUTE = /^\/doc\/(r-[\w-]{43})\//

export function isRemoteFrame(route: string): boolean {
    return REMOTE_FRAME_ROUTE.test(route)
}

function header(req: http.IncomingMessage, name: string): string | null {
    const value = req.headers[name]
    return (Array.isArray(value) ? value[0] : value) ?? null
}

/**
 * JSON this long or longer goes gzipped to a page that takes it. A conversation is mostly text: the
 * snapshot of a 16 MB transcript was 822 KB on the wire, about 1.7 s on a phone over LTE through a
 * Tailscale relay — gzipped ~6× smaller (fb-1110 91e1b27e · 1e556f10, T118). Level 4: 1 MB in ~7 ms on the
 * main process (level 6 took 22 ms for 11% less).
 */
const GZIP_FROM_BYTES = 8 * 1024
const GZIP_LEVEL = 4

export function send(res: http.ServerResponse, status: number, body: unknown): void {
    res.statusCode = status
    res.setHeader('Cache-Control', 'no-store')
    if (status >= 400 && isRemoteFrame(res.req?.url ?? '')) {
        res.setHeader('Content-Type', 'text/plain; charset=utf-8')
        res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'")
        res.end(status === 429 ? 'Another file is being displayed. Try again in a moment.' : 'This document is unavailable.')
        return
    }
    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    const text = JSON.stringify(body)
    const accepts = res.req ? /\bgzip\b/i.test(header(res.req, 'accept-encoding') ?? '') : false
    if (accepts && Buffer.byteLength(text) >= GZIP_FROM_BYTES) {
        res.setHeader('Content-Encoding', 'gzip')
        res.setHeader('Vary', 'Accept-Encoding')
        res.end(gzipSync(text, { level: GZIP_LEVEL }))
        return
    }
    res.end(text)
}

const MAX_JSON_BYTES = 256 * 1024

export async function readJson(req: http.IncomingMessage, limit = MAX_JSON_BYTES): Promise<Record<string, unknown> | null> {
    const body = await readBody(req, limit)
    if (body === null) return null
    try {
        const parsed = JSON.parse(body.toString('utf8'))
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
    } catch {
        return null
    }
}

export function readBody(req: http.IncomingMessage, limit: number): Promise<Buffer | null> {
    return new Promise((resolve) => {
        const chunks: Buffer[] = []
        let size = 0
        let done = false
        req.on('data', (chunk: Buffer) => {
            if (done) return
            size += chunk.length
            if (size > limit) {
                done = true
                resolve(null)
                req.resume()
                return
            }
            chunks.push(chunk)
        })
        req.on('end', () => {
            if (!done) resolve(Buffer.concat(chunks))
        })
        req.on('error', () => {
            if (!done) resolve(null)
        })
    })
}

export function refuseRevoked(res: http.ServerResponse): void {
    send(res, 401, { status: 'rejected', reason: 'revoked', error: 'revoked', message: 'This device was disconnected from the Mac.' })
}

export function askedByThePage(req: http.IncomingMessage): boolean {
    const origin = header(req, 'origin')
    if (origin !== null && !sameOrigin(origin, req.headers.host)) return false
    const site = header(req, 'sec-fetch-site')
    return site === null || site === 'same-origin' || site === 'none'
}

export function decodedSegment(segment: string): string | null {
    try {
        return decodeURIComponent(segment)
    } catch {
        return null
    }
}
