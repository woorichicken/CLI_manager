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
    /** starred while it was the last answer, which the agent may have gone on writing */
    mayGrow?: true
    saidAt: string | null
    /** another session's name, when that session typed the message */
    from?: string
    preview: string
    /** the person's own line on it (e76ea1a2), its secrets masked */
    note?: string
    sessionId: string
    sessionName: string
    workspaceName: string
    /** the workspace its session was in; absent on a star made before this was kept */
    workspaceId?: string
    /** its session was a row of the session list when it closed. Absent: it was not, or nobody can tell */
    listedWhenClosed?: true
    cwd?: string
}

/** A star's note: one line, no longer than this. */
export const STAR_NOTE_MAX = 200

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
    /** what was on screen when its star was pressed */
    words: TurnWords
}

export type StarResult = { ok: true } | { ok: false; message: string }

export interface StarPick {
    starId: string
    sessionId: string
    first: StarredMessage
}

export type StarMoveResult = { ok: true; canUndo: boolean; first: StarredMessage } | { ok: false; message: string }

/**
 * Whether a star whose conversation is in no open session can be opened again. `closed`: ask the person. The rest say
 * why not — `no-record`: the agent's file is gone · `no-folder`: the folder it ran in is gone · `remote`: it ran on another machine.
 */
export type StarReach = 'closed' | 'no-record' | 'no-folder' | 'remote'

/** Why Chat could not go to a star in the open conversation: said before the part it reads, no longer there, hidden, or its record gone or unreadable. */
export type StarMiss = 'older' | 'missing' | 'hidden' | 'no-record' | 'unreadable'

/** `why`: it went away while the person was asked, so there is nothing to open any more. */
export type StarReopenResult = { ok: true; sessionId: string } | { ok: false; message: string; why?: Exclude<StarReach, 'closed'> }

const FNV_OFFSET = 0x811c9dc5
const FNV_PRIME = 0x01000193

export function textWords(words: string, previous?: TurnWords): TurnWords {
    let hash = previous?.hash ?? FNV_OFFSET
    for (let index = 0; index < words.length; index++) hash = Math.imul(hash ^ words.charCodeAt(index), FNV_PRIME)
    return { hash: hash >>> 0, length: (previous?.length ?? 0) + words.length }
}

function writtenWords(turn: ConversationTurn): string {
    return turn.parts.flatMap((part) => (part.kind === 'text' ? [part.text] : [])).join('\n\n')
}

const fingerprints = new WeakMap<ConversationTurn, TurnWords>()

export function wordsOf(turn: ConversationTurn): TurnWords {
    let words = fingerprints.get(turn)
    if (!words) {
        words = textWords(writtenWords(turn))
        fingerprints.set(turn, words)
    }
    return words
}

export function sameWords(a: TurnWords, b: TurnWords): boolean {
    return a.hash === b.hash && a.length === b.length
}

export function startsWithWords(turn: ConversationTurn, words: TurnWords): boolean {
    const written = writtenWords(turn)
    return written.length >= words.length && textWords(written.slice(0, words.length)).hash === words.hash
}

type StarAnchor = Pick<StarredMessage, 'role' | 'turnTs' | 'turnIndex' | 'words' | 'mayGrow'>

export interface ReadTurns {
    /** the last of the conversation's turns, oldest first */
    turns: ConversationTurn[]
    totalTurns: number
    /** the file's beginning was not read: a turn's place then changes from one start of the app to the next */
    truncated: boolean
}

/**
 * Where a star's message is among the turns read, or -1 — never the nearest one. Time and words must be the same, in one
 * turn only, with nothing left unread that could be it. Only an answer starred while it was the last may have gone on.
 */
export function findStarredTurn(star: StarAnchor, read: ReadTurns): number {
    const offset = read.totalTurns - read.turns.length
    const isAt = (turn: ConversationTurn | undefined): turn is ConversationTurn => turn !== undefined && turn.role === star.role && turn.ts === star.turnTs
    const matches = (turn: ConversationTurn) => sameWords(wordsOf(turn), star.words) || (turn.codexOriginalWords && sameWords(turn.codexOriginalWords, star.words))
    const own = star.turnIndex - offset
    const atOwn = read.turns[own]
    if (!read.truncated && isAt(atOwn) && (matches(atOwn) || (star.mayGrow && startsWithWords(atOwn, star.words)))) return own
    // an unread start leaves only the time to tell messages apart
    const mayMove = read.truncated ? star.turnTs !== null : offset === 0
    const same = mayMove ? read.turns.flatMap((turn, index) => (isAt(turn) && matches(turn) ? [index] : [])) : []
    if (same.length === 1) return same[0]
    if (same.length > 1) return same.includes(own) ? own : -1
    if (!star.mayGrow || !read.truncated) return -1
    const grown = mayMove ? read.turns.flatMap((turn, index) => (isAt(turn) && startsWithWords(turn, star.words) ? [index] : [])) : []
    return grown.length === 1 ? grown[0] : -1
}

/** Which conversation, and on which machine: a copy of its record elsewhere is another one. */
export interface ConversationPlace {
    conversationId: string
    remoteHost?: string
}

export function isSameConversation(a: ConversationPlace, b: ConversationPlace): boolean {
    return a.conversationId === b.conversationId && a.remoteHost === b.remoteHost
}

/** Two stars on one message: made, taken off and made again from two windows. */
export function isSameMessage(a: StarredMessage, b: StarredMessage): boolean {
    const sameWritten = sameWords(a.words, b.words) || a.mayGrow === true || b.mayGrow === true
    return isSameConversation(a, b) && a.turnIndex === b.turnIndex && a.turnTs === b.turnTs && a.role === b.role && sameWritten
}

/** The stars of one conversation by their turn's place in `read.turns`. */
export function starredTurns(stars: readonly StarredMessage[], place: ConversationPlace, read: ReadTurns): Map<number, string> {
    const marks = new Map<number, string>()
    for (const star of stars) {
        if (!isSameConversation(star, place)) continue
        const index = findStarredTurn(star, read)
        if (index >= 0) marks.set(index, star.id)
    }
    return marks
}

/** The conversation a session holds now, as its stars name it. */
export function conversationOf(session: { cliSessionId?: string; remote?: { host: string; conversation?: { id: string } } }): ConversationPlace | undefined {
    const { remote } = session
    if (remote) return remote.conversation && { conversationId: remote.conversation.id, remoteHost: remote.host }
    return session.cliSessionId ? { conversationId: session.cliSessionId } : undefined
}
