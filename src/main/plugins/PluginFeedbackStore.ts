import { randomBytes } from 'crypto'
import fs from 'fs'
import path from 'path'
import type { PluginFeedbackItem, PluginFeedbackStatus, PluginFeedbackTarget, PluginSource } from '../../shared/plugins'
import {
    PLUGIN_FEEDBACK_ID,
    PLUGIN_FEEDBACK_MAX,
    PLUGIN_FEEDBACK_NOTE_MAX,
    PLUGIN_FEEDBACK_SELECTOR_MAX,
    PLUGIN_FEEDBACK_TARGET_TEXT_MAX,
    PLUGIN_FEEDBACK_TEXT_MAX
} from '../../shared/plugins'

/**
 * Panel feedback kept on this Mac (decision 0016, amended 2026-12-06): `<root>/<plugin id>/<feedback id>.json`, and the
 * spot's picture beside it as `<feedback id>.png`. Folders 0700, files 0600 — set after writing, the umask would
 * otherwise widen them. Never in the plugin's own folder: the panel frame cannot read this one.
 *
 * Every call is synchronous, so two writers (the person's Edit, an agent's done) cannot interleave a read and a write.
 * No Electron here: the unit test runs it on Node.
 */

const DIR_MODE = 0o700
const FILE_MODE = 0o600
const PLUGIN_ID = /^[a-z0-9][a-z0-9-]{1,39}$/
const PNG_DATA_URL = /^data:image\/png;base64,([A-Za-z0-9+/=]+)$/
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const CAPTURE_MAX_BYTES = 4 * 1024 * 1024

export class PluginFeedbackError extends Error {
    constructor(
        readonly code: 'feedback_not_found' | 'feedback_done' | 'bad_request',
        message: string
    ) {
        super(message)
    }
}

const oneLine = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : '')

/** The person's words keep their line breaks; only the ends are trimmed. */
const words = (value: unknown, max: number): string => (typeof value === 'string' ? value.replace(/\r\n?/g, '\n').trim().slice(0, max) : '')

const isStatus = (value: unknown): value is PluginFeedbackStatus => value === 'open' || value === 'working' || value === 'done'

/** A kept file, read defensively: a hand-edited or half-written one is skipped, not trusted. */
function readItem(raw: string, pluginId: string, id: string): PluginFeedbackItem | null {
    let data: Record<string, unknown>
    try {
        data = JSON.parse(raw) as Record<string, unknown>
    } catch {
        return null
    }
    if (!data || typeof data !== 'object' || data.id !== id || !isStatus(data.status)) return null
    const target = (data.target ?? {}) as Record<string, unknown>
    const version = (data.version ?? {}) as Record<string, unknown>
    const working = data.working as Record<string, unknown> | null | undefined
    const done = data.done as Record<string, unknown> | null | undefined
    return {
        id,
        pluginId,
        status: data.status,
        text: words(data.text, PLUGIN_FEEDBACK_TEXT_MAX),
        target: { selector: oneLine(target.selector, PLUGIN_FEEDBACK_SELECTOR_MAX), text: oneLine(target.text, PLUGIN_FEEDBACK_TARGET_TEXT_MAX) },
        capture: data.capture === true,
        log: Array.isArray(data.log) ? data.log.filter((line): line is string => typeof line === 'string') : [],
        version: {
            version: typeof version.version === 'string' ? version.version : '',
            source: (version.source && typeof version.source === 'object' ? version.source : { kind: 'folder', path: '' }) as PluginSource
        },
        createdAt: typeof data.createdAt === 'number' ? data.createdAt : 0,
        updatedAt: typeof data.updatedAt === 'number' ? data.updatedAt : 0,
        working: working && typeof working === 'object' && typeof working.at === 'number' ? { by: oneLine(working.by, 80), at: working.at } : null,
        done: done && typeof done === 'object' && typeof done.at === 'number' ? { by: oneLine(done.by, 80), note: words(done.note, PLUGIN_FEEDBACK_NOTE_MAX), at: done.at } : null
    }
}

