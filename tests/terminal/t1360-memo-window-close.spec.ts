import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1360 — What was typed into a memo in the half second before the window closed, or reloaded, reaches the main
 * process: the save waits for the typing to pause, and a page that goes away never unmounts.
 */

const ENTRY = `
import { createRef, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { SessionMemo } from '@r/components/SessionMemo'

Object.assign(window, { api: { updateSessionMemo: (...call: unknown[]) => (window as never as { toMain: (...call: unknown[]) => Promise<void> }).toMain(...call), getChatCommands: async () => [] } })
const memo = createRef<{ toggle: () => void }>()
function Page() {
    const [shown, setShown] = useState(true)
    Object.assign(window, { memo: () => memo.current!.toggle(), leave: () => setShown(false) })
    return <div data-session-id="s1" style={{ position: 'relative', height: 600 }}>
        {shown && <SessionMemo ref={memo as never} sessionId="s1" workspaceId="w1" initialMemo="A" visible paper={'yellow' as never} />}
    </div>
}
createRoot(document.getElementById('root')!).render(<Page />)
`

type Probe = { memo: () => void; leave: () => void }
let view: ComponentPage

test.beforeEach(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
    await view.page.evaluate(() => (window as unknown as Probe).memo())
    await view.page.locator('textarea').fill('A and B')
})
test.afterEach(async () => view.close())

const saved = async (): Promise<unknown[]> => (await view.received()).map((call) => call[2])

test('the window closes', async () => {
    await view.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    await expect.poll(saved).toEqual(['A and B'])
})

test('the window reloads', async () => {
    await view.page.reload()
    await expect.poll(saved).toEqual(['A and B'])
    await view.page.waitForTimeout(800)
    expect(await saved()).toEqual(['A and B'])
})

test('the session leaves the screen for good', async () => {
    await view.page.evaluate(() => (window as unknown as Probe).leave())
    await expect.poll(saved).toEqual(['A and B'])
})

test('the typing pauses, and nothing more is saved when the window closes', async () => {
    await expect.poll(saved).toEqual(['A and B'])
    await view.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].close())
    await new Promise((resolve) => setTimeout(resolve, 800))
    expect(await saved()).toEqual(['A and B'])
})
