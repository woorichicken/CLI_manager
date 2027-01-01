import { BOT_FILE_CHANGED_CODE, BOT_TEXT_SHOWN_MAX, ITEM_WORK_LIMITS, isBotName, readableBotProfile, wakeUnconfirmed, type BotCommandFixed, type BotDetails, type BotSaveResult, type BotTextFile, type BotTextFixed } from '../shared/bots'
import { CRON_SUMMARY_MAX } from '../shared/cronSummary'
import { checkedPictureUrl } from './botProfile'
import { cronAboutThere } from './cronAbout'
import type { KeptBotCopy } from './botCopyApi'
import type { BotMemoryView } from '../shared/botMemoryTidy'
import { parseRemoteBotItems, type RemoteBotAnswerResult, type RemoteBotItems } from '../shared/botItems'
import { REMOTE_BOTS_REFRESH_MS, type BotCronRunView, type BotCronView, type RemoteBotActionResult, type RemoteBotDetails, type RemoteBotHost, type RemoteBotOpenResult, type RemoteBotView } from '../shared/remoteBots'
import { CHECKLIST_READ_UNSUPPORTED, isOlderForRead } from '../shared/sharedChecklists'
import type { BotWebhook, BotWebhookList } from '../shared/botWebhooks'
import type { HostSessionsHost } from './HostSessions'
import { remoteAnswerError, RemoteApiError } from './RemoteControlApi'

/** After a failed read a host is not asked again before this — the sidebar asks every few seconds. */
export const REMOTE_BOTS_RETRY_MS = 30_000
/** A list answers with what it has after this; a slow host's read goes on and lands in the next list. */
export const REMOTE_BOTS_LIST_WAIT_MS = 4_000
/** How long a press waits for slice 3b to show the bot's session here. */
export const REMOTE_BOT_SHOW_MS = 30_000
export const REMOTE_BOTS_MAX = 64
const SESSION_ID = /^[A-Za-z0-9-]{1,64}$/
const COUNT_MAX = 9_999
/** While a press waits for slice 3b, the host's daemon is looked at again this often. */
export const REMOTE_BOT_LOOK_AGAIN_MS = 2_000
/** A send whose answer was lost: it may have been typed there — the Chat says so and keeps no draft to send twice. */
export const OUTCOME_UNKNOWN_CODE = 'outcome_unknown'
/**
 * A RemoteControlApi failure after the request may have reached the host. Its code does not tell: a timeout can also be
 * the token read's, before anything was sent.
 */
const mayHaveReached = (error: unknown): boolean => error instanceof RemoteApiError && error.mayHaveReached
/** The name the host sees in `X-Client-Name` (`bots@<this Mac>`). */
export const REMOTE_BOTS_CLIENT = 'bots'

const ITEM_ID = /^[A-Za-z0-9_-]{1,64}$/

export interface RemoteBotsCall {
    method: 'GET' | 'POST'
    path: string
    body?: unknown
}

export interface RemoteBotsDeps {
    /** The Remote hosts entries whose app is read: on, «Open new sessions in CLI Manager» — one per destination. */
    hosts(): HostSessionsHost[]
    /** The host's Control API, through RemoteControlApi: the status and the body. */
    call(host: HostSessionsHost, request: RemoteBotsCall): Promise<{ status: number; body: Buffer }>
    /**
     * Has slice 3b show the host's session `sessionId` here (a session the person closed here included) and resolves
     * whether it is a session of this app within `waitMs`.
     */
    show(host: HostSessionsHost, sessionId: string, waitMs: number): Promise<boolean>
    /**
     * This Mac's Control API is on. Off, no other Mac is reached (no token read into memory — decision 0005) and the
     * rows say why.
     */
    apiOn(): boolean
    /**
     * Bot `name` on `host` has the session `sessionId` there (a read, a press) — so pairs under it follow the bot when it
     * closes here (SessionRelations.noteBotSession, decision 0027 2026-12-20). Called for every read; idempotent.
     */
    noteBotSession?(host: HostSessionsHost, name: string, sessionId: string): void
    /** The copies here of the bots at that host's address (decision 0041); null: none are kept of it. */
    copiesAt?(host: HostSessionsHost): Array<Omit<KeptBotCopy, 'ownerName'>> | null
    /** The Mac at that address, by the id it gives itself. */
    macAt?(target: string): string | undefined
    now?(): number
}

type ReadMode = 'refresh' | 'poll'

interface Known {
    startedAt: number
    listed: boolean
    bots: RemoteBotView[]
    problem: string | null
    failedAt: number | null
}

function count(value: unknown): number {
    return typeof value === 'number' && Number.isInteger(value) && value > 0 ? Math.min(value, COUNT_MAX) : 0
}

/** The bots in a host's `GET /v1/bots` answer, each checked again here — the answer comes from another machine. */
export function parseRemoteBots(body: unknown): RemoteBotView[] {
    const raw = body && typeof body === 'object' ? (body as { bots?: unknown }).bots : undefined
    if (!Array.isArray(raw)) return []
    const seen = new Set<string>()
    const bots: RemoteBotView[] = []
    for (const entry of raw) {
        if (bots.length >= REMOTE_BOTS_MAX) break
        if (!entry || typeof entry !== 'object') continue
        const bot = entry as Record<string, unknown>
        if (!isBotName(bot.name) || seen.has(bot.name)) continue
        seen.add(bot.name)
        const needsYou = count(bot.needsYou)
        const needsYouRead = Math.min(count(bot.needsYouRead), needsYou)
        bots.push({
            name: bot.name,
            ...readableBotProfile(bot),
            sessionId: typeof bot.sessionId === 'string' && SESSION_ID.test(bot.sessionId) ? bot.sessionId : null,
            needsYou,
            ...(needsYouRead ? { needsYouRead } : {}),
            openItems: count(bot.openItems),
            ...(bot.preambleOwed === true && typeof bot.sessionId === 'string' ? { preambleOwed: true as const } : {})
        })
    }
    return bots.sort((a, b) => a.name.localeCompare(b.name))
}

