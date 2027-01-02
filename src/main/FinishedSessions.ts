import type { ConversationTurn } from '../shared/conversation'
import type { NoticeAttempt } from './ConversationService'

export const FINISHED_REQUESTS_KEY = 'finishedRequests'
/** Who typed the line, in ApiInputLog and the Chat's mark */
export const FINISHED_CLIENT = 'finished'
export const FINISHED_TICK_MS = 3000
export const FINISHED_QUIET_MS = 5000
export const FINISHED_RESTORE_GRACE_MS = 60_000
/** An agent in its turn moves its screen every second. One whose start script alone was killed works on behind the shell. */
const FROZEN_MS = 30_000
const READ_QUIET_MS = 1000
const PARENT_QUIET_MS = 2000
const REQUEST_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000
const MAX_REQUESTS = 500
/** A look this much later than planned: the Mac slept, or this process did not run. */
const SLEPT_WHEN_LATE_BY_MS = 5000
const MAX_NAME = 60
const MAX_WORDS_ALONE = 200
const MAX_WORDS_TOGETHER = 100
const MAX_TOGETHER = 5

export interface FinishedRequest {
    parent: string
    child: string
    at: number
}

export type FinishedActivity = 'busy' | 'asking' | 'resting' | 'exited' | 'starting'

export interface FinishedSessionInfo {
    name: string
    agent: boolean
    local: boolean
}

export interface FinishedSessionsDeps {
    store: { get(key: string): unknown; set(key: string, value: unknown): void }
    enabled(): boolean
    session(id: string): FinishedSessionInfo | undefined
    related(parent: string, child: string): boolean
    /** False: its screen is behind its terminal, so what it does is not known. */
    settle(id: string): Promise<boolean | void>
    activity(id: string): { state: FinishedActivity; changedAt: number }
    /** Its screen shows Claude Code waiting for its subagents; a dead one leaves the same screen. */
    waitsForAgents?(id: string): boolean
    queued?(id: string): boolean
    /** Its shell went with the terminal host: what ran there did not end by itself. */
    hostLost?(id: string): boolean
    /** Certainly only its shell is left, by a look taken after `changedAt`. */
    agentGone?(id: string, changedAt: number): Promise<boolean>
    /** The one its agent is on now. */
    conversation?(id: string): string | undefined
    /** `givenIn`: the conversation it had when the work was given, when known. */
    lastWords(id: string, since: number, givenIn?: string): Promise<LastWords>
    attempt(sessionId: string, text: string, quietMs: number, allowedBeforeWrite: () => boolean): Promise<NoticeAttempt>
    onTyped(parent: string, text: string, children: string[], at: number): void
    tickMs?: number
    quietMs?: number
    restoreGraceMs?: number
    now?: () => number
}

interface LastWords {
    text: string
    error?: boolean
    /** The app's words about the work, not the agent's answer. */
    byApp?: boolean
    /** The agent's answer, but from before the work was given. */
    older?: boolean
    /** A command it started in the background has not ended. */
    taskRuns?: boolean
}

interface Finished {
    request: FinishedRequest
    name: string
    appSays?: string
    words: string
}

export class FinishedSessions {
    private requests: FinishedRequest[]
    private readonly restored: Set<string>
    private readonly startedAt: number
    private timer: NodeJS.Timeout | null = null
    /** Not kept over a restart: the line then reads as it always did. */
    private readonly givenIn = new WeakMap<FinishedRequest, string>()
    private readonly answers = new Map<string, LastWords & { changedAt: number; since: number }>()
    private running = false
    private stopped = false
    /** On performance.now(): agents that slept with the Mac have been quiet for no time yet. */
    private wokeAt = -Infinity
    /** No second wake counts before a look at the requests: on a Mac whose timers all come late, nothing would ever be told. */
    private lookedSinceWake = true

    constructor(private readonly deps: FinishedSessionsDeps) {
        this.requests = readRequests(deps.store.get(FINISHED_REQUESTS_KEY))
        this.restored = new Set(this.requests.map((request) => request.child))
        this.startedAt = this.now()
    }

    list(): readonly FinishedRequest[] {
        return this.requests
    }

    noteInput(target: string, caller: string | undefined, at: number): void {
        if (!caller || caller === target) return
        this.drop((request) => request.parent === target && request.child === caller)
        if (!this.deps.enabled() || this.deps.related(target, caller)) return
        const parent = this.deps.session(caller)
        const child = this.deps.session(target)
        if (!parent?.agent || !parent.local || !child?.local) return
        this.restored.delete(target)
        const others = this.requests.filter((request) => request.parent !== caller || request.child !== target)
        const request: FinishedRequest = { parent: caller, child: target, at }
        const conversation = this.deps.conversation?.(target)
        if (conversation) this.givenIn.set(request, conversation)
        this.save([...others, request].slice(-MAX_REQUESTS))
        this.poke()
    }

