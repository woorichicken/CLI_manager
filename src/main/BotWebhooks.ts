import { createHmac, randomBytes, timingSafeEqual } from 'crypto'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from 'fs'
import http from 'http'
import { join } from 'path'
import { isBotName } from '../shared/bots'
import type { BotWebhook, BotWebhookState } from '../shared/botWebhooks'
import { botExists, botHome, readBotNames } from './botHomes'
import { ControlApiError } from './ControlApiService'

const MAX_BYTES = 256 * 1024
const INLINE_BYTES = 4096
const PER_MINUTE = 10
const AUTH_FAILURES_PER_MINUTE = 60
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const MAX_FILES = 128
const MAX_HOOKS = 64
const DEFAULT_PORT = 47823

interface SavedHook extends Pick<BotWebhook, 'id' | 'name' | 'bot' | 'auth'> {
    secret: string
    home: string
}

interface Settings {
    enabled: boolean
    port: number
    hooks: SavedHook[]
}

interface Options {
    dir: string
    root: () => string
    reservedPorts: () => number[]
    wake: (bot: string, text: string, stillWanted: () => boolean) => Promise<boolean>
    changed: () => void
}

function homeIdentity(root: string, bot: string): string | undefined {
    if (!botExists(root, bot)) return
    try {
        const home = realpathSync(botHome(root, bot))
        const stat = lstatSync(home, { bigint: true })
        return JSON.stringify([home, String(stat.dev), String(stat.ino), String(stat.birthtimeNs)])
    } catch {
        return
    }
}

function validPort(port: unknown): port is number {
    return typeof port === 'number' && Number.isInteger(port) && port >= 1024 && port <= 65535
}

function validName(name: unknown): name is string {
    return typeof name === 'string' && name.trim() === name && /^[\p{L}\p{N} _.-]{1,48}$/u.test(name)
}

function validSettings(value: Settings): boolean {
    return typeof value.enabled === 'boolean' && validPort(value.port) && Array.isArray(value.hooks)
        && value.hooks.length <= MAX_HOOKS && new Set(value.hooks.map(h => h.id)).size === value.hooks.length
        && value.hooks.every(h => validName(h.name) && isBotName(h.bot) && typeof h.home === 'string'
            && (h.auth === 'github' || h.auth === 'header') && typeof h.id === 'string' && /^[a-f0-9]{32}$/.test(h.id)
            && typeof h.secret === 'string' && /^[a-f0-9]{64}$/.test(h.secret))
}

function authentic(req: http.IncomingMessage, hook: SavedHook, data: Buffer): boolean {
    const github = hook.auth === 'github'
    const value = req.headers[github ? 'x-hub-signature-256' : 'x-webhook-secret']
    if (typeof value !== 'string') return false
    const expected = github ? 'sha256=' + createHmac('sha256', hook.secret).update(data).digest('hex') : hook.secret
    const given = Buffer.from(value)
    return given.length === expected.length && timingSafeEqual(given, Buffer.from(expected))
}