function errorText(error: unknown): string {
    if (error instanceof RemoteApiError) return error.message
    return error instanceof Error ? error.message : String(error)
}

const CRON_ID = /^[A-Za-z0-9_-]{1,64}$/
/** The bot screen lists at most this many of a bot's jobs from another Mac. */
export const REMOTE_BOT_CRONS_MAX = 50
const TEXT_FIELD_MAX = 2_000
const RUN_STATUSES = new Set(['started', 'failed', 'missed'])
const RUN_TRIGGERS = new Set(['scheduled', 'caught-up', 'manual'])
export type RemoteCronAction = 'run' | 'pause' | 'resume'
const CRON_ACTIONS: ReadonlySet<string> = new Set<RemoteCronAction>(['run', 'pause', 'resume'])

function isLimit(value: unknown): value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

function shortText(value: unknown, max = TEXT_FIELD_MAX): string | undefined {
    return typeof value === 'string' ? value.slice(0, max) : undefined
}

function time(value: unknown): number | null {
    return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null
}

function parseRun(value: unknown): BotCronRunView | null {
    if (!value || typeof value !== 'object') return null
    const run = value as Record<string, unknown>
    const at = time(run.at)
    if (typeof run.status !== 'string' || !RUN_STATUSES.has(run.status) || at === null) return null
    const note = shortText(run.note)
    return {
        status: run.status as BotCronRunView['status'],
        at,
        trigger: typeof run.trigger === 'string' && RUN_TRIGGERS.has(run.trigger) ? run.trigger as BotCronRunView['trigger'] : 'scheduled',
        ...(note ? { note } : {})
    }
}

/** Another Mac's `GET /v1/crons`, down to the jobs of bot `name` (it wakes the bot, or was put under it) — each field checked again here. */
export function parseRemoteBotCrons(body: unknown, name: string): BotCronView[] {
    const raw = body && typeof body === 'object' ? (body as { crons?: unknown }).crons : undefined
    if (!Array.isArray(raw)) return []
    const out: BotCronView[] = []
    for (const entry of raw) {
        if (out.length >= REMOTE_BOT_CRONS_MAX) break
        if (!entry || typeof entry !== 'object') continue
        const job = entry as Record<string, unknown>
        if (job.mode !== 'new' && job.mode !== 'attach' && job.mode !== 'bot') continue
        if ((job.mode === 'bot' ? job.bot : job.ownerBot) !== name) continue
        if (typeof job.id !== 'string' || !CRON_ID.test(job.id) || typeof job.schedule !== 'string') continue
        const problem = shortText(job.problem)
        const stoppedReason = shortText(job.stoppedReason)
        const agent = job.mode === 'new' ? shortText(job.agent, 200) : undefined
        const template = job.mode === 'new' ? shortText(job.template, 200) : undefined
        const summary = shortText(job.summary, CRON_SUMMARY_MAX)
        const work = { mode: job.mode, prompt: shortText(job.prompt) ?? '', ...(summary ? { summary } : {}), ...(agent ? { agent } : {}), ...(template ? { template } : {}), ...(job.task === 'tidy' ? { task: 'tidy' as const } : {}) } as const
        out.push({
            id: job.id,
            name: shortText(job.name, 200) || job.id,
            ...work,
            ...cronAboutThere(job.about, work),
            enabled: job.enabled === true,
            schedule: job.schedule.slice(0, 200),
            nextRunAt: time(job.nextRunAt),
            createdBy: shortText(job.createdBy, 200) ?? '',
            ...(problem ? { problem } : {}),
            ...(stoppedReason ? { stoppedReason } : {}),
            ...(job.apiOff === true ? { apiOff: true } : {}),
            lastRun: parseRun(job.lastRun)
        })
    }
    return out
}

const REVISION = /^[0-9a-f]{8,128}$/
const TEXT_FIXED: ReadonlySet<unknown> = new Set<BotTextFixed>(['too_long', 'not_text', 'line_ends'])
const COMMAND_FIXED: ReadonlySet<unknown> = new Set<BotCommandFixed>(['hidden', 'bad_config'])

function revisionText(value: unknown): string | undefined {
    return typeof value === 'string' && REVISION.test(value) ? value : undefined
}

function parseText(value: unknown): BotTextFile | null {
    if (!value || typeof value !== 'object') return null
    const file = value as Record<string, unknown>
    if (typeof file.text !== 'string') return null
    const text = Array.from(file.text).slice(0, BOT_TEXT_SHOWN_MAX).join('')
    const truncated = file.truncated === true || text.length < file.text.length
    const revision = truncated ? undefined : revisionText(file.revision)
    const fixed = truncated ? 'too_long' : TEXT_FIXED.has(file.fixed) ? file.fixed as BotTextFixed : undefined
    return { text, truncated, ...(revision && !fixed ? { revision } : {}), ...(fixed ? { fixed } : {}) }
}

