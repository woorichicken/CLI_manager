import { test, expect, type Page, type Locator } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, chooseSidebarView, type LaunchResult } from './helpers'

/**
 * T304 — fb-1204 d1e412b7 «드래그로 순서 변경 가능(했으면)» (pin on a session folder heading in All sessions).
 *
 * Three session folders Alpha · Bravo · Charlie, a session in Alpha. With the real mouse: Charlie's heading dragged
 * onto the upper half of Alpha's shows a line there (`data-folder-drop="before"`) and lands first — the sidebar and
 * config.json `sessionFolders` read Charlie · Alpha · Bravo; Charlie onto the lower half of Bravo → Alpha · Bravo ·
 * Charlie. The split view's drop zone does not light up for a folder drag, a folder dropped on a session row neither
 * relates nor moves anything, a session row dropped on a heading still files the session (T58), and a heading being
 * renamed does not drag.
 *
 * Fails on the code before this change: a folder heading is not draggable and the order stays.
 * T304_SHOTS=<dir> + T304_LABEL capture the drag in progress.
 */

const SHOTS = process.env.T304_SHOTS
const LABEL = process.env.T304_LABEL ?? 'after'
const FOLDERS = [
    { id: 'sf-a', name: 'Alpha', isExpanded: true, createdAt: 1 },
    { id: 'sf-b', name: 'Bravo', isExpanded: true, createdAt: 2 },
    { id: 'sf-c', name: 'Charlie', isExpanded: false, createdAt: 3 }
]

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

