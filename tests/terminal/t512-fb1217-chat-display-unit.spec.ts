import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import path from 'path'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { SessionScreenStatusPoller } from '../../src/main/SessionScreenStatus'
import { screenRetry, screenShowsBusy } from '../../src/main/screenLines'
import { retryWords, type ConversationTurn } from '../../src/shared/conversation'
import { onlyLeftOutTurns, stoppedPromptTurns, turnsFilteredOut, type TurnFilters } from '../../src/renderer/src/components/ChatView/chatLib'
import type { SessionScreenStatusMessage } from '../../src/shared/types'

/**
 * T512 — fb-1217 W2 (Chat display and state), without Electron.
 *  - b9d3e230: an agent retrying a request it cannot get through (Claude Code 2.1.351 · Codex 0.177.3 recorded screens,
 *    fixtures/retry) reads as a retry from the row above its input box — the same words quoted higher up, or with the
 *    turn over, do not; the sidebar poller ships it with the working state and says when the attempt changes, not
 *    every second.
 *  - found-defects 12-07: a chat whose every turn is a prompt Stop ended before an answer is a chat with no
 *    conversation yet; a filter that hides turns is still the filter notice (T388).
 */

const FIXTURES = path.join(__dirname, 'fixtures', 'retry')
const read = (name: string): string[] => fs.readFileSync(path.join(FIXTURES, name), 'utf8').replace(/\s+$/, '').split('\n')
const RULE = '─'.repeat(110)

function fakeTerminals() {
    return { events: new EventEmitter(), getSize: () => ({ cols: 120, rows: 30 }), hasTerminal: () => true }
}

async function mirrorShowing(rows: string[]): Promise<TerminalMirror> {
    const terminals = fakeTerminals()
    const mirror = new TerminalMirror(terminals as never)
    terminals.events.emit('created', 's1', 120, 30)
    terminals.events.emit('output', 's1', rows.join('\r\n'))
    await mirror.flush('s1')
    return mirror
}

test.describe('T512 retry rows (b9d3e230)', () => {
    test('Claude Code 2.1.351 retrying: reason and attempt from the spinner row, no countdown', () => {
        const rows = read('claude-2.1.351-retrying.txt')
        expect(screenShowsBusy(rows)).toBe(true)
        const retry = screenRetry(rows)
        expect(retry).toEqual({ reason: "Can't reach the API server — check your internet or DNS (ENOTFOUND)", attempt: 6, of: 10 })
        expect(retryWords(retry!)).toBe("Retrying 6/10 — Can't reach the API server — check your internet or DNS (ENOTFOUND)")
        const later = rows.map((row) => row.replace('retrying in 18s · attempt 6/10', 'retrying in 3s · attempt 6/10'))
        expect(screenRetry(later)).toEqual(retry)
    })

    test('Codex 0.177.3 reconnecting: the reason from the row under it, no attempt it does not print', () => {
        const rows = read('codex-0.177.3-reconnecting.txt')
        expect(screenShowsBusy(rows)).toBe(true)
        expect(screenRetry(rows)).toEqual({ reason: 'Connection failed: error sending request' })
        const counted = rows.map((row) => row.replace('• Reconnecting... waiting for network (21s • esc to interrupt)', '• Reconnecting... 2/5 (4s • esc to interrupt)'))
        const noDetail = counted.filter((row) => !row.includes('└'))
        expect(screenRetry(noDetail)).toEqual({ reason: 'Reconnecting', attempt: 2, of: 5 })
    })

    test('a narrow pane wraps the row (Claude 2.1.351 at 70 columns) and a long Codex reason: still the same retry', async () => {
        const narrow = read('claude-2.1.351-retrying-70.txt')
        expect(screenRetry(narrow)).toEqual({ reason: "Can't reach the API server — check your internet or DNS (ENOTFOUND)", attempt: 6, of: 10 })
        const codex = read('codex-0.177.3-reconnecting.txt').flatMap((row) =>
            row.includes('└ Connection failed') ? ['  └ Connection failed: error sending request for url', '    (http://api.example.invalid/v1/responses)'] : [row]
        )
        expect(screenRetry(codex)).toEqual({ reason: 'Connection failed: error sending request for url (http://api.example.invalid/v1/responses)' })
        const quotedWrapped = ['⏺ It printed this while it retried:', "  ✻ Can't reach the API server — check your internet or DNS (ENOTFOUND)", '  · retrying in 15s · attempt 6/10', '', '✻ Thinking… (4s · esc to interrupt)', '', RULE, '❯ ', RULE]
        expect(screenRetry(quotedWrapped)).toBeNull()
        const terminals = { events: new EventEmitter(), getSize: () => ({ cols: 70, rows: 30 }), hasTerminal: () => true }
        const mirror = new TerminalMirror(terminals as never)
        terminals.events.emit('created', 's1', 70, 30)
        terminals.events.emit('output', 's1', narrow.join('\r\n'))
        await mirror.flush('s1')
        expect(mirror.screenStatus('s1').retry).toEqual({ reason: "Can't reach the API server — check your internet or DNS (ENOTFOUND)", attempt: 6, of: 10 })
    })

    test('the turn that ended on the error is no retry: Claude prints its API Error over an idle box', () => {
        const rows = read('claude-2.1.351-retry-failed.txt')
        expect(screenShowsBusy(rows)).toBe(false)
        expect(screenRetry(rows)).toBeNull()
    })

    test('the retry row quoted in an answer is no retry: not the row above the box, or no box under it', () => {
        const quoted = "✻ Can't reach the API server — check your internet or DNS (ENOTFOUND) · retrying in 18s · attempt 6/10"
        expect(screenRetry([quoted, '⏺ That row is what Claude prints while it retries.', '', RULE, '❯ ', RULE])).toBeNull()
        expect(screenRetry(['⏺ It printed:', `  ${quoted}`, '', '✻ Thinking… (4s · esc to interrupt)', '', RULE, '❯ ', RULE])).toBeNull()
        expect(screenRetry([quoted])).toBeNull()
        expect(screenRetry(['  └ Connection failed: error sending request', '', RULE, '› ', RULE])).toBeNull()
    })

    test('the mirror says retry only while the screen is busy', async () => {
        const retrying = await mirrorShowing(read('claude-2.1.351-retrying.txt'))
        expect(retrying.screenStatus('s1')).toEqual({ busy: true, question: null, retry: { reason: "Can't reach the API server — check your internet or DNS (ENOTFOUND)", attempt: 6, of: 10 } })
        const failed = await mirrorShowing(read('claude-2.1.351-retry-failed.txt'))
        expect(failed.screenStatus('s1').retry).toBeUndefined()
        const working = await mirrorShowing(['✻ Thinking… (4s · esc to interrupt)', '', RULE, '❯ ', RULE])
        expect(working.screenStatus('s1')).toEqual({ busy: true, question: null })
    })

    test('the poller ships the retry with the working state, and again only when the attempt changes', () => {
        const screens = new Map<string, { busy: boolean; question: string | null; retry?: { reason: string; attempt?: number; of?: number } }>()
        screens.set('r', { busy: true, question: null, retry: { reason: 'Connection failed', attempt: 2, of: 10 } })
        let now = 10_000
        const sent: SessionScreenStatusMessage[] = []
        const poller = new SessionScreenStatusPoller({
            mirror: {
                ids: () => [...screens.keys()],
                hasExited: () => false,
                lastOutputAt: () => now,
                screenStatus: (id: string) => screens.get(id)!
            },
            hookStatus: () => null,
            publish: (m) => sent.push(m),
            now: () => now
        })
        expect(poller.tick()).toEqual([{ sessionId: 'r', state: 'working', retry: 'Retrying 2/10 — Connection failed' }])
        now += 1000
        expect(poller.tick()).toEqual([])
        screens.set('r', { busy: true, question: null, retry: { reason: 'Connection failed', attempt: 3, of: 10 } })
        now += 1000
        expect(poller.tick()).toEqual([{ sessionId: 'r', state: 'working', retry: 'Retrying 3/10 — Connection failed' }])
        screens.set('r', { busy: true, question: null })
        now += 1000
        expect(poller.tick()).toEqual([{ sessionId: 'r', state: 'working' }])
    })
})

