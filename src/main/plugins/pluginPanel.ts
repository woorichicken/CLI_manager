import { randomBytes } from 'crypto'
import type { FileHandle } from 'fs/promises'
import { open, realpath } from 'fs/promises'
import path from 'path'
import { Readable } from 'stream'
import { fileExtension } from '../../shared/fileKinds'
import { bridgeOffset } from '../phone/phoneDoc'
import { PLUGIN_CALL_MESSAGE, PLUGIN_FEEDBACK_MESSAGE, PLUGIN_LOG_MESSAGE, PLUGIN_ORIGIN, PLUGIN_PANEL_SANDBOX, PLUGIN_RESULT_MESSAGE } from '../../shared/plugins'

/**
 * A plugin's panel frame (decision 0016): `climanager-plugin://plugin/<token>/<file>`, the same kind of frame as a
 * report (0013) — opaque origin, sources limited to the token's folder — with two differences the person was warned
 * about at install: `connect-src` holds the plugin's declared origins, and a bridge lets the page call its own
 * plugin's server. The plugin id is bound to the token here and to the frame in the window; a message cannot name
 * another plugin.
 *
 * No Electron here: the unit test runs it on Node.
 */

const TOKENS_KEPT = 32
const MAX_FILE_BYTES = 32 * 1024 * 1024
const HEAD_BYTES = 64 * 1024

const FILE_TYPES: Record<string, string> = {
    html: 'text/html; charset=utf-8',
    htm: 'text/html; charset=utf-8',
    css: 'text/css; charset=utf-8',
    js: 'text/javascript; charset=utf-8',
    mjs: 'text/javascript; charset=utf-8',
    json: 'application/json; charset=utf-8',
    txt: 'text/plain; charset=utf-8',
    png: 'image/png',
    jpg: 'image/jpeg',
    jpeg: 'image/jpeg',
    gif: 'image/gif',
    webp: 'image/webp',
    avif: 'image/avif',
    svg: 'image/svg+xml',
    ico: 'image/x-icon',
    woff: 'font/woff',
    woff2: 'font/woff2',
    ttf: 'font/ttf',
    otf: 'font/otf',
    wasm: 'application/wasm'
}

/** Requested with CORS from the page's `null` origin even inside its own folder. */
const CORS_EXTENSIONS = new Set(['woff', 'woff2', 'ttf', 'otf', 'mjs', 'js', 'css', 'json', 'wasm'])

export interface PluginPanelToken {
    token: string
    pluginId: string
    /** the plugin's folder, as the disk names it */
    root: string
    entry: string
    network: string[]
}

export class PluginPanelTokens {
    private readonly tokens = new Map<string, PluginPanelToken>()

    mint(entry: Omit<PluginPanelToken, 'token'>): PluginPanelToken {
        while (this.tokens.size >= TOKENS_KEPT) {
            const oldest = this.tokens.keys().next().value
            if (oldest === undefined) break
            this.tokens.delete(oldest)
        }
        const token: PluginPanelToken = { ...entry, token: randomBytes(24).toString('base64url') }
        this.tokens.set(token.token, token)
        return token
    }

    get(value: string): PluginPanelToken | null {
        return this.tokens.get(value) ?? null
    }

    /** A plugin turned off or removed: its open frames stop loading anything. */
    forget(pluginId: string): void {
        for (const [key, token] of this.tokens) if (token.pluginId === pluginId) this.tokens.delete(key)
    }
}

export const pluginPanelBase = (token: string): string => `${PLUGIN_ORIGIN}/${token}/`

export const pluginPanelUrl = (token: PluginPanelToken): string =>
    `${pluginPanelBase(token.token)}${token.entry.split('/').map(encodeURIComponent).join('/')}`

export function pluginPanelContentSecurityPolicy(base: string, network: readonly string[]): string {
    const out = network.length > 0 ? network.join(' ') : "'none'"
    return [
        `sandbox ${PLUGIN_PANEL_SANDBOX}`,
        "default-src 'none'",
        `script-src 'unsafe-inline' 'wasm-unsafe-eval' ${base}`,
        `style-src 'unsafe-inline' ${base}`,
        `img-src data: blob: ${base}${network.length > 0 ? ` ${network.join(' ')}` : ''}`,
        `media-src data: blob: ${base}`,
        `font-src data: ${base}`,
        `connect-src ${out}`,
        "form-action 'none'",
        "base-uri 'none'",
        "object-src 'none'",
        "frame-src 'none'",
        "worker-src 'none'",
        "manifest-src 'none'"
    ].join('; ')
}