const heading = (page: Page, id: string) => page.getByTestId(`session-folder-header-${id}`)
const sidebarOrder = (page: Page) => page.locator('[data-session-folder]').evaluateAll(els => els.map(el => el.getAttribute('data-session-folder')))
const storedOrder = (dir: string): string[] =>
    ((JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8')) as { sessionFolders?: Array<{ id: string }> }).sessionFolders ?? []).map(f => f.id)
const stored = (dir: string) => JSON.parse(fs.readFileSync(path.join(dir, 'config.json'), 'utf8'))

/** A real HTML5 drag from `from` to the upper or lower quarter of `onto`; `mid` runs before the button is let go. */
async function drag(page: Page, from: Locator, onto: Locator, half: 'upper' | 'lower', mid?: () => Promise<void>): Promise<void> {
    const a = (await from.boundingBox())!
    const b = (await onto.boundingBox())!
    await page.mouse.move(a.x + 30, a.y + a.height / 2)
    await page.mouse.down()
    await page.mouse.move(a.x + 36, a.y + a.height / 2 + 6, { steps: 4 })
    const y = half === 'upper' ? b.y + b.height * 0.25 : b.y + b.height * 0.75
    await page.mouse.move(b.x + 40, y, { steps: 12 })
    await page.mouse.move(b.x + 41, y, { steps: 2 })
    if (mid) await mid()
    await page.mouse.up()
    await page.waitForTimeout(300)
}

test('T304 session folder headings drag into a new order, kept in config.json', async () => {
    test.setTimeout(150_000)
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 't304-'))
    const seed = [{
        id: 'w-t304',
        name: 'T304 folders',
        path: folder,
        sessions: [{ id: 's-1', name: 'One', sessionFolderId: 'sf-a' }, { id: 's-2', name: 'Two' }]
    }]
    ctx = await launchAppWithWorkspaces(seed, { settings: { showHomeWorkspace: false }, config: { sessionFolders: FOLDERS } })
    const { page, app, userDataDir } = ctx
    await resizeMainWindow(app, 1280, 800)
    await chooseSidebarView(page, 'list')
    await expect(heading(page, 'sf-a')).toBeVisible()
    expect(await sidebarOrder(page)).toEqual(['sf-a', 'sf-b', 'sf-c'])
    await expect(heading(page, 'sf-c')).toHaveAttribute('draggable', 'true')

    // Charlie → before Alpha; the line shows on Alpha mid-drag, the split zone stays dark
    await drag(page, heading(page, 'sf-c'), heading(page, 'sf-a'), 'upper', async () => {
        await expect(heading(page, 'sf-a')).toHaveAttribute('data-folder-drop', 'before')
        await expect(heading(page, 'sf-c')).toHaveAttribute('data-folder-dragging', 'true')
        await expect(page.getByText('Create split view')).toHaveCount(0)
        if (SHOTS) {
            fs.mkdirSync(SHOTS, { recursive: true })
            await page.screenshot({ path: path.join(SHOTS, `${LABEL}-folder-drag.png`), clip: { x: 0, y: 0, width: 420, height: 400 } })
        }
    })
    await expect.poll(() => sidebarOrder(page)).toEqual(['sf-c', 'sf-a', 'sf-b'])
    await expect.poll(() => storedOrder(userDataDir)).toEqual(['sf-c', 'sf-a', 'sf-b'])
    await expect(page.locator('[data-folder-drop]')).toHaveCount(0)

    // Charlie over Alpha's session row: «after Alpha», and the line is drawn under Alpha's last row, where it lands
    // (#278 review 4 — it was under Alpha's heading, above its sessions)
    const oneRow = page.locator('[data-session-item="s-1"]').first()
    await drag(page, heading(page, 'sf-c'), oneRow, 'lower', async () => {
        const line = page.locator('[data-session-folder="sf-a"] [data-folder-drop-line="after"]')
        await expect(line).toHaveCount(1)
        const lineBox = (await line.boundingBox())!
        const rowBox = (await oneRow.boundingBox())!
        expect(lineBox.y).toBeGreaterThanOrEqual(rowBox.y + rowBox.height - 2)
        await expect(heading(page, 'sf-a')).not.toHaveAttribute('data-folder-drop', 'before')
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `${LABEL}-folder-drag-after.png`), clip: { x: 0, y: 0, width: 420, height: 400 } })
    })
    await expect.poll(() => storedOrder(userDataDir)).toEqual(['sf-a', 'sf-c', 'sf-b'])

    // Charlie → after Bravo
    await drag(page, heading(page, 'sf-c'), heading(page, 'sf-b'), 'lower')
    await expect.poll(() => storedOrder(userDataDir)).toEqual(['sf-a', 'sf-b', 'sf-c'])
    expect(await sidebarOrder(page)).toEqual(['sf-a', 'sf-b', 'sf-c'])

    // a folder dropped on a session row: no relation, no move, no order change
    await drag(page, heading(page, 'sf-b'), page.locator('[data-session-item="s-1"]').first(), 'lower')
    expect(storedOrder(userDataDir)).toEqual(['sf-a', 'sf-b', 'sf-c'])
    expect(stored(userDataDir).sessionRelations ?? []).toEqual([])

    // a session row onto a heading still files the session (T58)
    const row = page.locator('[data-session-item="s-2"]').first()
    await drag(page, row, heading(page, 'sf-b'), 'upper')
    await expect.poll(() => {
        const ws = stored(userDataDir).workspaces as Array<{ sessions: Array<{ id: string; sessionFolderId?: string }> }>
        return ws.flatMap(w => w.sessions).find(s => s.id === 's-2')?.sessionFolderId
    }).toBe('sf-b')
    expect(storedOrder(userDataDir)).toEqual(['sf-a', 'sf-b', 'sf-c'])

    // renaming: the heading does not drag (a drag in the name field selects its text)
    await heading(page, 'sf-a').click({ button: 'right' })
    await page.getByText('Rename', { exact: true }).click()
    await expect(page.getByTestId('session-folder-rename')).toBeVisible()
    await expect(heading(page, 'sf-a')).not.toHaveAttribute('draggable', 'true')
    await page.getByTestId('session-folder-rename').press('Escape')
})