export interface NewFeedback {
    text: unknown
    target: unknown
    capture: unknown
    log: string[]
    version: { version: string; source: PluginSource }
}

export class PluginFeedbackStore {
    constructor(
        private readonly root: string,
        private readonly now: () => number = Date.now
    ) {}

    folderOf(pluginId: string): string {
        if (!PLUGIN_ID.test(pluginId)) throw new PluginFeedbackError('bad_request', 'Not a plugin id')
        return path.join(this.root, pluginId)
    }

    /** Where the spot's picture of an item is, when it has one. */
    capturePath(pluginId: string, id: string): string | null {
        if (!PLUGIN_FEEDBACK_ID.test(id) || !PLUGIN_ID.test(pluginId)) return null
        const file = path.join(this.folderOf(pluginId), `${id}.png`)
        return fs.existsSync(file) ? file : null
    }

    /** Newest first. */
    list(pluginId: string): PluginFeedbackItem[] {
        if (!PLUGIN_ID.test(pluginId)) return []
        const folder = this.folderOf(pluginId)
        let names: string[]
        try {
            names = fs.readdirSync(folder)
        } catch {
            return []
        }
        const items: PluginFeedbackItem[] = []
        for (const name of names) {
            const id = name.endsWith('.json') ? name.slice(0, -'.json'.length) : ''
            if (!PLUGIN_FEEDBACK_ID.test(id)) continue
            try {
                const item = readItem(fs.readFileSync(path.join(folder, name), 'utf8'), pluginId, id)
                if (item) items.push(item)
            } catch {
                // gone between the listing and the read
            }
        }
        return items.sort((a, b) => b.createdAt - a.createdAt || (a.id < b.id ? 1 : -1))
    }

    openCount(pluginId: string): number {
        return this.list(pluginId).filter((item) => item.status !== 'done').length
    }

    get(pluginId: string, id: string): PluginFeedbackItem {
        if (!PLUGIN_FEEDBACK_ID.test(id)) throw new PluginFeedbackError('feedback_not_found', `No feedback "${id}".`)
        let raw: string
        try {
            raw = fs.readFileSync(path.join(this.folderOf(pluginId), `${id}.json`), 'utf8')
        } catch {
            throw new PluginFeedbackError('feedback_not_found', `No feedback "${id}".`)
        }
        const item = readItem(raw, pluginId, id)
        if (!item) throw new PluginFeedbackError('feedback_not_found', `No feedback "${id}".`)
        return item
    }

    add(pluginId: string, input: NewFeedback): PluginFeedbackItem {
        const text = words(input.text, PLUGIN_FEEDBACK_TEXT_MAX)
        if (!text) throw new PluginFeedbackError('bad_request', 'Write a line first')
        const raw = (input.target ?? {}) as Partial<PluginFeedbackTarget>
        const target: PluginFeedbackTarget = {
            selector: oneLine(raw.selector, PLUGIN_FEEDBACK_SELECTOR_MAX),
            text: oneLine(raw.text, PLUGIN_FEEDBACK_TARGET_TEXT_MAX)
        }
        const capture = this.readCapture(input.capture)
        const at = this.now()
        const item: PluginFeedbackItem = {
            id: `fb-${at.toString(36)}${randomBytes(5).toString('hex')}`,
            pluginId,
            status: 'open',
            text,
            target,
            capture: capture !== null,
            log: input.log,
            version: input.version,
            createdAt: at,
            updatedAt: at,
            working: null,
            done: null
        }
        const folder = this.ensureFolder(pluginId)
        if (capture) this.writeFile(path.join(folder, `${item.id}.png`), capture)
        this.write(item)
        this.trim(pluginId)
        return item
    }

