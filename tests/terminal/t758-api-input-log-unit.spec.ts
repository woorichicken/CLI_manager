import { test, expect } from '@playwright/test'
import { ApiInputLog, turnHashCount } from '../../src/main/ApiInputLog'
import { parseClaudeTranscript } from '../../src/main/transcript/claudeTranscript'
import { parseCodexTranscript } from '../../src/main/transcript/codexTranscript'
import { shownThreadTurnCount, turnShown, userTurnWords } from '../../src/renderer/src/components/ChatView/chatLib'
import { turnsAfterFork } from '../../src/renderer/src/components/ChatView/threadTurns'
import type { ConversationTurn } from '../../src/shared/conversation'

const base = Date.parse('2026-12-21T07:00:00.123Z')
const iso = (ms: number): string => new Date(ms).toISOString()
const user = (text: string, ts: string): ConversationTurn => ({ role: 'user', ts, parts: [{ kind: 'text', text }] })
const labels = (turns: ConversationTurn[]) => turns.map((turn) => turn.via?.kind ?? '-')

function pair(offset: number) {
    const at = base + offset
    const log = new ApiInputLog(null, () => at - 100)
    log.note('S', 'PING', { client: 'test' })
    const read = (session: string, turns: ConversationTurn[]) => log.mark(session, structuredClone(turns))
    return { log, read, at, ping: user('PING', iso(at)), pong: user('PONG', iso(at)) }
}

function parsedPair(offset: number) {
    const { log, read, at } = pair(offset)
    log.note('T', 'PING')
    const claude = parseClaudeTranscript(JSON.stringify({ type: 'user', timestamp: iso(at), message: { role: 'user', content: 'PING' } }))
    const codex = parseCodexTranscript(['PONG', 'PING'].map((message, i) => JSON.stringify({
        type: 'event_msg', timestamp: iso(at + i * 500), payload: { type: 'user_message', message, kind: 'plain' }
    })).join('\n'))
    expect(claude.map((turn) => turn.ts)).toEqual([iso(at)])
    expect(codex.map((turn) => turn.ts)).toEqual([iso(at), iso(at + 500)])
    return { read, claude, codex }
}

test.describe('T758 API input attribution for equal-length messages', () => {
    test('cold-api-first', () => {
        const { read, ping, pong } = pair(0)
        expect(labels(read('S', [ping, pong]))).toEqual(['api', '-'])
    })

    test('no-entry', () => {
        const { read, ping, pong } = pair(1)
        read('S', [ping, pong])
        expect(labels(read('T', [pong]))).toEqual(['-'])
    })

    test('warm-human-only', () => {
        const { read, ping, pong } = pair(2)
        read('S', [ping, pong])
        expect(labels(read('S', [pong]))).toEqual(['-'])
    })

    test('warm-human-first', () => {
        const { read, ping, pong } = pair(3)
        read('S', [ping, pong])
        read('S', [pong])
        const marked = read('S', [pong, ping])
        expect(labels(marked)).toEqual(['-', 'api'])
        const mine = marked.filter((turn, i) => turnShown(turn, i, { onlyMine: true, hideAgents: false, hideBySettings: false }))
        expect(mine.map(userTurnWords)).toEqual(['PONG'])
    })

    test('cold-human-first', () => {
        const { read, ping, pong } = pair(10)
        expect(labels(read('S', [pong, ping]))).toEqual(['-', 'api'])
    })

    test('one-ms-apart', () => {
        const { read, at, ping } = pair(20)
        expect(labels(read('S', [user('PONG', iso(at + 1)), ping]))).toEqual(['-', 'api'])
    })

    test('same-ms-other-format', () => {
        const { read, at, ping } = pair(22)
        read('S', [user('PONG', iso(at + 1)), ping])
        const other = iso(at).replace('Z', '+00:00')
        expect(Date.parse(other)).toBe(at)
        expect(labels(read('S', [user('PONG', other), ping]))).toEqual(['-', 'api'])
    })

    test('other-session-prime', () => {
        const { log, read, ping } = pair(30)
        log.note('T', 'unrelated')
        expect(labels(read('T', [ping]))).toEqual(['-'])
    })

    test('other-session-effect', () => {
        const { log, read, ping, pong } = pair(31)
        log.note('T', 'unrelated')
        read('T', [ping])
        expect(labels(read('S', [pong, ping]))).toEqual(['-', 'api'])
    })

    test('claude', () => {
        const { read, claude } = parsedPair(40)
        expect(labels(read('T', claude))).toEqual(['api'])
    })

    test('codex after Claude read the same timestamp', () => {
        const { read, claude, codex } = parsedPair(41)
        read('T', claude)
        expect(labels(read('S', codex))).toEqual(['-', 'api'])
    })

    test('a parent read cannot turn a stopped child prompt into a visible API reply', () => {
        const { log, read, at, ping, pong } = pair(50)
        log.note('parent', 'PING')
        read('parent', [ping])
        const child = read('S', [pong, user('PING', iso(at + 500))])
        expect(shownThreadTurnCount(turnsAfterFork(child, at), true)).toBe(1)
    })

    test('long pastes match on every read without occupying the short message cache', () => {
        const at = base + 60
        const log = new ApiInputLog(null, () => at)
        const prefix = 'line\n'.repeat(1000)
        log.note('S', prefix + 'PING')
        const turns = ['PONG', 'PING'].map((word) => user(prefix + word, iso(at)))
        for (let i = 0; i < 2; i++) {
            const before = turnHashCount()
            expect(labels(log.mark('S', structuredClone(turns)))).toEqual(['-', 'api'])
            expect(turnHashCount() - before).toBe(turns.length)
        }
    })
})
