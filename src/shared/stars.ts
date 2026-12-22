import type { ChatAgent, ConversationTurn } from './conversation'

/** One starred message: where it was said, and what the list shows of it. The kept words are asked for on their own. */
export interface StarredMessage {
    id: string
    starredAt: number
    agent: ChatAgent
    conversationId: string
    remoteHost?: string
    role: ConversationTurn['role']
    turnTs: string | null
    /** its place among the turns read when it was starred; a conversation read only in part numbers them differently later */
    turnIndex: number
    words: TurnWords
    saidAt: string | null
    /** another session's name, when that session typed the message */
    from?: string
    preview: string
    sessionId: string
    sessionName: string
    workspaceName: string
    cwd?: string
}

/** Tells a turn's words from another's without keeping them. `length`: a turn still being written only grows. */
export interface TurnWords {
    hash: number
    length: number
}

export interface StarTurnRef {
    conversationId: string
    turnIndex: number
    turnTs: string | null
    role: ConversationTurn['role']
}

export type StarResult = { ok: true } | { ok: false; message: string }

/**
 * Whether a star whose conversation is in no open session can be opened again. `closed`: ask the person. The rest say
 * why not — `no-record`: the agent's file is gone · `no-folder`: the folder it ran in is gone · `remote`: it ran on another machine.
 */
export type StarReach = 'closed' | 'no-record' | 'no-folder' | 'remote'

/** Why Chat could not go to a star in the open conversation: said before the part it reads, no longer there, hidden, or its record gone or unreadable. */
export type StarMiss = 'older' | 'missing' | 'hidden' | 'no-record' | 'unreadable'

export type StarReopenResult = { ok: true; sessionId: string } | { ok: false; message: string }

const FNV_OFFSET = 0x811c9dc5
const FNV_PRIME = 0x01000193

function hashWords(words: string): number {
    let hash = FNV_OFFSET
    for (let index = 0; index < words.length; index++) hash = Math.imul(hash ^ words.charCodeAt(index), FNV_PRIME)
    return hash >>> 0
}

function writtenWords(turn: ConversationTurn): string {
    return turn.parts.flatMap((part) => (part.kind === 'text' ? [part.text] : [])).join('\n\n')
}

export function wordsOf(turn: ConversationTurn): TurnWords {
    const words = writtenWords(turn)
    return { hash: hashWords(words), length: words.length }
}

function hasWords(turn: ConversationTurn, words: TurnWords): boolean {
    const written = writtenWords(turn)
    return written.length >= words.length && hashWords(written.slice(0, words.length)) === words.hash
}

type StarAnchor = Pick<StarredMessage, 'role' | 'turnTs' | 'turnIndex' | 'words'>

export interface ReadTurns {
    /** the last of the conversation's turns, oldest first */
    turns: ConversationTurn[]
    totalTurns: number
    /** the file's beginning was not read */
    truncated: boolean
}

/**
 * Where a star's message is among the turns read, or -1. Time and words must both fit; when several turns do, or the
 * turn has no time, only its own place decides — never the nearest one.
 */
export function findStarredTurn(star: StarAnchor, read: ReadTurns): number {
    const offset = read.totalTurns - read.turns.length
    const fits = (turn: ConversationTurn | undefined): boolean => turn !== undefined && turn.role === star.role && turn.ts === star.turnTs && hasWords(turn, star.words)
    const own = star.turnIndex - offset
    if (star.turnTs === null) {
        if (fits(read.turns[own])) return own
        if (read.truncated || offset > 0) return -1
    }
    const found = read.turns.flatMap((turn, index) => (fits(turn) ? [index] : []))
    if (found.length === 1) return found[0]
    return found.includes(own) ? own : -1
}

/** The stars of one conversation by their turn's place in `read.turns`. */
export function starredTurns(stars: readonly StarredMessage[], conversationId: string | undefined, read: ReadTurns): Map<number, string> {
    const marks = new Map<number, string>()
    if (!conversationId) return marks
    for (const star of stars) {
        if (star.conversationId !== conversationId) continue
        const index = findStarredTurn(star, read)
        if (index >= 0) marks.set(index, star.id)
    }
    return marks
}

/** The conversation a session holds now, as its stars name it. */
export function sessionConversationId(session: { cliSessionId?: string; remote?: { conversation?: { id: string } } }): string | undefined {
    return session.remote ? session.remote.conversation?.id : session.cliSessionId
}