/** Another Mac's `GET /v1/bots/:name` details — the home is that Mac's path, shown as text only. */
export function parseRemoteBotDetails(body: unknown, name: string): BotDetails | null {
    const raw = body && typeof body === 'object' ? (body as { details?: unknown }).details : undefined
    if (!raw || typeof raw !== 'object') return null
    const details = raw as Record<string, unknown>
    if (details.name !== name) return null
    return {
        name,
        home: shortText(details.home, 1000) ?? '',
        command: shortText(details.command, 200) ?? '',
        commandFromConfig: details.commandFromConfig === true,
        ...(COMMAND_FIXED.has(details.commandFixed) ? { commandFixed: details.commandFixed as BotCommandFixed } : revisionText(details.commandRevision) ? { commandRevision: revisionText(details.commandRevision) } : {}),
        soul: parseText(details.soul),
        memory: parseText(details.memory)
    }
}

export function parseRemoteBotMemory(body: unknown): BotMemoryView | null {
    const raw = body && typeof body === 'object' ? (body as { memory?: unknown }).memory : undefined
    if (!raw || typeof raw !== 'object') return null
    const memory = raw as Record<string, unknown>
    const refusal = memory.lastRefusal && typeof memory.lastRefusal === 'object' ? memory.lastRefusal as Record<string, unknown> : null
    const refusalAt = refusal ? time(refusal.at) : null
    return {
        lines: typeof memory.lines === 'number' && Number.isInteger(memory.lines) && memory.lines >= 0 ? memory.lines : 0,
        tidiedAt: time(memory.tidiedAt),
        canUndo: memory.canUndo === true,
        changedSinceTidy: memory.changedSinceTidy === true,
        lastRefusal: refusal && refusalAt !== null
            ? { at: refusalAt, code: shortText(refusal.code, 100) ?? '', message: shortText(refusal.message, 300) ?? '' }
            : null
    }
}

const WEBHOOK_ID = /^[a-f0-9]{32}$/
const WEBHOOK_NAME = /^[\p{L}\p{N} _.-]{1,48}$/u
export const REMOTE_BOT_WEBHOOKS_MAX = 64

/** Another Mac's `GET /v1/bots/:name/webhooks`: only its public fields, each checked again here. Null: not that answer. */
export function parseRemoteBotWebhooks(body: unknown, name: string): BotWebhookList | null {
    const answer = body && typeof body === 'object' ? body as { hooks?: unknown; enabled?: unknown; listening?: unknown; error?: unknown } : null
    if (!answer || !Array.isArray(answer.hooks)) return null
    const hooks = new Map<string, BotWebhook>()
    for (const entry of answer.hooks) {
        if (hooks.size >= REMOTE_BOT_WEBHOOKS_MAX) break
        if (!entry || typeof entry !== 'object') continue
        const hook = entry as Record<string, unknown>
        if (hook.bot !== name || typeof hook.id !== 'string' || !WEBHOOK_ID.test(hook.id) || hooks.has(hook.id)) continue
        if (typeof hook.name !== 'string' || !WEBHOOK_NAME.test(hook.name)) continue
        if (hook.auth !== 'github' && hook.auth !== 'header') continue
        if (!isLimit(hook.maxBytes) || !isLimit(hook.perMinute)) continue
        hooks.set(hook.id, {
            id: hook.id, name: hook.name, bot: name, auth: hook.auth, maxBytes: hook.maxBytes, perMinute: hook.perMinute,
            ...(hook.unavailable === true ? { unavailable: true } : {})
        })
    }
    const error = shortText(answer.error, 300)
    return { enabled: answer.enabled === true, listening: answer.listening === true, ...(error ? { error } : {}), hooks: [...hooks.values()] }
}

const API_OFF = 'This Mac\'s Control API is off (Settings › Agents): bots on other Macs are not read.'
const NO_HOST = 'That host is no longer on in Settings › Remote hosts, or does not run CLI Manager.'

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/**
 * The bots of each Remote host that runs CLI Manager (decision 0027, 2026-12-19): read from that Mac's Control API while
 * this app's Bots section is on screen, and opened there on a press — the session then shows here by slice 3b of 0024.
 */
export class RemoteBots {
    private readonly known = new Map<string, Known>()
    /** Sessions a press here opened on a new conversation (status `opened`): their first message owes the preamble. */
    private readonly openedOwing = new Map<string, { target: string; name: string }>()
    /** Sessions whose first message went through the host's wake: owing no more, whatever a stale list says. */
    private readonly settled = new Set<string>()
    private readonly reading = new Map<string, Promise<void>>()
    /** A bot's items list, by `<target>\n<name>` — the last answer kept while a read fails. */
    private readonly itemLists = new Map<string, RemoteBotItems>()
    private readonly itemReads = new Map<string, Promise<RemoteBotItems>>()
    /** Each remote bot's picture by `<target>\n<name>`, with the version its list row had when it was read. */
    private readonly pictures = new Map<string, { revision: string; picture: Promise<string | null> }>()

    constructor(private readonly deps: RemoteBotsDeps) {}

    async list(waitMs = REMOTE_BOTS_LIST_WAIT_MS): Promise<RemoteBotHost[]> {
        const { hosts, reads, apiOff } = this.startList('refresh')
        if (reads.length) await Promise.race([Promise.all(reads), sleep(waitMs)])
        return hosts.map((host) => {
            const macId = !apiOff && this.deps.macAt?.(host.target)
            return { ...this.snapshot(host, apiOff), ...(macId ? { macId } : {}), ...this.copiedAt(host) }
        })
    }

