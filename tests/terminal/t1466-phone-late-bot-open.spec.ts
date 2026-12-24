import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1466 — Waking a bot takes the Mac seconds. A person who opened another session on the phone meanwhile stays there: the late
 * answer does not take the screen, as it does not on the Mac. Closing the list is no such choice: the bot still opens.
 */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PhoneBotsGroup } from '@r/phone/PhoneBotsGroup'

let answer = () => {}
Object.assign(window, {
    answer: () => answer(),
    fetch: () => new Promise((resolve) => { answer = () => resolve(new Response(JSON.stringify({ sessionId: 'bot-session', status: 'opened' }), { status: 200 })) })
})
const start = new URLSearchParams(location.search)
const wide = start.has('wide')
const bots = [{ name: 'scout', sessionId: null, needsYou: 0, todo: 0 }]
function Page() {
    const [shown, show] = useState(start.get('session'))
    const [list, setList] = useState(true)
    // as PhoneApp's navigate: the session goes into the address
    const go = (id: string) => {
        history.pushState(null, '', '?' + new URLSearchParams({ session: id }))
        show(id)
        if (!wide) setList(false)
    }
    return <><output>{shown}</output><button onClick={() => go('other')}>Other session</button><button onClick={() => setList(false)}>Close the list</button>
        {list && <PhoneBotsGroup bots={bots as never} activeId={shown} canDrive onOpened={go} onItems={() => {}} />}</>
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
