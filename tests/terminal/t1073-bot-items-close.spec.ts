import { test, expect, type Locator } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'
import { movesTheWindow } from './fixtures/drag-region'

/**
 * T1073 — the ✕ of a bot's items list can be pressed (report 6e36cb4e: «눌렀을대, X 가 안눌림»). A long list reaches the
 * top of the window, over the header, which is the window's drag band: the press went to the window manager. Bots as
 * reported: contest with 25 questions and 16 to-dos, on this Mac and on another one. `T1073_SHOTS=<dir>`, `T1073_LABEL`.
 */

const QUESTIONS = 25
const TODOS = 16
let ctx: LaunchResult | null = null
const dirs: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const dir = (): string => {
    dirs.push(fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t1073-'))))
    return dirs.at(-1)!
}

test('T1073 a long list over the header: its ✕ and its rows take the press, for a bot here and on another Mac', async () => {
    test.setTimeout(120_000)
    const home = dir()
    ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'Store', path: dir(), sessions: [{ id: 's-1', name: 'Person' }] }], {
        settings: { controlApi: { enabled: true, port: 0 } },
        env: { CLIMANAGER_HOME: home }
    })
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await app.evaluate(({ ipcMain }, [questions, todos]) => {
        const items = Array.from({ length: questions + todos }, (_, i) => ({
            checklistId: 'far', checklistTitle: 'Contest entries', itemId: `i${i}`, n: i + 1, text: `Entry ${i + 1}`,
            state: i < questions ? 'needs_you' : 'planned', wait: null, answer: null, closedAt: null,
            ask: i < questions ? { id: `a${i}`, text: `Entry ${i + 1}: the harbour photo or the market photo?`, replies: ['Harbour', 'Market'], at: 1_000 + i } : null
        }))
        const count = (needsYou: number, openItems: number) => ({ sessionId: null, needsYou, openItems })
        ipcMain.removeHandler('list-remote-bots')
        ipcMain.handle('list-remote-bots', () => [{ hostId: 'h-mini', hostName: 'Mac mini june', host: 'mini', problem: null, bots: [
            { name: 'cli', ...count(3, 3) }, { name: 'content', ...count(6, 11) }, { name: 'contest', ...count(questions, questions + todos) }
        ] }])
        ipcMain.removeHandler('list-remote-bot-items')
        ipcMain.handle('list-remote-bot-items', () => ({ items, problem: null }))
    }, [QUESTIONS, TODOS] as const)

    const discovery = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(discovery), { timeout: 15_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(discovery, 'utf8')) as { url: string; token: string }
    const api = async (route: string, body: unknown): Promise<any> => {
        const res = await fetch(url + route, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        const json = await res.json()
        expect(res.status, JSON.stringify(json)).toBeLessThan(300)
        return json
    }
    await chooseSidebarView(page, 'folders')
    await api('/v1/bots', { name: 'contest' })
    const made = await api('/v1/checklists', { title: 'Contest entries', items: Array.from({ length: QUESTIONS + TODOS }, (_, i) => ({ text: `Entry ${i + 1}`, assignee: 'bot:contest' })) })
    for (let n = 1; n <= QUESTIONS; n++) await api(`/v1/checklists/${made.checklist.id}/items/${n}`, { ask: { text: `Entry ${n}: the harbour photo or the market photo?`, replies: ['Harbour', 'Market'] } })
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))

    const rows: [string, Locator, string][] = [
        ['here', page.locator('[data-sidebar-bot="contest"]'), 'contest'],
        ['other-mac', page.locator('[data-sidebar-remote-bot="h-mini/contest"]'), 'Mac mini june/contest']
    ]
    for (const [where, row, name] of rows) {
        const todo = row.locator('[data-sidebar-bot-todo]')
        await expect(todo).toHaveText(String(TODOS), { timeout: 40_000 })
        await todo.click()
        const list = page.locator(`[data-bot-items="${name}"]`)
        await expect(list.locator('[data-bot-items-heading="up-next"]')).toHaveText(`Up next (${TODOS})`)
        const close = list.locator('[data-bot-items-close]')
        // it opened at «Up next»: the ✕ is at the top of what scrolls
        await close.scrollIntoViewIfNeeded()
        if (process.env.T1073_SHOTS) {
            fs.mkdirSync(process.env.T1073_SHOTS, { recursive: true })
            await page.screenshot({ path: path.join(process.env.T1073_SHOTS, `${process.env.T1073_LABEL ?? 'after'}-bot-items-${where}-dark.png`) })
        }
        const at = (await close.boundingBox())!
        const header = await page.locator('.draggable').last().boundingBox()
        console.log(`[t1073] ${where}: ✕ at ${Math.round(at.x)},${Math.round(at.y)} ${Math.round(at.width)}×${Math.round(at.height)} · header ${JSON.stringify(header)}`)
        expect(at.y + at.height / 2, 'the list reaches the header, as reported').toBeLessThan(48)
        expect(await close.evaluate((el) => {
            const box = el.getBoundingClientRect()
            return el.contains(document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2))
        }), 'nothing is painted over the ✕').toBe(true)
        expect.soft(await movesTheWindow(close), `${where}: a press on the ✕ moves the window`).toBe(false)
        expect.soft(await movesTheWindow(list.locator('[data-bot-items-heading="needs-you"]')), `${where}: a press on the first heading moves the window`).toBe(false)
        await close.click()
        await expect(list, 'closed, and not opened again by the same press').toHaveCount(0)
        await page.waitForTimeout(400)
        await expect(list).toHaveCount(0)
    }
    // with the list gone the header moves the window again
    expect(await page.locator('.draggable').last().evaluate((el) => getComputedStyle(el).getPropertyValue('-webkit-app-region') || getComputedStyle(el).getPropertyValue('app-region'))).toBe('drag')
})