    phoneList(): RemoteBotHost[] {
        const { hosts, apiOff } = this.startList('poll')
        return hosts.flatMap((host) => {
            const known = this.known.get(host.target)
            return known?.listed && !known.bots.length ? [] : [this.snapshot(host, apiOff)]
        })
    }

    private startList(mode: ReadMode) {
        const hosts = this.deps.hosts()
        if (!this.deps.apiOn()) {
            this.known.clear()
            return { hosts, reads: [], apiOff: true }
        }
        const listed = new Set(hosts.map((host) => host.target))
        for (const target of this.known.keys()) if (!listed.has(target)) this.known.delete(target)
        return { hosts, reads: hosts.map((host) => this.refresh(host, mode)), apiOff: false }
    }

    private snapshot(host: HostSessionsHost, apiOff: boolean): RemoteBotHost {
        const owner = { hostId: host.hostId, hostName: host.name, host: host.target }
        if (apiOff) return { ...owner, bots: [], problem: API_OFF, apiOff: true }
        const known = this.known.get(host.target)
        const bots = known?.problem && !known.bots.length ? this.rowsOfCopies(host) : known?.bots ?? []
        return { ...owner, bots, problem: known?.problem ?? null }
    }

    private copiedAt(host: HostSessionsHost): Pick<RemoteBotHost, 'copied'> {
        const copied = (this.deps.copiesAt?.(host) ?? []).map(({ owner, mark, asOf, bot }) => ({ name: bot.id, owner, mark, asOf }))
        return copied.length ? { copied } : {}
    }

    /** That Mac did not answer since this app started: its bots by the copies here, with nothing said of how they are. */
    private rowsOfCopies(host: HostSessionsHost): RemoteBotView[] {
        return (this.deps.copiesAt?.(host) ?? []).map(({ bot }): RemoteBotView => ({ name: bot.id, ...(bot.displayName ? { displayName: bot.displayName } : {}), sessionId: null, needsYou: 0, openItems: 0, copy: true }))
            .sort((a, b) => a.name.localeCompare(b.name))
    }

    async open(hostId: unknown, name: unknown, showMs = REMOTE_BOT_SHOW_MS): Promise<RemoteBotOpenResult> {
        const host = this.deps.hosts().find((entry) => entry.hostId === hostId)
        if (!host) return { ok: false, message: 'That host is no longer on in Settings › Remote hosts, or does not run CLI Manager.' }
        if (!isBotName(name)) return { ok: false, message: 'Not a bot name.' }
        if (!this.deps.apiOn()) return { ok: false, message: API_OFF }
        let answer: { status: number; body: Buffer }
        try {
            answer = await this.deps.call(host, { method: 'POST', path: `/v1/bots/${encodeURIComponent(name)}/open` })
        } catch (error) {
            return { ok: false, message: errorText(error) }
        }
        if (answer.status !== 200) return { ok: false, message: `${host.name}: ${remoteAnswerError(answer.body, answer.status).message}` }
        let opened: { sessionId?: unknown; status?: unknown }
        try {
            opened = JSON.parse(answer.body.toString('utf-8')) as typeof opened
        } catch {
            return { ok: false, message: `${host.name} answered something that is not JSON.` }
        }
        if (typeof opened.sessionId !== 'string' || !SESSION_ID.test(opened.sessionId)) {
            return { ok: false, message: `${host.name} did not say which session it opened.` }
        }
        const sessionId = opened.sessionId
        const known = this.known.get(host.target)
        if (known) known.bots = known.bots.map((bot) => (bot.name === name ? { ...bot, sessionId } : bot))
        const status = typeof opened.status === 'string' ? opened.status : 'live'
        if (status === 'opened') {
            this.openedOwing.set(sessionId, { target: host.target, name })
            this.settled.delete(sessionId)
        }
        if (await this.deps.show(host, sessionId, showMs)) {
            this.deps.noteBotSession?.(host, name, sessionId)
            return { ok: true, sessionId, status }
        }
        return {
            ok: false,
            message: `${name} is open on ${host.name}, but its session does not run in CLI Manager's terminal host there, so it cannot be shown here — turn on Settings › Terminal › Keep Sessions Across Restarts on ${host.name}, then end the bot's session there once.`
        }
    }

    /**
     * A bot's checklist items on its own Mac (`GET /v1/checklist-items?assignee=bot:<name>` — done ones too, the list
     * keeps the last few). Asked only while the person has that bot's list open; one read a bot at a time, and a failed
     * read keeps the last items with why.
     */
    async items(hostId: unknown, name: unknown): Promise<RemoteBotItems> {
        const host = this.deps.hosts().find((entry) => entry.hostId === hostId)
        if (!host) return { items: [], problem: 'That host is no longer on in Settings › Remote hosts, or does not run CLI Manager.', readAt: null }
        if (!isBotName(name)) return { items: [], problem: 'Not a bot name.', readAt: null }
        const key = `${host.target}\n${name}`
        if (!this.deps.apiOn()) {
            this.itemLists.delete(key)
            return { items: [], problem: API_OFF, readAt: null }
        }
        const running = this.itemReads.get(key)
        if (running) return running
        const read = this.readItems(host, name, key).finally(() => {
            if (this.itemReads.get(key) === read) this.itemReads.delete(key)
        })
        this.itemReads.set(key, read)
        return read
    }

