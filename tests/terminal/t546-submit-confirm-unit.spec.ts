import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'

/**
 * T546 — after Enter, whether the prompt left the input (PR #392 review, 12-17). The rule OpenCode needs (an input
 * seen drawn and empty twice took the Enter, even when OpenCode puts the prompt back — e901c83a) is OpenCode's only:
 *  · Claude: the first Enter lost and the input not drawn for 110 ms (a redraw) — Enter is pressed again, as before
 *  · OpenCode: emptied, then the prompt put back — one Enter, not a second send
 *  · OpenCode: the first Enter lost and the input not drawn for 110 ms — not drawn is not empty: Enter again
 */

type Scenario = 'lost-then-redraw' | 'given-back'

function make(agent: 'claude' | 'opencode', scenario: Scenario) {
    const text = 'hello from the review'
    const data: Record<string, unknown> = {
        workspaces: [{ id: 'w1', name: 'W1', path: '/w', sessions: [{ id: 's1', name: 'S', cwd: '/w', cliToolName: agent, cliSessionId: '00000000-0000-4000-8000-000000054600' }] }]
    }
    let line = ''
    let enters = 0
    let hiddenUntil = 0
    let backAt = 0
    const terminals = Object.assign(new EventEmitter(), {
        events: new EventEmitter(),
        hasTerminal: () => true,
        writeInput: (_id: string, chunk: string) => {
            if (chunk !== '\r') {
                line += chunk
                return
            }
            enters++
            if (scenario === 'lost-then-redraw') {
                if (enters === 1) hiddenUntil = Date.now() + 110
                else line = ''
            } else if (enters === 1) {
                line = ''
                backAt = Date.now() + 150
            }
        }
    })
    const read = (): { typed: string; typedRows: number } | null => {
        if (Date.now() < hiddenUntil) return null
        if (backAt && Date.now() >= backAt) return { typed: text, typedRows: 1 }
        return { typed: line, typedRows: line ? 1 : 0 }
    }
    const mirror = new Proxy(
        {
            flush: async () => undefined,
            hasExited: () => false,
            asksQuestion: () => false,
            bracketedPaste: () => false,
            inputBox: () => (agent === 'claude' ? read() : null),
            codexInput: () => null,
            opencodeInput: () => (agent === 'opencode' ? read() : null)
        },
        { get: (target, key) => (key in target ? (target as Record<string | symbol, unknown>)[key] : () => false) }
    )
    const quiet = new Proxy({}, { get: () => () => false })
    const service = new ControlApiService({
        store: { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) },
        terminals,
        mirror,
        broadcast: () => {},
        hookStatus: () => null,
        relations: quiet,
        sessionFolders: { list: () => [] },
        inbox: quiet,
        checklists: quiet
    } as unknown as ControlApiDeps)
    return { send: () => service.typeForChat('s1', text), enters: () => enters, line: () => line }
}

test.describe('T546 whether Enter took the prompt', () => {
    test('Claude: a lost Enter behind a 110 ms redraw is pressed again', async () => {
        test.setTimeout(30_000)
        const run = make('claude', 'lost-then-redraw')
        expect(await run.send()).toBe(true)
        expect(run.enters()).toBe(2)
        expect(run.line()).toBe('')
    })

    test('OpenCode: the prompt put back after it emptied is not pressed again', async () => {
        test.setTimeout(30_000)
        const run = make('opencode', 'given-back')
        expect(await run.send()).toBe(true)
        expect(run.enters()).toBe(1)
    })

    test('OpenCode: no input drawn is not an empty one — a lost Enter behind a redraw is pressed again', async () => {
        test.setTimeout(30_000)
        const run = make('opencode', 'lost-then-redraw')
        expect(await run.send()).toBe(true)
        expect(run.enters()).toBe(2)
        expect(run.line()).toBe('')
    })
})
