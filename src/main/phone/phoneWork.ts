import type { ChatPreferences, ConversationSnapshot, WorkTurnInfo } from '../../shared/conversation'
import type { PhoneSessionsResponse } from '../../shared/phone'
import { screenStateOf, type PhoneFinishedTurn, type PhoneWork, type PhoneWorkTurn } from '../../shared/phoneWork'
import type { InboxRow } from '../../shared/sharedInbox'
import type { YourTurnMarks } from '../../shared/yourTurn'
import { messageRows } from '../../renderer/src/components/ChatView/messageRows'
import { closingLine, lastAnswerOf } from '../../renderer/src/utils/lastWords'
import { keepsTurn, turnSource, workTurns, type WorkTurn } from '../../renderer/src/utils/work'
import { WORK_TURN_LIMIT } from '../workTurn'
import { maskText } from '../maskText'
import type { PhoneApiDeps } from './phoneApi'
import { linkFor, maskFor } from './phoneInbox'

const MAX_READS = 4
/** An ended turn is shown without its words when they take longer than this, as on the Mac. */
export const WORDS_WAIT_MS = 10_000
/** A copy of another Mac's conversation comes in late, and a read can fail: asked again this often. */
export const WORDS_RETRY_MS = 5_000

type Visibility = Pick<ChatPreferences, 'messageVisibility' | 'hideRules' | 'otherSessionMessages'>

type Copy = { conversationId: string | undefined; version: string }

interface Read {
    entry: Entry
    /** the session's last output then */
    version: number | string
    rules: string
    visibility: Visibility
}

interface Words {
    text: string
    work?: WorkTurnInfo
    /** Absent: whose conversation they are is not known, or it is on another machine. */
    target?: string
}

interface Entry {
    turn: number
    conversationId?: string
    askedAt: number
    /** the Chat's hide rules `words` go by */
    rules: string
    /** the session's last output when `words` were read */
    version: number | string | null
    readAt: number
    words: Words | null
}

export interface PhoneWorkDeps {
    marks(): YourTurnMarks
    requests(): readonly InboxRow[]
    lastOutputAt(sessionId: string): number
    read(sessionId: string, turns: number): Promise<ConversationSnapshot>
    /** the conversation a session is on now; undefined: none known. Reads the whole store. */
    target(sessionId: string): string | undefined
    chatVisibility(): Visibility
    maskLines(lines: string[]): string[]
    now?(): number
}

const NOTHING: Words = { text: '' }

/**
 * The «Your turn» rows for a phone that has Work open. A call answers with what is known and starts the reads that are
 * missing: the phone asks again a few seconds later.
 */
export class PhoneWorkTurns {
    private readonly entries = new Map<string, Entry>()
    private readonly reading = new Map<string, Read>()
    private wanted = new Map<string, Read>()
    /** Another machine's sessions: that a copy's last words are the ended turn's is not known, so none is replied to here. */
    private elsewhere = new Set<string>()

    constructor(private readonly deps: PhoneWorkDeps) {}

    /** `listed`: the sessions that are rows on the phone. */
    read(list: PhoneSessionsResponse, listed: ReadonlySet<string>, copyOf?: (id: string) => Copy): Omit<PhoneWork, 'tree' | 'otherBots'> {
        const now = this.deps.now?.() ?? Date.now()
        const sessions = new Map(list.sessions.filter((session) => listed.has(session.id)).map((session) => [session.id, session]))
        const marks = this.deps.marks()
        const requests = this.deps.requests()
        const linkOf = new Map(requests.map((request) => [request.id, request]))
        const rows = workTurns({
            ids: [...sessions.keys()], requests, marks, now,
            stateOf: (id) => screenStateOf(sessions.get(id)?.state ?? 'idle'),
            isBot: (id) => sessions.get(id)?.bot !== undefined,
            since: (id) => this.deps.lastOutputAt(id) || undefined
        })
        this.elsewhere = new Set([...sessions.values()].filter((session) => session.host).map((session) => session.id))
        const ended = rows.filter((row) => row.kind === 'finished' && sessions.get(row.id)?.agent)
        this.want(ended, now, copyOf)

        const turns: PhoneWorkTurn[] = []
        const finished: PhoneFinishedTurn[] = []
        let checking = 0
        for (const row of rows) {
            const { key, id: sessionId, at } = row
            const session = sessions.get(sessionId)!
            const base = { key, sessionId, at }
            if (row.kind === 'request') {
                const linkHidden = linkOf.get(row.requestId)?.linkHidden
                turns.push({ ...base, kind: 'request', text: row.text, requestId: row.requestId, ...(row.url ? { url: row.url } : {}), ...(linkHidden ? { linkHidden } : {}), ...this.targetOf(sessionId) })
                continue
            }
            if (row.kind === 'error') {
                turns.push({ ...base, kind: 'error', text: session.error ?? '', ...this.targetOf(sessionId) })
                continue
            }
            const words = session.agent ? this.wordsFor(sessionId, at, now) : NOTHING
            if (!words) {
                checking++
                continue
            }
            const mark = marks[sessionId]
            const { text, work } = words
            if (keepsTurn(work, session.bot !== undefined || session.workRole === 'talk', at, now, mark?.checked ? mark.at : mark?.checkedThrough, mark?.seenFollowUp)) {
                turns.push({ ...base, kind: 'finished', text, ...(words.target ? { target: words.target } : {}) })
            } else if (!mark?.seenFollowUp) {
                const source = turnSource(work)
                finished.push({ ...base, text, ...(source ? { source } : {}) })
            }
        }
        return { turns, finished, checking }
    }

