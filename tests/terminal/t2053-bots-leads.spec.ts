import { expect, test } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow, termText } from './helpers'
import { sandbox } from './fixtures/fake-ssh-host'
import { claudeProjectSlug } from '../../src/main/TranscriptReader'

test('T2053 sidebar switches to stable leads and returns to bot drafts and reveals', async () => {
    const box = sandbox()
    const home = box.home
    const botHome = (name: string) => path.join(home, 'bots', name)
    for (const name of ['atlas', 'brook', 'cloud', 'day', 'elm', 'fern']) {
        fs.mkdirSync(botHome(name), { recursive: true })
        fs.writeFileSync(path.join(botHome(name), 'SOUL.md'), name)
    }
    const project = path.join(home, 'Studio')
    fs.mkdirSync(project)
    const id = '00000000-0000-4000-8000-000000002053'
    const transcript = path.join(home, 'claude', 'projects', claudeProjectSlug(project), id + '.jsonl')
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    const sessions = [
        { id: 'page', role: 'lead', name: 'Homepage', cliToolName: 'claude', cliSessionId: id, cliCommand: `node ${path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')} --transcript ${transcript}` },
        { id: 'first', role: 'work', name: 'First screen' },
        { id: 'booking', role: 'work', name: 'Booking' },
        { id: 'trip', role: 'lead', name: 'Trip planning' },
        { id: 'inn', role: 'work', name: 'Lodging' },
        { id: 'film', role: 'lead', name: 'Film' },
        { id: 'notes', role: 'lead', name: 'Notes and editorial calendar for next month', remote: { host: 'studio' } }
    ]
    const ctx = await launchAppWithWorkspaces([
        { id: 'studio', name: 'Studio', path: project, sessions },
        { id: 'atlas-home', name: 'Atlas', path: botHome('atlas'), sessions: [{ id: 'bot', role: 'lead', name: 'atlas', bot: 'atlas' }] }
    ], {
        settings: { showHomeWorkspace: false, portFilter: { enabled: true, minPort: 1, maxPort: 1 } },
        config: { sessionRelations: [['page', 'first'], ['first', 'booking'], ['trip', 'inn']].map(([from, to], at) => ({ from, to, kind: 'opened', at: at + 1 })) },
        env: { HOME: home, PATH: box.bin + ':' + process.env.PATH, CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: path.join(home, 'claude') }
    })
    try {
        const { app, page } = ctx
        const section = page.locator('[data-sidebar-bots]')
        const bots = section.locator('[data-bots-view="bots"]')
        const leads = section.locator('[data-bots-view="leads"]')
        const row = section.locator('[data-sidebar-lead="page"]')
        const shot = async (name: string, width: number) => {
            if (!process.env.T2053_SHOTS) return
            await page.waitForTimeout(200)
            await page.screenshot({ path: path.join(process.env.T2053_SHOTS, `mac-${name}-${width}.png`) })
        }
        const dots = (enabled: boolean) => app.evaluate(({ BrowserWindow }, on) => {
            BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('index.html'))!.webContents.send('session-screen-status', {
                enabled: on, reset: true, changes: [{ sessionId: 'trip', state: 'waiting' }, { sessionId: 'film', state: 'working' }]
            })
        }, enabled)
        await expect(section.locator('[data-sidebar-bot-row]')).toHaveCount(6)
        for (const width of [1200, 900, 640]) {
            await resizeMainWindow(app, width, 800)
            await dots(true)
            if (process.env.T2053_BEFORE) {
                await shot('before', width)
                continue
            }
            await expect(bots).toHaveAttribute('aria-pressed', 'true')
            await expect(leads).toContainText('1')
            await shot('bots', width)
            await bots.focus()
            await page.keyboard.press('Tab')
            await expect(leads).toBeFocused()
            await page.keyboard.press('Space')
            await expect(leads).toBeFocused()
            await expect(section.locator('[data-sidebar-lead]')).toHaveCount(4)
            await expect(row).toContainText('2')
            await expect(section.locator('[data-session-host="studio"]')).toBeVisible()
            await expect(section.locator('[data-sidebar-bots-new]')).toBeHidden()
            await expect(section.locator('[data-sidebar-bots-settings]')).toBeHidden()
            expect(await section.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0)
            await shot('leads', width)
            await bots.press('Enter')
        }
        await expect(leads).toBeVisible({ timeout: 1500 })
        const handle = section.locator('[data-sidebar-bots-resize]')
        const bounds = (await handle.boundingBox())!
        await page.mouse.move(bounds.x + 40, bounds.y + 3)
        await page.mouse.down()
        await page.mouse.move(bounds.x + 40, bounds.y + 55, { steps: 5 })
        await page.mouse.up()
        await expect(section).toHaveAttribute('data-resized', 'true')
        const height = (await section.boundingBox())!.height
        await leads.click()
        await expect.poll(async () => (await section.boundingBox())!.height).toBeLessThan(height)
        await dots(false)
        await expect(section.locator('[data-session-status]')).toHaveCount(0)
        await page.reload()
        await expect(leads).toHaveAttribute('aria-pressed', 'true')
        await row.click({ button: 'right' })
        await expect(page.locator('[data-sidebar-menu="session"]')).toBeVisible()
        await page.keyboard.press('Escape')
        await section.locator('[data-sidebar-lead="trip"]').click()
        await expect(section.locator('[data-sidebar-lead="trip"]')).toHaveAttribute('data-active', 'true')
        await row.click()
        await expect(page.locator('[data-testid="chat-view"][data-session-id="page"] [data-testid="chat-composer"]')).toBeFocused()
        const switchBox = (await bots.boundingBox())!
        const x = switchBox.x + switchBox.width / 2
        const y = switchBox.y + switchBox.height / 2
        await page.mouse.click(x, y)
        await expect(bots).toHaveAttribute('aria-pressed', 'true')
        await page.waitForFunction(({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-sidebar-bot-row]'), { x, y }, { timeout: 400 })
        await page.mouse.click(x, y)
        await expect(page.locator('[data-testid="chat-view"][data-session-id="page"]')).toBeVisible()
        await expect(section.locator('[data-sidebar-bot-problem]')).toHaveCount(0)
        await section.locator('[data-sidebar-bots-new]').click()
        const name = section.locator('[data-bots-new-name]')
        await name.fill('maple')
        await section.locator('[data-sidebar-bot="brook"] [data-sidebar-bot-row]').click({ button: 'right' })
        await page.locator('[data-sidebar-bot-wake]').click()
        const wake = section.locator('[data-sidebar-bot-wake-input]')
        await wake.fill('Continue tomorrow')
        for (const key of ['Enter', 'Escape']) await wake.dispatchEvent('keydown', { key, isComposing: true })
        await expect(wake).toHaveValue('Continue tomorrow')
        await leads.click()
        await bots.click()
        await expect(name).toHaveValue('maple')
        await expect(wake).toHaveValue('Continue tomorrow')
        await leads.click()
        await chooseSidebarView(page, 'list')
        await page.locator('[data-session-item="bot"]').click({ button: 'right' })
        await page.getByTestId('session-menu-go-to-folder').click()
        await expect(bots).toHaveAttribute('aria-pressed', 'true')
        await expect(section.locator('[data-revealed="true"]')).toBeInViewport()
    } finally {
        await closeApp(ctx)
        fs.rmSync(box.root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    }
})

async function withLeadSessions(run: (ctx: Awaited<ReturnType<typeof launchAppWithWorkspaces>>) => Promise<void>, playground = false) {
    const box = sandbox()
    const { home } = box
    const bot = path.join(home, 'bots', 'atlas')
    fs.mkdirSync(bot, { recursive: true })
    fs.writeFileSync(path.join(bot, 'SOUL.md'), 'Atlas')
    const ctx = await launchAppWithWorkspaces([
        { id: 'studio', name: 'Studio', isPlayground: playground, sessions: [{ id: 'plan', name: 'Plan', role: 'lead' }, { id: 'talk', name: 'Talk', cliToolName: 'claude' }] },
        { id: 'atlas', name: 'Atlas', path: bot, sessions: [{ id: 'edit', name: 'Edit', role: 'lead' }] }
    ], {
        settings: { showHomeWorkspace: false, showPlayground: playground },
        env: { HOME: home, PATH: box.bin + ':' + process.env.PATH, CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: path.join(home, 'claude') }
    })
    try {
        await resizeMainWindow(ctx.app, 1200, 800)
        await run(ctx)
    } finally {
        await closeApp(ctx)
        fs.rmSync(box.root, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
    }
}

test('T2053 a shell lead keeps its view choice and Rename works without a regular sidebar row', async () => {
    await withLeadSessions(async ({ page }) => {
        const plan = page.locator('[data-sidebar-lead="plan"]')
        const modes = () => page.evaluate(() => localStorage.getItem('session-view-modes'))
        await page.locator('[data-bots-view="leads"]').click()
        const before = await modes()
        await plan.click()
        await expect(plan).toHaveAttribute('data-active', 'true')
        expect.soft(await modes()).toBe(before)
        const rename = async (id: string, name: string) => {
            const row = page.locator(`[data-sidebar-lead="${id}"]`)
            await expect(page.locator(`[data-session-item="${id}"]`)).toHaveCount(0)
            await row.click({ button: 'right' })
            await page.locator('[data-sidebar-menu="session"]').getByRole('button', { name: /^Rename/ }).click()
            const input = page.locator(`[data-rename-session="${id}"]`)
            await expect(input).toBeFocused({ timeout: 1500 })
            await page.keyboard.type(name)
            await expect(input).toHaveValue(name)
            await page.keyboard.press('Enter')
            await expect(row).toContainText(name)
            await expect(input).toHaveCount(0)
            expect(await termText(page, 'plan')).not.toContain(name)
        }
        const studio = page.getByText('Studio', { exact: true }).first()
        await studio.click()
        await rename('plan', 'Travel')
        await studio.click()
        await expect(page.locator('[data-session-item="plan"]')).toBeVisible()
        await expect(page.locator('[data-rename-session]')).toHaveCount(0)
        await rename('edit', 'Editing')
        await chooseSidebarView(page, 'list')
        for (const toggle of ['sidebar-starred-toggle', 'all-sessions-threads']) {
            await page.getByTestId(toggle).click()
            await rename('plan', toggle === 'sidebar-starred-toggle' ? 'Holiday' : 'Trip')
            await expect(page.getByTestId(toggle)).toHaveAttribute('aria-pressed', 'true')
            await page.getByTestId(toggle).click()
        }
    })
})

test('T2053 Rename a Playground lead while Starred is open', async () => {
    await withLeadSessions(async ({ page }) => {
        const stars = page.getByTestId('sidebar-starred-toggle')
        await page.locator('[data-session-item="talk"]').click()
        await page.locator('[data-bots-view="leads"]').click()
        await stars.click()
        const plan = page.locator('[data-session-item="plan"]')
        await expect(plan).toBeInViewport()
        const lead = page.locator('[data-sidebar-lead="plan"]')
        await lead.click({ button: 'right' })
        await page.locator('[data-sidebar-menu="session"]').getByRole('button', { name: /^Rename/ }).click()
        await expect(plan).toHaveCount(2, { timeout: 1500 })
        await expect(page.locator('[data-rename-session="plan"]')).toBeFocused({ timeout: 1500 })
        await page.keyboard.type('Weekend')
        await page.keyboard.press('Enter')
        await expect(lead).toContainText('Weekend')
        await expect(stars).toHaveAttribute('aria-pressed', 'true')
    }, true)
})

test('T2053 switching views stops sidebar navigation but keeps wake errors and Talk from the Bots tab', async () => {
    await withLeadSessions(async ({ app, page }) => {
        await app.evaluate(({ ipcMain }) => {
            let calls = 0
            ipcMain.removeHandler('open-bot')
            ipcMain.handle('open-bot', () => new Promise(resolve => {
                calls++
                Object.assign(globalThis, { wakeCount: () => calls, finishWake: (fail: boolean) => resolve(fail
                    ? { ok: false, message: 'Could not wake Atlas.' }
                    : { ok: true, sessionId: 'talk', status: 'opened' }) })
            }))
        })
        const finish = async (fail: boolean) => app.evaluate((_, refused) => {
            const host = globalThis as { finishWake?: (fail: boolean) => void }
            host.finishWake!(refused)
            delete host.finishWake
        }, fail)
        const leads = page.locator('[data-bots-view="leads"]')
        const bots = page.locator('[data-bots-view="bots"]')
        const row = page.locator('[data-sidebar-bot="atlas"] [data-sidebar-bot-row]')
        const showBots = async () => {
            await bots.press('Space')
            await expect(bots).toHaveAttribute('aria-pressed', 'true')
        }
        const selectShell = async (selector: string) => {
            await page.locator(selector).click()
            await page.waitForFunction(() => !!document.activeElement?.closest('.xterm'))
        }
        await selectShell('[data-session-item="plan"]')
        for (const fail of [true, false]) {
            await row.click()
            await expect(row).toHaveAttribute('aria-busy', 'true')
            await leads.press('Space')
            await showBots()
            await finish(fail)
            await expect(row).not.toHaveAttribute('aria-busy', 'true')
            if (fail) await expect.soft(page.locator('[data-sidebar-bot-problem]')).toHaveText('Could not wake Atlas.', { timeout: 1500 })
            await leads.press('Space')
            await expect(page.locator('[data-sidebar-lead="plan"]')).toHaveAttribute('data-active', 'true')
            await showBots()
        }
        const wakeCount = () => app.evaluate(() => (globalThis as unknown as { wakeCount: () => number }).wakeCount())
        for (const chooseAfter of [false, true]) {
            const before = await wakeCount()
            await row.click()
            await expect(row).toHaveAttribute('aria-busy', 'true')
            await leads.press('Space')
            if (!chooseAfter) await selectShell('[data-sidebar-lead="edit"]')
            await showBots()
            await row.click()
            if (chooseAfter) await selectShell('[data-session-item="plan"]')
            await finish(false)
            await expect(row).not.toHaveAttribute('aria-busy', 'true')
            expect(await wakeCount()).toBe(before + 1)
            if (chooseAfter) {
                await leads.press('Space')
                await expect(page.locator('[data-sidebar-lead="plan"]')).toHaveAttribute('data-active', 'true')
                await showBots()
            } else {
                await expect(page.locator('[data-testid="chat-view"][data-session-id="talk"]')).toBeVisible({ timeout: 1500 })
            }
        }
        await page.getByTestId('sidebar-view-menu').click()
        await page.locator('[data-view-tab="bots"]').click()
        await page.locator('[data-bot-talk]').click()
        await leads.press('Space')
        await finish(false)
        await expect(page.locator('[data-testid="chat-view"][data-session-id="talk"]')).toBeVisible({ timeout: 3000 })
    })
})
