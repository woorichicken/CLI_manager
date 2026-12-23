import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'

/**
 * T912 — an agent that did not start, or ended, leaves its shell in front (t300: 77 of 216 lines ran as shell commands,
 * 75 answered as sent). A new session's first prompt, a loop's prompt and `/input` with requireAgent ask before the text
 * and before Enter; a plain `/input` still types commands into a shell.
 */
const LONG_AGO = { shellSince: 0 }
const AGENT = '42:10'
const TEXT = 'touch /tmp/x'
type Front = string | { shellSince: number } | null

/** A service over one terminal; `front` answers who is in front, given what was written so far. */
function harness(front: (writes: string[]) => Front) {
    const state: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'ws', path: '/', sessions: [{ id: 's', initialCommand: 'claude', cliToolName: 'claude' }] }] }
    const writes: string[] = []
    const asked: Array<string | undefined> = []
    const service = new ControlApiService({
        store: { get: (key: string) => structuredClone(state[key]), set: (key: string, value: unknown) => { state[key] = structuredClone(value) } },
        broadcast() {}, hookStatus: () => null, relations: { recordOpened() {} },
        terminals: {
            events: new EventEmitter(), hasTerminal: () => true, attachedPty: () => 'pty', hasChildProcess: async () => true,
            foregroundProgram: async () => (typeof front(writes) === 'object' && front(writes) ? null : '42'),
            foregroundBotProcess: async (_id: string, command?: string) => { asked.push(command); return front(writes) },
            writeInput(_id: string, value: string) { writes.push(value) }
        },
        // any other question about the screen: no
        mirror: new Proxy({
            attach() {}, flush: async () => {}, lastOutputAt: () => 0, screen: () => [], screenStatus: () => ({ busy: false, question: null }),
            inputBox: () => ({ typed: writes.at(-1) === '\r' ? '' : writes.join('') })
        } as Record<string, unknown>, { get: (known, name: string) => known[name] ?? (() => false) })
    } as unknown as ControlApiDeps)
    return { service, writes, asked }
}

const afterText = (writes: string[]): Front => (writes.length ? LONG_AGO : AGENT)
const afterEnter = (writes: string[]): Front => (writes.includes('\r') ? LONG_AGO : AGENT)

test('T912 a new agent session: no text into a shell, no Enter after the agent ends, and the opened session comes back', async () => {
    await Promise.all(([[() => LONG_AGO, [], false], [afterText, [TEXT], true], [afterEnter, [TEXT, '\r'], true]] as const).map(async ([front, typed, written]) => {
        const { service, writes } = harness(front)
        const opened = await service.openSession({ path: '/', command: 'claude', prompt: TEXT, client: 'test' })
        expect(writes).toEqual(typed)
        expect(opened).toMatchObject({ promptSent: false, promptRefused: { status: 409, code: 'no_foreground', written } })
        expect(opened.session.id).toBeTruthy()
    }))
})

test('T912 a new session whose agent stays, or whose command is not an agent, is typed into as before', async () => {
    await Promise.all(([['claude', () => AGENT], ['claude', () => null], ['npm run dev', () => LONG_AGO], ['zsh', () => LONG_AGO]] as const).map(async ([command, front]) => {
        const { service, writes } = harness(front)
        expect(await service.openSession({ path: '/', command, prompt: TEXT, client: 'test' }), command).toMatchObject({ promptSent: true })
        expect(writes).toEqual([TEXT, '\r'])
    }))
})

test('T912 a loop: «ended» with nothing typed, «lost» once the text went in, and never a sent prompt', async () => {
    for (const [front, typed, result] of [[() => LONG_AGO, [], 'ended'], [afterText, [TEXT], 'lost'], [afterEnter, [TEXT, '\r'], 'lost'], [() => null, [TEXT, '\r'], 'submitted']] as const) {
        const { service, writes } = harness(front)
        expect(await service.typeIntoLoop('loop', TEXT, 'claude')).toBe(result)
        expect(writes).toEqual(typed)
    }
})

test('T912 /input asks only for requireAgent, and then a lone key too', async () => {
    const plain = harness(() => LONG_AGO)
    await plain.service.sendInput('s', { text: TEXT })
    expect(plain.writes).toEqual([TEXT, '\r'])
    expect(plain.asked).toEqual([])
    for (const input of [{ text: TEXT }, { keys: ['enter'] }]) {
        const guarded = harness(() => LONG_AGO)
        await expect(guarded.service.sendInput('s', { ...input, requireForeground: 'not-shell' })).rejects.toMatchObject({ code: 'no_foreground', details: { written: false } })
        expect(guarded.writes).toEqual([])
        // a session whose own command is a shell has no agent either: its command is not passed as an excuse
        expect(guarded.asked[0]).toBeUndefined()
    }
})
