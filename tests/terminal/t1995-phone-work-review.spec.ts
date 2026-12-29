import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T1995 — the phone's Work panel by itself: words go straight only to what they were begun for, a card is one question, the buttons keep their words when the page is enlarged. */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PhoneWorkPanel } from '@r/phone/PhoneWorkPanel'
import '@r/phone/phone-theme.css'
import '@r/phone/phone.css'

const calls = []
Object.assign(window, { calls, prompts: {}, answers: {} })
window.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : undefined
    if (init?.method === 'POST') calls.push([url, body])
    const id = String(url).match(/chat[/]([^/]+)[/]conversation/)?.[1]
    const answer = id ? await window.prompts[id] : window.answers[url] ?? { status: 'sent' }
    return new Response(JSON.stringify(id ? { prompt: answer ?? null } : answer.body ?? answer), { status: answer?.http ?? 200 })
}
function Page() {
    const [state, setState] = useState({ data: null, role: 'drive' })
    window.show = (data, role = 'drive') => setState({ data, role })
    return <main className="phone-shell" style={{ position: 'fixed', inset: 0, display: 'flex' }}><PhoneWorkPanel data={state.data} role={state.role} onClose={() => {}} onOpen={(s) => calls.push(['open', s.id])} onOpenBotSession={() => {}} onChanged={() => {}} /></main>
}
createRoot(document.getElementById('root')).render(<Page />)
`

type Shown = Window & { calls: unknown[][]; prompts: Record<string, unknown>; answers: Record<string, unknown>; show(data: object, role?: string): void }

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.evaluate(() => localStorage.clear())
    await view.page.reload()
})
test.afterAll(async () => view.close())

const at = (id: string) => view.page.getByTestId(id)
const show = (data: object, role = 'drive'): Promise<void> => view.page.evaluate(([d, r]) => (window as unknown as Shown).show(d as object, r as string), [data, role])
const answer = (url: string, value: unknown): Promise<void> => view.page.evaluate(([u, v]) => { (window as unknown as Shown).answers[u as string] = v }, [url, value])
/** A press as a person makes it: once the row has stood still (usePressGuard). */
const press = async (id: string): Promise<void> => {
    await view.page.waitForTimeout(550)
    await at(id).click()
}
const calls = (): Promise<unknown[][]> => view.page.evaluate(() => (window as unknown as Shown).calls)

const session = (id: string, state: string, more: object = {}) => ({ id, name: id, workspaceId: 'w', workspaceName: 'Shop', agent: 'claude', state, ...more })
const SEND = '/api/phone/chat/plan/send'
const NUMBERED = { sendId: expect.any(String) }
const DONE = '/api/phone/work/done'
const turn = (time: number, target: string | null = 'first', text = `Answer ${time}.`) => ({ kind: 'finished', key: 'finished:plan', sessionId: 'plan', at: time, text, ...(target ? { target } : {}) })
const data = (turns: object[], more: object = {}): object => ({ worksHere: true, sessionFolders: [], sessions: [session('plan', 'done')], work: { turns, finished: [], checking: 0, otherBots: [] }, ...more })

test('T1995 a reply written for one answer does not go under the next: it stays, and one press makes it the present one\'s', async () => {
    await show(data([turn(100)]))
    await at('phone-work-turn-open').click()
    await at('phone-work-reply-input').fill('Yes')
    await show(data([turn(200)]))
    await expect(at('phone-work-words')).toHaveText('Answer 200.')
    await view.page.waitForTimeout(550)
    await view.page.locator('.phone-work-reply form').evaluate((form: HTMLFormElement) => form.requestSubmit())
    await view.page.waitForTimeout(100)
    expect(await calls()).toEqual([])
    await expect(at('phone-work-reply-send')).toHaveCount(0)
    await expect(at('phone-work-reply-input')).toHaveValue('Yes')
    await expect(at('phone-work-turn')).not.toContainText('Answer 100.')
    await press('phone-work-reply-use')
    await press('phone-work-reply-send')
    await expect(at('phone-work-notice')).toBeVisible()
    expect(await calls()).toEqual([[SEND, { ...NUMBERED, text: 'Yes', draftTarget: 'first' }], [DONE, { turns: [{ id: 'plan', at: 200 }] }]])
})

test('T1995 words edited after the next answer came are still the earlier one\'s; an emptied box is the present one\'s', async () => {
    await show(data([turn(100)]))
    await at('phone-work-turn-open').click()
    await at('phone-work-reply-input').fill('Yes')
    await show(data([turn(200)]))
    await at('phone-work-reply-input').pressSequentially(' please')
    await expect(at('phone-work-reply-send')).toHaveCount(0)
    await at('phone-work-reply-input').fill('')
    await at('phone-work-reply-input').fill('No')
    await expect(at('phone-work-reply-send')).toBeEnabled()
    await show(data([turn(100)]))
    await expect(at('phone-work-reply-send')).toHaveCount(0)
})

test('T1995 another conversation is never picked by itself: refused, the words wait for the same one press', async () => {
    await show(data([turn(100)]))
    await at('phone-work-turn-open').click()
    await at('phone-work-reply-input').fill('Yes')
    await answer(SEND, { status: 'rejected', reason: 'conversation_changed', message: 'The conversation changed.', currentTarget: 'second' })
    await press('phone-work-reply-send')
    await expect(at('phone-work-reply-problem')).toHaveText('The conversation changed.')
    await expect(at('phone-work-reply-input')).toHaveValue('Yes')
    await expect(at('phone-work-reply-send')).toHaveCount(0)
    await answer(SEND, { status: 'sent' })
    await show(data([turn(100, 'second')]))
    expect(await calls()).toHaveLength(1)
    await press('phone-work-reply-use')
    await press('phone-work-reply-send')
    await expect(at('phone-work-notice')).toBeVisible()
    expect((await calls())[1]).toEqual([SEND, { ...NUMBERED, text: 'Yes', draftTarget: 'second' }])
})

test('T1995 a phone that may only watch now shows none of what was being written, nor the row it was for', async () => {
    await show(data([{ ...turn(100), kind: 'request', key: 'request:r', requestId: 'r', text: 'Sign in here', url: 'https://example.com/login' }]))
    await at('phone-work-turn-open').click()
    await at('phone-work-reply-input').fill('Yes')
    await show(data([]))
    await expect(at('phone-work-done')).toHaveCount(0)
    await expect(at('phone-work-reply-input')).toHaveValue('Yes')
    await show(data([]), 'watch')
    await expect(at('phone-work-turn')).toHaveCount(0)
    await show(data([]))
    await expect(at('phone-work-reply-input')).toHaveValue('Yes')
    await expect(at('phone-work-turn')).not.toContainText('Sign in here')
    await expect(at('phone-work-link')).toHaveCount(0)
    await show(data([turn(100)]), 'watch')
    await expect(at('phone-work-draft')).toHaveCount(0)
})

test('T1995 a turn whose conversation is not known opens the session in place of a reply', async () => {
    await show(data([turn(100, null, '')]))
    await at('phone-work-turn-open').click()
    await expect(at('phone-work-reply-input')).toHaveCount(0)
    await at('phone-work-open').click()
    expect(await calls()).toEqual([['open', 'plan']])
})

test('T1995 Done the Mac did not take says why, and the row stays', async () => {
    await show(data([turn(100)]))
    await answer(DONE, { http: 500, body: { error: 'not_saved', message: 'The Mac could not save it.' } })
    await press('phone-work-done')
    await expect(view.page.getByRole('alert')).toHaveText('The Mac could not save it.')
    await at('phone-work-turn-open').click()
    await at('phone-work-reply-input').fill('Yes')
    await press('phone-work-reply-send')
    await expect(at('phone-work-notice')).toContainText('The Mac could not save it.')
    await expect(at('phone-work-turn')).toBeVisible()
})

const prompt = (name: string, more: object = {}) => ({ kind: 'question', question: `${name} question?`, context: [`${name} context`], answerable: true, dialog: name, signature: `sig-${name}`, options: [{ index: 0, number: 1, label: `${name} yes` }, { index: 1, number: 2, label: 'No' }], ...more })

test('T1995 the title, the words above it and the buttons of a card are one question; no button before it is read', async () => {
    await view.page.evaluate(() => { (window as unknown as Shown).prompts.ship = new Promise((resolve) => { (window as unknown as { read: (p: unknown) => void }).read = resolve }) })
    await show(data([], { sessions: [session('ship', 'waiting', { question: 'Listed question?' })] }))
    const card = at('phone-work-question')
    await expect(card).toContainText('Listed question?')
    await at('phone-work-question-open').click()
    await expect(card).toContainText('Listed question?')
    await expect(card.getByTestId('phone-row-answer')).toHaveCount(0)
    await expect(at('phone-work-open-to-answer')).toHaveCount(0)
    await view.page.evaluate((p) => (window as unknown as { read: (p: unknown) => void }).read(p), prompt('Asked'))
    await expect(card).toContainText('Asked question?')
    await expect(card).toContainText('Asked context')
    await expect(card).not.toContainText('Listed question?')
    await view.page.waitForTimeout(550)
    await card.getByText('1. Asked yes').click()
    expect(await calls()).toEqual([['/api/phone/chat/ship/answer', { answer: { signature: 'sig-Asked', optionIndex: 0 } }]])
})

for (const { width, zoom } of [320, 390, 768].flatMap((width) => [{ width, zoom: 'page' }, { width, zoom: 'css' }])) {
    test(`T1995 at 150% the buttons of Work keep their words apart: ${width} px, ${zoom} zoom`, async () => {
        const list = { height: 700, width: zoom === 'page' ? Math.round(width / 1.5) : width }
        const cdp = await view.page.context().newCDPSession(view.page)
        await cdp.send('Emulation.setDeviceMetricsOverride', { ...list, deviceScaleFactor: 1, mobile: false })
        try {
            // beside the list at 768
            await view.page.evaluate(([css, side]) => {
                document.documentElement.style.setProperty('zoom', css ? '1.5' : '1')
                document.querySelector<HTMLElement>('main')!.style.left = `${side}px`
            }, [zoom === 'css', width === 768 && zoom === 'css' ? 300 : 0] as const)
            await show(data([turn(100)], { bots: [{ name: 'guide', sessionId: null, needsYou: 0, todo: 0 }] }))
            await expect(at('phone-work-view-teams')).toBeVisible()
            await at('phone-work-scope-all').click()
            await at('phone-work-turn-open').click()
            await expect(at('phone-work-reply-input')).toBeVisible()
            const clipped = await view.page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('.phone-work-segment button, .phone-work-head button, .phone-work-body button')).filter((button) => {
                const words = document.createRange()
                words.selectNodeContents(button)
                const text = words.getBoundingClientRect()
                const box = button.getBoundingClientRect()
                return text.left < box.left - 0.5 || text.right > box.right + 0.5 || box.right > innerWidth + 0.5 || box.left < -0.5
            }).map((button) => button.textContent || button.getAttribute('aria-label')))
            expect(clipped).toEqual([])
            await expect(at('phone-board-close')).toBeInViewport({ ratio: 1 })
            const [find, close] = await Promise.all(['phone-work-find', 'phone-board-close'].map((id) => at(id).boundingBox()))
            expect(close!.y, 'the two stay side by side').toBe(find!.y)
        } finally {
            await cdp.send('Emulation.clearDeviceMetricsOverride')
            await view.page.evaluate(() => document.documentElement.style.removeProperty('zoom'))
        }
    })
}
