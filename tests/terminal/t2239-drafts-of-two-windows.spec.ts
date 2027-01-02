import { expect, test, type Page } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2239 — two windows of the app, or two tabs of the phone page: what is typed in one leaves the drafts of the other. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { useState } from 'react'
import { ChatView } from '@r/components/ChatView'
const phone = location.search.includes('phone')
const transport = {
    getConversation: async (id) => ({ sessionId: id, sessionName: id, draftTarget: 'of ' + id, agent: 'claude', turns: [{ role: 'user', ts: '2026-01-01T00:00:00Z', parts: [{ kind: 'text', text: 'chat of ' + id }] }], totalTurns: 1, truncated: false, working: false, queued: [], unsent: [], prompt: null, suggestion: null, revision: 1, meta: {} }),
    subscribe: () => () => {}, send: async () => ({ status: 'sent' }),
    listCommands: async () => [], listBackgroundTasks: async () => ({ tasks: [] }), searchFiles: async () => [], getThreads: async () => [], subscribeThreads: () => () => {}
}
function Page() {
    const [id, setId] = useState('other')
    window.show = setId
    return <div style={{ position: 'relative', width: 900, height: 600 }}><ChatView sessionId={id} transport={transport} preferences={{}} fontSize={14} phone={phone} touch={phone} onOpenTerminal={() => {}} /></div>
}
createRoot(document.getElementById('root')).render(<Page />)
`
let view: ComponentPage
test.beforeAll(async () => { view = await openComponentPage(ENTRY) })
test.afterAll(async () => view.close())

const box = (page: Page) => page.getByTestId('chat-composer')
const show = async (page: Page, id: string): Promise<void> => {
    await page.evaluate((to) => (window as unknown as { show(id: string): void }).show(to), id)
    await expect(page.getByText(`chat of ${id}`, { exact: true })).toBeVisible()
}
const stored = (page: Page) => page.evaluate(() => ['chat-drafts', 'chat-draft-targets'].map((key) => JSON.parse(localStorage.getItem(key) ?? '{}') as Record<string, string>))

/** Two windows that both loaded with `drafts` in storage. */
async function twoWindows(place: string, drafts: Record<string, string>): Promise<[Page, Page]> {
    await view.page.evaluate((saved) => { localStorage.clear(); localStorage.setItem('chat-drafts', JSON.stringify(saved)) }, drafts)
    await view.page.goto(`${view.page.url().split('?')[0]}?${place}`)
    const next = view.app.waitForEvent('window')
    await view.app.evaluate(() => (globalThis as unknown as { __openComponentWindow(): void }).__openComponentWindow())
    const second = await next
    await second.goto(view.page.url())
    await expect(box(second)).toBeVisible()
    return [view.page, second]
}

for (const place of ['mac', 'phone']) {
    test(`T2239 ${place}: a letter typed in one window leaves the draft of the other window`, async () => {
        const [a, b] = await twoWindows(place, {})
        try {
            await show(b, 'child')
            await box(b).fill('half a thought')
            await expect.poll(() => stored(a)).toEqual([{ child: 'half a thought' }, { child: 'of child' }])
            await box(a).fill('x')
            await expect.poll(async () => (await stored(b))[0].other).toBe('x')
            await b.reload()
            await show(b, 'child')
            await expect(box(b)).toHaveValue('half a thought')
            expect(await stored(b)).toEqual([{ child: 'half a thought', other: 'x' }, { child: 'of child', other: 'of other' }])
        } finally {
            await b.close()
        }
    })

    test(`T2239 ${place}: a draft deleted in one window does not come back with the other's`, async () => {
        const [a, b] = await twoWindows(place, { child: 'old words' })
        try {
            await show(a, 'child')
            await expect(box(a)).toHaveValue('old words')
            await box(a).fill('')
            await expect.poll(async () => (await stored(b))[0]).toEqual({})
            await box(b).fill('x')
            await expect.poll(async () => (await stored(a))[0].other).toBe('x')
            await a.reload()
            await show(a, 'child')
            await expect(box(a)).toHaveValue('')
        } finally {
            await b.close()
        }
    })
}
