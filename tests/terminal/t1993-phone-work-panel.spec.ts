import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'
import type { PhoneSessionsResponse } from '../../src/shared/phone'

/** T1993 — the phone's Work panel by itself, with the Mac's answers made up here: an older Mac, words that must not get lost, a phone that only watches. */

const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { PhoneWorkPanel } from '@r/phone/PhoneWorkPanel'

const calls = []
const prompt = (dialog, question) => ({ kind: 'question', question, context: [], answerable: true, dialog, signature: 'sig-' + dialog, options: [
    { index: 0, number: 1, label: 'Staging' }, { index: 1, number: 2, label: 'Production' }, { index: 2, number: 3, label: 'Type something', custom: true }
] })
Object.assign(window, { calls, menu: prompt('one', 'Which first?'), makePrompt: prompt, answers: {} })
window.fetch = async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : undefined
    if (init?.method === 'POST') calls.push([url, body])
    const answer = window.answers[url] ?? (String(url).includes('/conversation') ? { prompt: window.menu } : { status: 'sent' })
    if (answer === 'pending') return new Promise(resolve => {
        window.finishAnswer = status => resolve(new Response(JSON.stringify({ error: 'unknown_session' }), { status }))
    })
    if (answer === 'lost') throw new TypeError('Failed to fetch')
    return new Response(JSON.stringify(answer), { status: 200 })
}
function Page() {
    const [state, setState] = useState({ data: null, role: 'drive', isOpen: true })
    window.show = (next) => setState((before) => ({ ...before, ...next }))
    return <main>{state.isOpen && <PhoneWorkPanel data={state.data} role={state.role} onClose={() => {}} onOpen={(s) => calls.push(['open', s.id])} onOpenBotSession={(id) => calls.push(['open', id])} onChanged={() => calls.push(['reads'])} />}</main>
}
createRoot(document.getElementById('root')).render(<Page />)
`

type Shown = Window & { finishAnswer(status: number): void; calls: unknown[][]; menu: unknown; answers: Record<string, unknown>; makePrompt(dialog: string, question: string): unknown; show(next: object): void }

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.evaluate(() => localStorage.clear())
    await view.page.reload()
})
test.afterAll(async () => view.close())

const at = (id: string) => view.page.getByTestId(id)
const show = (next: object): Promise<void> => view.page.evaluate((n) => (window as unknown as Shown).show(n), next)
const answer = (url: string, value: unknown): Promise<void> => view.page.evaluate(([u, v]) => { (window as unknown as Shown).answers[u as string] = v }, [url, value])
/** A press as a person makes it: once the row has stood still (usePressGuard). */
const press = async (id: string): Promise<void> => {
    await view.page.waitForTimeout(550)
    await at(id).click()
}
const calls = async (): Promise<unknown[][]> => (await view.page.evaluate(() => (window as unknown as Shown).calls)).filter(([name]) => name !== 'reads')

const session = (id: string, state: string, more: object = {}) => ({ id, name: id, workspaceId: 'w', workspaceName: 'Shop', agent: 'claude', state, ...more })
const SEND = '/api/phone/chat/plan/send'
const DONE = '/api/phone/work/done'
const turn = (time: number, target = 'first') => ({ kind: 'finished', key: 'finished:plan', sessionId: 'plan', at: time, text: 'Two drafts are ready.', target })
const data = (turns: object[] = [turn(100)], more: object = {}): object => ({ worksHere: true, sessionFolders: [], sessions: [session('plan', 'done'), session('other', 'idle')], work: { turns, finished: [], checking: 0, otherBots: [] }, ...more })

test('T1993 an older Mac: no view is empty; which conversation a turn is of is not known, so it opens', async () => {
    const old = { sessionFolders: [], sessions: [session('plan', 'done'), session('broken', 'error', { error: 'API Error: 500' }), session('quiet', 'idle')] } as unknown as PhoneSessionsResponse
    await show({ data: old })
    for (const name of ['list', 'tree', 'teams']) {
        await at(`phone-work-view-${name}`).click()
        await expect(at('phone-work-turn')).toHaveCount(2)
        await expect(at('phone-board-row')).toHaveCount(3)
    }
    await expect(at('phone-work-scope-bots')).toHaveCount(0)
    await expect(at('phone-work-checking')).toHaveCount(0)
    await expect(at('phone-work-done')).toHaveCount(0)
    await at('phone-work-turn-open').first().click()
    await expect(at('phone-work-reply-input')).toHaveCount(0)
    await at('phone-work-open').click()
    expect(await calls()).toEqual([['open', 'plan']])
})

test('T1993 a reply stays with the conversation and the turn it was written for until the person sends it on', async () => {
    await show({ data: data() })
    await at('phone-work-turn-open').click()
    await at('phone-work-reply-input').fill('금요일')
    await show({ data: data([turn(200, 'second')]) })
    await expect(at('phone-work-reply-send')).toHaveCount(0)
    await expect(at('phone-work-reply-input')).toHaveValue('금요일')
    await answer(SEND, { status: 'queued' })
    await press('phone-work-reply-use')
    await press('phone-work-reply-send')
    await expect(at('phone-work-notice')).toContainText('Queued')
    expect(await calls()).toEqual([[SEND, { sendId: expect.any(String), text: '금요일', draftTarget: 'second' }], [DONE, { turns: [{ id: 'plan', at: 200 }] }]])
    await expect(at('phone-work-reply-input')).toHaveCount(0)
})

test('T1993 words are kept when the answer is lost, the turn leaves or Work is closed', async () => {
    await show({ data: data() })
    await at('phone-work-turn-open').click()
    await at('phone-work-reply-input').fill('Friday')
    await answer(SEND, 'lost')
    await press('phone-work-reply-send')
    await expect(at('phone-work-reply-problem')).toContainText('Look at the chat')
    await expect(at('phone-work-reply-input')).toHaveValue('Friday')
    expect((await calls()).map(([url]) => url)).toEqual([SEND])
    await show({ data: data([]) })
    await expect(at('phone-work-reply-input')).toHaveValue('Friday')
    await expect(at('phone-work-done')).toHaveCount(0)
    await show({ isOpen: false, data: null })
    await show({ isOpen: true })
    await expect(view.page.getByText('Reading…')).toBeVisible()
    await expect(at('phone-work-unavailable-draft')).toHaveCount(0)
    await show({ data: data([], { sessions: [] }) })
    await expect(at('phone-work-unavailable-draft').getByTestId('phone-work-reply-input')).toHaveValue('Friday')
    await expect(at('phone-work-unavailable-draft').getByRole('alert')).toContainText('Look at the chat before you send it again.')
    await show({ data: data() })
    await expect(at('phone-work-unavailable-draft')).toHaveCount(0)
    await expect(at('phone-work-turn-open')).toHaveAttribute('aria-expanded', 'true')
    await expect(at('phone-work-turn').getByTestId('phone-work-reply-input')).toHaveValue('Friday')
})

test('T1993 how a reply went is not known: said, nothing is sent twice, the turn stays', async () => {
    await show({ data: data() })
    await at('phone-work-turn-open').click()
    await at('phone-work-reply-input').fill('Friday')
    await answer(SEND, { status: 'sent', notice: 'Check the session.' })
    await press('phone-work-reply-send')
    await expect(at('phone-work-reply-problem')).toHaveText('Check the session.')
    await expect(at('phone-work-reply-input')).toHaveValue('')
    expect((await calls()).map(([url]) => url)).toEqual([SEND])
})

test('T1993 a question is answered in place; words begun for another one take a press to be for this one', async () => {
    const asks = (question: string): object => data([], { sessions: [session('ship', 'waiting', { question })] })
    await show({ data: asks('Which first?') })
    await at('phone-work-question-open').click()
    await at('phone-work-own-input').fill('Both')
    await view.page.evaluate(() => { const w = window as unknown as Shown; w.menu = w.makePrompt('two', 'Which region?') })
    await show({ data: asks('Which region?') })
    await expect(at('phone-work-question-text')).toHaveText('Which region?')
    await answer('/api/phone/chat/ship/answer', { status: 'answered' })
    await expect(at('phone-work-own-send')).toHaveCount(0)
    await press('phone-work-own-use')
    expect(await calls()).toEqual([])
    await press('phone-work-own-send')
    await expect(at('phone-row-answer-sent')).toBeVisible()
    expect(await calls()).toEqual([['/api/phone/chat/ship/answer', { answer: { signature: 'sig-two', customText: 'Both' } }]])
})

test('T1993 a phone that only watches sees it all and can change none of it', async () => {
    const request = { kind: 'request', key: 'request:r', sessionId: 'other', requestId: 'r', at: 50, text: 'Read the report', linkHidden: true }
    await show({ role: 'watch', data: data([turn(100), request], { sessions: [session('plan', 'done'), session('other', 'idle'), session('ship', 'waiting', { question: 'Which first?' })], work: { turns: [turn(100), request], finished: [{ key: 'finished:x', sessionId: 'plan', at: 10, text: 'Swept.', source: 'Autocron' }], checking: 0, otherBots: [] } }) })
    await expect(at('phone-work-turn')).toHaveCount(2)
    await expect(at('phone-work-question')).toContainText('Which first?')
    await at('phone-work-finished-toggle').click()
    await expect(at('phone-work-finished')).toContainText('after Autocron')
    const none = async (): Promise<void> => {
        for (const id of ['phone-work-reply-input', 'phone-work-done', 'phone-work-finished-clear', 'phone-row-answers', 'phone-work-own-input']) await expect(at(id)).toHaveCount(0)
    }
    await none()
    await at('phone-work-question-open').click()
    await expect(at('phone-work-question')).toContainText('1. Staging')
    await none()
    await at('phone-work-turn-open').nth(1).click()
    await expect(view.page.getByText('opens only on the Mac')).toBeVisible()
    await none()
    await at('phone-work-turn-open').first().click()
    await none()
    await at('phone-work-open').click()
    expect(await calls()).toEqual([['open', 'plan']])
})

for (const [status, message] of [
    [404, 'That session is gone from the Mac.'],
    [502, 'The Mac did not say whether it took your last answer. Look at the chat before you answer again.']
] as const) {
    for (const gone of [true, false]) {
        test(`T1993 question answer ${status} is shown once when the session ${gone ? 'disappears' : 'stays'}`, async () => {
            const url = '/api/phone/chat/ship/answer'
            await answer(url, 'pending')
            await show({ data: data([], { sessions: [session('ship', 'waiting', { question: 'Which first?' })] }) })
            await at('phone-work-question-open').click()
            await at('phone-work-own-input').fill('Both')
            await press('phone-work-own-send')
            await expect.poll(calls).toHaveLength(1)
            if (gone) {
                await show({ data: data([], { sessions: [] }) })
                await expect(at('phone-work-unavailable-draft').getByRole('status')).toContainText('Waiting for the send result.')
            }
            await view.page.evaluate(code => (window as unknown as Shown).finishAnswer(code), status)
            const row = at(gone ? 'phone-work-unavailable-draft' : 'phone-work-question')
            await expect(row.getByTestId('phone-work-own-input')).toHaveValue('Both')
            await expect(row.getByText(message, { exact: true })).toHaveCount(1)
            if (gone) await expect(row.getByRole('alert')).toHaveText(message)
        })
    }
}

for (const [name, first] of [['refused', { status: 'rejected', reason: 'not_running', message: 'Not now.' }], ['lost', 'lost']] as const) {
    test(`T1993 an own answer that was ${name} says so until another option is pressed, not beside that one or the next question`, async () => {
        const url = '/api/phone/chat/ship/answer'
        const asking = (question: string): object => data([], { sessions: [session('ship', 'waiting', { question })] })
        const question = at('phone-work-question')
        const said = name === 'lost' ? /did not say whether it took your last answer/ : /Not now\./
        await answer(url, first)
        await show({ data: asking('Which first?') })
        await at('phone-work-question-open').click()
        await at('phone-work-own-input').fill('Both')
        await press('phone-work-own-send')
        await expect(question.getByText(said)).toHaveCount(1)
        await answer(url, { status: 'answered' })
        await view.page.waitForTimeout(550)
        await at('phone-row-answer').first().click()
        await expect(at('phone-row-answer-sent')).toHaveText('Answered')
        await expect(question.getByText(said)).toHaveCount(0)
        await view.page.evaluate(() => { const w = window as unknown as Shown; w.menu = w.makePrompt('two', 'Which region?') })
        await show({ data: asking('Which region?') })
        await expect(at('phone-work-question-text')).toHaveText('Which region?')
        await expect(at('phone-work-own-input')).toHaveValue('Both')
        await expect(question.getByText(said)).toHaveCount(0)
    })
}
