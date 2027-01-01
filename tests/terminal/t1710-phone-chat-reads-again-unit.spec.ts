import { expect, test } from '@playwright/test'
import { createPhoneChatTransport } from '../../src/renderer/src/phone/phoneChatTransport'

function phone(reply: () => Promise<Response>) {
    const timers = new Map<number, () => void>()
    const globals = {
        document: new EventTarget(),
        window: Object.assign(new EventTarget(), {
            location: { protocol: 'https:', host: 'phone.invalid' },
            setTimeout: (run: () => void, ms: number) => { timers.set(ms, run); return ms },
            clearTimeout: (ms: number) => timers.delete(ms)
        }),
        WebSocket: class { close() {} },
        fetch: reply
    }
    const saved = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
    for (const [key, value] of Object.entries(globals)) Object.defineProperty(globalThis, key, { value, configurable: true })
    const chat = createPhoneChatTransport()
    const changes: number[] = []
    const close = chat.subscribe('s', revision => changes.push(revision))
    return {
        read: () => chat.getConversation('s'),
        close,
        retry() {
            const next = timers.get(3_000)
            timers.clear()
            next?.()
            return changes
        },
        restore() {
            close()
            for (const [key, descriptor] of saved) {
                if (descriptor) Object.defineProperty(globalThis, key, descriptor)
                else Reflect.deleteProperty(globalThis, key)
            }
        }
    }
}

for (const way of ['network', 'cut', 502, 503, 504, 401, 404, 500] as const) {
    test(`T1710 conversation read after ${way}`, async () => {
        const p = phone(async () => {
            if (way === 'network') throw new TypeError('Failed to fetch')
            return way === 'cut' ? new Response('{"sessionId":') : new Response('{}', { status: way })
        })
        try {
            const expected = [401, 404, 500].includes(Number(way)) ? [] : [-1]
            await expect(p.read()).rejects.toThrow()
            expect(p.retry()).toEqual(expected)
            await expect(p.read()).rejects.toThrow()
            expect(p.retry()).toEqual([...expected, ...expected])
        } finally {
            p.restore()
        }
    })
}

for (const action of ['close', 'read again']) {
    test(`T1710 no delayed retry after ${action}`, async () => {
        let reads = 0
        const p = phone(async () => ++reads === 1 ? new Response('{}', { status: 502 }) : Response.json({ sessionId: 's' }))
        try {
            await expect(p.read()).rejects.toThrow()
            if (action === 'close') p.close()
            else expect(await p.read()).toEqual({ sessionId: 's' })
            expect(p.retry()).toEqual([])
        } finally {
            p.restore()
        }
    })
}

test('T1710 a read that keeps failing is retried five times, and again after one that works', async () => {
    let works = false
    const p = phone(async () => works ? Response.json({ sessionId: 's' }) : new Response('{}', { status: 503 }))
    const failSix = async (): Promise<number> => {
        for (let read = 0; read < 6; read++) {
            await expect(p.read()).rejects.toThrow()
            p.retry()
        }
        return p.retry().length
    }
    try {
        expect(await failSix()).toBe(5)
        works = true
        await p.read()
        works = false
        expect(await failSix()).toBe(10)
    } finally {
        p.restore()
    }
})
