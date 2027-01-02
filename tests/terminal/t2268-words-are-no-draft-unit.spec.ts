import { expect, test } from '@playwright/test'
import { ID, sleep, twoSenders } from './fixtures/two-senders'

/** T2268 — words an API caller is sending are not taken out of the terminal as a draft the person was writing. */
const WORDS = 'please look at the failing build'

for (const echoMs of [0, 30]) test(`T2268 the Chat is opened while words go in, the screen ${echoMs} ms behind: the agent gets them once`, async () => {
    await Promise.all([0, 40, 80, 120, 150, 160, 170, 180, 200].map(async (gap) => {
        const it = await twoSenders({ echoMs })
        const sent = it.lead({ text: WORDS })
        await it.wrote('api')
        await sleep(gap)
        expect(await it.chat.takeTerminalDraft(ID), `${gap} ms`).toEqual({ status: 'empty' })
        expect([await sent, it.prompts, it.pane.draft], `${gap} ms`).toEqual(['sent', [WORDS], ''])
    }))
})

test('T2268 what Stop brings back is not looked for among words that go in', async () => {
    const it = await twoSenders({ echoMs: 30 })
    const sent = it.lead({ text: WORDS })
    await it.wrote('api')
    await sleep(60)
    expect(await it.chat.takeTerminalDraft(ID, undefined, 'what I asked before')).toEqual({ status: 'empty' })
    expect([await sent, it.prompts]).toEqual(['sent', [WORDS]])
})

test('T2268 the person clears words on their way in and writes their own: those go to the Chat', async () => {
    const it = await twoSenders()
    const sent = it.lead({ text: WORDS })
    await it.wrote('api')
    it.pane.draft = 'my own words'
    it.draw()
    expect(await it.chat.takeTerminalDraft(ID)).toEqual({ status: 'moved', text: 'my own words' })
    await sent
    expect(it.prompts).toEqual([])
})

for (const echoMs of [0, 30]) test(`T2268 words typed over a draft of the person, the screen ${echoMs} ms behind: nothing is taken out, and the Chat says so`, async () => {
    const it = await twoSenders({ draft: 'half a thought ', echoMs })
    const sent = it.api.sendInput(ID, { client: 'lead', text: WORDS })
    await it.wrote('api')
    for (const gap of [0, 60]) {
        await sleep(gap)
        expect(await it.chat.takeTerminalDraft(ID), `${gap} ms`).toEqual({ status: 'left', reason: 'kept' })
    }
    await sent
    expect(it.prompts).toEqual([`half a thought ${WORDS}`])
})

test('T2268 what the person adds to words on their way in stays with them, and the Chat says so', async () => {
    const it = await twoSenders()
    const sent = it.lead({ text: WORDS })
    await it.wrote('api')
    it.pane.draft += ' and the lint'
    it.draw()
    expect(await it.chat.takeTerminalDraft(ID)).toEqual({ status: 'left', reason: 'kept' })
    await sent
    expect(it.keys.filter((key) => key.from === 'chat')).toEqual([])
})

for (const [shown, text] of [[WORDS.slice(0, 12), WORDS], ['[Pasted text #1 +3 lines]', WORDS], ['하', '한글로 답해 줘']]) test(`T2268 words on their way in that the box shows as «${shown}» are no draft`, async () => {
    const it = await twoSenders()
    const sent = it.lead({ text })
    await it.wrote('api')
    it.pane.draft = shown
    it.draw()
    expect(await it.chat.takeTerminalDraft(ID)).toEqual({ status: 'empty' })
    await sent
    expect(it.keys.filter((key) => key.from === 'chat')).toEqual([])
})

test('T2268 a draft of the person goes to the Chat as before, also after words that were sent, released or refused', async () => {
    const it = await twoSenders({ draft: 'half a thought' })
    expect(await it.lead({ text: WORDS })).toMatchObject({ code: 'input_busy', written: false })
    expect(await it.chat.takeTerminalDraft(ID)).toEqual({ status: 'moved', text: 'half a thought' })
    expect(await it.lead({ text: WORDS })).toBe('sent')
    const released = it.lead({ text: WORDS })
    await it.wrote('api')
    it.api.endControlGeneration(ID)
    expect(await released).toMatchObject({ written: true })
    it.pane.draft = 'another thought'
    it.draw()
    expect(await it.chat.takeTerminalDraft(ID)).toEqual({ status: 'moved', text: 'another thought' })
})

test('T2268 words left in the input on purpose can be taken', async () => {
    const it = await twoSenders()
    await it.lead({ text: WORDS, submit: false })
    expect(await it.chat.takeTerminalDraft(ID)).toEqual({ status: 'moved', text: WORDS })
})

test('T2268 a draft of the person goes to the Chat also between an API caller\'s keys, and their Enter does not send it', async () => {
    const it = await twoSenders({ draft: 'half a thought' })
    const keys = it.lead({ keys: ['left', 'right', 'enter'] })
    await it.wrote('api')
    expect(await it.chat.takeTerminalDraft(ID)).toEqual({ status: 'moved', text: 'half a thought' })
    await keys
    expect(it.prompts).toEqual([])
})
