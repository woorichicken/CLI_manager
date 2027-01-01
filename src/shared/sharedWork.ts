/**
 * What one Mac's Autocron jobs, checklists, loops and inbox requests look like on another (decision 0034): copies for
 * showing. The Mac that owns an item makes them, the exchange of decision 0030 carries them, and every field is read
 * again on arrival.
 */
import { MAX_TAG_LENGTH, MAX_TAGS_PER_SESSION, normalizeTags } from './sessionLabels'
import { aboutCron, CRON_SUMMARY_MAX } from './cronSummary'
import { cutText } from './cutText'
import { isItemDue } from './itemDue'

export const SHARED_KINDS = ['cron', 'checklist', 'checklist-item', 'loop', 'inbox'] as const
export type SharedKind = (typeof SHARED_KINDS)[number]

/** One Mac shares at most this many items, and one exchange carries at most as many: under 10 MB when every text is full. */
export const SHARED_ITEMS_MAX = 2_000
export const SHARED_NAME_MAX = 200
export const SHARED_TEXT_MAX = 300
const SHARED_URL_MAX = 2_000
const SHORT_MAX = 64
const REPLIES_MAX = 5
const REPLY_MAX = 80

interface SharedBase {
    id: string
    /** Digest of the editable part, sent back with an edit: the owner refuses one made from an older view. */
    rev: string
    /** A text here is cut or masked: the whole one is read from the owner. */
    cut?: true
}

export interface SharedCronRun {
    at: number
    status: string
    trigger: string
    note: string | null
    sessionId: string | null
}

export interface SharedCron extends SharedBase {
    kind: 'cron'
    name: string
    enabled: boolean
    schedule: string
    mode: string
    /** What it starts: the agent's command or template, the bot, or the loop's id. */
    runs: string
    /** The folder's own name, not its path. */
    folder: string | null
    tidy: boolean
    prompt: string
    /** `CronView.about`; made from the prompt here when its Mac's app does not say it. */
    about?: string
    /** `about` is a summary someone wrote. */
    summarized?: true
    createdBy: string
    nextRunAt: number | null
    lastRun: SharedCronRun | null
    problem: string | null
    /** The bot it belongs to; absent for a job that wakes one. */
    ownerBot?: string
}

export interface SharedChecklist extends SharedBase {
    kind: 'checklist'
    tags?: string[]
    tagsPending?: true
    starred?: boolean
    starPending?: true
    title: string
    project: string | null
    due: string | null
    createdAt: number
    createdBy: string
}

export interface SharedChecklistItem extends SharedBase {
    kind: 'checklist-item'
    checklistId: string
    /** Its place in the checklist, from 1. */
    n: number
    text: string
    status: string
    doneAt: number | null
    /** Not in what another Mac sends of the item: `HostCatalog` puts it on from `SharedItemDue`, as last heard. */
    due?: string
    assignee: { kind: 'bot' | 'session'; id: string; name: string | null } | null
    wait: string | null
    ask: { id: string | null; text: string; replies: string[]; at: number } | null
    /** Its question is marked read. Like `due`, not in what another Mac sends of the item (`SharedItemRead`). */
    askRead?: true
    answer: string | null
    recordedInSession?: true
}

export interface SharedLoop extends SharedBase {
    kind: 'loop'
    name: string
    folder: string | null
    running: boolean
    status: string | null
    loopCount: number
    lastLoopAt: number | null
    problem: string | null
}

export interface SharedInbox extends SharedBase {
    kind: 'inbox'
    sessionId: string
    sessionName: string | null
    wants: string
    text: string
    url: string | null
    /** It has a link that is not here: it holds something that reads as a secret, or is too long. */
    linkCut?: true
    at: number
    readAt: number | null
}

/**
 * The deadline of a checklist item. It is passed on beside the items, counted on its own: an app that drops a field it does
 * not know would otherwise pass the item on without it, as held.
 */
export interface SharedItemDue {
    kind: 'checklist-item-due'
    /** The item's. */
    id: string
    due: string
}

/** The question of a checklist item is marked read. Passed on beside the items, as its deadline is. */
export interface SharedItemRead {
    kind: 'checklist-item-read'
    /** The item's. */
    id: string
    /** Which question (`askMark`): the item can come with a newer one. */
    ask: string
}

export const askMark = (ask: { id?: string | null; at: number }): string => ask.id ?? String(ask.at)

/** What is passed on beside the items. */
export const BESIDE_KINDS = ['checklist-item-due', 'checklist-item-read'] as const
export type SharedBeside = SharedItemDue | SharedItemRead
export type StoredKind = SharedKind | SharedBeside['kind']
export type StoredItem = SharedItem | SharedBeside

export type SharedItem = SharedCron | SharedChecklist | SharedChecklistItem | SharedLoop | SharedInbox

/** An item as Macs pass it on: keyed by (owner, kind, id), versioned by its owner — or a «gone» mark. */
export type SharedRecord =
    | (StoredItem & { owner: string; version: number })
    | { owner: string; kind: StoredKind; id: string; version: number; deleted: true; at: number }

