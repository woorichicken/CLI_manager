import { remoteBotKey } from '../../../shared/remoteBots'
import type { InboxRow } from '../../../shared/sharedInbox'
import type { SessionScreenState } from '../../../shared/types'
import type { PromptMenu, WorkTurnInfo } from '../../../shared/conversation'
import { countStates, descendantIds, type BoardNode } from './board'
import { yourTurnAt, type YourTurnMarks } from '../../../shared/yourTurn'

/** Work (the `app:board` tab): the bots alone, or every session. */
export type WorkScope = 'bots' | 'all'

export function matchesWorkName(words: readonly string[], ...names: Array<string | undefined>): boolean {
    if (words.length === 0) return true
    const all = names.join(' ').normalize('NFC').toLowerCase()
    return words.every(word => all.includes(word))
}

export const WORK_SCOPE_KEY = 'work-scope'
export const WORK_ROWS_SHOWN = 10
export const YOUR_TURN_ROWS_SHOWN = 6
export const QUESTIONS_SHOWN = 6
/** A tree with more rows than this opens with its branches folded. */
export const TREE_ROWS_UNFOLDED = 12
/** A question with more text above it than this is read in the panel, not on a card. */
export const CARD_CONTEXT_LINES = 6

type StateOf = (id: string) => SessionScreenState

/** Bots first until the person picks; without a bot there is only everything. */
export function workScopeOf(saved: string | null, hasBots: boolean): WorkScope {
    return hasBots && saved !== 'all' ? 'bots' : 'all'
}

export function botTrees(nodes: readonly BoardNode[], isBot: (id: string) => boolean): BoardNode[] {
    return nodes.flatMap(node => isBot(node.id) ? [node] : botTrees(node.children, isBot))
}

/** Every session that is a bot's or sits anywhere under one. */
export function idsUnderBots(roots: readonly BoardNode[], isBot: (id: string) => boolean): Set<string> {
    const under = new Set<string>()
    const walk = (node: BoardNode, inBot: boolean): void => {
        const here = inBot || isBot(node.id)
        if (here) under.add(node.id)
        node.children.forEach(child => walk(child, here))
    }
    roots.forEach(root => walk(root, false))
    return under
}

/** The yellow number on Everything: sessions waiting that no bot's row speaks for. */
export function waitingOutsideBots(ids: readonly string[], stateOf: StateOf, isBot: (id: string) => boolean, underBots: ReadonlySet<string>): number {
    return ids.filter(id => stateOf(id) === 'waiting' && !isBot(id) && !underBots.has(id)).length
}

/** Bots before the rest, then the one waiting longest; a time not known goes last. */
export function byBotThenOldest(isBot: (id: string) => boolean, since: (id: string) => number | undefined) {
    return (a: string, b: string): number =>
        Number(isBot(b)) - Number(isBot(a)) || (since(a) ?? Infinity) - (since(b) ?? Infinity) || 0
}

export interface BelowCounts {
    total: number
    waiting: number
    error: number
    done: number
    working: number
}

export function belowCounts(node: BoardNode | undefined, stateOf: StateOf): BelowCounts {
    const ids = node ? descendantIds(node) : []
    const { waiting, error, done, working } = countStates(ids, stateOf)
    return { total: ids.length, waiting, error, done, working }
}

export interface WorkTreeRow {
    id: string
    depth: number
    /** sessions under it, all levels; 0 for a leaf */
    below: string[]
    open: boolean
}

/** The path from the opened row down to `target`, both included; empty when it is not there. */
export function pathTo(node: BoardNode, target: string): string[] {
    if (node.id === target) return [node.id]
    for (const child of node.children) {
        const rest = pathTo(child, target)
        if (rest.length > 0) return [node.id, ...rest]
    }
    return []
}

/** The rows drawn for an opened bot or lead: itself, then what is under it, folded branches as one row. */
export function workTreeRows(root: BoardNode, isOpen: (id: string) => boolean): WorkTreeRow[] {
    const rows: WorkTreeRow[] = []
    const walk = (node: BoardNode, depth: number): void => {
        const open = depth === 0 || isOpen(node.id)
        rows.push({ id: node.id, depth, below: descendantIds(node), open })
        if (open) node.children.forEach(child => walk(child, depth + 1))
    }
    walk(root, 0)
    return rows
}