    private async readItems(host: HostSessionsHost, name: string, key: string): Promise<RemoteBotItems> {
        const last = this.itemLists.get(key)
        const failed = (problem: string): RemoteBotItems => {
            const kept = { items: last?.items ?? [], problem, readAt: last?.readAt ?? null }
            this.itemLists.set(key, kept)
            return kept
        }
        try {
            const answer = await this.deps.call(host, { method: 'GET', path: `/v1/checklist-items?assignee=${encodeURIComponent(`bot:${name}`)}` })
            if (answer.status !== 200) return failed(`${host.name}: ${remoteAnswerError(answer.body, answer.status).message}`)
            const list = { items: parseRemoteBotItems(JSON.parse(answer.body.toString('utf-8')), name), problem: null, readAt: this.deps.now?.() ?? Date.now() }
            this.itemLists.set(key, list)
            return list
        } catch (error) {
            return failed(errorText(error))
        }
    }

    /**
     * Answers a bot's needs_you item on its own Mac (`POST /v1/checklists/:id/items/:item/answer`), which moves it back
     * to working and wakes the bot there. The question's id goes with it: an item asked again meanwhile refuses the
     * answer there. A timeout or a lost answer is «outcome unknown» — the list is read again before anything is resent.
     */
    async answer(hostId: unknown, name: unknown, checklistId: unknown, itemId: unknown, text: unknown, askId: unknown): Promise<RemoteBotAnswerResult> {
        const host = this.deps.hosts().find((entry) => entry.hostId === hostId)
        if (!host) return { ok: false, message: 'That host is no longer on in Settings › Remote hosts, or does not run CLI Manager.' }
        if (!isBotName(name)) return { ok: false, message: 'Not a bot name.' }
        if (typeof checklistId !== 'string' || !ITEM_ID.test(checklistId) || typeof itemId !== 'string' || !ITEM_ID.test(itemId)) return { ok: false, message: 'Not an item.' }
        if (typeof text !== 'string' || !text.trim()) return { ok: false, message: 'Write an answer first.' }
        if (text.length > ITEM_WORK_LIMITS.answer) return { ok: false, message: `An answer is at most ${ITEM_WORK_LIMITS.answer} characters.` }
        if (askId !== undefined && askId !== null && (typeof askId !== 'string' || !ITEM_ID.test(askId))) return { ok: false, message: 'Not a question id.' }
        if (!this.deps.apiOn()) return { ok: false, message: API_OFF }
        const unknown = (): RemoteBotAnswerResult => ({ ok: false, unknown: true, message: `No answer came back from ${host.name} — the answer may or may not have gone. The list is read again.` })
        let answer: { status: number; body: Buffer }
        try {
            answer = await this.deps.call(host, {
                method: 'POST',
                path: `/v1/checklists/${encodeURIComponent(checklistId)}/items/${encodeURIComponent(itemId)}/answer`,
                body: { text: text.trim(), itemId, ...(typeof askId === 'string' ? { askId } : {}) }
            })
        } catch (error) {
            if (mayHaveReached(error)) return unknown()
            return { ok: false, message: errorText(error) }
        }
        if (answer.status >= 500) return unknown()
        if (answer.status !== 200) return { ok: false, refused: true, message: `${host.name}: ${remoteAnswerError(answer.body, answer.status).message}` }
        return { ok: true }
    }

    /** Marks a bot's question read or unread on its own Mac. Sent again it does the same, so a lost answer only says so. */
    async markQuestionRead(hostId: unknown, checklistId: unknown, itemId: unknown, read: unknown, askId: unknown): Promise<RemoteBotActionResult> {
        const host = this.hostOf(hostId)
        if (!host) return { ok: false, message: NO_HOST }
        if (typeof checklistId !== 'string' || !ITEM_ID.test(checklistId) || typeof itemId !== 'string' || !ITEM_ID.test(itemId)) return { ok: false, message: 'Not an item.' }
        if (askId !== undefined && askId !== null && (typeof askId !== 'string' || !ITEM_ID.test(askId))) return { ok: false, message: 'Not a question id.' }
        if (!this.deps.apiOn()) return { ok: false, message: API_OFF }
        const path = `/v1/checklists/${encodeURIComponent(checklistId)}/items/${encodeURIComponent(itemId)}/read`
        try {
            const answer = await this.deps.call(host, { method: 'POST', path, body: { read: read === true, itemId, ...(typeof askId === 'string' ? { askId } : {}) } })
            if (answer.status === 200) {
                // a read on its way was asked before this: the next one is not to join it
                for (const key of this.itemReads.keys()) if (key.startsWith(`${host.target}\n`)) this.itemReads.delete(key)
                return { ok: true }
            }
            const error = remoteAnswerError(answer.body, answer.status)
            return { ok: false, message: isOlderForRead(path, error) ? CHECKLIST_READ_UNSUPPORTED : `${host.name}: ${error.message}` }
        } catch (error) {
            return { ok: false, message: mayHaveReached(error) ? `No answer came back from ${host.name} — press again if it does not change.` : errorText(error) }
        }
    }

    /**
     * A remote bot's picture (`GET /v1/bots/:name/picture` there), read once per version its list row names. Null
     * without one; a failed read is asked again at the next draw.
     */
    async picture(hostId: unknown, name: unknown): Promise<string | null> {
        const host = this.hostOf(hostId)
        if (!host || !isBotName(name) || !this.deps.apiOn()) return null
        const revision = this.known.get(host.target)?.bots.find((bot) => bot.name === name)?.picture
        if (!revision) return null
        const key = `${host.target}\n${name}`
        const kept = this.pictures.get(key)
        if (kept?.revision === revision) return kept.picture
        const read = this.readJson(host, `/v1/bots/${encodeURIComponent(name)}/picture`, '').then((answer) => {
            const picture = answer.ok ? checkedPictureUrl((answer.body as { picture?: unknown } | null)?.picture) : null
            if (picture) return picture
            if (!answer.ok && this.pictures.get(key)?.picture === read) this.pictures.delete(key)
            return null
        })
        this.pictures.set(key, { revision, picture: read })
        return read
    }

