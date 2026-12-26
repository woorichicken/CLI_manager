import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T1469 — A report about something on a page (the Board, the Map, Loop …) is not a report about the terminal that page covers: the
 * covered terminal is not on screen, so its lines are not sent as the one the person pointed at. The report is made while the
 * feedback tool's own layers lie over everything: those cover nothing.
 */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { resolveTerminalTarget } from '@r/components/Feedback/terminalContext'

const shown = new URLSearchParams(location.search)
Object.assign(window, { target: (selector: string, focused: string | null) => {
    const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect()
    return resolveTerminalTarget({ attributes: {}, boundingBox: { x, y, width, height } } as never, focused)
} })
const fill = { position: 'absolute', inset: 0 } as const
createRoot(document.getElementById('root')!).render(<div style={{ position: 'fixed', inset: 0 }}>
    <div data-session-id="under" style={fill}><p id="line">$ make</p></div>
    {shown.has('page') && <div style={{ ...fill, zIndex: 60, background: '#121216' }}><button id="card">A card</button></div>}
    {shown.has('tool') && <div data-feedback-kit=""><div style={{ position: 'fixed', inset: 0, zIndex: 99, background: '#ffffff' }} /></div>}
</div>)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY)
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

async function target(search: string, selector: string, focused: string | null = null): Promise<unknown> {
    const url = new URL(view.page.url())
    url.search = search
    await view.page.goto(url.href)
    await expect(view.page.locator(selector)).toBeVisible()
    return view.page.evaluate(([at, last]) => (window as unknown as { target: (at: string, last: string | null) => unknown }).target(at!, last), [selector, focused])
}

test('T1469 a card on a page over the terminal names no terminal', async () => {
    expect(await target('?page', '#card')).toBeNull()
    expect(await target('?page', '#card', 'under')).toBeNull()
})

test('T1469 a line in the terminal names that terminal', async () => {
    expect(await target('', '#line')).toEqual({ sessionId: 'under', source: 'picked' })
})

test('T1469 the feedback tool over the terminal does not take it out of the report, and a page under the tool still does', async () => {
    expect(await target('?tool', '#line')).toEqual({ sessionId: 'under', source: 'picked' })
    expect(await target('?tool&page', '#card', 'under')).toBeNull()
})
