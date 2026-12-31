import { test, expect } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/** T2146 — In a folder's + menu the main agent is marked beside its name, not over it, also when it is not installed. */

const ENTRY = `
import { createRoot } from 'react-dom/client'
import { AgentTemplateRows } from '@r/components/Sidebar/AgentTemplateRows'
import { setMainAgent } from '@r/hooks/useMainAgent'

const query = new URLSearchParams(location.search)
const status = query.get('status')
setMainAgent(query.get('main'))
Object.assign(window, { api: { agentCliStatus: async () => ({ claude: status, codex: status, agy: status, opencode: status }) } })
createRoot(document.getElementById('root')).render(
    <div className="w-44 border border-white/10" data-menu>
        <AgentTemplateRows customTemplates={[]} onPick={() => {}} iconSize={12} rowClassName="w-full text-left px-2.5 py-1.5 text-xs text-gray-300 flex items-center gap-2" />
    </div>
)
`

let view: ComponentPage
test.beforeAll(async () => {
    view = await openComponentPage(ENTRY, { appStyles: true })
    view.page.setDefaultTimeout(5_000)
})
test.afterAll(async () => view.close())

for (const agent of ['claude', 'codex', 'agy', 'opencode']) {
    for (const status of ['missing', 'installed']) {
        test(`T2146 ${agent} as the main agent, ${status}: every word apart and inside the menu`, async () => {
            const url = new URL(view.page.url())
            url.search = `?main=${agent}&status=${status}`
            await view.page.goto(url.href)
            const row = view.page.locator(`[data-builtin-template="${agent}"]`)
            await expect(row).toHaveAttribute('data-cli-status', status)
            await expect(row).toContainText('main')
            const drawn = await row.evaluate((button) => {
                const seen = (node: Node): DOMRect => {
                    const range = document.createRange()
                    range.selectNodeContents(node)
                    const text = range.getBoundingClientRect()
                    const box = node.parentElement!
                    const clip = getComputedStyle(box).overflowX === 'visible' ? text.right : Math.min(text.right, box.getBoundingClientRect().right)
                    return new DOMRect(text.left, text.top, clip - text.left, text.height)
                }
                const walker = document.createTreeWalker(button, NodeFilter.SHOW_TEXT)
                const words: { word: string; left: number; right: number; top: number; bottom: number }[] = []
                while (walker.nextNode()) {
                    const { left, right, top, bottom } = seen(walker.currentNode)
                    words.push({ word: walker.currentNode.textContent!, left, right, top, bottom })
                }
                return { words, right: button.getBoundingClientRect().right }
            })
            const overlaps = drawn.words.flatMap((a, at) => drawn.words.slice(at + 1).filter((b) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 2 && b.top < a.bottom - 2).map((b) => `${a.word} / ${b.word}`))
            expect(overlaps).toEqual([])
            expect(Math.max(...drawn.words.map((word) => word.right))).toBeLessThanOrEqual(drawn.right)
        })
    }
}

test('T2146 Antigravity is read whole when it is the main agent and not installed', async () => {
    const url = new URL(view.page.url())
    url.search = '?main=agy&status=missing'
    await view.page.goto(url.href)
    const name = view.page.locator('[data-builtin-template="agy"] [data-preview-mark] > span')
    await expect(name).toHaveText('Antigravity')
    expect(await name.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
})
