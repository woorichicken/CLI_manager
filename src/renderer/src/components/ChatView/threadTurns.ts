import type { ChatThread, ConversationSnapshot, ConversationTurn } from '../../../../shared/conversation'
import { cutQuote } from '../../../../shared/replyTo'
import { turnSegments } from './workBlocks'

/**
 * Native forks copy their parent's turns with the original timestamps, including replies after the
 * anchor. Show only turns written since the relation opened. Undated or invalid times stay hidden:
 * their origin is unknown, so showing them could repeat inherited parent content in the thread.
 */
export function turnsAfterFork(turns: ConversationTurn[], forkedAt: number): ConversationTurn[] {
    if (!Number.isFinite(forkedAt)) return []
    return turns.filter((turn) => turn.ts !== null && Date.parse(turn.ts) >= forkedAt)
}

/**
 * Keep pagination while older child replies may remain beyond the loaded page. Once the page reaches
 * a dated pre-fork turn, the older prefix is copied parent history and needs no thread pagination.
 * Unknown times cannot establish that boundary, so they must not hide potentially earlier replies.
 */
export function hasEarlierThreadReplies(snapshot: ConversationSnapshot, forkedAt: number): boolean {
    return Number.isFinite(forkedAt) && snapshot.totalTurns > snapshot.turns.length &&
        !snapshot.turns.some((turn) => turn.ts !== null && Date.parse(turn.ts) < forkedAt)
}

/** The tail «Reply in thread» puts on a new session's name (chatFork FORK_NAME_SUFFIX), and the one it used to put. */
const THREAD_NAME_TAIL = / · (?:thread|fork)$/

/**
 * A thread's name where the place already says «thread» (its panel's head, the Threads list — 8d1fe130): without
 * the « · thread» (or older « · fork») tail. The stored name is left as it is; a name that is only the tail stays.
 */
export function threadDisplayName(name: string): string {
    const shown = name.replace(THREAD_NAME_TAIL, '')
    return shown.trim() ? shown : name
}

type ReplySnapshot = Pick<ConversationSnapshot, 'turns' | 'totalTurns'> & Partial<Pick<ConversationSnapshot, 'agent' | 'truncated'>>

export function threadReplyIndex(snapshot: ReplySnapshot, thread: Pick<ChatThread, 'turnTs' | 'turnIndex'>): number {
    const { turns } = snapshot
    const matches = (turn: ConversationTurn | undefined): boolean => turn?.role === 'assistant' && turn.ts === thread.turnTs
    if (thread.turnIndex === undefined) return turns.findIndex(matches)
    if (!Number.isInteger(thread.turnIndex)) return -1

    const localIndex = thread.turnIndex - snapshot.totalTurns + turns.length
    if (matches(turns[localIndex])) return localIndex
    if (snapshot.agent !== 'claude' || snapshot.truncated !== false || snapshot.totalTurns !== turns.length ||
        !thread.turnTs || !Number.isFinite(Date.parse(thread.turnTs))) return -1

    const earlier = turns.findIndex(matches)
    return earlier >= 0 && earlier < localIndex && !turns.some((turn, index) => index > earlier && matches(turn)) ? earlier : -1
}

export function replyForThread(snapshot: ReplySnapshot, thread: Pick<ChatThread, 'turnTs' | 'turnIndex'>): ConversationTurn | undefined {
    return snapshot.turns[threadReplyIndex(snapshot, thread)]
}

export const ANSWER_LINK = /!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g

const QUOTE_MAX_LINES = 3
const QUOTE_MAX_CHARS = 240

/** A line of Markdown as it reads, without its marks. */
function plainLine(line: string): string {
    const code: string[] = []
    return line.replace(/`+([^`]+)`+/g, (_match, content: string) => {
        code.push(content)
        return `\u0000${code.length - 1}\u0000`
    })
        .replace(/^#{1,6}\s+/, '').replace(/\s+#+$/, '')
        .replace(/^(?:[-+*]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, '')
        .replace(/^>\s?/, '')
        .replace(ANSWER_LINK, '$1')
        .replace(/\*\*|__|~~/g, '')
        .replace(/(^|[\s(])([*_])(?=\S)(.+?\S|\S)\2(?=$|[\s).,!?:;])/g, '$1$3')
        .replace(/\u0000(\d+)\u0000/g, (_match, index: string) => code[Number(index)])
        .trim()
}

/** A short readable parent paragraph, rather than the answer's Markdown table or source code. */
export function threadQuote(answer: string): string {
    const paragraph: string[] = []
    let fence: { marker: string; length: number } | undefined
    let hasCode = false
    for (const raw of answer.split(/\r?\n/)) {
        const line = raw.trim()
        if (fence) {
            const closing = /^(?<marker>`{3,}|~{3,})\s*$/.exec(line)?.groups?.marker
            if (closing && closing[0] === fence.marker && closing.length >= fence.length) fence = undefined
            continue
        }
        const opening = /^(`{3,}|~{3,})/.exec(line)?.[1]
        if (opening) {
            hasCode = true
            fence = { marker: opening[0], length: opening.length }
            continue
        }
        if (!line) {
            if (paragraph.length > 0) break
            continue
        }
        if (line.startsWith('|') || /^(?:[-*_]\s*){3,}$/.test(line)) continue
        const plain = plainLine(line)
        if (plain) paragraph.push(plain)
    }
    if (paragraph.length === 0) return hasCode ? '(code)' : ''
    const text = paragraph.slice(0, QUOTE_MAX_LINES).join('\n')
    if (paragraph.length <= QUOTE_MAX_LINES && text.length <= QUOTE_MAX_CHARS) return text
    let cut = text.slice(0, QUOTE_MAX_CHARS - 1).trimEnd()
    // Avoid cutting an emoji's surrogate pair in half at the character limit.
    if (/[\uD800-\uDBFF]$/.test(cut)) cut = cut.slice(0, -1)
    return `${cut}…`
}

/** An answer as written, without the work between its parts. */
export function answerText(reply: ConversationTurn): string {
    return turnSegments(reply.parts).filter((segment) => segment.kind === 'answer')
        .flatMap((segment) => segment.parts.map((part) => part.text)).join('\n\n')
}

/** An answer's opening words, as they read: past its first paragraph, unlike `threadQuote`, and without its tables and code. */
export function answerOpening(answer: string, max: number): string {
    const lines: string[] = []
    let inCode = false
    for (const raw of answer.split(/\r?\n/)) {
        const line = raw.trim()
        if (/^(`{3,}|~{3,})/.test(line)) inCode = !inCode
        else if (!inCode && line && !line.startsWith('|') && !/^(?:[-*_]\s*){3,}$/.test(line)) lines.push(plainLine(line))
        if (lines.join('\n').length > max) break
    }
    return cutQuote(lines.join('\n') || answer, max)
}

/** The quote of one parent reply: the panel and the sidebar's Threads list both show this. */
export function replyQuote(reply: ConversationTurn): string {
    return threadQuote(answerText(reply))
}

/** A question needs the person's attention before another child's ongoing work. */
export function threadStatus(threads: ChatThread[]): ChatThread['status'] {
    if (threads.some((thread) => thread.status === 'waiting')) return 'waiting'
    return threads.some((thread) => thread.status === 'working') ? 'working' : 'idle'
}
