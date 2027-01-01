import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2173 — The buttons in a memo's head are 24px to press, side by side inside the pad, with many pages too. */

const ENTRY = `
import { createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { SessionMemo } from '@r/components/SessionMemo'

const answers = { updateSessionMemo: async () => {}, getChatCommands: async () => [] }
Object.assign(window, { api: new Proxy({}, { get: (_, name) => answers[name] ?? (() => () => {}) }) })
const memo = createRef()
Object.assign(window, { memo: () => memo.current.toggle() })
const pages = Array.from({ length: Number(new URLSearchParams(location.search).get('pages')) }, (_, i) => 'Page ' + (i + 1))
createRoot(document.getElementById('root')).render(<div style={{ position: 'relative', width: 600, height: 500 }}>
    <SessionMemo ref={memo} sessionId="s1" workspaceId="w1" initialMemo={pages[0]} initialMemoPages={pages.slice(1)} visible paper="yellow" />
</div>)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

for (const [pages, buttons] of [[1, 5], [2, 8], [12, 8]]) {
    test(`T2173 ${pages} page${pages === 1 ? '' : 's'}: every button has 24px, none lies over another or outside`, async () => {
        const url = new URL(view.page.url())
        url.search = `?pages=${pages}`
        await view.page.goto(url.href)
        await view.page.evaluate(() => (window as unknown as { memo: () => void }).memo())
        const pad = view.page.locator('.memo-pad')
        await expect(pad).toBeVisible()
        const tools = pad.locator('.memo-tool')
        await expect(tools).toHaveCount(buttons)
        const boxes = await tools.evaluateAll((all) => all.map((one) => one.getBoundingClientRect().toJSON() as DOMRect))
        const frame = (await pad.boundingBox())!
        boxes.forEach((box, i) => {
            expect(box.width, `button ${i}`).toBeGreaterThanOrEqual(24)
            expect(box.height, `button ${i}`).toBeGreaterThanOrEqual(24)
            if (i > 0) expect(box.left).toBeGreaterThanOrEqual(boxes[i - 1].right)
        })
        expect(boxes[0].left).toBeGreaterThan(frame.x)
        expect(boxes[boxes.length - 1].right).toBeLessThanOrEqual(frame.x + frame.width)
        const title = await pad.getByText('Memo', { exact: true }).boundingBox()
        expect(title!.x + title!.width).toBeLessThanOrEqual(boxes[0].left)
    })
}