    private hostOf(hostId: unknown): HostSessionsHost | null {
        return this.deps.hosts().find((entry) => entry.hostId === hostId) ?? null
    }

    /** One GET of that Mac's API, as JSON — or why not. A 404 `no_route` is that Mac's app being older. */
    private async readJson(host: HostSessionsHost, path: string, older: string): Promise<{ ok: true; body: unknown } | { ok: false; problem: string }> {
        try {
            const answer = await this.deps.call(host, { method: 'GET', path })
            if (answer.status !== 200) {
                const { code, message } = remoteAnswerError(answer.body, answer.status)
                return { ok: false, problem: answer.status === 404 && code === 'no_route' ? older : `${host.name}: ${message}` }
            }
            return { ok: true, body: JSON.parse(answer.body.toString('utf-8')) }
        } catch (error) {
            return { ok: false, problem: errorText(error) }
        }
    }

    /**
     * What the bot screen shows of a bot on another Mac: its memory summary, its home's text (SOUL.md · MEMORY.md, read
     * there — masked there) the Autocron jobs and the webhooks that wake it there. Read when the person picks the bot on
     * the screen. The copy here comes along only when that text could not be read.
     */
    async details(hostId: unknown, name: unknown): Promise<RemoteBotDetails> {
        // its address can be another one by the time it answered
        const host = this.hostOf(hostId)
        const read = { ...(await this.readDetails(hostId, name)), ...(host ? { host: host.target } : {}) }
        const copies = read.details || !host ? null : this.deps.copiesAt?.(host)
        if (!copies) return read
        const copy = copies.find(({ bot }) => bot.id === name)
        return { ...read, copy: copy ? { owner: copy.owner, mark: copy.mark, asOf: copy.asOf, goesAt: copy.goesAt, soul: copy.bot.soul, memory: copy.bot.memory } : null }
    }

    private async readDetails(hostId: unknown, name: unknown): Promise<RemoteBotDetails> {
        const now = this.deps.now?.() ?? Date.now()
        const empty = (why: string): RemoteBotDetails => ({ memory: null, details: null, crons: null, webhooks: null, problems: { memory: why, details: why, crons: why, webhooks: why }, readAt: now })
        const host = this.hostOf(hostId)
        if (!host) return empty(NO_HOST)
        if (!isBotName(name)) return empty('Not a bot name.')
        if (!this.deps.apiOn()) return empty(API_OFF)
        const older = `${host.name} runs an older CLI Manager — update it to see this here.`
        const [details, crons, webhooks] = await Promise.all([
            this.readJson(host, `/v1/bots/${encodeURIComponent(name)}`, older),
            this.readJson(host, '/v1/crons', older),
            this.readJson(host, `/v1/bots/${encodeURIComponent(name)}/webhooks`, older)
        ])
        const problems: RemoteBotDetails['problems'] = {}
        let memory: BotMemoryView | null = null
        let shown: BotDetails | null = null
        if (details.ok) {
            const bot = (details.body as { bot?: unknown })?.bot
            memory = parseRemoteBotMemory(bot && typeof bot === 'object' ? { memory: (bot as { memory?: unknown }).memory } : null)
            shown = parseRemoteBotDetails(details.body, name)
            if (!shown) problems.details = `${host.name} answered something else.`
        } else {
            problems.details = details.problem
            // an older app has the summary still
            const summary = await this.readJson(host, `/v1/bots/${encodeURIComponent(name)}/memory`, older)
            if (summary.ok) memory = parseRemoteBotMemory(summary.body)
            else problems.memory = summary.problem
        }
        if (!crons.ok) problems.crons = crons.problem
        const hooks = webhooks.ok ? parseRemoteBotWebhooks(webhooks.body, name) : null
        if (!hooks) problems.webhooks = webhooks.ok ? `${host.name} answered something else.` : webhooks.problem
        return { memory, details: shown, crons: crons.ok ? parseRemoteBotCrons(crons.body, name) : null, webhooks: hooks, problems, readAt: now }
    }

    /**
     * A row menu's memory line: one read of that Mac's `GET /v1/bots/:name/memory` — the summary only (lines, the last
     * tidy-up, whether Undo can), not SOUL.md or MEMORY.md's text the bot screen reads.
     */
    async memory(hostId: unknown, name: unknown): Promise<{ memory: BotMemoryView | null; problem: string | null }> {
        const host = this.hostOf(hostId)
        if (!host) return { memory: null, problem: NO_HOST }
        if (!isBotName(name)) return { memory: null, problem: 'Not a bot name.' }
        if (!this.deps.apiOn()) return { memory: null, problem: API_OFF }
        const read = await this.readJson(host, `/v1/bots/${encodeURIComponent(name)}/memory`, `${host.name} runs an older CLI Manager.`)
        if (!read.ok) return { memory: null, problem: read.problem }
        const memory = parseRemoteBotMemory(read.body)
        return memory ? { memory, problem: null } : { memory: null, problem: `${host.name} answered something else.` }
    }

