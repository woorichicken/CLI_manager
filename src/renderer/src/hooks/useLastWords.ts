import { useEffect, useSyncExternalStore } from 'react'
import type { ConversationSnapshot } from '../../../shared/conversation'

/** The turns read for one line: an answer can be followed by a notice turn with no words of the agent's. */
const TURNS_READ = 3
export const LAST_WORDS_MAX = 240

/** The agent's last words as one line: the last paragraph of its last answer, where a question in plain words is. */
export function lastWordsOf(snapshot: Pick<ConversationSnapshot, 'turns'> | null): string {
    for (const turn of [...(snapshot?.turns ?? [])].reverse()) {
        if (turn.role !== 'assistant') continue
        const said = turn.parts.flatMap(part => (part.kind === 'text' && !part.error && part.phase !== 'commentary' && part.text.trim() ? [part.text] : []))
        const last = said.at(-1)
        if (!last) continue
        const paragraphs = last.split(/\n{2,}/).map(plainLine).filter(Boolean)
        return (paragraphs.at(-1) ?? '').slice(0, LAST_WORDS_MAX)
    }
    return ''
}

function plainLine(paragraph: string): string {
    return paragraph
        .replace(/^```.*$/gm, '')
        .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/^\s*(?:#{1,6}|[-*>]|\d+\.)\s+/gm, '')
        .replace(/(\*\*|__|`)/g, '')
        .replace(/\s+/g, ' ')
        .trim()
}

interface WordsWanted {
    id: string
    turn: string
    version: string
}

export interface LastWords {
    words: string
    /** the turn they were read for; a read that failed or took too long has no words */
    turn: string | null
}

const NOTHING_READ: LastWords = { words: '', turn: null }
/** For one read, and for a row from when it begins to wait, its place in the queue included. */
const WAIT_LIMIT_MS = 10_000

const known = new Map<string, LastWords>()
const readFor = new Map<string, string>()
/** the turn each session's words are wanted for, and the end of its wait */
const waits = new Map<string, { turn: string; limit: ReturnType<typeof setTimeout> }>()
const listeners = new Set<() => void>()
let queue: WordsWanted[] = []
let reading = false

async function readWords(id: string): Promise<string> {
    let limit: ReturnType<typeof setTimeout> | undefined
    const tooLong = new Promise<never>((_resolve, reject) => { limit = setTimeout(() => reject(new Error('no answer')), WAIT_LIMIT_MS) })
    try {
        return lastWordsOf(await Promise.race([window.api.getConversation(id, TURNS_READ), tooLong]))
    } finally {
        clearTimeout(limit)
    }
}

function settle(id: string, turn: string, words: string): void {
    const wait = waits.get(id)
    // an earlier turn's read that came back late
    if (wait?.turn !== turn) return
    clearTimeout(wait.limit)
    known.set(id, { words, turn })
    for (const listener of listeners) listener()
}

async function drain(): Promise<void> {
    if (reading) return
    reading = true
    try {
        for (let next = queue.shift(); next; next = queue.shift()) {
            const { id, turn, version } = next
            try {
                settle(id, turn, await readWords(id))
            } catch {
                if (readFor.get(id) === version) readFor.delete(id)
                settle(id, turn, '')
            }
        }
    } finally {
        reading = false
    }
}

/** Asked again before its read began, a session keeps its place in the queue. */
export function wantLastWords(wanted: WordsWanted): void {
    const { id, turn, version } = wanted
    if (readFor.get(id) === version) return
    readFor.set(id, version)
    if (waits.get(id)?.turn !== turn) {
        clearTimeout(waits.get(id)?.limit)
        waits.set(id, { turn, limit: setTimeout(() => settle(id, turn, ''), WAIT_LIMIT_MS) })
    }
    queue = queue.some(one => one.id === id) ? queue.map(one => (one.id === id ? wanted : one)) : [...queue, wanted]
    void drain()
}

export const lastWordsNow = (id: string): LastWords => known.get(id) ?? NOTHING_READ

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
}

/**
 * The last words of one agent session, for a row on screen. Conversations are read one at a time, and again only when
 * `version` changes; null reads nothing and keeps what is known. Until `turn`'s read is back these are an earlier turn's.
 */
export function useLastWords(id: string, turn: string, version: string | null): LastWords {
    useEffect(() => {
        if (version !== null) wantLastWords({ id, turn, version })
    }, [id, turn, version])
    return useSyncExternalStore(subscribe, () => lastWordsNow(id))
}
