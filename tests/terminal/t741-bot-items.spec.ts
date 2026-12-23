import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, LaunchResult, chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow, expectFakeAgents, fakeAgentShell } from './helpers'

/**
 * T741 — a bot's items list in the sidebar (decision 0027, 2026-12-20; the person: 「봇의 할 일은 그 봇이 사는 맥
 * 체크리스트 일감으로 … 맥북 한 곳에서 모든 봇의 할 일을 보고 답할 수 있어야 한다」). A bot of this Mac with a question,
 * work up next and done items: the amber count on its row opens the list beside the row — Needs you with the quick
 * replies, Up next (working · waiting · planned), Recently done (three, «and N more»). A quick reply answers the item
 * (working again, the bot woken), only the to-do count is left. Esc closes and gives the keys back to the count. A bot with
 * only done items is reached from its menu's Items…. At 390 wide the list stays in the window.
 * `T741_SHOTS=<dir>` keeps screenshots, `T741_LABEL` names them; `T741_BEFORE=1` only takes the before screens (an old
 * build through CLIMANAGER_TEST_APP_ROOT).
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const SHOTS = process.env.T741_SHOTS ?? ''
const LABEL = process.env.T741_LABEL ?? 'after'

function apiFor(home: string) {
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as { url: string; token: string }
    return async (method: string, route: string, body?: unknown): Promise<{ status: number; json: any }> => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't741' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `t741-${LABEL}-${name}.png`) })
}

test.describe('T741 a bot\'s items list in the sidebar', () => {
    let ctx: LaunchResult | undefined
    const tempDirs: string[] = []
    const tempDir = (prefix: string): string => {
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
        tempDirs.push(dir)
        return dir
    }

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('needs you, up next and recently done beside the row; a quick reply answers and wakes the bot; Items… for done only; 390', async () => {
        test.setTimeout(240_000)
        const home = tempDir('climanger-t741-home-')
        const person = tempDir('climanger-t741-person-')
        const claudeDir = tempDir('climanger-t741-claude-')
        const bin = tempDir('climanger-t741-bin-')
        const fake = fakeAgentShell(tempDir('climanger-t741-fake-'))
        const agentFor = (bot: string): string => {
            const transcripts = path.join(claudeDir, 'projects', path.join(home, 'bots', bot).replace(/[^A-Za-z0-9]/g, '-'))
            fs.mkdirSync(transcripts, { recursive: true })
            const agent = path.join(bin, `claude-${bot}`, 'claude')
            fs.mkdirSync(path.dirname(agent), { recursive: true })
            fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} --transcript ${path.join(transcripts, 'seed.jsonl')} --work-ms 300 "$@"\n`, { mode: 0o755 })
            return agent
        }

        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T741WS', path: person, sessions: [{ id: 't741-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claudeDir, ...fake.env }
        })
        const c = ctx
        const { page } = c
        await resizeMainWindow(c.app, 1280, 800)
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        await expectFakeAgents(api, 't741-person', fake.bin)
        await chooseSidebarView(page, 'folders')

        expect((await api('POST', '/v1/bots', { name: 'scout', command: agentFor('scout') })).status).toBe(201)
        expect((await api('POST', '/v1/bots', { name: 'keeper', command: agentFor('keeper') })).status).toBe(201)
        const items = [
            { text: 'Pick the launch colour', assignee: 'bot:scout' },
            { text: 'Draft the release notes', assignee: 'bot:scout' },
            { text: 'Wait for the design review', assignee: 'bot:scout' },
            { text: 'Collect screenshots', assignee: 'bot:scout' },
            { text: 'Rename the repo', assignee: 'bot:scout' },
            { text: 'Fix the footer link', assignee: 'bot:scout' },
            { text: 'Update the changelog', assignee: 'bot:scout' },
            { text: 'Archive old builds', assignee: 'bot:scout' },
            { text: 'Drop the beta page', assignee: 'bot:scout' },
            { text: 'Unrelated', assignee: 'bot:keeper' }
        ]
        const made = await api('POST', '/v1/checklists', { title: 'Launch week', items })
        expect(made.status, JSON.stringify(made.json)).toBe(201)
        const id = made.json.checklist.id as string
        const set = async (n: number, body: unknown): Promise<void> => {
            const res = await api('POST', `/v1/checklists/${id}/items/${n}`, body)
            expect(res.status, JSON.stringify(res.json)).toBe(200)
        }
        await set(1, { ask: { text: 'Which colour for the launch banner?', replies: ['Blue', 'Red'] } })
        await set(2, { status: 'working' })
        await set(3, { status: 'waiting', wait: 'design review' })
        for (const n of [5, 6, 7, 8]) await set(n, { done: true })
        await set(9, { status: 'canceled' })
        await set(10, { done: true })

        const section = page.locator('[data-sidebar-bots]')
        const row = (name: string) => section.locator(`[data-sidebar-bot="${name}"]`)
        const badge = row('scout').locator('[data-sidebar-bot-needs]')
        await expect(badge).toHaveText('1', { timeout: 15_000 })
        if (!process.env.T741_BEFORE) await expect(row('scout').locator('[data-sidebar-bot-todo]')).toHaveText('3')
        await shot(page, 'rows-1280')
        if (process.env.T741_BEFORE) {
            await badge.click()
            await page.waitForTimeout(800)
            await shot(page, 'badge-pressed-1280')
            await page.keyboard.press('Escape')
            await resizeMainWindow(c.app, 390, 844)
            await page.waitForTimeout(800)
            await badge.click()
            await page.waitForTimeout(800)
            await shot(page, 'badge-pressed-390')
            return
        }

        // ① the amber count opens scout's list beside its row: three parts, in their orders
        await expect(badge).toHaveAttribute('title', '1 waiting for you — show items')
        await badge.click()
        const list = page.locator('[data-bot-items="scout"]')
        await expect(list).toBeVisible()
        await expect(badge).toHaveAttribute('aria-expanded', 'true')
        // the keys are in the list: on the first quick reply, Tab reaches the next
        await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? '')).toBe('Blue')
        await page.keyboard.press('Tab')
        await expect.poll(() => page.evaluate(() => document.activeElement?.textContent ?? '')).toBe('Red')
        const rowBox = (await row('scout').locator('[data-sidebar-bot-row]').boundingBox())!
        const listBox = (await list.boundingBox())!
        expect(listBox.x).toBeGreaterThanOrEqual(rowBox.x + rowBox.width)
        expect(listBox.y + listBox.height).toBeLessThanOrEqual(800)
        const texts = (part: string) => list.locator(`[data-bot-items-section="${part}"] [data-bot-item]`).allInnerTexts()
        await expect(list.locator('[data-bot-items-heading="needs-you"]')).toHaveText('Needs you (1)')
        await expect(list.locator('[data-testid="checklist-item-ask-text"]')).toHaveText('Which colour for the launch banner?')
        await expect(list.locator('[data-testid="checklist-item-reply"]')).toHaveText(['Blue', 'Red'])
        expect((await texts('up-next')).map((t) => t.split('\n')[0])).toEqual(['Working', 'Waiting', 'Planned'])
        expect(await texts('up-next')).toEqual([
            expect.stringContaining('#2 Draft the release notes'),
            expect.stringContaining('waiting on design review'),
            expect.stringContaining('#4 Collect screenshots')
        ])
        await expect(list.locator('[data-bot-items-heading="done"]')).toHaveText('Recently done (5)')
        await expect(list.locator('[data-bot-items-section="done"] [data-bot-item]')).toHaveCount(3)
        await expect(list.locator('[data-bot-items-done-more="2"]')).toHaveText('and 2 more')
        await expect(list).not.toContainText('Unrelated')
        await shot(page, 'list-1280')

        // ② a quick reply answers it: working again, answered from the app, the bot woken; only the to-do count is left
        await list.locator('[data-testid="checklist-item-reply"]', { hasText: 'Blue' }).click()
        await expect(list.locator('[data-bot-items-section="needs-you"]')).toHaveCount(0, { timeout: 10_000 })
        const item = async (): Promise<any> => (await api('GET', '/v1/checklist-items?assignee=bot:scout')).json.items.find((i: any) => i.n === 1)
        await expect.poll(async () => (await item()).status).toBe('working')
        expect((await item()).answer).toMatchObject({ text: 'Blue', client: 'app' })
        await expect.poll(async () => (await item()).answer?.wake?.status ?? 'none', { timeout: 30_000 }).toMatch(/^(typed|opened|resumed)$/)
        await expect(row('scout')).toHaveAttribute('data-state', 'awake', { timeout: 15_000 })
        await expect(row('scout').locator('[data-sidebar-bot-needs]')).toHaveCount(0)
        await expect(row('scout').locator('[data-sidebar-bot-todo="4"]')).toHaveText('4')
        expect((await texts('up-next')).map((t) => t.split('\n')[0])).toEqual(['Working', 'Working', 'Waiting', 'Planned'])
        await shot(page, 'answered-1280')

        // ③ Esc closes it and gives the keys back to the count; a press outside closes it too
        await page.keyboard.press('Escape')
        await expect(list).toHaveCount(0)
        await expect.poll(() => page.evaluate(() => document.activeElement?.hasAttribute('data-sidebar-bot-items-button') ?? false)).toBe(true)
        await row('scout').locator('[data-sidebar-bot-todo]').click()
        await expect(list).toBeVisible()
        await row('scout').locator('[data-sidebar-bot-todo]').click()
        await expect(list).toHaveCount(0)
        await row('scout').locator('[data-sidebar-bot-todo]').click()
        await expect(list).toBeVisible()
        await page.mouse.click(900, 400)
        await expect(list).toHaveCount(0)

        // ④ keeper has only a done item: no count; its menu's Items… opens the list with Recently done
        await expect(row('keeper').locator('[data-sidebar-bot-items-button]')).toHaveCount(0)
        await row('keeper').locator('[data-sidebar-bot-row]').click({ button: 'right' })
        await page.locator('[data-sidebar-bot-menu="keeper"] [data-sidebar-bot-show-items]').click()
        const keeper = page.locator('[data-bot-items="keeper"]')
        await expect(keeper).toBeVisible()
        await expect(keeper.locator('[data-bot-items-section="done"] [data-bot-item]')).toHaveCount(1)
        await expect(keeper.locator('[data-bot-items-section="needs-you"]')).toHaveCount(0)
        await shot(page, 'done-only-1280')
        await page.keyboard.press('Escape')

        // ⑤ 390 wide: the list stays in the window
        await set(4, { ask: { text: 'Take the screenshots on a light or a dark theme?', replies: ['Light', 'Dark', 'Both'] } })
        await resizeMainWindow(c.app, 390, 844)
        await expect(row('scout').locator('[data-sidebar-bot-needs]')).toHaveText('1', { timeout: 10_000 })
        await row('scout').locator('[data-sidebar-bot-needs]').click()
        await expect(list).toBeVisible()
        const narrow = (await list.boundingBox())!
        const width = await page.evaluate(() => window.innerWidth)
        expect(narrow.x).toBeGreaterThanOrEqual(0)
        expect(narrow.x + narrow.width).toBeLessThanOrEqual(width)
        await expect(list.locator('[data-testid="checklist-item-reply"]', { hasText: 'Both' })).toBeInViewport()
        await shot(page, 'list-390')
    })
})
