import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { ConversationSnapshot } from '../../../shared/conversation'
import { compactedAfterAnswer, lastWordsOf, TURNS_READ, WORK_TURN_LIMIT } from '../utils/lastWords'

export { LAST_WORDS_MAX, lastWordsOf } from '../utils/lastWords'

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
    const read = (limit: number): Promise<ConversationSnapshot | null> => window.api.getConversation(id, limit, { work: true })
    let snapshot = await read(TURNS_READ)
    if (snapshot?.turns.every(turn => turn.role === 'user') && snapshot.turns.some(turn => turn.parts[0]?.kind === 'compact')) {
        const further = await read(WORK_TURN_LIMIT)
        if (further && compactedAfterAnswer(further)) snapshot = further
    }
    if (!snapshot || snapshot.unavailable || snapshot.catchingUpWith) return { words: '' }
    const tail = snapshot.turns.at(-1)
    const compacted = compactedAfterAnswer(snapshot)
    if (tail?.role === 'user' && !compacted && !tail.done?.noReply && tail.via?.client !== 'notice') return { words: '' }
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
        checkSender({ id, turn, version, host })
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
const senderChecks = new Map<string, ReturnType<typeof setTimeout>>()

function checkSender(item: WordsWanted): void {
    const { id, host, turn, version } = item
    if (!host || !consumers.has(id) || readFor.get(id) !== version) return
    clearTimeout(senderChecks.get(id))
    senderChecks.delete(id)
    const current = lastWordsNow(id)
    if (current.turn !== turn || !current.work?.senderPending) return
    senderChecks.set(id, setTimeout(() => {
        senderChecks.delete(id)
        if (readFor.get(id) === version && !reading.has(id)) wantLastWords(item, true)
    }, COPY_RECHECK_MS))
}

export function requestLastWords(item: WordsWanted): () => void {
    const { id } = item
    consumers.set(id, (consumers.get(id) ?? 0) + 1)
    wantLastWords(item)
    if (!senderChecks.has(id)) checkSender(item)
    return () => {
        const remaining = (consumers.get(id) ?? 1) - 1
        if (remaining) {
            consumers.set(id, remaining)
            return
        }
        consumers.delete(id)
        if (!queue.has(id) && !senderChecks.has(id)) return
        queueMicrotask(() => {
            if (consumers.has(id)) return
            clearTimeout(senderChecks.get(id))
            senderChecks.delete(id)
            if (!queue.delete(id)) return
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
            if (current.turn === turn && current.words && !current.work?.unknown) wantLastWords({ id, turn, version, host }, true)
        }, COPY_RECHECK_MS)
        return () => clearTimeout(timer)
    }, [id, turn, version, finished, host])
    useEffect(() => {
        if (!finished || version === null || last.turn !== turn || last.words || (host && last.work?.unknown)) return
        const timer = setTimeout(() => {
            retry.current++
            wantLastWords({ id, turn, version, host }, true)
        }, Math.min(1000 * 2 ** retry.current, RETRY_MAX_MS))
        return () => clearTimeout(timer)
    }, [id, turn, version, finished, host, last])
    return last
}