    /** A POST to that Mac's API whose JSON answer is not needed: ok, or the refusal there in words. */
    private async post(host: HostSessionsHost, path: string, body?: unknown): Promise<{ ok: true; body: Buffer } | { ok: false; message: string; code?: string }> {
        try {
            const answer = await this.deps.call(host, { method: 'POST', path, ...(body === undefined ? {} : { body }) })
            if (answer.status === 200 || answer.status === 201) return { ok: true, body: answer.body }
            if (answer.status >= 500) return { ok: false, message: `No clear answer came back from ${host.name} (HTTP ${answer.status}) — look there before trying again.` }
            const { code, message } = remoteAnswerError(answer.body, answer.status)
            return { ok: false, code, message: `${host.name}: ${message}` }
        } catch (error) {
            if (mayHaveReached(error)) {
                return { ok: false, message: `No answer came back from ${host.name} — it may or may not have happened there. Look there before trying again.` }
            }
            return { ok: false, message: errorText(error) }
        }
    }

    /** Wake… on another Mac's bot: one line of work through that Mac's `POST /v1/bots/:name/wake` (its input rules). */
    async wake(hostId: unknown, name: unknown, prompt: unknown): Promise<RemoteBotActionResult> {
        const host = this.hostOf(hostId)
        if (!host) return { ok: false, message: NO_HOST }
        if (!isBotName(name)) return { ok: false, message: 'Not a bot name.' }
        if (typeof prompt !== 'string' || !prompt.trim()) return { ok: false, message: 'Write a line of work first.' }
        if (!this.deps.apiOn()) return { ok: false, message: API_OFF }
        const result = await this.post(host, `/v1/bots/${encodeURIComponent(name)}/wake`, { prompt: prompt.trim(), byPerson: true })
        if (!result.ok) return { ok: false, message: result.message }
        let woke: { promptSent?: unknown; note?: unknown } | null
        try {
            woke = JSON.parse(result.body.toString('utf-8'))
        } catch {
            woke = null
        }
        if (woke?.promptSent !== true) return { ok: false, message: `${host.name}: ${wakeUnconfirmed(name, woke?.note)}` }
        return { ok: true, message: `Woke ${name} on ${host.name}.` }
    }

    private async save(hostId: unknown, name: unknown, part: string, body: unknown): Promise<BotSaveResult> {
        const host = this.hostOf(hostId)
        if (!host) return { ok: false, message: NO_HOST }
        if (!isBotName(name)) return { ok: false, message: 'Not a bot name.' }
        if (!this.deps.apiOn()) return { ok: false, message: API_OFF }
        const result = await this.post(host, `/v1/bots/${encodeURIComponent(name)}/${part}`, body)
        if (result.ok) return { ok: true }
        if (result.code === 'no_route') return { ok: false, message: `${host.name} runs an older CLI Manager — update it to edit this here.` }
        return { ok: false, message: result.message, ...(result.code === BOT_FILE_CHANGED_CODE ? { changed: true as const } : {}) }
    }

    /** MEMORY.md or SOUL.md of another Mac's bot, saved there under that Mac's checks (`POST /v1/bots/:name/files/:file`). */
    async saveText(hostId: unknown, name: unknown, file: unknown, text: unknown, revision: unknown): Promise<BotSaveResult> {
        if (file !== 'memory' && file !== 'soul') return { ok: false, message: 'Not a file edited here.' }
        return this.save(hostId, name, `files/${file}`, { text, revision })
    }

    /** What a wake starts on another Mac (`POST /v1/bots/:name/command` there). */
    async saveCommand(hostId: unknown, name: unknown, command: unknown, revision: unknown): Promise<BotSaveResult> {
        return this.save(hostId, name, 'command', { command, revision })
    }

    /** How a bot on another Mac is shown, saved in its home there (`POST /v1/bots/:name/profile`). */
    async saveProfile(hostId: unknown, name: unknown, change: unknown): Promise<BotSaveResult> {
        const { displayName, picture } = (change && typeof change === 'object' ? change : {}) as { displayName?: unknown; picture?: unknown }
        const saved = await this.save(hostId, name, 'profile', { displayName, picture })
        const host = this.hostOf(hostId)
        if (saved.ok && host) await this.refresh(host)
        return saved
    }

    /** Undo last tidy-up on another Mac's bot (`POST /v1/bots/:name/memory/undo` there). */
    async undoTidy(hostId: unknown, name: unknown): Promise<RemoteBotActionResult> {
        const host = this.hostOf(hostId)
        if (!host) return { ok: false, message: NO_HOST }
        if (!isBotName(name)) return { ok: false, message: 'Not a bot name.' }
        if (!this.deps.apiOn()) return { ok: false, message: API_OFF }
        const result = await this.post(host, `/v1/bots/${encodeURIComponent(name)}/memory/undo`)
        if (!result.ok) return { ok: false, message: result.message }
        let lines: unknown
        try {
            lines = (JSON.parse(result.body.toString('utf-8')) as { lines?: unknown }).lines
        } catch {
            lines = undefined
        }
        return { ok: true, message: typeof lines === 'number' ? `Undone on ${host.name} — ${lines} lines.` : `Undone on ${host.name}.` }
    }

    /** Run now · Pause · Resume of one of another Mac's Autocron jobs (`POST /v1/crons/:id/<action>` there). */
    async cronAction(hostId: unknown, cronId: unknown, action: unknown): Promise<RemoteBotActionResult> {
        const host = this.hostOf(hostId)
        if (!host) return { ok: false, message: NO_HOST }
        if (typeof cronId !== 'string' || !CRON_ID.test(cronId)) return { ok: false, message: 'Not a job.' }
        if (typeof action !== 'string' || !CRON_ACTIONS.has(action)) return { ok: false, message: 'Not an action.' }
        if (!this.deps.apiOn()) return { ok: false, message: API_OFF }
        const result = await this.post(host, `/v1/crons/${encodeURIComponent(cronId)}/${action}`)
        return result.ok ? { ok: true } : { ok: false, message: result.message }
    }