    noteRead(target: string, caller: string | undefined): void {
        if (!caller || !this.requests.some((request) => request.parent === caller && request.child === target)) return
        const { state, changedAt } = this.deps.activity(target)
        const now = this.now()
        if (state !== 'exited' && (state !== 'resting' || now - changedAt < READ_QUIET_MS || this.hasPendingWork(target))) return
        this.drop((request) => request.parent === caller && request.child === target && now - request.at >= READ_QUIET_MS)
    }

    forget(sessionId: string): void {
        this.drop((request) => request.parent === sessionId || request.child === sessionId)
    }

    prune(liveIds: Iterable<string>): void {
        const live = new Set(liveIds)
        this.drop((request) => !live.has(request.parent) || !live.has(request.child))
    }

    poke(): void {
        if (this.stopped) return
        if (!this.deps.enabled()) this.drop(() => true)
        if (this.requests.length > 0 && !this.timer) this.schedule()
    }

    stop(): void {
        this.stopped = true
        if (this.timer) clearTimeout(this.timer)
        this.timer = null
    }

    async tick(): Promise<number> {
        if (this.running) return 0
        this.running = true
        try {
            if (!this.deps.enabled()) this.drop(() => true)
            const now = this.now()
            this.drop((request) => now - request.at > REQUEST_MAX_AGE_MS)
            const byParent = new Map<string, FinishedRequest[]>()
            for (const request of await this.finishedRequests()) {
                byParent.set(request.parent, [...(byParent.get(request.parent) ?? []), request])
            }
            let typed = 0
            for (const [parent, requests] of byParent) if (await this.tell(parent, requests)) typed++
            return typed
        } finally {
            this.running = false
        }
    }

    private async finishedRequests(): Promise<FinishedRequest[]> {
        if (performance.now() - this.wokeAt < (this.deps.quietMs ?? FINISHED_QUIET_MS)) return []
        this.lookedSinceWake = true
        const finished: FinishedRequest[] = []
        for (const child of new Set(this.requests.map((request) => request.child))) {
            if ((await this.deps.settle(child)) === false) continue
            const now = this.now()
            const { state, changedAt } = this.deps.activity(child)
            if (state === 'busy') this.restored.delete(child)
            if (this.restored.has(child) && now - this.startedAt < (this.deps.restoreGraceMs ?? FINISHED_RESTORE_GRACE_MS)) continue
            const quietMs = this.deps.quietMs ?? FINISHED_QUIET_MS
            if (state !== 'exited' && (state !== 'resting' || now - changedAt < quietMs || !this.runsAgent(child))) continue
            const settled = this.requests.filter((request) => request.child === child && now - request.at >= quietMs)
            this.drop((request) => settled.includes(request) && !this.deps.related(request.parent, child))
            if (state !== 'exited' && this.hasPendingWork(child)) continue
            finished.push(...settled.filter((request) => this.requests.includes(request)))
        }
        return finished
    }

    /** A quiet screen can still have work waiting to start or delegated to another session. */
    private hasPendingWork(id: string): boolean {
        return !!this.deps.queued?.(id) || this.hasDelegatedWork(id)
    }

    hasDelegatedWork(id: string): boolean {
        return this.delegatedTo(id).length > 0
    }

    /** The sessions whose result it waits for. */
    delegatedTo(id: string): string[] {
        return this.requests.filter((request) => request.parent === id && this.runsAgent(request.child) && this.deps.related(id, request.child))
            .map((request) => request.child)
    }

    /**
     * Those of them that will never say they finished: a working screen that stands still over an agent that ended.
     * One at rest or on a question stands still with its agent there too, so it is waited for.
     */
    async delegatedToEnded(id: string, agentLeft: (id: string) => Promise<boolean>): Promise<string[]> {
        const ended = await Promise.all(this.delegatedTo(id).map(async (child) => {
            const { state, changedAt } = this.deps.activity(child)
            return state === 'busy' && this.now() - changedAt >= FROZEN_MS && await agentLeft(child) ? [{ child, changedAt }] : []
        }))
        // started again while the others were looked at
        return ended.flat().filter(({ child, changedAt }) => this.deps.activity(child).changedAt === changedAt).map(({ child }) => child)
    }

    /** One of these is at work or on a question, also when it wrote to its parent midway (which ends `hasDelegatedWork`). */
    async openedWorkGoesOn(opened: string[], agentLeft: (id: string) => Promise<boolean>): Promise<boolean> {
        const isBusy = (state: FinishedActivity): boolean => state === 'busy' || state === 'asking'
        const look = () => opened.filter((id) => this.runsAgent(id) && this.deps.session(id)?.local).map((id) => ({ id, ...this.deps.activity(id) }))
        const seen = look()
        for (const { id, state, changedAt } of seen) {
            if (isBusy(state) && !(this.now() - changedAt >= FROZEN_MS && await agentLeft(id))) return true
        }
        // started again while the others were looked at; a new turn can be known before the screen moves
        return look().some(({ id, state, changedAt }) => {
            const before = seen.find((one) => one.id === id)
            return (before && before.changedAt !== changedAt) || (before?.state !== state && isBusy(state))
        })
    }

