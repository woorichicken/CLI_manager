import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1711 — An answer being written to a bot's question on the phone stays: after the sheet was
 * closed and after a reload. It is gone once it was sent, also when the sheet was closed on its way; one the Mac refused
 * is still there. Another question on the same item, or on another one, starts empty.
 */

const ENTRY = `
import { useCallback, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PhoneBotQuestionsSheet } from '@r/phone/PhoneBotQuestionsSheet'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status })
const item = (itemId: string, question: string, askId?: string) => ({ checklistId: 'c', itemId, askedAt: Number(query.get('at') ?? 1000), ...(askId ? { askId } : {}), checklistTitle: 'Plan', n: 1, text: 'Pick a date', question, replies: [] })
const query = new URLSearchParams(location.search)
let questions = [item('i', query.get('question') ?? 'Which day?', query.has('old') ? undefined : query.get('ask') ?? 'a1'), item('other', 'Which room?', 'b1')]
const sent: string[] = []
let arrive = () => {}
let refuses = false
Object.assign(window, { sent, arrive: () => arrive(), refuse: () => { refuses = true } })
window.fetch = ((url: string, init?: RequestInit) => {
    if (init?.method !== 'POST') return Promise.resolve(json({ questions, upNext: [], sent: [] }))
    const answered = JSON.parse(String(init.body))
    if (refuses) return Promise.resolve(json({ error: 'not_now', message: 'Not now.' }, 409))
    sent.push(answered.text)
    return new Promise((resolve) => {
        arrive = () => {
            if (refuses) return resolve(json({ error: 'not_now', message: 'Not now.' }, 409))
            questions = questions.filter((question) => question.itemId !== answered.itemId)
            resolve(json({ status: 'answered' }))
        }
    })
}) as never
function Page() {
    const [open, setOpen] = useState(false)
    const close = useCallback(() => setOpen(false), [])
    return <><button onClick={() => setOpen(true)}>Questions</button>
        {open && <PhoneBotQuestionsSheet bot="scout" title="scout" openedAt="needs-you" canAnswer onClose={close} onAnswered={() => {}} />}</>
}
createRoot(document.getElementById('root')!).render(<Page />)
`

interface Probe { sent: string[]; arrive: () => void; refuse: () => void }
const WORDS = 'Friday, after\nthe review'
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.evaluate(() => localStorage.clear())
    await load('')
    await open()
})
test.afterAll(async () => view.close())

async function load(search: string): Promise<void> {
    const url = new URL(view.page.url())
    url.search = search
    await view.page.goto(url.href)
}
const box = (item = 'i') => view.page.locator(`[data-testid="phone-bot-question"][data-item-id="${item}"]`).getByTestId('phone-bot-answer-input')
const open = async (): Promise<void> => {
    await view.page.getByRole('button', { name: 'Questions', exact: true }).click()
    await expect(box('other')).toBeVisible()
}
const close = async (): Promise<void> => {
    await view.page.getByTestId('phone-bot-questions-close').click()
    await expect(view.page.getByTestId('phone-bot-questions')).toHaveCount(0)
}
const send = (): Promise<void> => view.page.getByTestId('phone-bot-answer-send').first().click()
const probe = <T>(run: (page: Probe) => T): Promise<T> => view.page.evaluate(`(${run.toString()})(window)`) as Promise<T>

test('T1711 the words are there again after the sheet was closed, and after a reload', async () => {
    await box().fill(WORDS)
    await close()
    await open()
    await expect(box()).toHaveValue(WORDS)
    await expect(box('other')).toHaveValue('')
    await load('')
    await open()
    await expect(box()).toHaveValue(WORDS)
    await box().fill('')
    await close()
    await open()
    await expect(box()).toHaveValue('')
})

test('T1711 another question on the item starts empty', async () => {
    await box().fill(WORDS)
    await load('?ask=a2')
    await open()
    await expect(box()).toHaveValue('')
})

test('T1711 so does one from an app that gives its questions no id', async () => {
    await load('?old')
    await open()
    await box().fill(WORDS)
    await close()
    await open()
    await expect(box()).toHaveValue(WORDS)
    await load('?old&at=2000&question=Which+month%3F')
    await open()
    await expect(box()).toHaveValue('')
})

test('T1711 sent words are gone, also when the sheet was closed on their way', async () => {
    await box().fill(WORDS)
    await send()
    await expect.poll(() => probe((p) => p.sent)).toEqual([WORDS])
    await close()
    await probe((p) => p.arrive())
    await view.page.waitForTimeout(100)
    await load('')
    await open()
    await expect(box()).toHaveValue('')
})