/** Another Mac's bots, one per session open here; the ones taken off the sidebar (`hiddenBots`) are left out here too. */
export function botsElsewhere<Session extends { id: string }, Face extends { hostId: string | null; name: string }>(sessions: readonly Session[], faceOf: (session: Session) => Face | undefined, hiddenBots: readonly string[]): Array<{ key: string; face: Face; sessionId: string }> {
    return sessions.flatMap(session => {
        const face = faceOf(session)
        if (!face?.hostId) return []
        const key = remoteBotKey(face.hostId, face.name)
        return hiddenBots.includes(key) ? [] : [{ key, face, sessionId: session.id }]
    })
}

/** A tree with a filter on: the rows that pass, and the ones above them, which say whose they are. */
export function passingTreeRows(root: BoardNode, passes: (id: string) => boolean): WorkTreeRow[] {
    const rowsOf = (node: BoardNode, depth: number): WorkTreeRow[] => {
        const under = node.children.flatMap(child => rowsOf(child, depth + 1))
        return passes(node.id) || under.length > 0 ? [{ id: node.id, depth, below: descendantIds(node), open: true }, ...under] : []
    }
    return rowsOf(root, 0)
}

export type WorkTurn =
    /** an unread inbox request */
    | { kind: 'request'; key: string; id: string; at: number; requestId: string; text: string; url?: string }
    /** a turn that ended while the person was not looking */
    | { kind: 'finished'; key: string; id: string; at: number }
    /** the last turn failed */
    | { kind: 'error'; key: string; id: string; at: number }

/** What waits on the person without a question menu on screen. Bots first, then the newest. */
export function workTurns({ ids, requests, marks, stateOf, isBot, since, now = Date.now() }: {
    ids: readonly string[]
    requests: readonly InboxRow[]
    now?: number
    marks: YourTurnMarks
    stateOf: StateOf
    isBot: (id: string) => boolean
    since: (id: string) => number | undefined
}): WorkTurn[] {
    const listed = new Set(ids)
    const asked = requests.filter(request => !request.readAt && !request.owner && listed.has(request.sessionId))
    const asking = new Set(asked.map(request => request.sessionId))
    const turns: WorkTurn[] = asked.map(({ id: requestId, sessionId: id, at, text, url }) => ({ kind: 'request', key: `request:${requestId}`, id, at, requestId, text, url }))
    for (const id of ids) {
        const state = stateOf(id)
        if (state === 'error') turns.push({ kind: 'error', key: `error:${id}`, id, at: since(id) ?? 0 })
        if ((state !== 'done' && state !== 'idle') || asking.has(id)) continue
        const mark = marks[id]
        if (mark?.seenFollowUp && now - mark.at >= DAY) continue
        const at = mark?.seenFollowUp && !mark.working ? mark.at : yourTurnAt(marks, id)
        if (at !== null) turns.push({ kind: 'finished', key: `finished:${id}`, id, at })
    }
    return turns.sort((a, b) => Number(isBot(b.id)) - Number(isBot(a.id)) || b.at - a.at)
}

/**
 * A question a card can answer whole: one choice, every word of it on the card. A permission, a folder's trust, a plan,
 * ticks, several questions or a preview are read and answered in the panel: cards move as others come and go.
 */
export function answersOnCard(prompt: PromptMenu): boolean {
    const questions = prompt.steps?.filter(step => !step.submit).length ?? 0
    return prompt.kind === 'question' && prompt.answerable && !prompt.multi && questions <= 1 && !prompt.preview?.length
        && prompt.context.length <= CARD_CONTEXT_LINES
}

/** Claude Code's short title over one question: `☐ Color` */
const QUESTION_TITLE = /^\s*[☐☒☑✔]\s+\S/

/** What stands over a question on its card. */
export const questionContext = (prompt: PromptMenu): string[] => prompt.context.filter(line => !QUESTION_TITLE.test(line))

const DAY = 86_400_000

export function keepsTurn(info: WorkTurnInfo | undefined, acceptsQuestions: boolean, at: number, now: number, checkedThrough = 0, seenFollowUp = false): boolean {
    if (at && now - at >= DAY) return false
    if (!info || info.unknown || !at) return !seenFollowUp
    if (!seenFollowUp) {
        if (info.lastHumanAt !== undefined && info.lastHumanAt > at - DAY) return true
        if (acceptsQuestions && info.asks) return true
    }
    const previous = Math.max(info.previousHumanTurnAt ?? 0, acceptsQuestions ? info.previousAskAt ?? 0 : 0)
    return previous > checkedThrough && now - previous < DAY
}

/** What a finished turn came after, when it was not the person's own message. */
export function turnSource(info: WorkTurnInfo | undefined): string {
    const via = info?.via
    return via?.client?.toLowerCase() === 'autocron' ? 'Autocron' : via?.from || via?.client || (via ? 'API' : '')
}