/**
 * Put in front of the panel's page. `window.climanager.call(method, params)` asks this plugin's server and resolves
 * with its result. The page could post the same message itself; the window answers only its own plugin. Storage lives
 * in the page (an opaque origin's `localStorage` throws), as in a report's frame. ASCII only, no closing script tag.
 */
export const PLUGIN_PANEL_BRIDGE = String.raw`(function () {
    'use strict'
    var waiting = {}
    var next = 1
    window.addEventListener('message', function (event) {
        if (event.source !== parent) return
        var data = event.data
        if (!data || data.type !== '${PLUGIN_RESULT_MESSAGE}' || !waiting[data.id]) return
        var entry = waiting[data.id]
        delete waiting[data.id]
        if (data.ok) entry.resolve(data.result)
        else entry.reject(new Error(String(data.error || 'failed')))
    })
    var makeStore = function () {
        var data = {}
        var has = function (key) { return Object.prototype.hasOwnProperty.call(data, key) }
        return {
            getItem: function (key) { return has(key) ? data[key] : null },
            setItem: function (key, value) { data[key] = String(value) },
            removeItem: function (key) { delete data[key] },
            clear: function () { Object.keys(data).forEach(function (key) { delete data[key] }) },
            key: function (index) { return Object.keys(data)[index] || null },
            get length() { return Object.keys(data).length }
        }
    }
    try { Object.defineProperty(window, 'localStorage', { value: makeStore(), configurable: true }) } catch (e) {}
    try { Object.defineProperty(window, 'sessionStorage', { value: makeStore(), configurable: true }) } catch (e) {}
    var call = function (method, params) {
        return new Promise(function (resolve, reject) {
            if (typeof method !== 'string' || !method) { reject(new Error('method must be a string')); return }
            var id = next++
            waiting[id] = { resolve: resolve, reject: reject }
            parent.postMessage({ type: '${PLUGIN_CALL_MESSAGE}', id: id, method: method, params: params === undefined ? null : params }, '*')
        })
    }
    // panel feedback (0016, amended 2026-12-06): the window draws the boxes and the sheet; here we only find the spot.
    // Nothing is added to the page, so a selector picked now still matches the page the plugin author sees.
    var postFeedback = function (message) {
        message.type = '${PLUGIN_FEEDBACK_MESSAGE}'
        try { parent.postMessage(message, '*') } catch (e) {}
    }
    var openFeedback = function () { postFeedback({ action: 'open' }) }
    var picking = false
    var hovered = null
    var savedCursor = ''
    var rectOf = function (el) {
        var r = el.getBoundingClientRect()
        return { x: r.left, y: r.top, width: r.width, height: r.height }
    }
    var escapeId = function (value) {
        if (window.CSS && typeof CSS.escape === 'function') return CSS.escape(value)
        return String(value).replace(/[^a-zA-Z0-9_-]/g, function (c) { return '\\' + c })
    }
    var selectorOf = function (el) {
        var parts = []
        var node = el
        while (node && node.nodeType === 1 && node !== document.body && node !== document.documentElement) {
            if (node.id) { parts.unshift('#' + escapeId(node.id)); break }
            var part = node.tagName.toLowerCase()
            var up = node.parentElement
            if (up) {
                var same = 0
                var index = 0
                for (var i = 0; i < up.children.length; i++) {
                    if (up.children[i].tagName === node.tagName) same++
                    if (up.children[i] === node) index = i + 1
                }
                if (same > 1) part += ':nth-child(' + index + ')'
            }
            parts.unshift(part)
            node = up
        }
        return parts.join(' > ').slice(0, 300)
    }
    var pickable = function (target) {
        return target && target.nodeType === 1 && target !== document.body && target !== document.documentElement ? target : null
    }
    var stopPicking = function () {
        if (!picking) return
        picking = false
        hovered = null
        try { document.documentElement.style.cursor = savedCursor } catch (e) {}
    }
    var startPicking = function () {
        if (picking) return
        picking = true
        hovered = null
        try { savedCursor = document.documentElement.style.cursor; document.documentElement.style.cursor = 'crosshair' } catch (e) {}
    }
    window.addEventListener('message', function (event) {
        if (event.source !== parent) return
        var data = event.data
        if (!data || data.type !== '${PLUGIN_FEEDBACK_MESSAGE}') return
        if (data.action === 'pick') startPicking()
        else if (data.action === 'stop') stopPicking()
        else if (data.action === 'show' && typeof data.selector === 'string') {
            var found = null
            try { found = data.selector ? document.querySelector(data.selector) : null } catch (e) { found = null }
            if (found && found.scrollIntoView) found.scrollIntoView({ block: 'center' })
            setTimeout(function () { postFeedback({ action: 'spot', rect: found ? rectOf(found) : null }) }, 60)
        }
    })
    window.addEventListener('mousemove', function (event) {
        if (!picking) return
        var target = pickable(event.target)
        if (target === hovered) return
        hovered = target
        postFeedback({ action: 'hover', rect: target ? rectOf(target) : null })
    }, true)
    var swallow = function (event) {
        if (!picking) return
        event.preventDefault()
        event.stopPropagation()
        if (event.stopImmediatePropagation) event.stopImmediatePropagation()
    }
    window.addEventListener('mousedown', swallow, true)
    window.addEventListener('mouseup', swallow, true)
    window.addEventListener('pointerdown', swallow, true)
    window.addEventListener('pointerup', swallow, true)
    window.addEventListener('click', function (event) {
        if (!picking) return
        swallow(event)
        var target = pickable(event.target)
        if (!target) return
        stopPicking()
        var text = String(target.innerText || target.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200)
        postFeedback({ action: 'picked', selector: selectorOf(target), text: text, rect: rectOf(target) })
    }, true)
    window.addEventListener('keydown', function (event) {
        if (!picking || event.key !== 'Escape') return
        swallow(event)
        stopPicking()
        postFeedback({ action: 'cancel' })
    }, true)
    try { Object.defineProperty(window, 'climanager', { value: Object.freeze({ call: call, feedback: Object.freeze({ open: openFeedback }) }), configurable: false }) } catch (e) {}
    // forward console.error, uncaught exceptions and unhandled rejections to this plugin's log (never leaking the frame token)
    var cleanUrl = function (text) {
        return String(text).replace(/climanager-plugin:\/\/plugin\/[^/\s)]+\//g, '')
    }
    var formatValue = function (value) {
        if (value instanceof Error) {
            if (value.stack) return cleanUrl(String(value.stack).split('\n').slice(0, 2).join(' '))
            return (value.name || 'Error') + ': ' + (value.message || '')
        }
        if (typeof value === 'string') return value
        if (value === null || value === undefined || typeof value !== 'object') return String(value)
        try { return JSON.stringify(value) } catch (e) { return String(value) }
    }
    var postLog = function (text) {
        try { parent.postMessage({ type: '${PLUGIN_LOG_MESSAGE}', text: cleanUrl(text).slice(0, 1000) }, '*') } catch (e) {}
    }
    var logWindowStart = 0
    var logWindowCount = 0
    var logDropped = 0
    var logTimer = 0
    var flushDropped = function () {
        if (logDropped <= 0) return
        var n = logDropped
        logDropped = 0
        postLog(n + ' more panel error' + (n === 1 ? '' : 's') + ' suppressed in the last second')
    }
    var sendLog = function (text) {
        if (!text) return
        var now = Date.now()
        if (now - logWindowStart >= 1000) {
            if (logTimer) { clearTimeout(logTimer); logTimer = 0 }
            flushDropped()
            logWindowStart = now
            logWindowCount = 0
        }
        if (logWindowCount < 20) {
            logWindowCount++
            postLog(text)
            return
        }
        logDropped++
        if (!logTimer && typeof setTimeout === 'function') {
            logTimer = setTimeout(function () {
                logTimer = 0
                flushDropped()
                logWindowStart = Date.now()
                logWindowCount = 0
            }, Math.max(0, 1000 - (now - logWindowStart)))
        }
    }
    if (typeof console !== 'undefined' && typeof console.error === 'function') {
        var origError = console.error
        var inLog = false
        console.error = function () {
            if (!inLog) {
                inLog = true
                try {
                    var parts = []
                    for (var i = 0; i < arguments.length; i++) parts.push(formatValue(arguments[i]))
                    sendLog(parts.join(' '))
                } finally {
                    inLog = false
                }
            }
            return origError.apply(console, arguments)
        }
    }
    window.addEventListener('error', function (event) {
        var msg = (event && (event.message || (event.error && formatValue(event.error)))) || 'Uncaught error'
        var file = event && event.filename ? cleanUrl(event.filename) : ''
        var where = file ? ' (' + file + (event.lineno ? ':' + event.lineno + (event.colno ? ':' + event.colno : '') : '') + ')' : ''
        sendLog(msg + where)
    })
    window.addEventListener('unhandledrejection', function (event) {
        var reason = event ? event.reason : undefined
        sendLog('Unhandled rejection: ' + (reason === undefined ? 'unknown' : formatValue(reason)))
    })
    // links do not navigate the frame: the web opens nothing here (the window's frame-src also refuses it)
    document.addEventListener('click', function (event) {
        var anchor = event.target && event.target.closest && event.target.closest('a[href]')
        if (anchor && (anchor.getAttribute('href') || '').charAt(0) !== '#') event.preventDefault()
    }, true)
})()`

