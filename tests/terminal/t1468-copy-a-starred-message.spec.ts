import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1468 — «Copy message» in the starred list copies the whole message or says that it could not. The row of a star just taken off
 * stays in the list with its Copy button, and the kept words are gone with the star.
 */

const PREVIEW = 'The first paragraph'
const WHOLE = `${PREVIEW}\n\nThe second one, which the list does not show`
const ENTRY = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SidebarStarred } from '@r/components/Sidebar/SidebarStarred'

const star = { id: 's', starredAt: 1, agent: 'claude', conversationId: 'c', role: 'assistant', turnTs: null, turnIndex: 0, words: { hash: 1, length: 1 }, saidAt: null,
    preview: ${JSON.stringify(PREVIEW)}, sessionId: 'a', sessionName: 'Session a', workspaceName: 'Work' }
const copied: string[] = []
let fails = false
Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { copied.push(text) } } })
function Page() {
    const [starred, setStarred] = useState(true)
    Object.assign(window, { copied, failReads: () => { fails = true }, api: {
        getStarText: async () => { if (fails) throw new Error('no answer'); return starred ? ${JSON.stringify(WHOLE)} : null },
        unstarMessage: async () => { setStarred(false); return { ok: true } },
        restoreStar: async () => { setStarred(true); return { ok: true } },
        noteStar: async () => ({ ok: true })
    } })
    return <SidebarStarred rows={(starred ? [{ star }] : []) as never} selectedId={null} onOpen={() => {}} />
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
    await expect(view.page.getByTestId('sidebar-starred-row')).toBeVisible()
})
test.afterAll(async () => view.close())

const copied = (): Promise<string[]> => view.page.evaluate(() => (window as unknown as { copied: string[] }).copied)
const copyButton = () => view.page.getByTestId('sidebar-starred-copy')
const failure = () => view.page.getByTestId('sidebar-starred-error')

/** What the press led to, once it shows: the words copied, or a refusal in words. */
async function copyResult(): Promise<string> {
    await copyButton().click()
    await expect(copyButton().and(view.page.locator('[data-copied]')).or(failure())).toBeVisible()
    return (await failure().count()) > 0 && (await copied()).length === 0 ? 'said it could not' : (await copied()).join('|')
}

test('T1468 a starred message is copied whole', async () => {
    expect(await copyResult()).toBe(WHOLE)
})

test('T1468 with its star just taken off, never only its first part', async () => {
    await view.page.getByTestId('sidebar-starred-star').click()
    await expect(view.page.getByTestId('sidebar-starred-star')).toHaveAttribute('aria-pressed', 'false')
    expect(['said it could not', WHOLE]).toContain(await copyResult())
})

test('T1468 when the kept words cannot be read, never only the first part', async () => {
    await view.page.evaluate(() => (window as unknown as { failReads: () => void }).failReads())
    expect(await copyResult()).toBe('said it could not')
})
