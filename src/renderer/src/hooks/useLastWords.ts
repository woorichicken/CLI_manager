import { useEffect, useRef, useSyncExternalStore } from 'react'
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
        const paragraph = paragraphs.at(-1) ?? ''
        if (paragraph.length > 80 && /[?？]$/.test(paragraph)) {
            const question = paragraph.split(/(?<=[.!?。！？])\s+/).at(-1)
            if (question) return question.slice(0, LAST_WORDS_MAX)
        }
        return paragraph.slice(0, LAST_WORDS_MAX)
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
    host?: string
}

export interface LastWords {
    words: string
    work?: ConversationSnapshot['work']
    /** the turn they were read for; a read that failed or took too long has no words */
    turn: string | null
}

const NOTHING_READ: LastWords = { words: '', turn: null }
const WAIT_LIMIT_MS = 10_000
const COPY_RECHECK_MS = 5_000
const RETRY_MAX_MS = 30_000

const known = new Map<string, LastWords>()
const readFor = new Map<string, string>()
/** the turn each session's words are wanted for, and the end of its wait */
const waits = new Map<string, { turn: string; limit: ReturnType<typeof setTimeout> }>()
const listeners = new Set<() => void>()
const MAX_READS = 4
const queue = new Map<string, WordsWanted>()
const reading = new Map<string, string | undefined>()
let scheduled = false

type Reading = Omit<LastWords, 'turn'>

async function readWords(id: string): Promise<Reading> {
    const snapshot = await window.api.getConversation(id, TURNS_READ, { work: true })
    if (!snapshot || snapshot.unavailable || snapshot.catchingUpWith) return { words: '' }
    const tail = snapshot.turns.at(-1)
    if (tail?.role === 'user' && !tail.done?.noReply && tail.via?.client !== 'notice') return { words: '' }
    return { words: lastWordsOf(snapshot), ...(snapshot.work && { work: snapshot.work }) }
}

function settle(id: string, turn: string, result: Reading): void {
    const wait = waits.get(id)
    // an earlier turn's read that came back late
    if (wait?.turn !== turn) return
    clearTimeout(wait.limit)
    known.set(id, { ...result, turn })
    for (const listener of listeners) listener()
}

function beginWait(id: string, turn: string): void {
    if (waits.get(id)?.turn !== turn) {
        clearTimeout(waits.get(id)?.limit)
        waits.set(id, { turn, limit: setTimeout(() => settle(id, turn, { words: '' }), WAIT_LIMIT_MS) })
    }
}

function nextRead(): WordsWanted | undefined {
    const busy = new Map<string | undefined, number>()
    for (const host of reading.values()) busy.set(host, (busy.get(host) ?? 0) + 1)
    let next: WordsWanted | undefined
    for (const item of queue.values()) {
        if (reading.has(item.id)) continue
        if (!busy.has(item.host)) return item
        if (!next || busy.get(item.host)! < busy.get(next.host)!) next = item
    }
    return next
}

async function read({ id, turn, version, host }: WordsWanted): Promise<void> {
    queue.delete(id)
    reading.set(id, host)
    try {
        settle(id, turn, await readWords(id))
    } catch {
        if (readFor.get(id) === version) readFor.delete(id)
        settle(id, turn, { words: '' })
    } finally {
        reading.delete(id)
        drain()
    }
}

function drain(): void {
    while (reading.size < MAX_READS && queue.size) {
        const next = nextRead()
        if (!next) break
        void read(next)
    }
}

/** Asked again before its read began, a session keeps its place in the queue. */
export function wantLastWords(wanted: WordsWanted, refresh = false): void {
    const { id, turn, version } = wanted
    if (!refresh && readFor.get(id) === version) return
    readFor.set(id, version)
    beginWait(id, turn)
    queue.set(id, wanted)
    if (!scheduled && reading.size < MAX_READS) {
        scheduled = true
        queueMicrotask(() => {
            scheduled = false
            drain()
        })
    }
}

export const lastWordsNow = (id: string): LastWords => known.get(id) ?? NOTHING_READ

export function subscribeLastWords(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
}

const consumers = new Map<string, number>()

export function requestLastWords(item: WordsWanted): () => void {
    const { id } = item
    consumers.set(id, (consumers.get(id) ?? 0) + 1)
    wantLastWords(item)
    return () => {
        const remaining = (consumers.get(id) ?? 1) - 1
        if (remaining) {
            consumers.set(id, remaining)
            return
        }
        consumers.delete(id)
        if (!queue.has(id)) return
        queueMicrotask(() => {
            if (consumers.has(id) || !queue.delete(id)) return
            readFor.delete(id)
            if (!reading.has(id)) {
                clearTimeout(waits.get(id)?.limit)
                waits.delete(id)
            }
        })
    }
}

export function useLastWords(id: string, turn: string, version: string | null, finished = false, host?: string): LastWords {
    useEffect(() => {
        if (version !== null) return requestLastWords({ id, turn, version, host })
    }, [id, turn, version, host])
    const last = useSyncExternalStore(subscribeLastWords, () => lastWordsNow(id))
    const retry = useRef(0)
    useEffect(() => {
        retry.current = 0
        if (!finished || !host || version === null) return
        const timer = setTimeout(() => {
            const current = lastWordsNow(id)
            if (current.turn === turn && current.words) wantLastWords({ id, turn, version, host }, true)
        }, COPY_RECHECK_MS)
        return () => clearTimeout(timer)
    }, [id, turn, version, finished, host])
    useEffect(() => {
        if (!finished || version === null || last.turn !== turn || last.words) return
        const timer = setTimeout(() => {
            retry.current++
            wantLastWords({ id, turn, version, host }, true)
        }, Math.min(1000 * 2 ** retry.current, RETRY_MAX_MS))
        return () => clearTimeout(timer)
    }, [id, turn, version, finished, host, last])
    return last
}