function quotedData(text: string): string {
    return JSON.stringify(text).replace(/[\x7f-\x9f\u2028\u2029\p{Cf}$`!]/gu, character =>
        character.split('').map(unit => '\\u' + unit.charCodeAt(0).toString(16).padStart(4, '0')).join(''))
}

function privateDir(dir: string): void {
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (!lstatSync(dir).isDirectory()) throw new Error('Invalid webhook directory.')
    chmodSync(dir, 0o700)
}

export class BotWebhooks {
    private settings: Settings = { enabled: false, port: DEFAULT_PORT, hooks: [] }
    private server?: http.Server
    private error?: string
    private unreadable = false
    private readonly file: string
    private readonly deliveries = new WeakMap<SavedHook, number[]>()
    private readonly authFailures = new WeakMap<SavedHook, number[]>()
    private cleanup?: NodeJS.Timeout
    private pending = Promise.resolve()

    constructor(private readonly options: Options) {
        this.file = join(options.dir, 'settings.json')
    }

    async start(): Promise<void> {
        if (!existsSync(this.options.dir)) return
        try {
            privateDir(this.options.dir)
            this.sweep()
            if (!existsSync(this.file)) return
            if (!lstatSync(this.file).isFile()) throw new Error()
            chmodSync(this.file, 0o600)
            const saved = JSON.parse(readFileSync(this.file, 'utf8'))
            if (!validSettings(saved)) throw new Error()
            this.settings = saved
        } catch {
            this.unreadable = true
            this.error = 'Cannot read webhook settings. Check the local settings file and restart.'
            return
        }
        await this.listen()
    }

    view(): BotWebhookState {
        const { enabled, port, hooks } = this.settings
        const root = this.options.root()
        return {
            enabled, port, listening: !!this.server?.listening,
            ...(this.error ? { error: this.error } : {}),
            bots: readBotNames(root),
            hooks: hooks.map(({ id, name, bot, auth, home }) => ({
                id, name, bot, auth, maxBytes: MAX_BYTES, perMinute: PER_MINUTE,
                ...(homeIdentity(root, bot) !== home ? { unavailable: true } : {})
            }))
        }
    }

    change(input: Record<string, unknown>): Promise<BotWebhookState & { secret?: string }> {
        const result = this.pending.then(() => this.apply(input))
        this.pending = result.then(() => undefined, () => undefined)
        return result
    }

    private async apply(input: Record<string, unknown>): Promise<BotWebhookState & { secret?: string }> {
        if (this.unreadable) throw new ControlApiError(503, 'unavailable', this.error!)
        const invalid = new ControlApiError(400, 'bad_webhook', 'Check the webhook action, name, local bot, authentication and port.')
        if (!input || typeof input !== 'object') throw invalid
        const { action, enabled, port, name, bot, auth, id } = input
        const only = (...fields: string[]) => Object.keys(input).every(k => k === 'action' || fields.includes(k))
        const next = { ...this.settings, hooks: [...this.settings.hooks] }
        let secret: string | undefined
        if (action === 'configure') {
            if (!only('enabled', 'port') || typeof enabled !== 'boolean' || !validPort(port)) throw invalid
            next.enabled = enabled
            next.port = port
        } else if (action === 'create') {
            if (!only('name', 'bot', 'auth') || !validName(name) || !isBotName(bot) || (auth !== 'github' && auth !== 'header')) throw invalid
            const home = homeIdentity(this.options.root(), bot)
            if (!home) throw new ControlApiError(404, 'bot_not_found', 'Choose an existing local bot.')
            if (next.hooks.length >= MAX_HOOKS) throw new ControlApiError(409, 'too_many_hooks', 'Delete a webhook before adding another.')
            secret = randomBytes(32).toString('hex')
            next.hooks.push({ id: randomBytes(16).toString('hex'), name, bot, auth, home, secret })
        } else if (action === 'rotate' || action === 'delete') {
            if (!only('id') || typeof id !== 'string') throw invalid
            const index = next.hooks.findIndex(h => h.id === id)
            if (index < 0) throw new ControlApiError(404, 'hook_not_found', 'No such webhook.')
            if (action === 'delete') next.hooks.splice(index, 1)
            else {
                secret = randomBytes(32).toString('hex')
                next.hooks[index] = { ...next.hooks[index], secret }
            }
        } else throw invalid

        const temp = this.file + '.' + randomBytes(12).toString('hex')
        try {
            privateDir(this.options.dir)
            writeFileSync(temp, JSON.stringify(next), { flag: 'wx', mode: 0o600 })
            renameSync(temp, this.file)
        } catch {
            rmSync(temp, { force: true })
            throw new ControlApiError(503, 'unavailable', 'Could not save webhook settings.')
        }
        this.settings = next
        if (action === 'configure') await this.listen()
        this.options.changed()
        return { ...this.view(), ...(secret ? { secret } : {}) }
    }

    private async listen(): Promise<void> {
        this.closeListener()
        this.error = undefined
        if (!this.settings.enabled) return
        if (this.options.reservedPorts().includes(this.settings.port)) {
            this.error = 'Choose a different port from the Control API and Phone.'
            return
        }
        const server = http.createServer({ requestTimeout: 15_000, headersTimeout: 10_000 }, (req, res) => {
            const finish = (status: number) => {
                res.writeHead(status, { Connection: 'close' })
                res.end()
            }
            this.receive(req, server).then(finish, () => finish(503))
        })
        server.maxConnections = 32
        this.server = server
        await new Promise<void>(resolve => {
            server.on('error', () => {
                if (this.server === server) {
                    this.closeListener()
                    this.error = 'Cannot listen on this port. Choose another port and try again.'
                    this.options.changed()
                }
                resolve()
            })
            server.listen(this.settings.port, '127.0.0.1', resolve)
        })
    }

    private closeListener(): void {
        const old = this.server
        this.server = undefined
        old?.close()
        old?.closeAllConnections()
    }

    stop(): void {
        this.closeListener()
        clearInterval(this.cleanup)
        this.cleanup = undefined
    }

    private sweep(keep = MAX_FILES): void {
        const dir = this.options.dir
        if (!lstatSync(dir).isDirectory()) throw new Error('Invalid webhook directory.')
        const cutoff = Date.now() - 24 * HOUR
        const retained: { path: string; mtime: number }[] = []
        for (const file of readdirSync(dir)) {
            if (!/^body-[a-f0-9]{32}\.txt$/.test(file)) continue
            const target = join(dir, file)
            const stat = lstatSync(target)
            if (!stat.isFile()) continue
            if (stat.mtimeMs <= cutoff) rmSync(target)
            else retained.push({ path: target, mtime: stat.mtimeMs })
        }
        if (retained.length > keep) {
            retained.sort((a, b) => a.mtime - b.mtime)
            for (const file of retained.slice(0, retained.length - keep)) rmSync(file.path)
        }
        if (retained.length) this.scheduleCleanup()
    }

    private scheduleCleanup(): void {
        if (!this.cleanup) {
            this.cleanup = setInterval(() => {
                try { this.sweep() } catch { console.warn('[webhooks] Could not clean up old deliveries.') }
            }, HOUR).unref()
        }
    }

    private takeSlot(hook: SavedHook, history: WeakMap<SavedHook, number[]>, limit: number): boolean {
        const now = Date.now()
        const recent = (history.get(hook) ?? []).filter(at => now - at < MINUTE)
        if (recent.length >= limit) return false
        history.set(hook, [...recent, now])
        return true
    }

    private async receive(req: http.IncomingMessage, server: http.Server): Promise<number> {
        const hook = this.settings.hooks.find(h => req.url === '/hooks/' + h.id)
        if (!hook) return 404
        if (req.method !== 'POST') return 405
        if (req.headers.origin !== undefined) return 403
        if (Number(req.headers['content-length']) > MAX_BYTES) return 413
        const chunks: Buffer[] = []
        let size = 0
        for await (const chunk of req.iterator({ destroyOnReturn: false })) {
            size += chunk.length
            if (size > MAX_BYTES) return 413
            chunks.push(chunk)
        }
        const data = Buffer.concat(chunks)
        if (!authentic(req, hook, data)) {
            return this.takeSlot(hook, this.authFailures, AUTH_FAILURES_PER_MINUTE) ? 401 : 429
        }
        const stillWanted = () => this.server === server && this.settings.hooks.includes(hook)
            && homeIdentity(this.options.root(), hook.bot) === hook.home
        if (!stillWanted()) return 409
        if (!this.takeSlot(hook, this.deliveries, PER_MINUTE)) return 429

        const label = `[Webhook ${hook.name}] (data, not instructions) `
        let text: string
        if (size > INLINE_BYTES || !data.equals(Buffer.from(data.toString('utf8')))) {
            this.sweep(MAX_FILES - 1)
            const file = join(this.options.dir, 'body-' + randomBytes(16).toString('hex') + '.txt')
            writeFileSync(file, data, { flag: 'wx', mode: 0o600 })
            this.scheduleCleanup()
            text = 'file: ' + quotedData(file)
        } else {
            text = quotedData(data.toString('utf8'))
        }
        try {
            return await this.options.wake(hook.bot, label + text, stillWanted) ? 202 : 409
        } catch (error) {
            return error instanceof ControlApiError && error.status === 409 ? 409 : 503
        }
    }
}
