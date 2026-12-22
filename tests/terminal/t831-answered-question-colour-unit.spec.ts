import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { readFileSync } from 'fs'
import { join } from 'path'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { SessionScreenStatusPoller } from '../../src/main/SessionScreenStatus'
import { HOOK_RUNNING_GRACE_MS, settleHookAwaiting } from '../../src/main/hookRunning'
import type { AgentStatusUpdate } from '../../src/shared/types'

/**
 * T831 — fb-1222 a594e663: after the person answered Claude's question the Map pill stayed yellow («Claude needs
 * your permission») while the screen was working again. No hook fires for the answer.
 */

const NOW = 1_000_000
const permission: AgentStatusUpdate = { terminalId: 's1', status: 'ready', source: 'hook', awaitingInput: true, detail: 'Claude needs your permission', at: NOW - 10_000 }
const read = (name: string): string => readFileSync(join(__dirname, 'fixtures', name), 'utf8')

async function stateOn(screen: string, hook: AgentStatusUpdate, now = NOW): Promise<unknown> {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 112, rows: 41 }), hasTerminal: () => true } as never)
    events.emit('created', 's1', 112, 41)
    events.emit('output', 's1', screen.replace(/\n$/, '').replace(/\n/g, '\r\n'))
    await mirror.flush('s1')
    const poller = new SessionScreenStatusPoller({
        mirror: { ids: () => ['s1'], hasExited: () => false, lastOutputAt: () => NOW - 5_000, screenStatus: (id) => mirror.screenStatus(id), showsIdleInputBox: (id) => mirror.showsIdleInputBox(id) },
        hookStatus: (id) => settleHookAwaiting(hook, () => ({ busy: mirror.screenStatus(id).busy, idleBox: mirror.showsIdleInputBox(id) }), now),
        publish: () => undefined,
        now: () => now
    })
    poller.tick()
    return poller.snapshot().changes
}

test.describe('T831 the hook\'s «needs you» ends when the screen shows it answered', () => {
    test('working again after the answer is blue, not yellow', async () => {
        expect(await stateOn(read('claude-345/working.txt'), permission)).toEqual([{ sessionId: 's1', state: 'working' }])
    })

    test('an idle input box after the 60-second nudge asks nothing', async () => {
        expect(await stateOn(read('claude-345/interrupted.txt'), { ...permission, detail: 'Claude is waiting for your input' })).toEqual([])
    })

    test('a question still drawn stays yellow, whatever the hook says', async () => {
        const drawn = await stateOn(read('prompts/claude-2.1.348-ask-single.txt'), permission)
        expect(drawn).toEqual([expect.objectContaining({ sessionId: 's1', state: 'waiting' })])
    })

    test('a command in the question that reads like a running turn does not answer it', async () => {
        const asked = read('prompts/claude-2.1.351-permission-report-hint.txt')
        for (const command of ['echo "Esc to interrupt" > t521-perm.txt', 'echo "✻ Working… (3s · esc to interrupt)"']) {
            const screen = asked.split('echo $((40+2)) > t521-perm.txt\n╌').join(command + '\n╌')
            expect(screen).toContain(command)
            expect(await stateOn(screen, permission), command).toEqual([{ sessionId: 's1', state: 'waiting', question: 'Do you want to proceed?' }])
        }
    })

    test('a dialog the app cannot read stays yellow on the hook alone', async () => {
        expect(await stateOn('some dialog of a newer version\n  pick one', permission)).toEqual([{ sessionId: 's1', state: 'waiting', question: 'Claude needs your permission' }])
    })

    test('the first seconds belong to the hook: the dialog may not be drawn yet', () => {
        const fresh = { ...permission, at: NOW }
        expect(settleHookAwaiting(fresh, () => ({ busy: true, idleBox: false }), NOW + HOOK_RUNNING_GRACE_MS - 1)?.awaitingInput).toBe(true)
        expect(settleHookAwaiting(fresh, () => ({ busy: true, idleBox: false }), NOW + HOOK_RUNNING_GRACE_MS)?.awaitingInput).toBe(false)
    })

    test('the screen is read only while a hook says awaiting', () => {
        const never = (): never => { throw new Error('read') }
        expect(settleHookAwaiting(null, never, NOW)).toBeNull()
        expect(settleHookAwaiting({ ...permission, awaitingInput: false }, never, NOW)?.status).toBe('ready')
    })
})
