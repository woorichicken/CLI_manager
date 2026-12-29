import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1466 — Waking a bot takes the Mac seconds. A person who opened another session on the phone meanwhile, a view or a bot's
 * questions, stays there: the late answer does not take the screen, nor an answer being typed. Closing the list is no such
 * choice: the bot still opens.
 */

const ENTRY = `
import { useCallback, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PhoneBotsGroup } from '@r/phone/PhoneBotsGroup'
import { PhoneBotQuestionsSheet } from '@r/phone/PhoneBotQuestionsSheet'

let answer = () => {}
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 })
const question = { checklistId: 'c', itemId: 'i', askId: 'a', checklistTitle: 'Plan', n: 1, text: 'Pick a date', question: 'Which day?', replies: [] }
Object.assign(window, {
    answer: () => answer(),
    fetch: (address: string) => String(address).endsWith('/open')
        ? new Promise((resolve) => { answer = () => resolve(json({ sessionId: 'bot-session', status: 'opened' })) })
        : Promise.resolve(json({ questions: [question], upNext: [], sent: [] }))
})
const start = new URLSearchParams(location.search)
const wide = start.has('wide')
const bots = [{ name: 'scout', sessionId: null, needsYou: 1, todo: 0 }]
function Page() {
    const [shown, show] = useState(start.get('session'))
    const [list, setList] = useState(true)
    const [asked, setAsked] = useState(false)
    const closeQuestions = useCallback(() => setAsked(false), [])
    // as PhoneApp's navigate: the session goes into the address
    const go = (id: string) => {
        history.pushState(null, '', '?' + new URLSearchParams({ session: id }))
        show(id)
        if (!wide) setList(false)
    }
    // as PhoneApp's openBoard: an entry of its own at the same address
    const openBoard = () => {
        history.pushState('phone-board', '', location.href)
        setList(false)
    }
    return <><output>{shown}</output><button onClick={() => go('other')}>Other session</button><button onClick={() => setList(false)}>Close the list</button><button onClick={openBoard}>Board</button>
        {list && <PhoneBotsGroup onLead={start.has('leads') ? () => {} : undefined} data={{ bots, sessions: [] } as never} activeId={shown} canDrive onOpened={go} onItems={() => setAsked(true)} />}
        {list && asked && <PhoneBotQuestionsSheet bot="scout" title="scout" openedAt="needs-you" canAnswer onClose={closeQuestions} onAnswered={() => {}} />}</>
}
createRoot(document.getElementById('root')!).render(<Page />)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

async function pressBot(search: string): Promise<void> {
    const url = new URL(view.page.url())
    url.search = search
    await view.page.goto(url.href)
    await view.page.getByTestId('phone-bot-row').click()
    await expect(view.page.getByTestId('phone-bot-sub')).toHaveText('Waking…')
}
const answer = async (): Promise<void> => {
    await view.page.evaluate(() => (window as unknown as { answer: () => void }).answer())
    await view.page.evaluate(() => new Promise((done) => setTimeout(done, 100)))
}
const shown = () => view.page.locator('output')

for (const [screen, search] of [['narrow', '?session=first'], ['wide', '?session=first&wide']]) test(`T1466 the session chosen meanwhile stays on screen: ${screen}`, async () => {
    await pressBot(search)
    await view.page.getByRole('button', { name: 'Other session' }).click()
    await answer()
    await expect(shown()).toHaveText('other')
})

test('T1466 an answer being typed to a bot stays, and the bot opens at the next tap', async () => {
    await pressBot('?session=first')
    await view.page.getByTestId('phone-bot-needs').click()
    const typed = view.page.getByTestId('phone-bot-answer-input')
    await typed.fill('Friday, if')
    await answer()
    await expect(shown()).toHaveText('first')
    await expect(typed).toHaveValue('Friday, if')

    await typed.press('Escape')
    await expect(typed).toHaveCount(0)
    await view.page.getByTestId('phone-bot-row').click()
    await expect(view.page.getByTestId('phone-bot-sub')).toHaveText('Waking…')
    await answer()
    await expect(shown()).toHaveText('bot-session')
})

test('T1466 a view opened meanwhile stays on screen', async () => {
    await pressBot('?session=first')
    await view.page.getByRole('button', { name: 'Board' }).click()
    await answer()
    await expect(shown()).toHaveText('first')
})

test('T1466 with nothing else chosen the bot is shown once it is awake', async () => {
    await pressBot('?session=first')
    await answer()
    await expect(shown()).toHaveText('bot-session')
})

test('T1466 the list closed over the same session: the bot is shown once it is awake', async () => {
    await pressBot('?session=first')
    await view.page.getByRole('button', { name: 'Close the list' }).click()
    await answer()
    await expect(shown()).toHaveText('bot-session')
})

test('T2053 switching to Leads while a bot wakes keeps the new view', async () => {
    await pressBot('?session=first&leads')
    const leads = view.page.locator('[data-bots-view="leads"]')
    await leads.click()
    await answer()
    await expect(shown()).toHaveText('first', { timeout: 1000 })
    await expect(leads).toHaveAttribute('aria-pressed', 'true')
})
