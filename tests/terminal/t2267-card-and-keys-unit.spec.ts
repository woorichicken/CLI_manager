import { expect, test } from '@playwright/test'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { ID, sleep, twoSenders } from './fixtures/two-senders'

/** T2267 — a question answered on a Chat card and with an API caller's keys at once takes one of the two answers, never a third. */
const COLOUR = { q: 'Which colour?', options: ['Red', 'Blue', 'Green', 'Black'] }
const NEXT = { q: 'Which size?', options: ['Small', 'Large'] }
const BLUE = ['down', 'enter']
const GREEN = 2
const REFUSED = { code: 'awaiting_input', written: false }

for (const first of ['card', 'keys'] as const) {
    test(`T2267 the ${first} first, the other up to 120 ms later: one answer counts and the other is refused untyped`, async () => {
        await Promise.all([0, 15, 30, 45, 60, 75, 90, 105, 120].map(async (gap) => {
            const it = await twoSenders({ questions: [COLOUR] })
            const press = await it.card()
            const [card, keys] = await Promise.all([
                sleep(first === 'card' ? 0 : gap).then(() => press(GREEN)),
                sleep(first === 'keys' ? 0 : gap).then(() => it.lead({ keys: BLUE }))
            ])
            expect(['Green', 'Blue'], `${gap} ms`).toContain(it.chosen[0])
            if (it.chosen[0] === 'Green') expect(card, `${gap} ms`).toBe('answered')
            else {
                expect(['prompt_changed', 'not_answerable'], `${gap} ms`).toContain(card)
                expect([keys, it.keys.filter((key) => key.from === 'chat').length], `${gap} ms`).toEqual(['sent', 0])
            }
        }))
    })
}

test('T2267 keys that come while a card is being answered type nothing, and the next question is left alone', async () => {
    const it = await twoSenders({ questions: [COLOUR, NEXT] })
    const press = await it.card()
    const keys = it.lead({ keys: BLUE })
    expect(await press(3)).toBe('answered')
    expect(await keys).toEqual(REFUSED)
    expect(it.chosen).toEqual(['Black'])
})

test('T2267 keys sent before a card was answered do not go to the question that comes up after it', async () => {
    await Promise.all([0, 10, 20, 30, 40].map(async (gap) => {
        const it = await twoSenders({ questions: [COLOUR, NEXT] })
        const press = await it.card()
        const keys = it.lead({ keys: BLUE })
        await sleep(gap)
        expect(await press(0), `${gap} ms`).toBe('answered')
        expect([await keys, it.chosen], `${gap} ms`).toEqual([REFUSED, ['Red']])
        expect([await it.lead({ keys: BLUE }), it.chosen], `${gap} ms`).toEqual(['sent', ['Red', 'Large']])
    }))
})

test('T2267 keys that came with words do not go to the question after the one a card answered meanwhile', async () => {
    const it = await twoSenders()
    const beforeKey = it.api as unknown as { settleAfterEscape(): Promise<void> }
    let answered = (): void => {}
    const card = new Promise<void>((done) => { answered = done })
    const atKeys = new Promise<void>((reached) => { beforeKey.settleAfterEscape = async () => { if (it.prompts.length) { reached(); await card } } })
    const sent = it.lead({ text: 'go on', keys: BLUE })
    await atKeys
    it.pane.questions.push(COLOUR, NEXT)
    it.draw()
    expect(await (await it.card())(0)).toBe('answered')
    answered()
    expect([await sent, it.chosen]).toEqual([{ code: 'awaiting_input', written: true }, ['Red']])
})

test('T2267 words typed after a card was answered are submitted by the Enter that came with them', async () => {
    const it = await twoSenders()
    const beforeText = it.api as unknown as { settleAfterEscape(): Promise<void> }
    let answered = (): void => {}
    const card = new Promise<void>((done) => { answered = done })
    const atText = new Promise<void>((reached) => { beforeText.settleAfterEscape = async () => { reached(); await card } })
    const sent = it.lead({ text: 'go on', submit: false, keys: ['enter'] })
    await atText
    it.pane.questions.push(COLOUR)
    it.draw()
    expect(await (await it.card())(0)).toBe('answered')
    answered()
    expect([await sent, it.prompts, it.chosen]).toEqual(['sent', ['go on'], ['Red']])
})

