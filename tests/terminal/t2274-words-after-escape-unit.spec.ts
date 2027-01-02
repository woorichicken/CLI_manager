import { expect, test } from '@playwright/test'
import { ID, sleep, twoSenders } from './fixtures/two-senders'

/** T2274 — words that go in right after Escape, pressed in the Chat or in the terminal, arrive whole and without a wait. */
const ESCAPE = '\x1b'
const ESCAPE_SETTLED_MS = 600
type Pane = Awaited<ReturnType<typeof twoSenders>>
const STOPS: Array<[string, (it: Pane) => unknown]> = [
    ['Stop in the Chat', (it) => it.chat.interrupt(ID)],
    ['Escape in the terminal', (it) => it.press(ESCAPE)]
]
const SENDERS: Array<[string, (it: Pane, text: string) => Promise<unknown>]> = [
    ['an API caller', (it, text) => it.lead({ text })],
    ['the Chat', (it, text) => it.chat.send(ID, text)]
]
const working = () => twoSenders({ working: true, slowEscape: true })

for (const [stop, press] of STOPS) for (const [who, send] of SENDERS) test(`T2274 ${who} right after ${stop}`, async () => {
    for (const text of ['go on', '계속해 줘']) {
        const it = await working()
        await press(it)
        await send(it, text)
        expect(it.prompts).toEqual([text])
        expect(it.keys[1].at - it.keys[0].at).toBeLessThan(ESCAPE_SETTLED_MS / 2)
    }
})

test('T2274 typed as before: without an Escape and once it was read', async () => {
    const it = await working()
    await it.lead({ text: 'go on' })
    await it.press(ESCAPE)
    await sleep(ESCAPE_SETTLED_MS)
    await it.lead({ text: 'go on' })
    expect(it.keys.map((key) => key.data)).toEqual(['go on', '\r', ESCAPE, 'go on', '\r'])
})

test('T2274 typed as before: a command sign, editing keys and an image path, which a paste would change', async () => {
    for (const text of ['/cost', '!ls', '# note', 'drop this\x15keep this', 'ab\x7fc', '"/tmp/two words.png"', './a.png', 'look at /tmp/a.JPG please']) {
        const it = await working()
        await it.press(ESCAPE)
        await it.lead({ text })
        expect(it.keys[1].data).toBe(text)
    }
})
