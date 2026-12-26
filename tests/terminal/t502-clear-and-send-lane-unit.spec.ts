import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { ConversationService } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'

/**
 * T502 — fb-1217-chat W1: what empties or fills Claude's input box from the Chat goes one at a time, in the
 * session's typing lane, and only while the sender may still type and the same agent and conversation are there.
 * - «Clear and send» pressed Ctrl+K · Ctrl+U outside the lane and before asking which program is in front.
 * - Taking the draft back (Terminal → Chat, Stop's prompt) and placing one (Chat → Terminal) ran outside the lane:
 *   a place landing while a take waited for the box to empty made the take see text, give up, and the draft it had
 *   just cleared never reached the Chat.
 * - A phone that lost access while waiting for the lane, or between the rounds of clearing a long prompt, still
 *   sent keys; a take that waited still cleared after the agent left or the conversation changed.
 * Every case states what each call returned, which text is left where, and every byte that reached the terminal.
 */

const COLS = 100
const ROWS = 24
const RULE = '─'.repeat(COLS)
const BACKSPACE = '\x7f'

interface Harness {
    service: ConversationService
    writes: string[]
    typed: string[]
    box(): string[]
    setBox(rows: string[]): Promise<void>
    holdNextType(): void
    releaseType(): void
    gateFlushAfterClear(): void
    releaseFlush(): void
    setFront(front: string | null): void
    setConversation(id: string): void
    setAgent(name: string): void
}

async function harness(): Promise<Harness> {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: COLS, rows: ROWS }), hasTerminal: () => true } as never)
    events.emit('created', 's1', COLS, ROWS)
    let rows: string[] = []
    const draw = async (): Promise<void> => {
        const box = rows.length === 0 ? ['❯ '] : rows.map((row, at) => (at === 0 ? `❯ ${row}` : `  ${row}`))
        events.emit('output', 's1', `\x1b[2J\x1b[H${['⏺ done', '', RULE, ...box, RULE, '  ? for shortcuts'].join('\r\n')}`)
        await mirror.flush('s1')
    }
    await draw()
    let front: string | null = '4242'
    let conversation = 'c1'
    let agent = 'claude'
    let holdType = false
    let typeRelease: () => void = () => undefined
    let gateArmed = false
    let flushGate: Promise<void> | null = null
    let flushRelease: () => void = () => undefined
    const gated = Object.create(mirror) as TerminalMirror
    gated.flush = async (id: string): Promise<boolean> => {
        if (flushGate) {
            const gate = flushGate
            flushGate = null
            await gate
        }
        return mirror.flush(id)
    }
    const writes: string[] = []
    const typed: string[] = []
    const service = new ConversationService({
        session: () => ({ cwd: '/w', cliSessionId: conversation, cliToolName: agent }),
        reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
        mirror: gated,
        hasTerminal: () => true,
        writeInput: (_id, data) => {
            writes.push(data)
            if (data === '\x15') {
                rows = rows.slice(0, -1)
                if (gateArmed) {
                    gateArmed = false
                    flushGate = new Promise<void>((resolve) => (flushRelease = resolve))
                }
            } else if (data !== '\x0b' && data !== BACKSPACE) {
                rows = rows.length === 0 ? [data] : [rows[0] + data, ...rows.slice(1)]
            }
            void draw()
        },
        type: async (_id, text) => {
            typed.push(text)
            if (holdType) {
                holdType = false
                await new Promise<void>((resolve) => (typeRelease = resolve))
            }
            return true
        },
        onChange: () => undefined,
        agentProcess: async () => front
    })
    return {
        service,
        writes,
        typed,
        box: () => [...rows],
        setBox: async (next) => {
            rows = next
            await draw()
        },
        holdNextType: () => (holdType = true),
        releaseType: () => typeRelease(),
        gateFlushAfterClear: () => (gateArmed = true),
        releaseFlush: () => flushRelease(),
        setFront: (next) => (front = next),
        setConversation: (id) => (conversation = id),
        setAgent: (name) => (agent = name)
    }
}

const tick = (ms = 40): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

test.describe('T502 Clear and send', () => {
    test('only the shell in front: refused as no agent, the draft stays, no byte sent', async () => {
        const h = await harness()
        h.setFront(null)
        await h.setBox(['half typed'])
        const result = await h.service.send('s1', 'hello', undefined, { clearDraft: 'half typed' })
        expect(result).toMatchObject({ status: 'rejected', reason: 'no_agent' })
        expect(h.box()).toEqual(['half typed'])
        expect(h.writes).toEqual([])
        expect(h.typed).toEqual([])
    })

    test('a message being typed: the keys wait for it, then the draft is cleared and the new message goes', async () => {
        const h = await harness()
        h.holdNextType()
        const first = h.service.send('s1', 'first message')
        await tick(20)
        await h.setBox(['half typed'])
        const second = h.service.send('s1', 'hello', undefined, { clearDraft: 'half typed' })
        await tick(60)
        expect(h.writes).toEqual([])
        h.releaseType()
        expect(await first).toEqual({ status: 'sent' })
        expect(await second).toEqual({ status: 'sent' })
        expect(h.writes).toEqual(['\x0b', '\x15'])
        expect(h.typed).toEqual(['first message', 'hello'])
        expect(h.box()).toEqual([])
    })

    test('revoke while waiting for the lane: refused as revoked, the draft stays, no byte sent', async () => {
        const h = await harness()
        h.holdNextType()
        const first = h.service.send('s1', 'first message')
        await tick(20)
        await h.setBox(['half typed'])
        let allowed = true
        const second = h.service.send('s1', 'hello', { origin: 'device:phone-1', allowed: () => allowed }, { clearDraft: 'half typed' })
        await tick(60)
        allowed = false
        h.releaseType()
        expect(await first).toEqual({ status: 'sent' })
        expect(await second).toMatchObject({ status: 'rejected', reason: 'revoked' })
        expect(h.box()).toEqual(['half typed'])
        expect(h.writes).toEqual([])
        expect(h.typed).toEqual(['first message'])
    })
})

