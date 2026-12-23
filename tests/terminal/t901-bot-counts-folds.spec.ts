import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { LaunchResult, chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'

/**
 * T901 — a bot's row says what it asks and what it has to do as two counts (9d5a3314: one number, questions or to-dos,
 * read as «items has no to-dos»), and its list's parts fold (d1831b21). Bots as the reports have them: contest with 24
 * questions and 13 to-dos, cli with 3 questions and none, event with 4 to-dos. The bots are never woken.
 * `T901_SHOTS=<dir>`, `T901_LABEL`; `T901_BEFORE=1` only takes screens (an old build through CLIMANAGER_TEST_APP_ROOT).
 */

const SHOTS = process.env.T901_SHOTS ?? ''
const LABEL = process.env.T901_LABEL ?? 'after'

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `t901-${LABEL}-${name}.png`) })
}

test('T901 two counts on a bot row; Up next (0); parts fold and stay folded; 24 questions leave the to-dos in view', async () => {
    test.setTimeout(120_000)
    const dirs = [0, 1].map(() => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t901-'))))
    const [home, person] = dirs
    let ctx: LaunchResult | undefined
    try {
        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T901WS', path: person, sessions: [{ id: 't901-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home }
        })
        const { app, page } = ctx
        await resizeMainWindow(app, 1200, 800)
        const discovery = path.join(home, 'control-api.json')
        await expect.poll(() => fs.existsSync(discovery), { timeout: 15_000 }).toBe(true)
        const { url, token } = JSON.parse(fs.readFileSync(discovery, 'utf-8')) as { url: string; token: string }
        const api = async (route: string, body: unknown): Promise<any> => {
            const res = await fetch(url + route, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't901' }, body: JSON.stringify(body) })
            const json = await res.json()
            expect(res.status, JSON.stringify(json)).toBeLessThan(300)
            return json
        }
        await chooseSidebarView(page, 'folders')
        for (const name of ['cli', 'contest', 'event']) await api('/v1/bots', { name })
        const give = async (bot: string, title: string, questions: number, todos: number): Promise<string> => {
            const items = [
                ...Array.from({ length: questions }, (_, i) => ({ text: `Entry ${i + 1}: which photo goes first`, assignee: `bot:${bot}` })),
                ...Array.from({ length: todos }, (_, i) => ({ text: `Submit application ${i + 1}`, assignee: `bot:${bot}` }))
            ]
            const id = (await api('/v1/checklists', { title, items })).checklist.id as string
            for (let n = 1; n <= questions; n++) await api(`/v1/checklists/${id}/items/${n}`, { ask: { text: `Entry ${n}: use the harbour photo or the market photo?`, replies: ['Harbour', 'Market'] } })
            return id
        }
        await give('cli', 'App round', 3, 0)
        await give('contest', 'Contest entries', 24, 13)
        await give('event', 'Year-end event', 0, 4)

        const row = (name: string) => page.locator(`[data-sidebar-bot="${name}"]`)
        const needs = (name: string) => row(name).locator('[data-sidebar-bot-needs]')
        const todo = (name: string) => row(name).locator('[data-sidebar-bot-todo]')
        await expect(needs('contest')).toHaveText('24', { timeout: 15_000 })
        await shot(page, 'rows')
        if (process.env.T901_BEFORE) {
            for (const name of ['contest', 'cli']) {
                await needs(name).click()
                await expect(page.locator(`[data-bot-items="${name}"]`)).toBeVisible()
                await shot(page, `list-${name}`)
                await page.keyboard.press('Escape')
            }
            return
        }

        // ① two counts: what it asks, what it has to do — a 0 said beside questions, no amber without one
        await expect(todo('contest')).toHaveText('13')
        await expect(todo('contest')).toHaveAttribute('title', '13 to do — show items')
        await expect(needs('cli')).toHaveText('3')
        await expect(todo('cli')).toHaveText('0')
        await expect(needs('event')).toHaveCount(0)
        await expect(todo('event')).toHaveText('4')
        for (const name of ['cli', 'contest', 'event']) {
            const fits = await row(name).locator('[data-sidebar-bot-name]').evaluate((el) => el.scrollWidth <= el.clientWidth)
            expect(fits, `${name} is not cut`).toBe(true)
        }

        // ② 24 questions: three and «Show all», so the to-dos are on the screen without scrolling
        await needs('contest').click()
        const list = page.locator('[data-bot-items="contest"]')
        const part = (name: string) => list.locator(`[data-bot-items-section="${name}"]`)
        await expect(list.locator('[data-bot-items-heading="needs-you"]')).toHaveText('Needs you (24)')
        await expect(part('needs-you').locator('[data-bot-item]')).toHaveCount(3)
        await expect(list.locator('[data-bot-items-heading="up-next"]')).toHaveText('Up next (13)')
        await expect(part('up-next').locator('[data-bot-item]').first()).toBeInViewport({ ratio: 1 })
        await shot(page, 'list-contest')
        await list.locator('[data-bot-items-all-questions]').click()
        await expect(part('needs-you').locator('[data-bot-item]')).toHaveCount(24)

        // ③ a heading folds its part; kept for the next open, for another bot and past a reload
        await list.locator('[data-bot-items-heading="needs-you"]').click()
        await expect(part('needs-you').locator('[data-bot-item]')).toHaveCount(0)
        await expect(list.locator('[data-bot-items-heading="needs-you"]')).toHaveAttribute('aria-expanded', 'false')
        await expect(part('up-next').locator('[data-bot-item]')).toHaveCount(13)
        await shot(page, 'list-contest-folded')
        // the other count of the same row moves the list to its part; the same one closes it
        await todo('contest').click()
        await expect(part('needs-you')).toHaveAttribute('data-folded', 'true')
        await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-bot-items-heading'))).toBe('up-next')
        await todo('contest').click()
        await expect(list).toHaveCount(0)
        await page.reload()
        await expect(todo('contest')).toBeVisible({ timeout: 20_000 })
        await todo('contest').click()
        await expect(part('needs-you')).toHaveAttribute('data-folded', 'true')
        await page.keyboard.press('Escape')
        await expect.poll(() => page.evaluate(() => document.activeElement?.getAttribute('data-sidebar-bot-items-button'))).toBe('up-next')

        // ④ the amber count shows the questions even when that part is kept folded; Up next (0) is said
        await needs('cli').click()
        const cli = page.locator('[data-bot-items="cli"]')
        await expect(cli.locator('[data-bot-items-section="needs-you"] [data-bot-item]')).toHaveCount(3)
        await expect(cli.locator('[data-bot-items-heading="up-next"]')).toHaveText('Up next (0)')
        await expect(cli.locator('[data-bot-items-empty]')).toContainText('bot:cli')
        await shot(page, 'list-cli')
    } finally {
        if (ctx) await closeApp(ctx)
        for (const dir of dirs) fs.rmSync(dir, { recursive: true, force: true })
    }
})