    /** How the bot on host `target` whose session `sessionId` is goes by, as last read. */
    shownBotOf(target: string, sessionId: string): { name: string; displayName?: string } | undefined {
        return this.known.get(target)?.bots.find((bot) => bot.sessionId === sessionId)
    }

    /** The bot on host `target` whose session `sessionId` is, as last read. */
    botOf(target: string, sessionId: string): string | undefined {
        return this.known.get(target)?.bots.find((bot) => bot.sessionId === sessionId)?.name ?? this.openedOwing.get(sessionId)?.name
    }

    /**
     * The bot (on host `target`) whose session `sessionId` still owes the bot preamble, or null. Its first message is
     * then sent through that Mac's wake (`sendOwed`): typed here into the session's terminal it would skip that Mac's
     * input lane, where the preamble is put in front and the conversation kept as the bot's last (`session.json`).
     */
    owedPreamble(target: string, sessionId: string): { host: HostSessionsHost; name: string } | null {
        // with this Mac's Control API off no other Mac is reached: typed here, as before (no preamble)
        if (this.settled.has(sessionId) || !this.deps.apiOn()) return null
        const host = this.deps.hosts().find((entry) => entry.target === target)
        if (!host) return null
        const opened = this.openedOwing.get(sessionId)
        if (opened && opened.target === target) return { host, name: opened.name }
        const listed = this.known.get(target)?.bots.find((bot) => bot.sessionId === sessionId && bot.preambleOwed)
        return listed ? { host, name: listed.name } : null
    }

    /**
     * Sends a message to the bot's session through its own Mac's `POST /v1/bots/:name/wake` — that Mac's BotService
     * types it on the bot's lane, the preamble in front while owed. Resolves whether it was submitted; a refusal
     * there (a question on screen, text in the input box) is thrown with its status, code and words.
     */
    async sendOwed(owed: { host: HostSessionsHost; name: string }, sessionId: string, text: string): Promise<boolean> {
        const unknown = (): RemoteApiError => new RemoteApiError(502, OUTCOME_UNKNOWN_CODE, `No answer came back from ${owed.host.name} — the message may or may not have gone. Look at the conversation before sending it again.`)
        let answer: { status: number; body: Buffer }
        try {
            answer = await this.deps.call(owed.host, { method: 'POST', path: `/v1/bots/${encodeURIComponent(owed.name)}/wake`, body: { prompt: text, byPerson: true } })
        } catch (error) {
            // a call that timed out or whose answer was lost may have typed it there
            if (mayHaveReached(error)) throw unknown()
            throw error
        }
        if (answer.status >= 500) throw unknown()
        if (answer.status !== 200) {
            const { code, message, details } = remoteAnswerError(answer.body, answer.status)
            throw new RemoteApiError(answer.status, code || 'remote_refused', `${owed.host.name}: ${message}`, details)
        }
        let woke: { promptSent?: unknown; sessionId?: unknown }
        try {
            woke = JSON.parse(answer.body.toString('utf-8')) as typeof woke
        } catch {
            throw unknown()
        }
        // typed but not submitted there: the preamble is still owed, so the next message goes the same way
        if (woke.promptSent === false) return false
        this.openedOwing.delete(sessionId)
        this.settled.add(sessionId)
        return true
    }

    private refresh(host: HostSessionsHost, mode: ReadMode = 'refresh'): Promise<void> {
        const running = this.reading.get(host.target)
        if (running) return running
        const known = this.known.get(host.target)
        const now = this.deps.now?.() ?? Date.now()
        if (known?.failedAt !== null && known?.failedAt !== undefined && now - known.failedAt < REMOTE_BOTS_RETRY_MS) return Promise.resolve()
        if (mode === 'poll' && known && now - known.startedAt < REMOTE_BOTS_REFRESH_MS) return Promise.resolve()
        const read = this.read(host, now).finally(() => this.reading.delete(host.target))
        this.reading.set(host.target, read)
        return read
    }

    private async read(host: HostSessionsHost, startedAt: number): Promise<void> {
        const previous = this.known.get(host.target)
        const keep = (bots: RemoteBotView[], problem: string | null, failed: boolean): void => {
            if (!this.deps.apiOn() || !this.deps.hosts().some((entry) => entry.target === host.target)) return
            this.known.set(host.target, { startedAt, listed: !failed || previous?.listed === true, bots, problem, failedAt: failed ? this.deps.now?.() ?? Date.now() : null })
        }
        const last = previous?.bots ?? []
        try {
            const answer = await this.deps.call(host, { method: 'GET', path: '/v1/bots' })
            if (answer.status === 200) {
                const bots = parseRemoteBots(JSON.parse(answer.body.toString('utf-8')))
                keep(bots, null, false)
                if (this.deps.hosts().some((entry) => entry.target === host.target)) {
                    for (const bot of bots) if (bot.sessionId) this.deps.noteBotSession?.(host, bot.name, bot.sessionId)
                }
                return
            }
            const { code, message } = remoteAnswerError(answer.body, answer.status)
            // an app from before bots: no bots there, nothing to say
            if (answer.status === 404 && code === 'no_route') keep([], null, false)
            else keep(last, `${host.name}: ${message}`, true)
        } catch (error) {
            keep(last, errorText(error), true)
        }
    }
}