test.describe('T502 taking the draft back, placing one', () => {
    test('revoke while waiting for the lane: the draft stays in the terminal, no byte sent', async () => {
        const h = await harness()
        h.holdNextType()
        const first = h.service.send('s1', 'first message')
        await tick(20)
        await h.setBox(['left at the mac'])
        let allowed = true
        const take = h.service.takeTerminalDraft('s1', { origin: 'device:phone-1', allowed: () => allowed })
        await tick(60)
        allowed = false
        h.releaseType()
        expect(await first).toEqual({ status: 'sent' })
        expect(await take).toEqual({ status: 'left', reason: 'kept' })
        expect(h.box()).toEqual(['left at the mac'])
        expect(h.writes).toEqual([])
    })

    test('revoke between the rounds of clearing Stop\'s long prompt: no key after the first round', async () => {
        const h = await harness()
        await h.setBox(['line one of the prompt', 'line two of the prompt'])
        let allowed = true
        const phone = { origin: 'device:phone-1', allowed: () => allowed }
        const watch = setInterval(() => {
            if (h.writes.includes('\x15')) allowed = false
        }, 1)
        try {
            const take = await h.service.takeTerminalDraft('s1', phone, 'line one of the prompt line two of the prompt')
            expect(take).toEqual({ status: 'left', reason: 'kept' })
        } finally {
            clearInterval(watch)
        }
        expect(h.writes).toEqual(['\x0b', '\x15'])
        expect(h.box()).toEqual(['line one of the prompt'])
    })

    test('a place landing while a take waits for the box to empty: both texts arrive whole, in order', async () => {
        const h = await harness()
        await h.setBox(['draft A'])
        h.gateFlushAfterClear()
        const take = h.service.takeTerminalDraft('s1')
        await tick(30)
        expect(h.writes).toEqual(['\x0b', '\x15'])
        const place = h.service.placeDraftInTerminal('s1', 'message B')
        await tick(60)
        h.releaseFlush()
        expect(await take).toEqual({ status: 'moved', text: 'draft A' })
        expect(await place).toEqual({ status: 'placed' })
        expect(h.writes).toEqual(['\x0b', '\x15', 'message B'])
        expect(h.box()).toEqual(['message B'])
    })

    test('the conversation changes while a take waits: nothing cleared, the draft stays', async () => {
        const h = await harness()
        h.holdNextType()
        const first = h.service.send('s1', 'first message')
        await tick(20)
        await h.setBox(['left at the mac'])
        const take = h.service.takeTerminalDraft('s1')
        await tick(40)
        h.setConversation('c2')
        h.releaseType()
        expect(await first).toEqual({ status: 'sent' })
        expect(await take).toEqual({ status: 'left', reason: 'kept' })
        expect(h.box()).toEqual(['left at the mac'])
        expect(h.writes).toEqual([])
    })

    test('the agent leaves while a take waits: nothing cleared, the draft stays', async () => {
        const h = await harness()
        h.holdNextType()
        const first = h.service.send('s1', 'first message')
        await tick(20)
        await h.setBox(['left at the mac'])
        const take = h.service.takeTerminalDraft('s1')
        await tick(40)
        h.setFront(null)
        h.releaseType()
        expect(await first).toEqual({ status: 'sent' })
        expect(await take).toEqual({ status: 'left', reason: 'kept' })
        expect(h.box()).toEqual(['left at the mac'])
        expect(h.writes).toEqual([])
    })

    test('the take on its own still moves the draft: two keys, the box empty', async () => {
        const h = await harness()
        await h.setBox(['left at the mac'])
        expect(await h.service.takeTerminalDraft('s1')).toEqual({ status: 'moved', text: 'left at the mac' })
        expect(h.writes).toEqual(['\x0b', '\x15'])
        expect(h.box()).toEqual([])
    })

    for (const change of ['conversation', 'agent'] as const) {
        test(`the ${change} changes while a place waits for the lane: refused, the box untouched, no byte sent`, async () => {
            const h = await harness()
            h.holdNextType()
            const first = h.service.send('s1', 'first message')
            await tick(20)
            const place = h.service.placeDraftInTerminal('s1', 'written for the first conversation')
            await tick(40)
            if (change === 'conversation') h.setConversation('c2')
            else h.setAgent('codex')
            h.releaseType()
            expect(await first).toEqual({ status: 'sent' })
            expect(await place).toEqual({ status: 'refused', reason: 'no_agent' })
            expect(h.box()).toEqual([])
            expect(h.writes).toEqual([])
            expect(h.typed).toEqual(['first message'])
        })
    }

    test('a place on its own still types the draft into the box', async () => {
        const h = await harness()
        expect(await h.service.placeDraftInTerminal('s1', 'written here')).toEqual({ status: 'placed' })
        expect(h.writes).toEqual(['written here'])
        expect(h.box()).toEqual(['written here'])
    })
})
