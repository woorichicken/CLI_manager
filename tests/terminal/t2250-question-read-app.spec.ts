import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T2250 — «Mark as read» in the app: pressed in the sidebar's list, it is in the checklists the app keeps and in what the
 * Control API says, and the Work tab's card of the same question shows it. Marked over the API, the open list follows.
 * The bot is never woken. `T2250_SHOTS=<dir>`, `T2250_LABEL`; `T2250_BEFORE=1` only takes screens (an older build through
 * CLIMANAGER_TEST_APP_ROOT).
 */

const { T2250_SHOTS: SHOTS, T2250_LABEL: LABEL = 'after', T2250_BEFORE: BEFORE } = process.env

test('T2250 read in the sidebar, kept and known to the API and to Work', async () => {
    test.setTimeout(90_000)
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t2250-')))
    let ctx: LaunchResult | undefined
    try {
        ctx = await launchAppWithWorkspaces([{ id: 'studio', name: 'Studio', path: home, sessions: [{ id: 't2250-plan', name: 'Plan' }] }], {
            workView: 'list',
            settings: { controlApi: { enabled: true, port: 0 }, showHomeWorkspace: false, showBots: true, portFilter: { enabled: true, minPort: 65535, maxPort: 65535 } },
            env: { CLIMANAGER_HOME: home, CODEX_HOME: home }
        })
        const { app, page } = ctx
        await resizeMainWindow(app, 1200, 800)
        const discovery = path.join(home, 'control-api.json')
        await expect.poll(() => fs.existsSync(discovery), { timeout: 15_000 }).toBe(true)
        const { url, token } = JSON.parse(fs.readFileSync(discovery, 'utf-8')) as { url: string; token: string }
        const api = async (method: string, route: string, body?: unknown): Promise<any> => {
            const res = await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't2250' }, body: body === undefined ? undefined : JSON.stringify(body) })
            const json = await res.json()
            expect(res.status, JSON.stringify(json)).toBeLessThan(300)
            return json
        }
        const shot = async (name: string): Promise<void> => {
            if (!SHOTS) return
            for (const [width, height] of [[1200, 800], [900, 500]]) {
                await resizeMainWindow(app, width, height)
                await page.waitForTimeout(300)
                await page.screenshot({ path: path.join(SHOTS, `mac-${width}-${LABEL}-${name}.png`) })
            }
            await resizeMainWindow(app, 1200, 800)
        }
        await chooseSidebarView(page, 'folders')
        for (const name of ['events', 'poster']) await api('POST', '/v1/bots', { name })
        const { checklist } = await api('POST', '/v1/checklists', { title: 'Spring fair', items: ['Sign the form in person', 'Cover photo', 'Print posters'].map((text, i) => ({ text, assignee: i ? 'bot:poster' : 'bot:events' })) })
        const item = (n: number): string => `/v1/checklists/${checklist.id}/items/${n}`
        await api('POST', item(1), { ask: { text: 'The form has to be signed at the office before the end of next month. Tell me once it is done.', replies: ['Signed', 'Not going'] } })
        await api('POST', item(2), { ask: { text: 'Which photo goes first?', replies: ['Harbour', 'Market'] } })

        const needs = (bot: string) => page.locator(`[data-sidebar-bot="${bot}"] [data-sidebar-bot-needs]`)
        const list = page.locator('[data-bot-items="events"]')
        const mark = list.getByTestId('checklist-item-ask-read')
        await expect(needs('events')).toHaveText('1', { timeout: 15_000 })
        await needs('events').click()
        await expect(list.getByTestId('checklist-item-reply').first()).toBeVisible()
        await shot('list')
        if (BEFORE) return

        await mark.click()
        await expect(needs('events')).toHaveAttribute('title', '1 read, not answered — show items')
        await expect(page.getByTestId('checklist-chip-needs-you')).toHaveAttribute('data-count', '1')
        await shot('read')
        const asked = async (): Promise<{ status: string; answer: unknown; ask: { readAt: string | null } }> => (await api('GET', '/v1/checklist-items?assignee=bot:events')).items[0]
        expect(await asked()).toMatchObject({ status: 'needs_you', answer: null, ask: { readAt: expect.any(String) } })
        expect((await api('GET', '/v1/bots')).bots).toEqual(expect.arrayContaining([
            expect.objectContaining({ name: 'events', needsYou: 1, needsYouRead: 1, sessionId: null }), expect.objectContaining({ name: 'poster', needsYou: 1, needsYouRead: 0 })
        ]))
        const kept = JSON.parse(fs.readFileSync(path.join(ctx.userDataDir, 'config.json'), 'utf-8')).checklists[0].items[0]
        expect(kept).toMatchObject({ status: 'needs_you', ask: { readAt: Date.parse((await asked()).ask.readAt!) } })

        await api('POST', `${item(1)}/read`, { read: false })
        await expect(mark).toHaveAccessibleName('Mark as read')
        await expect(needs('events')).toHaveAttribute('title', '1 waiting for you — show items')
        await api('POST', `${item(1)}/read`)
        await expect(mark).toHaveAccessibleName('Mark as unread')
        await page.keyboard.press('Escape')

        await page.keyboard.press('Meta+4')
        const card = page.locator('[data-work-item-question]').filter({ hasText: 'The form has to be signed' })
        await expect(card.getByTestId('checklist-item-ask-read')).toHaveAccessibleName('Mark as unread')
        await expect(page.locator('[data-work-item-question]')).toHaveCount(2)
        await shot('work')
        await card.getByTestId('checklist-item-ask-read').click()
        await expect(needs('events')).toHaveAttribute('title', '1 waiting for you — show items')
        expect((await asked()).ask.readAt).toBeNull()
        expect((await api('GET', '/v1/sessions?scope=all')).map((session: { name: string }) => session.name), 'no bot was woken').toEqual(['Plan'])
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})
