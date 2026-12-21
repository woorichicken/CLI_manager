import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { readFileSync } from 'fs'
import { gunzipSync } from 'zlib'
import { join } from 'path'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { rowsThroughInputBox, screenShowsBusy } from '../../src/main/screenLines'

/**
 * T452 — fb-1212 973275a9: a Chat message queued while Claude worked never went once the turn ended, while a
 * background agent still ran. Recorded with the real claude 2.1.345 (sonnet, a scratch folder, 2026-12-12 —
 * fixtures/claude-345/background-wait.jsonl.gz, user name masked at the same length): once the main turn ends the
 * screen reads `✻ Waiting for 1 background agent to finish` with no `esc to interrupt`, Stop fires, and a prompt
 * typed then is taken at once (the run typed one at 21.8 s: `Deciphering…` within 1.2 s, answered at 25 s). But
 * under the input box the agent panel ticks its timer every second and the title spins — the screen never went
 * 1.5 s without output, so the queue's quiet time never came.
 */

interface Chunk { t: number; b: string }

function recording(): { cols: number; rows: number; chunks: Chunk[] } {
    const lines = gunzipSync(readFileSync(join(__dirname, 'fixtures', 'claude-345', 'background-wait.jsonl.gz'))).toString('utf8').trim().split('\n')
    const meta = JSON.parse(lines[0]) as { cols: number; rows: number }
    return { cols: meta.cols, rows: meta.rows, chunks: lines.slice(1).map((line) => JSON.parse(line) as Chunk) }
}

const QUEUED_AT_MS = 8000
const WAITING = /Waiting for 1 background agent to finish/
const END_MS = 21_500
const STEP_MS = 250

test.describe('T452 a queued message goes while a background agent runs', () => {
    const realNow = Date.now
    test.afterEach(() => {
        Date.now = realNow
    })

    test('replayed 2.1.345: typed once the main turn is over, not while it worked', async () => {
        const { cols, rows, chunks } = recording()
        let clock = 0
        Date.now = () => clock

        const events = new EventEmitter()
        const terminals = { events, getSize: () => ({ cols, rows }), hasTerminal: () => true }
        const mirror = new TerminalMirror(terminals as never)
        events.emit('created', 's', cols, rows)
        let next = 0
        const playUntil = async (t: number): Promise<void> => {
            while (next < chunks.length && chunks[next].t <= t) {
                clock = chunks[next].t
                events.emit('output', 's', Buffer.from(chunks[next].b, 'base64').toString('utf8'))
                next++
            }
            clock = t
            await mirror.flush('s')
        }

        const typed: { text: string; at: number; screen: string[] }[] = []
        const deps: ConversationServiceDeps = {
            session: () => ({ cwd: '/w', cliSessionId: 'c1', cliToolName: 'claude' }),
            reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
            mirror,
            hasTerminal: () => true,
            writeInput: () => undefined,
            type: async (_id, text) => (typed.push({ text, at: clock, screen: mirror.screen('s') }), true),
            onChange: () => undefined,
            agentProcess: async () => '4242'
        }
        const conversations = new ConversationService(deps)
        const poll = (): Promise<void> => (conversations as unknown as { pollRound(): Promise<void> }).pollRound()

        await playUntil(QUEUED_AT_MS)
        expect(screenShowsBusy(mirror.screen('s'))).toBe(true)
        conversations.subscribe('s')
        expect(await conversations.send('s', 'queued while it worked')).toEqual({ status: 'queued' })

        let waitingFrom: number | null = null
        for (let t = QUEUED_AT_MS + STEP_MS; t <= END_MS && typed.length === 0; t += STEP_MS) {
            await playUntil(t)
            if (waitingFrom === null && WAITING.test(mirror.screen('s').join('\n'))) waitingFrom = t
            await poll()
        }

        expect(waitingFrom).not.toBeNull()
        expect(typed.map((item) => item.text)).toEqual(['queued while it worked'])
        expect(typed[0].at).toBeGreaterThanOrEqual(waitingFrom!)
        expect(screenShowsBusy(typed[0].screen)).toBe(false)
        expect(typed[0].screen.join('\n')).toMatch(WAITING)
    })

    test('the rows under the input box are left out of the queue\'s quiet time', () => {
        const box = ['⏺ LAUNCHED', '✻ Waiting for 1 background agent to finish', '─'.repeat(20), '❯ ', '─'.repeat(20)]
        const a = rowsThroughInputBox([...box, '  ◯ general-purpose  sleep  3s · ↓ 96.6k tokens'])
        const b = rowsThroughInputBox([...box, '  ◯ general-purpose  sleep  4s · ↓ 96.6k tokens'])
        expect(a).toEqual(box)
        expect(b).toEqual(a)
        expect(rowsThroughInputBox(['$ ls', 'a'])).toEqual(['$ ls', 'a'])
    })

    test('a dialog\'s rule is no input box: its rows stay in the quiet time (recorded screens)', () => {
        for (const name of ['claude-2.1.312-permission.txt', 'claude-2.1.336-review-no-question.txt', 'claude-2.1.319-plan-approval.txt']) {
            const rows = readFileSync(join(__dirname, 'fixtures', 'prompts', name), 'utf8').split('\n')
            expect(rowsThroughInputBox(rows), name).toEqual(rows)
        }
        const agyAsks = readFileSync(join(__dirname, 'fixtures', 'agy', 'agy-1.5.16-permission.txt'), 'utf8').split('\n')
        expect(rowsThroughInputBox(agyAsks)).toEqual(agyAsks)
    })
})
