import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { AgentStatusResolver } from '../../src/main/AgentStatusResolver'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { ApiErrorTails } from '../../src/main/transcript/apiError'
import type { AgentEventKind } from '../../src/shared/types'

/**
 * T2259 — with the app's hooks on, a turn that failed on the weekly usage limit read `busy` for as long as the window
 * Claude Code opened over its input stood there, and `/wait` ran out of time. Claude Code 2.1.358 calls StopFailure for
 * a failed turn, never Stop. The windows are its own screens (fixtures/claude-358, drawn for a local server's 429).
 */
test.describe.configure({ mode: 'parallel' })

const recorded = (name: string): string[] => readFileSync(join(__dirname, `fixtures/claude-358/${name}.txt`), 'utf8').trimEnd().split('\n')
const WINDOW = recorded('limit-window-120')
const PROMPT = { type: 'user', message: { role: 'user', content: 'go' } }
const TURN_STARTED = Date.now() - 60_000
const failedAt = (ms: number): object => ({ type: 'assistant', timestamp: new Date(ms).toISOString(), isApiErrorMessage: true, message: { content: [{ type: 'text', text: "You've hit your weekly limit" }] } })
const FAILED = failedAt(TURN_STARTED + 1000)
/** Ctrl+O, opened while the next turn runs: no input box, no spinner, and the end of an answer that quotes a menu. */
const TRANSCRIPT_VIEW = [
    '⏺ The other session shows this on its screen:', '', '   Do you want to proceed?', '   ❯ 1. Yes', '     2. No', '', '   tab to amend · esc to cancel', '',
    '❯ go', '─'.repeat(120), '  working · Showing detailed transcript · ctrl+o to toggle · ↑/↓ to scroll · v to open in vi · ? for shortcuts'
]

const folders: string[] = []
test.afterAll(() => folders.forEach((folder) => rmSync(folder, { recursive: true, force: true })))

async function session(screen: string[], records: object[], hooks: AgentEventKind[], [cols, rows] = [120, 40]) {
    const folder = mkdtempSync(join(tmpdir(), 'climanager-t2259-'))
    folders.push(folder)
    const transcript = join(folder, 'talk.jsonl')
    writeFileSync(transcript, records.map((record) => JSON.stringify(record) + '\n').join(''))
    const errors = new ApiErrorTails()
    const resolver = new AgentStatusResolver(() => [{ terminalId: 's', cwd: '/tmp', cliSessionId: 'c', cliToolName: 'claude' }])
    for (const kind of hooks) resolver.applyEvent({ tool: 'claude', kind, cliSessionId: 'c', cwd: '/tmp', at: TURN_STARTED })
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols, rows }), hasTerminal: () => true } as never)
    events.emit('created', 's', cols, rows)
    events.emit('output', 's', screen.join('\r\n'))
    await mirror.flush('s')
    const store = new Map<string, unknown>([['workspaces', [{ id: 'w', name: 'w', path: '/tmp', sessions: [{ id: 's', name: 's', cwd: '/tmp', cliToolName: 'claude' }] }]]])
    const service = new ControlApiService({
        store, mirror, broadcast() {}, hookStatus: () => resolver.getStatus('s'), lastTurnError: (_id: string, notBefore = 0) => (errors.read(transcript) && errors.failedAt(transcript) >= notBefore ? errors.read(transcript) : null), relations: { list: () => [], forget() {} },
        terminals: { events: new EventEmitter(), hasTerminal: () => true, awaitsNewShell: () => false, showsLiveScreen: () => true, claudeInFront: async () => true }
    } as unknown as ControlApiDeps)
    const { timedOut, session: { state, awaitingInput } } = await service.waitForIdle('s', { timeoutMs: 3500 })
    return { timedOut, state, awaitingInput }
}
const ASKS = { timedOut: false, state: 'idle', awaitingInput: true }
const RUNNING: AgentEventKind[] = ['session-start', 'turn-start']

for (const [what, screen, size] of [
    ['a full pane', WINDOW, [120, 40]],
    ['a pane of 56 by 14', recorded('limit-window-low'), [56, 14]]
] as const) {
    test(`T2259 the wait ends on the limit window with hooks on, as it does with them off: ${what}`, async () => {
        expect(await session(screen, [PROMPT, FAILED], RUNNING, [...size])).toEqual(ASKS)
        expect(await session(screen, [PROMPT, FAILED], [], [...size])).toEqual(ASKS)
    })
}

test('T2259 the turn after a failed one is waited for, also where its screen shows neither spinner nor input box', async () => {
    expect(await session(TRANSCRIPT_VIEW, [PROMPT, FAILED, PROMPT], RUNNING)).toMatchObject({ timedOut: true, state: 'busy' })
})

test('T2259 the turn after a failed one is waited for before its prompt is in the conversation file', async () => {
    expect(await session(TRANSCRIPT_VIEW, [PROMPT, failedAt(TURN_STARTED - 1000)], RUNNING)).toMatchObject({ timedOut: true, state: 'busy' })
})

test('T2259 a running turn whose screen quotes a menu is waited for when nothing failed', async () => {
    expect(await session(TRANSCRIPT_VIEW, [PROMPT], RUNNING)).toMatchObject({ timedOut: true, state: 'busy' })
})

test('T2259 a failed turn alone does not end the wait: a question has to be on screen', async () => {
    const covered = TRANSCRIPT_VIEW.slice(-3)
    expect(await session(covered, [PROMPT, FAILED], RUNNING)).toMatchObject({ timedOut: true, state: 'busy', awaitingInput: false })
})