    edit(pluginId: string, id: string, text: unknown): PluginFeedbackItem {
        const next = words(text, PLUGIN_FEEDBACK_TEXT_MAX)
        if (!next) throw new PluginFeedbackError('bad_request', 'Write a line first')
        const item = this.get(pluginId, id)
        return this.write({ ...item, text: next, updatedAt: this.now() })
    }

    /** An agent took it: open or working → working. Done stays done until the person reopens it. */
    markWorking(pluginId: string, id: string, by: string): PluginFeedbackItem {
        const item = this.get(pluginId, id)
        if (item.status === 'done') throw new PluginFeedbackError('feedback_done', 'This feedback is done; the person reopens it if it is not right.')
        const at = this.now()
        return this.write({ ...item, status: 'working', working: { by: oneLine(by, 80), at }, updatedAt: at })
    }

    markDone(pluginId: string, id: string, by: string, note: unknown): PluginFeedbackItem {
        const text = words(note, PLUGIN_FEEDBACK_NOTE_MAX)
        if (!text) throw new PluginFeedbackError('bad_request', 'note is required: say what you changed')
        const item = this.get(pluginId, id)
        if (item.status === 'done') throw new PluginFeedbackError('feedback_done', 'This feedback is already done.')
        const at = this.now()
        return this.write({ ...item, status: 'done', done: { by: oneLine(by, 80), note: text, at }, updatedAt: at })
    }

    /** The person says it is not right yet: back to open, the agent's marks cleared. */
    reopen(pluginId: string, id: string): PluginFeedbackItem {
        const item = this.get(pluginId, id)
        return this.write({ ...item, status: 'open', working: null, done: null, updatedAt: this.now() })
    }

    remove(pluginId: string, id: string): void {
        this.get(pluginId, id)
        const folder = this.folderOf(pluginId)
        fs.rmSync(path.join(folder, `${id}.json`), { force: true })
        fs.rmSync(path.join(folder, `${id}.png`), { force: true })
    }

    // ---- inside ---------------------------------------------------------------------------

    private readCapture(value: unknown): Buffer | null {
        if (typeof value !== 'string') return null
        const match = PNG_DATA_URL.exec(value)
        if (!match) return null
        const bytes = Buffer.from(match[1], 'base64')
        if (bytes.length === 0 || bytes.length > CAPTURE_MAX_BYTES || !bytes.subarray(0, 8).equals(PNG_SIGNATURE)) return null
        return bytes
    }

    private ensureFolder(pluginId: string): string {
        fs.mkdirSync(this.root, { recursive: true, mode: DIR_MODE })
        fs.chmodSync(this.root, DIR_MODE)
        const folder = this.folderOf(pluginId)
        fs.mkdirSync(folder, { recursive: true, mode: DIR_MODE })
        fs.chmodSync(folder, DIR_MODE)
        return folder
    }

    private writeFile(file: string, data: string | Buffer): void {
        const temp = `${file}.${randomBytes(4).toString('hex')}.tmp`
        fs.writeFileSync(temp, data, { mode: FILE_MODE })
        fs.chmodSync(temp, FILE_MODE)
        fs.renameSync(temp, file)
    }

    private write(item: PluginFeedbackItem): PluginFeedbackItem {
        const folder = this.ensureFolder(item.pluginId)
        const { pluginId: _pluginId, ...kept } = item
        this.writeFile(path.join(folder, `${item.id}.json`), `${JSON.stringify(kept, null, 2)}\n`)
        return item
    }

    /** Past the cap the oldest done items go first, then the oldest of the rest. */
    private trim(pluginId: string): void {
        const items = this.list(pluginId)
        if (items.length <= PLUGIN_FEEDBACK_MAX) return
        const oldestFirst = [...items].reverse()
        const order = [...oldestFirst.filter((item) => item.status === 'done'), ...oldestFirst.filter((item) => item.status !== 'done')]
        for (const item of order.slice(0, items.length - PLUGIN_FEEDBACK_MAX)) this.remove(pluginId, item.id)
    }
}
