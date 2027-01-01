import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'

/** T1405 — what a new thread says of its first message matches what went into the terminal. */

const TEXT = 'look at the queue'

/** Opens a thread in a terminal that takes `takes` writes and then no more. */
async function fork(takes: number, readsAfterEnter = true): Promise<{ messageSent: boolean; note?: string; writes: string[] }> {
    const state: Record<string, unknown> = { workspaces: [{ id: 'ws', name: 'ws', path: '/', sessions: [{ id: 's', name: 's', initialCommand: 'claude', cliToolName: 'claude' }] }] }
    const writes: string[] = []
    const service = new ControlApiService({
        store: { get: (key: string) => structuredClone(state[key]), set: (key: string, value: unknown) => { state[key] = structuredClone(value) } },
        broadcast() {}, hookStatus: () => null, relations: { recordOpened() {} },
        terminals: {
            events: new EventEmitter(), hasTerminal: () => true, attachedPty: () => 'pty', hasChildProcess: async () => true, foregroundProgram: async () => '42', foregroundBotProcess: async () => '42:10',
            writeInput(_id: string, value: string) {
                if (writes.length >= takes) return false
                writes.push(value)
                return true
            }
        },
        mirror: new Proxy({
            attach() {}, flush: async () => readsAfterEnter || writes.at(-1) !== '\r', lastOutputAt: () => 0, screen: () => [], screenStatus: () => ({ busy: false, question: null }),
            inputBox: () => ({ typed: writes.at(-1) === '\r' ? '' : writes.join('') })
        } as Record<string, unknown>, { get: (known, name: string) => known[name] ?? (() => false) })
    } as unknown as ControlApiDeps)
    return { ...(await service.openFork({ parentId: 's', name: 't', command: 'claude', cliCommand: 'claude', agent: 'claude', prompt: TEXT } as never)), writes }
}

test('T1405 part of it went in: said as that, not as «not sent»', async () => {
    const { messageSent, note, writes } = await fork(1)
    expect(writes).toEqual([TEXT])
    expect(messageSent).toBe(false)
    expect(note).toContain('did not go in whole')
    expect(note).toContain('Part of it was already typed')
    expect(note).not.toContain('was not sent')
})

test('T1405 nothing went in: «not sent»; all of it: no note', async () => {
    const none = await fork(0)
    expect(none).toMatchObject({ messageSent: false, note: expect.stringContaining('was not sent'), writes: [] })
    expect(none.note).not.toContain('already typed')
    const whole = await fork(Infinity)
    expect(whole).toMatchObject({ messageSent: true, writes: [TEXT, '\r'] })
    expect(whole.note).toBeUndefined()
})

test('T1405 all of it was typed and Enter pressed, and what came of it is not known: said as that alone', async () => {
    const { messageSent, note, writes } = await fork(Infinity, false)
    expect(writes).toEqual([TEXT, '\r'])
    expect(messageSent).toBe(false)
    expect(note).toMatch(/^The text was typed and Enter pressed, .* is not known/)
})