    /** A plain terminal is never «at rest»: a command that prints nothing looks the same as a prompt. */
    private runsAgent(id: string): boolean {
        return this.deps.session(id)?.agent === true
    }

    private async tell(parent: string, requests: FinishedRequest[]): Promise<boolean> {
        const told = requests.slice(0, MAX_TOGETHER)
        const finished: Finished[] = []
        for (const request of told) {
            finished.push({ request, name: this.deps.session(request.child)?.name ?? '', ...(await this.wordsOf(request.child, request.at, this.givenIn.get(request))) })
        }
        const still = finished.filter(({ request }) => this.requests.includes(request))
        if (still.length === 0) return false
        const line = finishedLine(still.map(({ request, ...one }) => ({ id: request.child, ...one })))
        let result: NoticeAttempt
        try {
            result = await this.deps.attempt(parent, line, Math.min(PARENT_QUIET_MS, this.deps.quietMs ?? PARENT_QUIET_MS), () => this.deps.enabled())
        } catch (error) {
            console.warn('[finished-sessions] could not tell', parent, error)
            return false
        }
        if (result.status === 'waiting') return false
        this.drop((request) => still.some((one) => one.request === request))
        if (result.status === 'gone') return false
        this.deps.onTyped(parent, line, still.map(({ request }) => request.child), this.now())
        return true
    }

    private async wordsOf(child: string, since: number, givenIn?: string): Promise<Pick<Finished, 'appSays' | 'words'>> {
        const { state, changedAt } = this.deps.activity(child)
        let last = this.answers.get(child)
        if (last?.changedAt !== changedAt || last.since !== since) {
            last = { changedAt, since, text: '' }
            try {
                last = { changedAt, since, ...(await this.deps.lastWords(child, since, givenIn)) }
            } catch (error) {
                console.warn('[finished-sessions] could not read the last answer of', child, error)
            }
            this.answers.set(child, last)
        }
        const said = oneLine(last?.text ?? '')
        const older = last?.older ? `No answer to this work is in its conversation.${said && ' Its answer before that:'}` : ''
        const after = (app: string) => ({ appSays: older ? `${app} ${older}` : !said || last?.byApp ? app : `${app} ${last?.error ? 'Its last turn failed' : 'Last answer'}:`, words: said })
        if (state === 'exited') return after(this.deps.hostLost?.(child) ? 'Its terminal was cut off. Its program did not end by itself.' : 'Its program ended.')
        if (!this.restored.has(child) && (await this.deps.agentGone?.(child, changedAt))) return after('No agent is left in its terminal, only its shell.')
        if (last?.taskRuns) return after('A command it started still runs in the background.')
        if (last?.error) return { appSays: 'Its last turn failed:', words: said }
        if (this.deps.waitsForAgents?.(child)) return { appSays: `Its subagents may still run: wait or read it again for the final answer.${older ? ` ${older}` : said ? ' So far:' : ''}`, words: said }
        if (this.restored.has(child)) return after('Idle since CLI Manager restarted.')
        return { appSays: older, words: said }
    }

    private drop(matches: (request: FinishedRequest) => boolean): void {
        const kept = this.requests.filter((request) => !matches(request))
        if (kept.length !== this.requests.length) this.save(kept)
    }

    private save(requests: FinishedRequest[]): void {
        this.requests = requests
        for (const child of [...this.answers.keys()]) if (!requests.some((request) => request.child === child)) this.answers.delete(child)
        this.deps.store.set(FINISHED_REQUESTS_KEY, requests)
    }

    private schedule(): void {
        const wait = this.deps.tickMs ?? FINISHED_TICK_MS
        const due = this.now() + wait
        this.timer = setTimeout(async () => {
            if (this.now() - due >= SLEPT_WHEN_LATE_BY_MS && this.lookedSinceWake) {
                this.wokeAt = performance.now()
                this.lookedSinceWake = false
            }
            try {
                await this.tick()
            } catch (error) {
                console.error('[finished-sessions] tick failed', error)
            }
            this.timer = null
            this.poke()
        }, wait)
        this.timer.unref?.()
    }

    private now(): number {
        return this.deps.now?.() ?? Date.now()
    }
}

