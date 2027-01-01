import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2180 — The first run's folder step shows the end of a long path: the folder's own name. */

const PATH = '/Users/someone/Documents/Clients/2026/A long client name/Projects/In progress/summer-event-site'
const ENTRY = `
import { createRoot } from 'react-dom/client'
import { FolderStep } from '@r/components/Onboarding/FolderStep'

Object.assign(window, { api: new Proxy({}, { get: () => () => () => {} }) })
createRoot(document.getElementById('root')).render(<div style={{ width: 460 }}>
    <FolderStep path={new URLSearchParams(location.search).get('path')} onPath={() => {}} onBack={() => {}} onLater={() => {}} onNext={async () => null} />
</div>)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

for (const [name, path] of [['long', PATH], ['short', '/w/site']]) {
    test(`T2180 a ${name} path ends inside its box, in its own order`, async () => {
        const url = new URL(view.page.url())
        url.search = `?path=${encodeURIComponent(path)}`
        await view.page.goto(url.href)
        const shown = view.page.locator('[data-wizard-folder-path]')
        await expect(shown).toHaveText(path)
        const [end, box] = await shown.evaluate((element) => {
            const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT)
            const text = walker.nextNode() as Text
            const last = document.createRange()
            last.setStart(text, text.length - 4)
            last.setEnd(text, text.length)
            return [last.getBoundingClientRect().toJSON() as DOMRect, text.parentElement!.closest('.truncate')!.getBoundingClientRect().toJSON() as DOMRect]
        })
        expect(end.right).toBeLessThanOrEqual(box.right + 1)
        expect(end.left).toBeGreaterThan(box.left)
    })
}
