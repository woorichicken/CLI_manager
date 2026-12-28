import type { ChatPreferences, ConversationTurn } from '../../../../shared/conversation'
import { messageMatcher, type MessageDecision, type MessageKind } from '../../../../shared/chatVisibility'
import { splitReply } from '../../../../shared/replyTo'
import { turnShown, userTurnWords, type TurnFilters } from './chatLib'

export interface MessageRow {
    index: number
    turn: ConversationTurn
    decision: MessageDecision
    reply: boolean
}

function source(turn: ConversationTurn): MessageKind | undefined {
    const client = turn.via?.client
    if (client === 'notice' || client === 'finished' || client === 'autocron') return client
    return turn.via ? 'other' : undefined
}

const splitTurns = new WeakMap<ConversationTurn, ConversationTurn[]>()

function piecesOf(turn: ConversationTurn): ConversationTurn[] | undefined {
    const cached = splitTurns.get(turn)
    if (cached) return cached
    const { parts } = turn
    let pieces: ConversationTurn[] | undefined
    let start = 0
    for (let at = 0; at < parts.length; at++) {
        const part = parts[at]
        if (part.kind !== 'hook' && part.kind !== 'task_result') continue
        if (parts.length === 1) return [turn]
        pieces ??= []
        if (start < at) pieces.push({ ...turn, parts: parts.slice(start, at) })
        pieces.push({ ...turn, parts: [part] })
        start = at + 1
    }
    if (!pieces) return undefined
    if (start < parts.length) pieces.push({ ...turn, parts: parts.slice(start) })
    splitTurns.set(turn, pieces)
    return pieces
}

export function messageRows(turns: ConversationTurn[], preferences: ChatPreferences): MessageRow[][] {
    const match = messageMatcher(preferences)
    let reply: MessageDecision | undefined
    return turns.map((turn, index) => {
        const words = turn.role === 'user' ? userTurnWords(turn) : ''
        const prompt = !!words.trim()
        const decision = prompt ? match(splitReply(words).words, source(turn)) : reply ?? match('', source(turn))
        if (prompt) reply = decision
        const base = { index, turn, decision, reply: !prompt && !!reply && decision.action !== 'show' }
        const pieces = piecesOf(turn)
        if (!pieces) return [base]
        return pieces.map(piece => {
            const part = piece.parts[0]
            if (part.kind !== 'hook' && part.kind !== 'task_result') return { ...base, turn: piece }
            const own = part.kind === 'hook' ? match(part.text, 'hook') : match('', 'taskResult')
            return { index, turn: piece, decision: own, reply: false }
        })
    })
}

export function groupRows(rows: MessageRow[][], filters: TurnFilters): MessageRow[][] {
    const groups: MessageRow[][] = []
    let hidden: MessageRow[] | undefined
    for (const parts of rows) {
        for (const row of parts) {
            if (!turnShown(row.turn, row.index, filters)) {
                hidden = undefined
            } else if (row.decision.action === 'hide') {
                if (!hidden) groups.push(hidden = [])
                hidden.push(row)
            } else {
                hidden = undefined
                groups.push([row])
            }
        }
    }
    return groups
}

const nouns: Record<MessageKind, string> = {
    notice: 'notice', hook: 'hook', other: 'API message', finished: 'session update', autocron: 'Autocron message', taskResult: 'subagent result'
}

export function hiddenSummary(group: MessageRow[]): string {
    const counts = new Map<string, number>()
    for (const { decision: { kind, rule }, reply } of group) {
        const noun = reply ? 'reply' : rule ? '“' + rule.name + '”' : kind ? nouns[kind] : 'message'
        counts.set(noun, (counts.get(noun) ?? 0) + 1)
    }
    return Array.from(counts, ([noun, n]) => n + ' ' + (n === 1 || noun.endsWith('”') ? noun : noun === 'reply' ? 'replies' : noun + 's')).join(', ')
}
