import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T1510 — an answer being written to a bot's question stays, in the app: closed and opened again, in the bot's list and in
 * the checklist panel alike; asked again, the first Enter waits; once the item asks nothing, the words are under it until
 * they are dropped. The bot is never woken: nothing here is sent. `T1510_SHOTS=<dir>` takes each at 1280 and 760 wide.
 */

const SHOTS = process.env.T1510_SHOTS ?? ''
const WIDTHS = [1280, 760] as const
const WORDS = 'Use the harbour photo, but crop the crane out of the left edge.'

test('T1510 an unsent answer stays with its item', async () => {
    test.setTimeout(120_000)
    const [home, person] = [0, 1].map(() => fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1510-'))))
    let ctx: LaunchResult | undefined
    try {
        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T1510 project', path: person, sessions: [{ id: 't1510-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home }
        })
        const { app, page } = ctx
        await resizeMainWindow(app, 1280, 800)
        const discovery = path.join(home, 'control-api.json')
        await expect.poll(() => fs.existsSync(discovery), { timeout: 15_000 }).toBe(true)
        const { url, token } = JSON.parse(fs.readFileSync(discovery, 'utf-8')) as { url: string; token: string }
        const api = async (route: string, body: unknown): Promise<any> => {
            const res = await fetch(url + route, { method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't1510' }, body: JSON.stringify(body) })
            const json = await res.json()
            expect(res.status, JSON.stringify(json)).toBeLessThan(300)
            return json
        }
        await chooseSidebarView(page, 'folders')
        await api('/v1/bots', { name: 'contest' })
        const id = (await api('/v1/checklists', { title: 'Contest entries', items: ['Entry 1: which photo goes first', 'Entry 2: write the caption'].map((text) => ({ text, assignee: 'bot:contest' })) })).checklist.id as string
        const ask = (text: string): Promise<unknown> => api(`/v1/checklists/${id}/items/1`, { ask: { text, replies: ['Harbour', 'Market'] } })
        await ask('Use the harbour photo or the market photo?')

        const list = page.locator('[data-bot-items]')
        const panel = page.getByTestId('checklist-panel')
        const openList = async (): Promise<void> => {
            await page.locator('[data-sidebar-bot="contest"] [data-sidebar-bot-items-button]').first().click()
            await expect(list).toBeVisible()
        }
        const openPanel = async (): Promise<void> => {
            await page.getByTestId('checklist-chip').click()
            await expect(panel).toBeVisible()
            // it takes the keys a moment after it is drawn: an Esc before that is the button's that opened it
            await expect(panel.getByTestId('checklist-add-input')).toBeFocused()
        }
        const close = async (): Promise<void> => {
            await page.keyboard.press('Escape')
            await expect(list).toHaveCount(0)
            await expect(panel).toHaveCount(0)
        }
        const shots = async (name: string, open: () => Promise<void>): Promise<void> => {
            if (!SHOTS) return
            fs.mkdirSync(SHOTS, { recursive: true })
            for (const width of WIDTHS) {
                await resizeMainWindow(app, width, 800)
                await open()
                await page.waitForTimeout(300)
                await page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`) })
                await close()
            }
            await resizeMainWindow(app, 1280, 800)
        }

        await openList()
        await list.getByTestId('checklist-item-answer-input').fill(WORDS)
        await close()
        await openPanel()
        await expect(panel.getByTestId('checklist-item-answer-input')).toHaveValue(WORDS)
        await ask('Harbour or market — and should the caption name the place?')
        await expect(panel.getByTestId('checklist-item-ask-text')).toContainText('name the place')
        await panel.getByTestId('checklist-item-answer-input').press('Enter')
        await expect(panel.getByText(/question changed/i)).toBeVisible()
        await expect(panel.getByTestId('checklist-item-answer-input')).toHaveValue(WORDS)
        await close()

        await api(`/v1/checklists/${id}/items/1`, { status: 'working' })
        await openList()
        await expect(list.getByTestId('checklist-item-answer-kept')).toContainText(WORDS)
        await close()
        await openPanel()
        await expect(panel.getByTestId('checklist-item-answer-kept')).toContainText(WORDS)
        await close()
        await shots('unsent-answer-bot-list', openList)
        await shots('unsent-answer-checklist', openPanel)

        await openPanel()
        await panel.getByTestId('checklist-item-answer-discard').click()
        await expect(panel.getByTestId('checklist-item-answer-kept')).toHaveCount(0)
        await close()
        await openList()
        await expect(list.getByTestId('checklist-item-answer-kept')).toHaveCount(0)
    } finally {
        if (ctx) await closeApp(ctx)
        for (const dir of [home, person]) fs.rmSync(dir, { recursive: true, force: true })
    }
})
