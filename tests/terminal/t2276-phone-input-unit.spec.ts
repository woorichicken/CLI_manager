import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import type { WebSocket } from 'ws'
import { handleTerminalSocket, type PhoneSocketDeps } from '../../src/main/phone/phoneSockets'
import type { PhoneTerminalServerMessage } from '../../src/shared/phone'

const confirmation = 10_000

function terminal(openedAt = 0) {
    const writes: string[] = []
    const replies: PhoneTerminalServerMessage[] = []
    const activity: string[] = []
    const socket: EventEmitter & { readyState: number } = Object.assign(new EventEmitter(), {
        OPEN: 1, readyState: 1, bufferedAmount: 0,
        close: () => { socket.readyState = 2 },
        send: (raw: string) => replies.push(JSON.parse(raw))
    })
    const deps: PhoneSocketDeps = {
        terminals: {
            events: new EventEmitter() as PhoneSocketDeps['terminals']['events'],
            attachRemote: async () => ({ snapshot: '', cols: 80, rows: 24, detach: () => {} }),
            writeInput: (_, data) => { writes.push(data); return true }
        },
        personWrites: () => activity.push('typing'),
        recordPhoneInput: () => activity.push('written'),
        subscribeConversation: () => () => {},
        sessionExists: () => true
    }
    const at = (ms: number, run: () => void): void => {
        const saved = Object.getOwnPropertyDescriptor(performance, 'now')
        Object.defineProperty(performance, 'now', { configurable: true, value: () => ms })
        try { run() } finally {
            if (saved) Object.defineProperty(performance, 'now', saved)
            else Reflect.deleteProperty(performance, 'now')
        }
    }
    at(openedAt, () => handleTerminalSocket(socket as unknown as WebSocket, 's', 'drive', deps, () => true))
    return {
        writes, replies, activity,
        deliver(data: string, elapsedMs: number | undefined, arrival: number, lineId?: number) {
            const frame = { type: lineId === undefined ? 'input' : 'line', data, elapsedMs, lineId }
            at(openedAt + arrival, () => socket.emit('message', JSON.stringify(frame)))
        },
        open: () => socket.readyState === 1,
        close: () => socket.emit('close')
    }
}

for (const scenario of ['Enter', 'Enter sent before sleep', 'a line', 'Escape', 'Ctrl+C'] as const) {
    test('T2276 the terminal refuses delayed input once the confirmation period has passed · ' + scenario, async () => {
        const first = terminal()
        const next = scenario === 'Enter sent before sleep' ? terminal(2 * confirmation) : undefined
        try {
            await Promise.resolve()
            const lineId = scenario === 'a line' ? 7 : undefined
            const data = lineId ? 'sample' : scenario === 'Escape' ? '\x1b' : scenario === 'Ctrl+C' ? '\x03' : '\r'
            next?.deliver('fresh', 20, 25)
            first.deliver(data, 500, 500 + 2 * confirmation, lineId)
            if (lineId) await expect.poll(() => first.replies.at(-1)?.type).not.toBe('snapshot')
            expect(first.writes).toEqual([])
            expect(first.activity).toEqual([])
            expect(first.replies.at(-1)).toMatchObject({ type: 'error', reason: 'input_refused', ...(lineId ? { lineId } : {}) })
            if (next) expect(next.writes).toEqual(['fresh'])
        } finally {
            first.close()
            next?.close()
        }
    })
}

test('T2276 a slow connection, a brief pause and repeated keys preserve order', async () => {
    const phone = terminal()
    try {
        await Promise.resolve()
        const handshake = 1_000
        const slow = 800
        const fast = 40
        const send = (key: string, elapsed: number, delay: number, lineId?: number) =>
            phone.deliver(key, elapsed, elapsed - handshake + delay, lineId)
        send('\x1b', 2_000, slow)
        send('\x03', 2_300, slow + confirmation - 1)
        const arrows = Array.from({ length: 250 }, () => '\x1b[A')
        arrows.forEach((key, i) => send(key, 14_000 + 50 * i, fast))
        send('fresh', 40_100, fast + 10, 1)
        await expect.poll(() => phone.replies.at(-1)).toEqual({ type: 'accepted', lineId: 1 })
        expect(phone.writes).toEqual(['\x1b', '\x03', ...arrows, 'fresh', '\r'])
        expect(phone.replies.filter(m => m.type === 'error')).toEqual([])
    } finally {
        phone.close()
    }
})

for (const [name, typed] of [
    ['an arrow and Enter', [['\x1b[B', 1_000], ['\r', 7_000]]],
    ['Escape and a line', [['\x1b', 1_000], ['sample', 4_000, 1]]],
    ['a line and Enter', [['sample', 1_000, 1], ['\r', 11_500]]],
    ['a held arrow', Array.from({ length: 100 }, (_, i) => ['\x1b[B', 1_000 + 50 * i])]
] as [string, [string, number, number?][]][]) {
    test(`T2276 ${name} held up on the way: with the first too late, none of the rest goes in alone`, async () => {
        const phone = terminal()
        try {
            await Promise.resolve()
            typed.forEach(([key, elapsed, lineId], i) => phone.deliver(key, elapsed, 12_500 + i, lineId))
            await new Promise(done => setTimeout(done, 100))
            expect(phone.writes).toEqual([])
            expect(phone.replies.filter(m => m.type === 'error')).toHaveLength(1)
        } finally {
            phone.close()
        }
    })
}

test('T2276 a line that was taken gets its Enter and its answer when a later key is too late', async () => {
    const phone = terminal()
    try {
        await Promise.resolve()
        phone.deliver('sample', 1_000, 1_000 + confirmation - 1, 1)
        phone.deliver('\x1b[B', 1_001, 1_001 + confirmation)
        phone.deliver('\x1b[A', 1_002 + confirmation, 1_002 + confirmation)
        await expect.poll(() => phone.writes).toEqual(['sample', '\r'])
        expect(phone.replies.at(-1), 'the phone empties its box').toEqual({ type: 'accepted', lineId: 1 })
        await expect.poll(phone.open, 'then it connects anew').toBe(false)
        expect(phone.writes).toEqual(['sample', '\r'])
    } finally {
        phone.close()
    }
})

test('T2276 inputs from an older phone still reach the terminal', async () => {
    const phone = terminal()
    try {
        phone.deliver('\r', undefined, 30_000)
        phone.deliver('sample', undefined, 30_100, 1)
        await expect.poll(() => phone.writes).toEqual(['\r', 'sample', '\r'])
    } finally {
        phone.close()
    }
})