export function finishedLine(sessions: { id: string; name: string; appSays?: string; words: string }[]): string {
    const tail = '(Sent by CLI Manager, not the person: you gave this work, and the session is at rest now. No reply needed.)'
    const label = (session: { id: string; name: string }): string => `${clip(inertInShell(oneLine(session.name)), MAX_NAME)} · climanager://session/${session.id.slice(0, 8)}`
    const alone = sessions.length === 1
    const each = sessions.map((session) =>
        [`[${alone ? 'Session finished · ' : ''}${label(session)}]`, session.appSays, clip(inertInShell(session.words), alone ? MAX_WORDS_ALONE : MAX_WORDS_TOGETHER)].filter(Boolean).join(' ')
    )
    return [alone ? '' : `[${sessions.length} sessions finished]`, each.join(' — '), tail].filter(Boolean).join(' ')
}

// Claude Code 2.1.358 drops a whole message that starts with a `/name` it does not have: this notice is all it records.
const UNKNOWN_COMMAND = /^Unknown command: (\/\S+?)\.?(?:\s|$)/m

/** Ignore silent notices, then use the same last assistant text as a session with no notice.
 * Stops and Codex failures can leave a user row after that text. They still finish the request. */
export function finishedAnswer(turns: ConversationTurn[], since: number, moved = false): Omit<LastWords, 'taskRuns'> | undefined {
    const silent = { text: 'Finished with no reply.', byApp: true }
    const recent = turns.filter((turn) => !(Date.parse(turn.end_ts ?? turn.ts ?? '') < since))
    const dropped = !moved && recent.filter((turn) => turn.end_ts ?? turn.ts).flatMap((turn) => turn.parts).map((part) => part.kind === 'notice' && part.source === 'informational' && UNKNOWN_COMMAND.exec(part.text)?.[1]).find(Boolean)
    if (dropped && !recent.some((turn) => turn.role === 'assistant' || turn.parts.some((part) => part.kind === 'text'))) {
        return { text: `Unknown command ${dropped}, so the whole message was dropped.`, error: true, byApp: true }
    }
    // agy writes whole seconds
    if (moved && !turns.some((turn) => turn.role === 'assistant' && !(Date.parse(turn.end_ts ?? turn.ts ?? '') < since - 1000))) {
        return { text: 'Its conversation was changed after the work was given, and the one open now has no answer to it.', byApp: true }
    }
    let index = turns.length - 1
    while (index >= 0 && turns[index].done?.noReply) {
        if (turns[index].role === 'assistant') index--
        if (turns[index]?.via?.client !== 'notice') return silent
        index--
    }
    if (index < turns.length - 1) {
        const work = turns[index]
        const at = work?.done?.at ?? work?.end_ts ?? work?.ts
        if (!work || (at && Date.parse(at) < since)) return silent
    }
    for (; index >= 0; index--) {
        const turn = turns[index]
        if (turn.role !== 'assistant') continue
        const time = (one: ConversationTurn): number => Date.parse(one.end_ts ?? one.ts ?? '')
        const answer = turn.parts.filter(part => part.kind === 'text').at(-1)
        // turns out of order: the clock was set back, and dates do not tell which came first
        return time(turn) < since - 1000 && !turns.slice(0, index).some((one) => time(one) > time(turn)) ? { text: '', ...answer, older: true } : answer
    }
    return undefined
}

export function firstAnswerLine(text: string): string {
    const lines = text.replace(/```[\s\S]*?(?:```|$)/g, '').split('\n')
        .map((line) => line.replace(/^\s*(?:#{1,6}|>|[-*+]|\d+\.)\s+/, '').replace(/\*\*|__|`/g, '').trim())
        .filter((line) => /[\p{L}\p{N}]/u.test(line) && !line.startsWith('|'))
    return lines[0] ?? ''
}

function readRequests(value: unknown): FinishedRequest[] {
    if (!Array.isArray(value)) return []
    return value
        .filter((entry) => typeof entry?.parent === 'string' && typeof entry?.child === 'string' && Number.isFinite(entry?.at))
        .map(({ parent, child, at }: FinishedRequest) => ({ parent, child, at }))
        .slice(-MAX_REQUESTS)
}

const SHELL_CHARACTERS: Record<string, string> = {
    '$': '＄', '`': '‘', ';': '；', '|': '｜', '&': '＆', '<': '＜', '>': '＞', '(': '（', ')': '）', '\\': '＼', '!': '！', '"': '”', "'": '’'
}

/** An agent can end between the look and the key press; a shell that gets the line then must find nothing in it to run. */
export function inertInShell(text: string): string {
    return text.replace(/\p{Cc}+/gu, ' ').replace(/[$`;|&<>()\\!"']/g, (character) => SHELL_CHARACTERS[character])
}

function oneLine(text: string): string {
    return text.replace(/\s+/g, ' ').trim()
}

function clip(text: string, max: number): string {
    const characters = [...text]
    return characters.length > max ? `${characters.slice(0, max - 1).join('')}…` : text
}