test('T1711 refused words stay', async () => {
    await box().fill(WORDS)
    await probe((p) => p.refuse())
    await send()
    await expect(view.page.getByTestId('phone-bot-answer-problem')).toHaveText('Not now.')
    await close()
    await open()
    await expect(box()).toHaveValue(WORDS)
})

test('T1711 an old Mac asks the same words again at a different time', async () => {
    await load('?old&at=1000')
    await open()
    await box().fill(WORDS)
    await load('?old&at=9999')
    await open()
    await expect(box()).toHaveValue('')
})

test('T1711 a sheet opened again shows the answer still on its way', async () => {
    await box().fill(WORDS)
    await send()
    await expect(box()).toHaveValue(WORDS)
    await close()
    await open()
    await expect(box()).toHaveValue(WORDS)
    await probe(p => p.arrive())
    await load('')
    await open()
    await expect(box()).toHaveValue('')
})

for (const refused of [true, false]) {
    test(`T1711 an answer that was ${refused ? 'refused' : 'accepted'} leaves the newer draft alone`, async () => {
        await box().fill(WORDS)
        await send()
        await close()
        await open()
        await box().fill('Saturday')
        if (refused) await probe(p => p.refuse())
        await probe(p => p.arrive())
        await load('')
        await open()
        await expect(box()).toHaveValue('Saturday')
    })
}

test('T1711 a newer draft that was cleared stays empty when the answer before it is refused', async () => {
    await box().fill(WORDS)
    await send()
    await close()
    await open()
    await box().fill('Saturday')
    await box().fill('')
    await probe(p => { p.refuse(); p.arrive() })
    await expect(view.page.getByTestId('phone-bot-answer-send').first()).toBeDisabled()
    await view.page.waitForTimeout(100)
    await close()
    await open()
    await expect(box()).toHaveValue('')
})

test('T1711 what another tab kept meanwhile is not written over', async () => {
    const kept = { 'chat-drafts': JSON.stringify({ s1: 'half a Chat message' }), 'phone-bot-answer:c:i:a1': WORDS }
    await view.page.evaluate((items) => Object.entries(items).forEach(([key, value]) => localStorage.setItem(key, value)), kept)
    await box('other').fill('The big one')
    expect(await view.page.evaluate(() => ({ ...localStorage }))).toMatchObject(kept)
})

test('T1711 words cleared in the open sheet while they are on their way stay cleared when refused', async () => {
    await box().fill(WORDS)
    await send()
    await box().fill('')
    await probe(p => { p.refuse(); p.arrive() })
    await expect(view.page.getByTestId('phone-bot-answer-problem')).toHaveText('Not now.')
    await close()
    await open()
    await expect(box()).toHaveValue('')
})

test('T1711 an answer sent from an older tab leaves what a newer one kept for the same question', async () => {
    const key = 'phone-bot-answer:c:i:a1'
    const kept = (): Promise<string | null> => view.page.evaluate((name) => localStorage.getItem(name), key)
    await box().fill(WORDS)
    await view.page.evaluate((name) => localStorage.setItem(name, 'Saturday'), key)
    await send()
    expect(await kept()).toBe('Saturday')
    await probe(p => { p.refuse(); p.arrive() })
    await expect(view.page.getByTestId('phone-bot-answer-problem')).toHaveText('Not now.')
    expect(await kept()).toBe('Saturday')
})

test('T1711 an answer refused after its sheet was closed is still there', async () => {
    await box().fill(WORDS)
    await send()
    await close()
    await probe(p => { p.refuse(); p.arrive() })
    await view.page.waitForTimeout(100)
    await open()
    await expect(box()).toHaveValue(WORDS)
})

test('T1711 words another tab cleared do not come back when this one is refused', async () => {
    await box().fill(WORDS)
    await send()
    await view.page.evaluate(() => localStorage.removeItem('phone-bot-answer:c:i:a1'))
    await probe(p => { p.refuse(); p.arrive() })
    await expect(view.page.getByTestId('phone-bot-answer-problem')).toHaveText('Not now.')
    await close()
    await open()
    await expect(box()).toHaveValue('')
})

test('T1711 an answer sent as it was shown leaves what another tab wrote since', async () => {
    await box().fill(WORDS)
    await close()
    await open()
    await view.page.evaluate(() => localStorage.setItem('phone-bot-answer:c:i:a1', 'Saturday'))
    await send()
    await probe(p => p.arrive())
    await view.page.waitForTimeout(100)
    expect(await probe(p => p.sent)).toEqual([WORDS])
    await load('')
    await open()
    await expect(box()).toHaveValue('Saturday')
})
