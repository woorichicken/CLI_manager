import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { readFileSync } from 'fs'
import { join } from 'path'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { SessionScreenStatusPoller } from '../../src/main/SessionScreenStatus'
import { countSessionActivity } from '../../src/main/systemMonitorInfo'
import { HOOK_RUNNING_GRACE_MS, hookSaysRunning } from '../../src/main/hookRunning'
import { screenShowsIdleInputBox } from '../../src/main/screenLines'
import type { AgentStatusUpdate, SessionScreenStatusMessage } from '../../src/shared/types'

/**
 * T450 — fb-1212 20e528d0: a turn the person stopped with Esc stayed blue (working) in the Map, the sidebar dots,
 * the Board and the phone. Claude Code calls UserPromptSubmit and never Stop when a turn is interrupted (2.1.345,
 * recorded 2026-12-12 with a --settings hook log: UserPromptSubmit 01:03:55, Esc, next UserPromptSubmit 01:04:04,
 * no Stop between), so the hook's `running` stood until the next prompt. The screens in fixtures/claude-345 are
 * copies of that run (paths masked).
 */

const FIXTURES = join(__dirname, 'fixtures')
const claude345 = (name: string): string => readFileSync(join(FIXTURES, 'claude-345', name), 'utf8')
const rowsOf = (screen: string): string[] => screen.replace(/\n$/, '').split('\n')

async function mirrorShowing(screen: string): Promise<TerminalMirror> {
    const events = new EventEmitter()
    const terminals = { events, getSize: () => ({ cols: 112, rows: 41 }), hasTerminal: () => true }
    const mirror = new TerminalMirror(terminals as never)
    events.emit('created', 's1', 112, 41)
    events.emit('output', 's1', screen.replace(/\n$/, '').replace(/\n/g, '\r\n'))
    await mirror.flush('s1')
    return mirror
}

const NOW = 1_000_000
function runningHook(at: number): AgentStatusUpdate {
    return { terminalId: 's1', status: 'running', source: 'hook', awaitingInput: false, at }
}

test.describe('T450 the screen tells an interrupted turn', () => {
    test('Claude 2.1.345 after Esc shows its idle input box; working and a new turn do not', async () => {
        expect(screenShowsIdleInputBox(rowsOf(claude345('interrupted.txt')))).toBe(true)
        expect(screenShowsIdleInputBox(rowsOf(claude345('working.txt')))).toBe(false)
        expect(screenShowsIdleInputBox(rowsOf(claude345('background-wait-new-turn.txt')))).toBe(false)
        expect(screenShowsIdleInputBox(rowsOf(claude345('queued-in-claude.txt')))).toBe(false)
        const mirror = await mirrorShowing(claude345('interrupted.txt'))
        expect(mirror.showsIdleInputBox('s1')).toBe(true)
        expect(mirror.screenStatus('s1')).toEqual({ busy: false, question: null })
    })

    test('the report screen (⎿ Interrupted, 2.1.34x) shows the idle box too', () => {
        const rows = [
            '⏺ Bash(cd ~/w && git fetch -q origin && git log --oneline v1.48.0..origin/main | head -40;',
            '  ⎿  Interrupted · What should Claude do instead?',
            '',
            '─'.repeat(112),
            '❯ ',
            '─'.repeat(112),
            '  ~/w | branch:main | Opus',
            '  ⏵⏵ bypass permissions on (shift+tab to cycle) · ← 1 agent'
        ]
        expect(screenShowsIdleInputBox(rows)).toBe(true)
    })

    test('a box that is not Claude\'s (agy, a shell) or a dialog is no idle Claude box', () => {
        expect(screenShowsIdleInputBox(rowsOf(readFileSync(join(FIXTURES, 'agy', 'agy-1.5.16-idle.txt'), 'utf8')))).toBe(false)
        expect(screenShowsIdleInputBox(['$ ls', 'a b c', '$ '])).toBe(false)
        expect(screenShowsIdleInputBox(['─'.repeat(40), ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '─'.repeat(40), ' Esc to cancel'])).toBe(false)
    })
})

