import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'

/**
 * T773 — a webhook wake (requireForeground) asks who is in front and whether the sender is still allowed before the
 * first Enter and before each Enter pressed again. Reading the process list takes a while, so the sender can be cut
 * off during it: the last look is synchronous with the write.
 */
const BOT = '42:10'
const OTHER = '77:20'
const TEXT = 'wake up'

type Place = 'text' | 'first Enter'
interface Guards {
    /** Another program took the terminal over. */
    otherInFront?: boolean
    /** When the sender is cut off: before the check starts, while it reads the process list, or as it finishes. */
    cutOff?: 'before' | 'during' | 'after'
}

/** The guards trip once `after` was written: 'text' → they meet the first Enter, 'first Enter' → the one pressed again. */
async function sendGuarded(agent: 'claude' | 'opencode', after: Place, guards: Guards, entersToSubmit: number) {
    const session = { id: 'bot', initialCommand: 'claude', cliToolName: agent, aiControl: { client: 'webhook', since: 1 } }
    const writes: string[] = []
    let allowed = true
    const enters = () => writes.filter(value => value === '\r').length
    const tripped = () => writes.length > 0 && enters() === (after === 'text' ? 0 : 1)
    const box = () => ({ typed: enters() < entersToSubmit ? writes.filter(value => value !== '\r').join('') : '' })
    const service = new ControlApiService({
        store: { get: () => [{ id: 'ws', sessions: [session] }], set() {} },
        terminals: {
            events: new EventEmitter(),
            hasTerminal: () => true,
            foregroundBotProcess: async () => {
                if (!tripped()) return BOT
                await new Promise(resolve => setTimeout(resolve, 5))
                if (guards.cutOff === 'during') allowed = false
                return guards.otherInFront ? OTHER : BOT
            },
            writeInput(_id: string, value: string) {
                writes.push(value)
                if (guards.cutOff === 'before' && tripped()) allowed = false
                return true
            }
        },
        mirror: {
            attach() {}, flush: async () => {}, hasExited: () => false, bracketedPaste: () => false,
            showsAwaitingInput: () => false, inputBox: box, opencodeInput: box
        }
    } as unknown as ControlApiDeps)
    const stillWanted = () => {
        if (guards.cutOff === 'after' && tripped()) queueMicrotask(() => { allowed = false })
        return true
    }
    const result = await service['typeAndSubmit']('bot', { text: TEXT, requireForeground: true, stillWanted }, () => allowed)
        .catch((error: { code?: string }) => error.code)
    return { result, writes }
}

const noForeground = 'no_foreground'
const revoked = 'revoked'
const cases: [string, Guards, string][] = [
    ['only the program changed', { otherInFront: true }, noForeground],
    ['only the sender was cut off', { cutOff: 'before' }, revoked],
    ['both', { otherInFront: true, cutOff: 'before' }, noForeground],
    ['cut off while the process list is read', { cutOff: 'during' }, revoked],
    ['cut off as the check finishes', { cutOff: 'after' }, revoked]
]

for (const [agent, after, already] of [
    ['claude', 'text', []],
    ['claude', 'first Enter', ['\r']],
    ['opencode', 'first Enter', ['\r']]
] as const) {
    test(`T773 no guard lets another Enter through after the ${after} (${agent})`, async () => {
        const seen = await Promise.all(cases.map(async ([name, guards]) => [name, await sendGuarded(agent, after, guards, 9)]))
        expect(seen).toEqual(cases.map(([name, , result]) => [name, { result, writes: [TEXT, ...already] }]))
    })
}

test('T773 nothing in the way: one Enter, and one more only when the first was lost', async () => {
    const [taken, lost, lostOpencode] = await Promise.all([
        sendGuarded('claude', 'text', {}, 1), sendGuarded('claude', 'text', {}, 2), sendGuarded('opencode', 'text', {}, 2)
    ])
    expect(taken).toEqual({ result: true, writes: [TEXT, '\r'] })
    expect(lost).toEqual({ result: true, writes: [TEXT, '\r', '\r'] })
    expect(lostOpencode).toEqual({ result: true, writes: [TEXT, '\r', '\r'] })
})