    private targetOf(id: string): { target?: string } {
        const target = this.elsewhere.has(id) ? undefined : this.deps.target(id)
        return target ? { target } : {}
    }

    private wordsFor(id: string, turn: number, now: number): Words | null {
        const entry = this.entries.get(id)
        if (entry?.turn !== turn) return null
        return entry.words ?? (now - entry.askedAt >= WORDS_WAIT_MS ? NOTHING : null)
    }

    private want(rows: readonly WorkTurn[], now: number, copyOf?: (id: string) => Copy): void {
        const ids = new Set(rows.map((row) => row.id))
        for (const id of this.entries.keys()) if (!ids.has(id)) this.entries.delete(id)
        this.wanted = new Map()
        if (rows.length === 0) return
        const visibility = this.deps.chatVisibility()
        const rules = JSON.stringify(visibility)
        for (const { id, at } of rows) {
            const copy = this.elsewhere.has(id) ? copyOf?.(id) : undefined
            let entry = this.entries.get(id)
            if (entry?.turn !== at || entry.conversationId !== copy?.conversationId) {
                entry = { turn: at, conversationId: copy?.conversationId, askedAt: now, rules, version: null, readAt: 0, words: null }
                this.entries.set(id, entry)
            }
            if (entry.rules !== rules) Object.assign(entry, { rules, version: null, words: entry.words && { ...NOTHING, work: entry.words.work } })
            const version = copy?.version ?? this.deps.lastOutputAt(id)
            const retry = now - entry.readAt >= WORDS_RETRY_MS && (copy ? entry.words?.work?.senderPending : !entry.words?.target)
            const isOld = entry.version !== version || retry
            const reading = this.reading.get(id)
            if (isOld && !(reading?.entry === entry && reading.rules === rules && reading.version === version)) this.wanted.set(id, { entry, version, rules, visibility })
        }
        this.drain()
    }

    private drain(): void {
        for (const [id, read] of this.wanted) {
            if (this.reading.size >= MAX_READS) return
            if (this.reading.has(id)) continue
            this.wanted.delete(id)
            this.reading.set(id, read)
            void this.readWords(id, read.visibility)
                .catch(() => undefined)
                .then((words) => {
                    this.reading.delete(id)
                    const entry = this.entries.get(id)
                    if (entry === read.entry && entry.rules === read.rules) {
                        entry.version = words === undefined ? null : read.version
                        entry.readAt = this.deps.now?.() ?? Date.now()
                        entry.words = words ?? entry.words
                    }
                    this.drain()
                })
        }
    }

    /** Null: the ended turn is not in what this Mac has of the conversation yet. */
    private async readWords(id: string, visibility: Visibility): Promise<Words | null | undefined> {
        const snapshot = await this.deps.read(id, WORK_TURN_LIMIT)
        if (snapshot.catchingUpWith) return null
        if (snapshot.unavailable === 'read-failed') return undefined
        if (snapshot.unavailable) return NOTHING
        const tail = snapshot.turns.at(-1)
        const compacted = snapshot.agent === 'codex' && !!tail?.parts.every((part) => part.kind === 'compact')
        const isBehind = tail?.role === 'user' && !compacted && !tail.done?.noReply && tail.via?.client !== 'notice'
        if (isBehind) return null
        // masked whole: the line is cut, and a key cut short reads as words
        const text = closingLine(maskText(shownAnswer(snapshot, visibility), this.deps.maskLines))
        return { text, ...(snapshot.work ? { work: snapshot.work } : {}), ...(tail && snapshot.draftTarget && !this.elsewhere.has(id) ? { target: snapshot.draftTarget } : {}) }
    }
}

/** The last answer, '' where the Chat hides it: an older one would read as this turn's. */
function shownAnswer({ turns }: Pick<ConversationSnapshot, 'turns'>, preferences: ChatPreferences): string {
    for (const { turn, decision } of messageRows(turns, preferences).flat().reverse()) {
        const answer = lastAnswerOf({ turns: [turn] })
        if (answer) return decision.action === 'hide' ? '' : answer
    }
    return ''
}

/** The rows as this device may read them (phoneInbox.ts `maskFor`). */
export function maskPhoneWork(work: PhoneWork, deps: Pick<PhoneApiDeps, 'access' | 'maskLine' | 'maskLines'>): PhoneWork {
    const { maskLine } = maskFor(deps)
    const turns = work.turns.map((turn): PhoneWorkTurn => {
        const text = maskLine(turn.text)
        if (turn.kind !== 'request') return { ...turn, text }
        const { url, linkHidden, ...request } = turn
        const link = url === undefined ? null : linkFor(url, deps)
        return { ...request, text, ...(link !== null ? { url: link } : url !== undefined || linkHidden ? { linkHidden: true as const } : {}) }
    })
    return { ...work, turns, finished: work.finished.map((row) => ({ ...row, text: maskLine(row.text), ...(row.source ? { source: maskLine(row.source) } : {}) })) }
}
