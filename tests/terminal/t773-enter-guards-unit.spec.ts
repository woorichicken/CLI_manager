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

/** Ends the request right after its nth look (0 = never): the webhook key is changed, or the sender's device cut off. */
async function sendUntil(input: { text: string; requireForeground?: boolean; refuseDraft?: boolean }, ends: 'key changed' | 'cut off', nth: number, chat = false) {
    let valid = true
    let looks = 0
    let looksBeforeWrite = 0
    const writes: string[] = []
    const look = () => {
        const seen = valid
        if (++looks === nth) queueMicrotask(() => { valid = false })
        return seen
    }
    const service = new ControlApiService({
        store: { get: () => [{ id: 'ws', sessions: [{ id: 'bot', initialCommand: 'claude', cliToolName: 'claude' }] }], set() {} },
        terminals: {
            events: new EventEmitter(), hasTerminal: () => true, foregroundBotProcess: async () => BOT,
            writeInput(_id: string, value: string) {
                if (writes.length === 0) looksBeforeWrite = looks
                writes.push(`${valid ? 'valid' : 'ended'} ${value === '\r' ? 'Enter' : 'text'}`)
                return true
            }
        },
        mirror: {
            attach() {}, flush: async () => {}, hasExited: () => false, bracketedPaste: () => false,
            showsAwaitingInput: () => false, asksQuestion: () => false, inputBox: () => ({ typed: '' })
        }
    } as unknown as ControlApiDeps)
    const allowed = () => ends === 'cut off' ? look() : true
    const stillWanted = () => ends === 'key changed' ? look() : true
    const sent = chat ? service.typeForChat('bot', input.text, allowed) : service['typeAndSubmit']('bot', { ...input, stillWanted }, allowed)
    const result = await sent.then(() => 'sent', (error: { status?: number; code?: string }) => `${error.status} ${error.code}`)
    return { result, writes, looksBeforeWrite }
}

const wake = { text: TEXT, requireForeground: true, refuseDraft: true }
for (const [name, ends, refusal, chat] of [
    ['a webhook key changed', 'key changed', '409 superseded', false],
    ['a sender cut off', 'cut off', '401 revoked', false],
    ['a Chat sender cut off', 'cut off', '401 revoked', true]
] as const) {
    test(`T773 ${name} at any look before the text never lets ended text or Enter through`, async () => {
        const { looksBeforeWrite, ...normal } = await sendUntil(wake, ends, 0, chat)
        expect(normal).toEqual({ result: 'sent', writes: ['valid text', 'valid Enter'] })
        expect(looksBeforeWrite).toBeGreaterThan(0)
        for (let nth = 1; nth <= looksBeforeWrite; nth++) {
            const { result, writes } = await sendUntil(wake, ends, nth, chat)
            const ended = writes.filter(write => write !== 'valid text')
            expect({ nth, result, ended }).toEqual({ nth, result: refusal, ended: [] })
            if (nth === looksBeforeWrite) expect(writes).toEqual(['valid text'])
        }
    })
}

test('T773 Enter alone is pressed in the same step as its last look', async () => {
    for (const ends of ['key changed', 'cut off'] as const) {
        const { looksBeforeWrite } = await sendUntil({ ...wake, text: '' }, ends, 0)
        const { result, writes } = await sendUntil({ ...wake, text: '' }, ends, looksBeforeWrite)
        expect({ ends, result, writes }).toEqual({ ends, result: 'sent', writes: ['valid Enter'] })
    }
})