test('T2267 keys sent before a card whose answer was refused answer the question', async () => {
    const it = await twoSenders({ questions: [COLOUR, NEXT] })
    const press = await it.card()
    const keys = it.lead({ keys: BLUE })
    expect(await press(9)).toBe('bad_answer')
    expect([await keys, it.chosen]).toEqual(['sent', ['Blue']])
})

test('T2267 a card pressed while keys go in says so, and not that its question changed', async () => {
    const it = await twoSenders({ questions: [COLOUR] })
    const { signature } = (await it.chat.getConversation(ID)).prompt!
    const keys = it.lead({ keys: ['up', 'up', 'enter'] })
    await it.wrote('api')
    const refused = await it.chat.answerPrompt(ID, { signature, optionIndex: GREEN })
    expect(refused).toMatchObject({ status: 'rejected', reason: 'not_answerable', message: expect.stringContaining('was pressing keys in this terminal') })
    expect([await keys, it.chosen]).toEqual(['sent', ['Red']])
})

test('T2267 words on their way in do not hold a card back', async () => {
    const it = await twoSenders()
    const words = it.lead({ text: 'please go on' })
    await it.wrote('api')
    it.pane.questions.push(COLOUR)
    it.draw()
    expect(await (await it.card())(GREEN)).toBe('answered')
    expect(await words).toBe('sent')
    expect([it.chosen, it.prompts]).toEqual([['Green'], ['please go on']])
})

test('T2267 keys after words of the same request: the words went in, and the caller is told only the keys did not', async () => {
    const it = await twoSenders()
    const sent = it.api.sendInput(ID, { client: 'lead', text: 'please go on', keys: BLUE }).then(() => null, (error) => error)
    while (!it.keys.some((key) => key.data === '\r')) await sleep(1)
    it.api.typing.set(ID, 'card')
    const refused = await sent
    expect([refused.code, refused.details.written, it.prompts]).toEqual(['awaiting_input', true, ['please go on']])
    expect(refused.message).toContain('the keys after what was already typed were not pressed')
    expect(refused.message).not.toContain('Enter was not pressed')
    expect(it.api.typing.get(ID)).toBe('card')
})

test('T2267 a card in a terminal that took the place of the one the keys were for is answered', async () => {
    const it = await twoSenders({ questions: [COLOUR] })
    const keys = it.lead({ keys: BLUE })
    await it.wrote('api')
    it.pane.at = 0
    it.draw()
    it.replaced()
    expect(await (await it.card())(GREEN)).toBe('answered')
    await keys
    expect(it.chosen).toEqual(['Green'])
})

test('T2267 the app has the Chat look at the record the API keeps', () => {
    const main = readFileSync(path.join(__dirname, '../../src/main/index.ts'), 'utf8')
    const chat = main.slice(main.indexOf('new ConversationService({')).split('\n    openFork:')[0]
    expect(chat).toMatch(/get typing\(\) \{ return controlApiService\.typing \}/)
    expect(chat).toMatch(/get cardAnsweredAt\(\) \{ return controlApiService\.cardAnsweredAt \}/)
})

test.describe('T2267 the next answer is taken after one that did not end well:', () => {
    const cases: Array<[string, (it: Awaited<ReturnType<typeof twoSenders>>) => Promise<void>]> = [
        ['the session was released between two keys', async (it) => {
            const keys = it.lead({ keys: BLUE })
            await it.wrote('api')
            it.api.endControlGeneration(ID)
            expect(await keys).toMatchObject({ written: true })
        }],
        ['the terminal went away between two keys', async (it) => {
            const keys = it.lead({ keys: BLUE })
            await it.wrote('api')
            it.pane.closed = true
            expect(await keys).toMatchObject({ written: true })
        }],
        ['the terminal went away under a card', async (it) => {
            const card = (await it.card())(GREEN)
            await it.wrote('chat')
            it.pane.closed = true
            expect(await card).toBe('not_running')
        }],
        ['the card named no option of it', async (it) => {
            expect(await (await it.card())(9)).toBe('bad_answer')
        }]
    ]
    for (const [what, go] of cases) test(what, async () => {
        const it = await twoSenders({ questions: [COLOUR] })
        await go(it)
        Object.assign(it.pane, { closed: false, at: 0 })
        it.chat.forget(ID)
        it.draw()
        expect(await it.lead({ keys: ['down'] })).toBe('sent')
        expect(await (await it.card())(GREEN)).toBe('answered')
        expect(it.chosen).toEqual(['Green'])
    })
})