test.describe('T450 a hook\'s running holds only until the screen shows the turn over', () => {
    test('hookSaysRunning', () => {
        const at = NOW - 10_000
        expect(hookSaysRunning(null, { idleBox: false }, NOW)).toBe(false)
        expect(hookSaysRunning({ ...runningHook(at), source: 'heuristic' }, { idleBox: false }, NOW)).toBe(false)
        expect(hookSaysRunning({ ...runningHook(at), status: 'ready' }, { idleBox: false }, NOW)).toBe(false)
        expect(hookSaysRunning(runningHook(at), { idleBox: false }, NOW)).toBe(true)
        expect(hookSaysRunning(runningHook(at), { idleBox: true, readAt: NOW - 1000 }, NOW)).toBe(false)
        expect(hookSaysRunning(runningHook(at), { idleBox: true }, NOW)).toBe(false)
        expect(hookSaysRunning(runningHook(NOW - 1000), { idleBox: true }, NOW)).toBe(true)
        expect(hookSaysRunning(runningHook(NOW - HOOK_RUNNING_GRACE_MS), { idleBox: true }, NOW)).toBe(false)
        expect(hookSaysRunning(runningHook(at), { idleBox: true, readAt: at - 1 }, NOW)).toBe(true)
    })

    test('the poller (sidebar · Board · Map · phone) shows the interrupted session idle, a fresh prompt working', async () => {
        const mirror = await mirrorShowing(claude345('interrupted.txt'))
        let now = NOW
        let hook = runningHook(NOW - 10_000)
        const sent: SessionScreenStatusMessage[] = []
        const poller = new SessionScreenStatusPoller({
            mirror: { ids: () => ['s1'], hasExited: () => false, lastOutputAt: () => NOW - 9_000, screenStatus: (id) => mirror.screenStatus(id), showsIdleInputBox: (id) => mirror.showsIdleInputBox(id) },
            hookStatus: () => hook,
            publish: (message) => sent.push(message),
            now: () => now
        })
        expect(poller.tick()).toEqual([])

        hook = runningHook(NOW + 1000)
        now = NOW + 1500
        const working = new SessionScreenStatusPoller({
            mirror: { ids: () => ['s1'], hasExited: () => false, lastOutputAt: () => NOW + 1200, screenStatus: (id) => mirror.screenStatus(id), showsIdleInputBox: (id) => mirror.showsIdleInputBox(id) },
            hookStatus: () => hook,
            publish: () => undefined,
            now: () => now
        })
        expect(working.tick()).toEqual([{ sessionId: 's1', state: 'working' }])
        now = NOW + 1000 + HOOK_RUNNING_GRACE_MS
        expect(working.tick()).toEqual([{ sessionId: 's1', state: 'idle' }])
    })

    test('a real turn stays working on its screen whatever the hook says', async () => {
        const mirror = await mirrorShowing(claude345('working.txt'))
        const poller = new SessionScreenStatusPoller({
            mirror: { ids: () => ['s1'], hasExited: () => false, lastOutputAt: () => NOW - 9_000, screenStatus: (id) => mirror.screenStatus(id), showsIdleInputBox: (id) => mirror.showsIdleInputBox(id) },
            hookStatus: () => null,
            publish: () => undefined,
            now: () => NOW
        })
        expect(poller.tick()).toEqual([{ sessionId: 's1', state: 'working' }])
    })

    test('the System Monitor count does not count the interrupted session as working', async () => {
        const mirror = await mirrorShowing(claude345('interrupted.txt'))
        const hook = runningHook(Date.now() - 10_000)
        expect(countSessionActivity(mirror, () => hook)).toEqual({ working: 0, waiting: 0 })
        const fresh = runningHook(Date.now())
        expect(countSessionActivity(mirror, () => fresh)).toEqual({ working: 1, waiting: 0 })
    })
})