/** Masks one text (one line). Its cost grows with the square of the length: only a cut text is given to it. */
export type MaskText = (text: string) => string

const ID = /^[A-Za-z0-9_-]{1,64}$/
const REV = /^[a-f0-9]{16}$/
const DUE = /^\d{4}-\d{2}-\d{2}$/

export function isSharedKind(value: unknown): value is SharedKind {
    return typeof value === 'string' && (SHARED_KINDS as readonly string[]).includes(value)
}

/** The kinds another Mac says it reads. An app from before 0034 says nothing: it gets sessions only. */
export function readSharedKinds(value: unknown): SharedKind[] {
    return Array.isArray(value) ? SHARED_KINDS.filter((kind) => value.includes(kind)) : []
}

/** What is read of a text before it is masked: its owner reads on, so a secret at the cut is seen whole. */
export type ReadAhead = 1 | 4

/** Reads the fields of one item, noting when a text here is not the whole one. */
class Fields {
    cut: boolean

    constructor(private readonly raw: Record<string, unknown>, private readonly mask: MaskText, private readonly ahead: ReadAhead) {
        this.cut = raw.cut === true
    }

    /** A part's own fields; what is cut in it counts for the whole item. */
    inside(key: string): Fields | null {
        const value = this.raw[key]
        return value && typeof value === 'object' && !Array.isArray(value) ? new Fields(value as Record<string, unknown>, this.mask, this.ahead) : null
    }

    text(key: string, max: number = SHARED_TEXT_MAX): string | null {
        return this.clean(this.raw[key], max)
    }

    clean(value: unknown, max: number): string | null {
        if (typeof value !== 'string') return null
        const read = cutText(value, max * this.ahead)
        // one line before masking: a secret on the line after its name reads as one then
        const flat = read.replace(/[\u0000-\u0020\u007f]+/g, ' ').trim()
        // the last word may go on past what was read: half a secret does not look like one
        const lastWord = flat.lastIndexOf(' ')
        const whole = read.length < value.length && lastWord >= max ? flat.slice(0, lastWord) : flat
        const text = cutText(this.mask(whole), max).trimEnd()
        if (text !== value.trim()) this.cut = true
        return text || null
    }

    id(key: string): string | null {
        const value = this.raw[key]
        return typeof value === 'string' && ID.test(value) ? value : null
    }

    count(key: string): number {
        const value = this.raw[key]
        return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
    }

    time(key: string): number | null {
        return this.count(key) || null
    }

    on(key: string): boolean {
        return this.raw[key] === true
    }

    boolean(key: string): boolean | undefined {
        const value = this.raw[key]
        return typeof value === 'boolean' ? value : undefined
    }

    tags(): string[] | undefined {
        const tags = this.raw.tags
        if (!Array.isArray(tags)) return undefined
        return normalizeTags(tags.slice(0, MAX_TAGS_PER_SESSION).map((tag) => this.clean(tag, MAX_TAG_LENGTH * 2)))
    }

    list(key: string): unknown[] {
        const value = this.raw[key]
        return Array.isArray(value) ? value : []
    }

    given(key: string): boolean {
        return typeof this.raw[key] === 'string' && this.raw[key] !== ''
    }

    url(key: string): string | null {
        const value = this.raw[key]
        if (typeof value !== 'string') return null
        if (value.length <= SHARED_URL_MAX && !/[\s\u0000-\u001f]/.test(value) && this.mask(value) === value) return value
        this.cut = true
        return null
    }
}

type Body<K extends SharedKind> = Omit<Extract<SharedItem, { kind: K }>, 'kind' | 'id' | 'rev' | 'cut'>