const notFound = (): Response => new Response('Not found', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } })

/** Plain segments inside the folder: no dot files, no way out. */
export function pluginPanelRelativePath(encoded: string): string | null {
    let decoded: string
    try {
        decoded = decodeURIComponent(encoded)
    } catch {
        return null
    }
    if (!decoded || decoded.includes('\\') || decoded.includes('\0') || decoded.startsWith('/')) return null
    return decoded.split('/').every((segment) => segment !== '' && !segment.startsWith('.')) ? decoded : null
}

export async function servePluginPanel(url: string, method: string, tokens: PluginPanelTokens): Promise<Response> {
    if (method !== 'GET' && method !== 'HEAD') return new Response(null, { status: 405 })
    let parsed: URL
    try {
        parsed = new URL(url)
    } catch {
        return notFound()
    }
    if (`${parsed.protocol}//${parsed.host}` !== PLUGIN_ORIGIN) return notFound()
    const match = /^\/([A-Za-z0-9_-]+)\/(.+)$/.exec(parsed.pathname)
    const token = match ? tokens.get(match[1]) : null
    if (!match || !token) return notFound()
    const relative = pluginPanelRelativePath(match[2])
    if (relative === null || FILE_TYPES[fileExtension(relative)] === undefined) return notFound()
    const real = await realpath(path.join(token.root, relative)).catch(() => null)
    if (real === null || !real.startsWith(`${token.root}/`)) return notFound()
    const actual = real.slice(token.root.length + 1)
    if (pluginPanelRelativePath(actual) === null) return notFound()
    const extension = fileExtension(actual)
    const type = FILE_TYPES[extension]
    if (!type) return notFound()

    let handle: FileHandle
    try {
        handle = await open(real, 'r')
    } catch {
        return notFound()
    }
    try {
        const info = await handle.stat()
        if (!info.isFile() || info.size > MAX_FILE_BYTES) throw new Error('refused')
    } catch {
        await handle.close().catch(() => undefined)
        return notFound()
    }
    const headers: Record<string, string> = {
        'Content-Security-Policy': pluginPanelContentSecurityPolicy(pluginPanelBase(match[1]), token.network),
        'Content-Type': type,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff'
    }
    if (CORS_EXTENSIONS.has(extension)) headers['Access-Control-Allow-Origin'] = 'null'
    if (method === 'HEAD') {
        await handle.close().catch(() => undefined)
        return new Response(null, { status: 200, headers })
    }
    if (extension !== 'html' && extension !== 'htm') return new Response(streamOf(handle, 0, null), { status: 200, headers })
    const buffer = Buffer.alloc(HEAD_BYTES)
    let read: number
    try {
        read = (await handle.read(buffer, 0, HEAD_BYTES, 0)).bytesRead
    } catch {
        await handle.close().catch(() => undefined)
        return notFound()
    }
    const head = buffer.subarray(0, read)
    // the report frame's rule: after `<head>`, else after the doctype and leading comments (no quirks mode)
    const at = bridgeOffset(head)
    const before = Buffer.concat([head.subarray(0, at), Buffer.from(`<script>${PLUGIN_PANEL_BRIDGE}</script>`, 'latin1')])
    return new Response(streamOf(handle, at, before), { status: 200, headers })
}

function streamOf(handle: FileHandle, start: number, before: Buffer | null): ReadableStream<Uint8Array> {
    async function* chunks(): AsyncGenerator<Buffer> {
        try {
            if (before) yield before
            for await (const chunk of handle.createReadStream({ start, autoClose: false })) yield chunk as Buffer
        } finally {
            await handle.close().catch(() => undefined)
        }
    }
    return Readable.toWeb(Readable.from(chunks())) as unknown as ReadableStream<Uint8Array>
}
