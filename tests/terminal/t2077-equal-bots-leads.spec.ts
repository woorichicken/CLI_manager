import { expect, test } from '@playwright/test'
import { openComponentPage, type ComponentPage } from './fixtures/component-page'

/**
 * T2077 — the sidebar's Bots and Leads are as wide as each other: whichever has the count, however long it is, whichever is chosen,
 * at every width the sidebar can be dragged to. The real section, with bots of another Mac that hold the questions.
 */

const PAGE = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import '@r/design/tokens.css'
import { SidebarBots } from '@r/components/Sidebar/SidebarBots'
const nothing = () => {}
window.api = new Proxy({
    getSessionScreenStatuses: async () => ({ enabled: true, reset: true, changes: [] }),
    onSessionScreenStatus: (run) => { window.tell = run; return nothing }
}, { get: (kept, name) => kept[name] ?? (String(name).startsWith('on') ? () => nothing : async () => []) })
const studio = { id: 'studio', name: 'Studio', path: '/studio', sessions: [] }
const lead = (id) => ({ workspace: studio, below: 2, session: { id, name: 'Harbour lights ' + id, role: 'lead', cwd: '/studio' } })
function Sidebar() {
    const [{ width, questions, waiting }, show] = useState({ width: 256, questions: 0, waiting: 0 })
    window.show = show
    const leads = Array.from({ length: Math.max(3, waiting) }, (_, i) => lead('l' + i))
    const names = ['anchor', 'beacon', 'compass', 'dinghy']
    return <div className="flex h-screen text-gray-200">
        <div data-case={[width, questions, waiting].join()} className="glass-panel m-2 rounded-lg flex flex-col overflow-hidden relative" style={{ width, minWidth: 50, maxWidth: 480 }}>
            <div className="flex-1" />
            <SidebarBots leads={leads} onSessionContextMenu={nothing} bots={[]} root="/bots" workspaces={[studio]} allWorkspaces={[studio]}
                remoteHosts={[{ host: 'studio', hostId: 's', hostName: 'Studio', problem: null, bots: names.map((name, i) => ({ name, sessionId: null, needsYou: i ? 0 : questions, openItems: i })) }]}
                hiddenBots={[]} showAsleepBots onHideBots={async () => null} openRequest={null} onOpenRequestDone={nothing} showWorktrees={false}
                onReload={nothing} onSelect={nothing} onRemoveSession={nothing} onScreenSessionIds={[]} fontSize={13} />
        </div>
    </div>
}
document.body.style.cssText = 'margin:0;background:#121216'
createRoot(document.getElementById('root')).render(<Sidebar />)
`

let view: ComponentPage
test.beforeAll(async () => { view = await openComponentPage(PAGE, { appStyles: true }) })
test.afterAll(() => view?.close())

async function draw(width: number, questions: number, waiting: number): Promise<void> {
    await view.page.evaluate(([w, q, l]) => {
        const page = window as unknown as { show(to: object): void; tell(message: object): void }
        page.show({ width: w, questions: q, waiting: l })
        page.tell({ enabled: true, reset: true, changes: Array.from({ length: l }, (_, i) => ({ sessionId: `l${i}`, state: 'waiting' })) })
    }, [width, questions, waiting])
    await expect(view.page.locator('[data-case]')).toHaveAttribute('data-case', [width, questions, waiting].join())
    await expect(view.page.locator('[data-bots-view="bots"]')).toHaveText(`Bots${questions || ''}`)
    await expect(view.page.locator('[data-bots-view="leads"]')).toHaveText(`Leads${waiting || ''}`)
}

const WIDTHS = [50, 60, 70, 80, 90, 100, 101, 110, 120, 140, 160, 180, 200, 220, 240, 256, 300, 360, 420, 480]
const COUNTS = [[0, 0], [1, 0], [0, 1], [38, 0], [126, 0], [2, 13], [126, 113]]

const buttons = () => view.page.evaluate(() => ['bots', 'leads'].map((key) => {
    const button = document.querySelector<HTMLElement>(`[data-bots-view="${key}"]`)!
    const { x, y, width, height, right, bottom } = button.getBoundingClientRect()
    const drawn = Array.from(button.querySelectorAll('span')).filter((el) => !el.closest('[aria-hidden]') && !el.childElementCount)
    // the name and the count as they are drawn, inside everything that could cut them off
    const whole = drawn.every((el) => {
        const text = document.createRange()
        text.selectNodeContents(el)
        const at = text.getBoundingClientRect()
        for (let box: Element = el; ; box = box.parentElement!) {
            const { left, right } = box.getBoundingClientRect()
            if (at.left < left - 0.5 || at.right > right + 0.5) return false
            if (box === button) return at.top >= y && at.bottom <= bottom
        }
    })
    const heading = document.querySelector('[data-sidebar-bots-heading]')!.getBoundingClientRect()
    const room = document.querySelector('[data-sidebar-bots-scroll]')!
    const edge = room.getBoundingClientRect().left + room.clientWidth
    return { at: [x, y, width, height], width: Math.round(width * 10) / 10, whole, words: drawn.length, inside: x >= heading.left && right <= edge + 0.5 }
}))

test('T2077 Bots and Leads have one width with any counts at every sidebar width, whole and inside it, and a press changes no size', async () => {
    const wrong: string[] = []
    for (const [questions, waiting] of COUNTS) {
        for (const width of WIDTHS) {
            await draw(width, questions, waiting)
            const before = await buttons()
            const name = `${width} wide, ${questions} and ${waiting}`
            if (before[0].width !== before[1].width) wrong.push(`${name}: ${before[0].width} and ${before[1].width}`)
            for (const [i, button] of before.entries()) {
                if (!button.whole || button.words !== ([questions, waiting][i] ? 2 : 1)) wrong.push(`${name}: a word of button ${i} is cut off`)
                if (!button.inside) wrong.push(`${name}: button ${i} runs out of the sidebar`)
            }
            for (const key of ['leads', 'bots']) {
                await view.page.locator(`[data-bots-view="${key}"]`).evaluate((el) => (el as HTMLElement).click())
                await expect(view.page.locator(`[data-bots-view="${key}"]`)).toHaveAttribute('aria-pressed', 'true')
                const now = await buttons()
                if (JSON.stringify(now.map((b) => [b.at[0], b.at[2], b.at[3]])) !== JSON.stringify(before.map((b) => [b.at[0], b.at[2], b.at[3]]))) wrong.push(`${name}: another size with ${key} chosen`)
            }
        }
    }
    expect(wrong).toEqual([])
})

test('T2077 a count that grows from one digit to three keeps the two alike, and each is still read by its name and count', async () => {
    for (const questions of [9, 10, 99, 100]) {
        await draw(256, questions, 1)
        const [bots, leads] = await buttons()
        expect(bots.width, `${questions} questions`).toBe(leads.width)
        expect(bots.at[1], `${questions} questions: side by side`).toBe(leads.at[1])
        await expect(view.page.getByRole('button', { name: `Bots ${questions} waiting`, exact: true })).toBeVisible()
        await expect(view.page.getByRole('button', { name: 'Leads 1 waiting', exact: true })).toBeVisible()
    }
})

test('T2077 dragged all the way down, the section still has its heading, one whole row and the room under it', async () => {
    const handle = view.page.locator('[data-sidebar-bots-resize]')
    for (const [width, key, lowest] of [[256, 'bots', 95], [256, 'leads', 99], [160, 'bots', null], [160, 'leads', null]] as const) {
        await draw(width, 38, 1)
        await view.page.locator(`[data-bots-view="${key}"]`).evaluate((el) => (el as HTMLElement).click())
        await expect(view.page.locator(`[data-bots-view="${key}"]`)).toHaveAttribute('aria-pressed', 'true')
        await handle.press('End')
        const section = view.page.locator('[data-sidebar-bots]')
        await expect(section).toHaveAttribute('data-resized', 'true')
        const { height, needed } = await section.evaluate((el) => {
            const top = el.getBoundingClientRect().top
            const row = el.querySelector('[data-sidebar-bot-row], [data-sidebar-lead]')!.getBoundingClientRect()
            return { height: el.getBoundingClientRect().height, needed: Math.ceil(row.bottom - top + 12) }
        })
        expect(height, `${key} at ${width}`).toBe(needed)
        if (lowest) expect(height, `${key} at ${width}`).toBe(lowest)
        await expect(handle).toHaveAttribute('aria-valuemin', String(height))
        await handle.dblclick({ position: { x: 5, y: 3 } })
    }
})