const READERS: { [K in SharedKind]: (f: Fields) => Body<K> | null } = {
    cron: (f) => {
        const name = f.text('name', SHARED_NAME_MAX)
        const schedule = f.text('schedule', SHARED_NAME_MAX)
        if (!name || !schedule) return null
        const run = f.inside('lastRun')
        const at = run?.time('at') ?? null
        const lastRun = run && at !== null
            ? { at, status: run.text('status', SHORT_MAX) ?? '', trigger: run.text('trigger', SHORT_MAX) ?? '', note: run.text('note'), sessionId: run.id('sessionId') }
            : null
        if (run?.cut) f.cut = true
        const ownerBot = f.text('ownerBot', SHORT_MAX)
        const mode = f.text('mode', SHORT_MAX) ?? 'new'
        const runs = f.text('runs', SHARED_NAME_MAX) ?? ''
        const tidy = f.on('tidy')
        const prompt = f.text('prompt') ?? ''
        const about = f.text('about', CRON_SUMMARY_MAX)
            ?? aboutCron({ mode: mode === 'bot' || mode === 'attach' ? mode : 'new', agent: runs, prompt, ...(tidy ? { task: 'tidy' } : {}) }, (line) => line)
        return {
            name,
            enabled: f.on('enabled'),
            schedule,
            mode,
            runs,
            folder: f.text('folder', SHARED_NAME_MAX),
            tidy,
            prompt,
            ...(about ? { about } : {}),
            ...(f.on('summarized') ? { summarized: true as const } : {}),
            createdBy: f.text('createdBy', SHORT_MAX) ?? '',
            nextRunAt: f.time('nextRunAt'),
            lastRun,
            problem: f.text('problem'),
            ...(ownerBot ? { ownerBot } : {})
        }
    },
    checklist: (f) => {
        const title = f.text('title', SHARED_NAME_MAX)
        if (!title) return null
        const due = f.text('due', SHORT_MAX)
        const tags = f.tags()
        const starred = f.boolean('starred')
        return {
            title,
            ...(tags ? { tags } : {}),
            ...(starred !== undefined ? { starred } : {}),
            ...(f.on('starPending') ? { starPending: true as const } : {}),
            ...(f.on('tagsPending') ? { tagsPending: true as const } : {}),
            project: f.text('project', SHARED_NAME_MAX),
            due: due && DUE.test(due) ? due : null,
            createdAt: f.count('createdAt'),
            createdBy: f.text('createdBy', SHORT_MAX) ?? ''
        }
    },
    'checklist-item': (f) => {
        const checklistId = f.id('checklistId')
        const text = f.text('text', SHARED_NAME_MAX)
        if (!checklistId || !text || !f.count('n')) return null
        const who = f.inside('assignee')
        const whoId = who?.id('id') ?? null
        const asked = f.inside('ask')
        const question = asked?.text('text') ?? null
        const due = f.text('due', SHORT_MAX)
        const item: Body<'checklist-item'> = {
            checklistId,
            n: f.count('n'),
            text,
            status: f.text('status', SHORT_MAX) ?? 'planned',
            doneAt: f.time('doneAt'),
            ...(isItemDue(due) ? { due } : {}),
            assignee: who && whoId ? { kind: who.text('kind', SHORT_MAX) === 'bot' ? 'bot' : 'session', id: whoId, name: who.text('name', SHARED_NAME_MAX) } : null,
            wait: f.text('wait'),
            ask: asked && question
                ? { id: asked.id('id'), text: question, replies: asked.list('replies').slice(0, REPLIES_MAX).map((reply) => asked.clean(reply, REPLY_MAX)).filter((reply): reply is string => !!reply), at: asked.count('at') }
                : null,
            ...(f.on('askRead') ? { askRead: true as const } : {}),
            answer: f.text('answer'),
            ...(f.on('recordedInSession') ? { recordedInSession: true as const } : {})
        }
        if (asked?.cut) f.cut = true
        return item
    },
    loop: (f) => {
        const name = f.text('name', SHARED_NAME_MAX)
        if (!name) return null
        return { name, folder: f.text('folder', SHARED_NAME_MAX), running: f.on('running'), status: f.text('status', SHORT_MAX), loopCount: f.count('loopCount'), lastLoopAt: f.time('lastLoopAt'), problem: f.text('problem') }
    },
    inbox: (f) => {
        const sessionId = f.id('sessionId')
        const text = f.text('text', SHARED_NAME_MAX)
        const at = f.time('at')
        if (!sessionId || !text || at === null) return null
        const url = f.url('url')
        const linkCut = !url && (f.on('linkCut') || f.given('url'))
        return { ...(linkCut ? { linkCut: true as const } : {}), sessionId, sessionName: f.text('sessionName', SHARED_NAME_MAX), wants: f.text('wants', SHORT_MAX) ?? 'other', text, url, at, readAt: f.time('readAt') }
    }
}

/** One item, or what goes beside one — or null when it does not read. */
export function readStoredItem(value: unknown, mask?: MaskText): StoredItem | null {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    if (raw.kind !== 'checklist-item-due' && raw.kind !== 'checklist-item-read') return readSharedItem(value, mask)
    if (typeof raw.id !== 'string' || !ID.test(raw.id)) return null
    if (raw.kind === 'checklist-item-due') return isItemDue(raw.due) ? { kind: raw.kind, id: raw.id, due: raw.due } : null
    return typeof raw.ask === 'string' && ID.test(raw.ask) ? { kind: raw.kind, id: raw.id, ask: raw.ask } : null
}

/** One item, read field by field — or null when it does not read (it is left out, not guessed). */
export function readSharedItem(value: unknown, mask: MaskText = (text) => text, ahead: ReadAhead = 1): SharedItem | null {
    if (!value || typeof value !== 'object') return null
    const raw = value as Record<string, unknown>
    if (!isSharedKind(raw.kind) || typeof raw.id !== 'string' || !ID.test(raw.id) || typeof raw.rev !== 'string' || !REV.test(raw.rev)) return null
    const fields = new Fields(raw, mask, ahead)
    const body = READERS[raw.kind](fields)
    return body ? ({ kind: raw.kind, id: raw.id, rev: raw.rev, ...body, ...(fields.cut ? { cut: true } : {}) } as SharedItem) : null
}