function userTurn(text: string, ts: string): ConversationTurn {
    return { role: 'user', ts, parts: [{ kind: 'text', text }] } as ConversationTurn
}
function interrupted(ts: string): ConversationTurn {
    return { role: 'user', ts, parts: [{ kind: 'text', text: '[Request interrupted by user]' }] } as ConversationTurn
}
function answer(text: string, ts: string): ConversationTurn {
    return { role: 'assistant', ts, parts: [{ kind: 'text', text }] } as ConversationTurn
}
const FILTERS_OFF: TurnFilters = { onlyMine: false, hideAgents: false, hideBySettings: false }

test.describe('T512 a chat of Stop\'s prompts only (found-defects 12-07)', () => {
    test('every turn is a prompt Stop ended before an answer: nothing left, so the chat has no conversation yet', () => {
        const turns = [userTurn('first try', '2026-12-17T01:00:00Z'), interrupted('2026-12-17T01:00:01Z'), userTurn('second try', '2026-12-17T01:00:05Z'), interrupted('2026-12-17T01:00:06Z'), userTurn('third', '2026-12-17T01:00:10Z')]
        const stopped = stoppedPromptTurns(turns)
        const hiddenTurns = new Set<number>([...stopped, 4])
        const filters = { ...FILTERS_OFF, hiddenTurns }
        expect(onlyLeftOutTurns(turns, filters)).toBe(true)
        expect(turnsFilteredOut(turns, filters)).toBeNull()
        expect(onlyLeftOutTurns(turns, { ...filters, onlyMine: true })).toBe(true)
    })

    test('a turn the chips hide is the filter notice\'s, not «no conversation yet»; an empty chat is neither', () => {
        const turns = [userTurn('hello', '2026-12-17T01:00:00Z'), answer('hi', '2026-12-17T01:00:02Z')]
        expect(onlyLeftOutTurns(turns, FILTERS_OFF)).toBe(false)
        expect(onlyLeftOutTurns(turns, { ...FILTERS_OFF, onlyMine: true })).toBe(false)
        expect(onlyLeftOutTurns([], FILTERS_OFF)).toBe(false)
    })
})
