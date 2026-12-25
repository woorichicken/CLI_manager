import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T1518 — the Diff review window sends its comment as the Chat does: one that did not go stays, with why, and one that went closes it. */
const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { DiffModal } from '@r/components/DiffModal'

const sent: unknown[] = []
let settle: { done: (result: unknown) => void; fail: (error: Error) => void }
const file = { path: 'src/a.ts', status: 'modified', additions: 1, deletions: 0, binary: false }
const line = { type: 'add', newNumber: 2, content: 'const a = 1' }
Object.assign(window, {
    sent,
    answer: (result: unknown) => settle.done(result),
    fail: () => settle.fail(new Error('gone')),
    api: {
        getDiffSummary: async () => ({ success: true, data: { files: [file], baseLabel: 'HEAD', totalAdditions: 1, totalDeletions: 0 } }),
        getFileDiff: async () => ({ success: true, data: { path: file.path, binary: false, truncated: false, hunks: [{ header: '@@ -1 +1,2 @@', lines: [line] }] } }),
        sendChatMessage: (...args: unknown[]) => { sent.push(args); return new Promise((done, fail) => { settle = { done, fail } }) },
        sendTextToTerminal: async (...args: unknown[]) => { sent.push(['typed', ...args]); return { success: true, data: null } }
    }
})
function Page() {
    const [open, setOpen] = useState(true)
    return <div>{open ? <DiffModal workspace={{ id: 'w', name: 'W', path: '/tmp/w', sessions: [] } as never} sessions={[{ id: 's', name: 'Agent', type: 'regular' } as never]} activeSessionId="s" onClose={() => setOpen(false)} /> : 'closed'}</div>
}
createRoot(document.getElementById('root')!).render(<Page />)
`
let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.beforeEach(async () => {
    await view.page.reload()
    await view.page.getByText('const a = 1').click()
    await view.page.locator('textarea').fill('rename it')
    await view.page.locator('textarea').press('Meta+Enter')
})
test.afterAll(async () => view.close())

const say = (result: unknown): Promise<void> => view.page.evaluate((r) => (window as unknown as { answer: (r: unknown) => void }).answer(r), result)
const sent = (): Promise<unknown[][]> => view.page.evaluate(() => (window as unknown as { sent: unknown[][] }).sent)
const note = () => view.page.getByTestId('diff-not-sent')
const box = () => view.page.locator('textarea')

test('T1518 a comment that went, or waits for the turn to end, closes the window', async () => {
    expect(await sent()).toEqual([['s', expect.stringContaining('src/a.ts:2')]])
    expect((await sent())[0][1]).toContain('rename it')
    await say({ status: 'sent' })
    await expect(view.page.getByText('closed')).toBeVisible()
    await view.page.reload()
    await box().fill('again')
    await box().press('Meta+Enter')
    await say({ status: 'queued' })
    await expect(view.page.getByText('closed')).toBeVisible()
})

test('T1518 a comment that did not go stays with the lines it is about, and may be sent again', async () => {
    await say({ status: 'rejected', reason: 'awaiting_input', message: 'The agent is asking a question.' })
    await expect(note()).toHaveText('The agent is asking a question.')
    await expect(box()).toHaveValue('rename it')
    await expect(view.page.getByText('1 line selected')).toBeVisible()
    await box().press('Meta+Enter')
    await expect(note()).toHaveCount(0)
    const both = await sent()
    expect(both).toHaveLength(2)
    expect(both[1]).toEqual(both[0])
})

test('T1518 a comment that may have gone is not called sent', async () => {
    await say({ status: 'sent', notice: 'Whether it went in is not known.' })
    await expect(note()).toHaveText('Whether it went in is not known.')
    await expect(box()).toHaveValue('rename it')
    await box().press('Meta+Enter')
    await view.page.evaluate(() => (window as unknown as { fail: () => void }).fail())
    await expect(note()).toContainText('may not have been sent')
})

test('T1518 the window stays while the comment is on its way, and one press sends one', async () => {
    await view.page.keyboard.press('Escape')
    await view.page.mouse.click(3, 3)
    await box().press('Meta+Enter')
    await expect(box()).toHaveValue('rename it')
    expect(await sent()).toHaveLength(1)
    await say({ status: 'rejected', reason: 'no_agent', message: 'No agent here.' })
    await expect(note()).toHaveText('No agent here.')
    await view.page.getByTitle('Close (Esc)').click()
    await expect(view.page.getByText('closed')).toBeVisible()
})
