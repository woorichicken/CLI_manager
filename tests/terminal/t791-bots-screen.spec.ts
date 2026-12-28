import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, LaunchResult, closeApp, launchAppWithWorkspaces, resizeMainWindow, expectFakeAgents, fakeAgentShell } from './helpers'

/**
 * T791 — the bot screen (app tab `app:bots`, decision 0027 2026-12-22). Two bots made over the Control API, each
 * behind its own `claude` running chat-mock; nothing of the person's own bots folder or Claude is touched.
 *
 * A bot row's right-click → «Bot settings…» → the Bots tab on that bot: what a wake starts (bot.json), its MEMORY.md
 * and SOUL.md read only, its items, the Autocron job made for it over the API with its schedule in words, next run and
 * «never ran», and the Webhooks place (empty). Run now → the last run «ran» and the bot awake; Pause → paused in
 * config.json, Resume → on again. «New job that wakes scout» opens the Autocron form as a bot job for scout with a
 * prompt filled in → Save → two jobs, both in config.json. Wake… on the screen wakes keeper. View ▾ › Bots opens the tab
 * too; Esc sends it back. Review ③: a Wake or Run now still out on one bot leaves the next bot's buttons free.
 *
 * Fails on the code before this change: the bot menu has no «Bot settings…» and View ▾ no Bots row.
 *
 * T791_SHOTS=<folder> saves <screen>-<width>.png at 1280 and 900 wide; T791_BEFORE=1 only saves what an older build
 * has (the bot menu, View ▾, the Loop tab's Autocron) and checks nothing new — run it with CLIMANAGER_TEST_APP_ROOT.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const SHOTS = process.env.T791_SHOTS ?? ''
const BEFORE = process.env.T791_BEFORE === '1'
const WIDTHS = [1280, 900] as const

interface Discovery { url: string; token: string }

function apiFor(home: string) {
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as Discovery
    return async <T = any>(method: string, route: string, body?: unknown): Promise<{ status: number; json: T }> => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't791' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
    }
}

function readConfig(userDataDir: string): any {
    return JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))
}

async function shot(ctx: LaunchResult, name: string, open: (page: Page) => Promise<void>, close?: (page: Page) => Promise<void>): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const width of WIDTHS) {
        await resizeMainWindow(ctx.app, width, 800)
        await ctx.page.waitForTimeout(250)
        await open(ctx.page)
        await ctx.page.waitForTimeout(250)
        await ctx.page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`) })
        if (close) await close(ctx.page)
    }
    await resizeMainWindow(ctx.app, 1280, 800)
}

test.describe('T791 bot screen', () => {
    let ctx: LaunchResult | undefined
    const tempDirs: string[] = []
    const tempDir = (prefix: string) => {
        const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
        tempDirs.push(dir)
        return dir
    }

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('T791 bot controls and focus fit a 256 px sidebar and 900 and 760 px Bots tabs', async () => {
        const home = tempDir('t791-width-')
        const name = 'release-notes-for-mobile-clients'
        const displayName = 'Mobile release notes and translations'
        const folder = path.join(home, 'bots', name)
        fs.mkdirSync(folder, { recursive: true })
        fs.writeFileSync(path.join(folder, 'bot.json'), JSON.stringify({ displayName, command: 'claude --model haiku' }))
        fs.writeFileSync(path.join(folder, 'SOUL.md'), 'Review the release notes.')
        fs.writeFileSync(path.join(folder, 'MEMORY.md'), 'New versions ship on Tuesdays.')
        ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'Mobile', path: home, sessions: [{ id: 'person', name: 'Person' }] }], {
            settings: { showHomeWorkspace: false },
            env: { HOME: home, CLIMANAGER_HOME: home, ...fakeAgentShell(home).env }
        })
        const { app, page } = ctx
        await resizeMainWindow(app, 1200, 800)

        const fits = async (area: Locator, state: string) => {
            const outside = await area.evaluate(root => {
                const limits = root.getBoundingClientRect()
                const panel = root.closest('[data-sidebar-bots-scroll], [data-bot-detail], [data-bots-page]')!.getBoundingClientRect()
                const failures: string[] = []
                if (limits.left < panel.left - 1 || limits.right > panel.right + 1) failures.push('outside panel')
                if (root.scrollWidth > root.clientWidth + 1) failures.push(`content ${root.scrollWidth} > ${root.clientWidth}`)
                for (const el of Array.from(root.querySelectorAll('button, input, textarea'))) {
                    const box = el.getBoundingClientRect()
                    if (!box.width || !box.height) continue
                    const clipped = el.tagName === 'BUTTON' && el.scrollWidth > el.clientWidth + 1
                    if (clipped || box.left < limits.left - 1 || box.right > limits.right + 1) {
                        failures.push(`${el.outerHTML.split('>')[0]} (${box.left}–${box.right})`)
                    }
                }
                return failures
            })
            expect.soft(outside, state).toEqual([])
        }

        const sidebar = page.locator('[data-sidebar-bots]')
        const row = sidebar.locator(`[data-sidebar-bot="${name}"] [data-sidebar-bot-row]`)
        await expect(row).toContainText(displayName, { timeout: 15_000 })
        await expect.poll(() => sidebar.evaluate(el => el.closest('.glass-panel')!.getBoundingClientRect().width)).toBe(256)
        const add = sidebar.locator('[data-sidebar-bots-new]')
        await add.click()
        const newName = sidebar.locator('[data-bots-new-name]')
        await expect(newName).toBeFocused()
        await expect(newName).toBeInViewport({ ratio: 1 })
        await expect(sidebar.locator('[data-bots-new-create]')).toBeInViewport({ ratio: 1 })
        await fits(sidebar.locator('[data-sidebar-bots-scroll]'), 'New bot')
        await newName.fill('release-notes-for-desktop')
        const soul = sidebar.locator('[data-bots-new-soul]')
        await expect(soul).toHaveAttribute('rows', '3')
        await expect(soul).toHaveCSS('height', '56px')
        await expect(soul).toHaveCSS('resize', 'vertical')
        await expect(soul).toHaveCSS('font-family', await newName.evaluate(el => getComputedStyle(el).fontFamily))
        await soul.fill('Summarize the changes for desktop users.')
        await expect(sidebar.locator('[data-bots-new-create]')).toBeEnabled()
        await fits(sidebar.locator('[data-bots-new-form]'), 'New bot ready to create')
        await soul.press('Escape')
        await expect(add).toBeFocused()

        await row.click({ button: 'right' })
        await page.locator('[data-sidebar-bot-wake]').click()
        const wake = sidebar.locator('[data-sidebar-bot-wake-input]')
        await expect(wake).toBeFocused()
        await wake.fill('Check the newest translations for the mobile release notes.')
        await fits(sidebar.locator('[data-sidebar-bot-wake-form]'), 'Sidebar Wake')
        await wake.press('Escape')
        await expect(row).toBeFocused()

        await sidebar.locator('[data-sidebar-bots-settings]').click()
        const tab = page.locator('[data-bots-page]')
        const detail = tab.locator(`[data-bot-detail="${name}"]`)
        await tab.locator(`[data-bots-page-row="${name}"]`).click()
        await expect(detail.locator('[data-bot-command]')).toHaveText('claude --model haiku')
        const copy = detail.getByRole('button', { name: 'Copy home folder', exact: true })
        const homeHeight = () => copy.evaluate(el => el.closest('dd')!.getBoundingClientRect().height)
        const frame = await tab.evaluate(el => window.innerWidth - el.getBoundingClientRect().width)
        for (const width of [900, 760, 900 - frame, 760 - frame]) {
            await resizeMainWindow(app, width + frame, 800)
            await expect.poll(() => tab.evaluate(el => el.getBoundingClientRect().width)).toBe(width)
            await fits(tab.locator('[data-bots-page-list]'), `list at ${width}`)
            if (width + frame === 900 || width + frame === 760) {
                await expect(copy).toHaveText('')
                const height = await homeHeight()
                for (const result of ['Copied', 'Could not copy']) {
                    await page.evaluate(fail => {
                        Object.defineProperty(navigator, 'clipboard', {
                            configurable: true,
                            value: { writeText: async () => { if (fail) throw new Error('Clipboard unavailable') } }
                        })
                    }, result === 'Could not copy')
                    await copy.click()
                    await expect(copy).toHaveText(result)
                    expect.soft(await homeHeight(), result + ' at ' + (width + frame)).toBe(height)
                }
                await expect(copy).toHaveText('')
                expect(await homeHeight()).toBe(height)
            }
            if (width + frame === 760) {
                const edit = await detail.locator('[data-bot-edit="command"]').boundingBox()
                const open = await detail.locator('[data-bot-open-editor="command"]').boundingBox()
                expect.soft(open!.y - edit!.y - edit!.height).toBe(8)
            }
            const prompt = detail.locator('[data-bot-wake-input]')
            await prompt.click()
            await expect(prompt).toBeFocused()
            await fits(detail, `detail at ${width}`)
            await detail.locator('[data-bot-edit="profile"]').click()
            const title = detail.locator('[data-bot-display-name-input]')
            await expect(title).toBeFocused()
            await title.fill(displayName + ' v2')
            await expect(detail.locator('[data-bot-profile-save]')).toBeEnabled()
            await fits(detail.locator('[data-bot-profile-form]'), `profile at ${width}`)
            await title.press('Escape')
            await detail.locator('[data-bot-edit="command"]').click()
            const command = detail.locator('[data-bot-edit-text="command"]')
            await expect(command).toBeFocused()
            await command.fill('claude --model sonnet')
            await expect(detail.locator('[data-bot-command-save]')).toBeEnabled()
            await fits(detail.locator('[data-bot-command-editing]'), `command at ${width}`)
            const cancel = detail.locator('[data-bot-command-cancel]')
            if (width + frame === 900) {
                const save = await detail.locator('[data-bot-command-save]').boundingBox()
                expect.soft((await cancel.boundingBox())!.y).toBe(save!.y)
            }
            await cancel.click()
            for (const file of ['memory', 'soul']) {
                const editor = detail.locator(`[data-bot-file="${file}"]`)
                await editor.locator('[data-bot-edit]').click()
                const text = editor.locator('[data-bot-edit-text]')
                await expect(text).toBeFocused()
                await expect(text).toHaveCSS('height', '288px')
                await expect(text).toHaveCSS('resize', 'vertical')
                await expect(text).toHaveCSS('font-family', /mono/i)
                await text.fill('Keep the original wording for product names.')
                await expect(editor.locator('[data-bot-edit-save]')).toBeEnabled()
                await fits(editor, `${file} at ${width}`)
                await editor.locator('[data-bot-edit-cancel]').click()
            }
        }
    })

    test('Bot settings… opens the Bots tab: notes, items, Autocron jobs with Run now · Pause · New, Wake…, View ▾', async () => {
        test.setTimeout(300_000)
        const home = tempDir('climanger-t791-home-')
        const person = tempDir('climanger-t791-person-')
        const claudeDir = tempDir('climanger-t791-claude-')
        const bin = tempDir('climanger-t791-bin-')
        const fake = fakeAgentShell(tempDir('climanger-t791-fake-'))
        const agentFor = (bot: string): string => {
            const transcripts = path.join(claudeDir, 'projects', path.join(home, 'bots', bot).replace(/[^A-Za-z0-9]/g, '-'))
            fs.mkdirSync(transcripts, { recursive: true })
            const agent = path.join(bin, `claude-${bot}`, 'claude')
            fs.mkdirSync(path.dirname(agent), { recursive: true })
            fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} --transcript ${path.join(transcripts, 'seed.jsonl')} --work-ms 300 "$@"\n`, { mode: 0o755 })
            return agent
        }

        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T791WS', path: person, sessions: [{ id: 't791-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home, CLAUDE_CONFIG_DIR: claudeDir, ...fake.env }
        })
        const c = ctx
        const { page } = c
        await resizeMainWindow(c.app, 1280, 800)
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        await expectFakeAgents(api, 't791-person', fake.bin)

        expect((await api('POST', '/v1/bots', { name: 'scout', soul: 'You are scout. You watch the release queue.', command: agentFor('scout') })).status).toBe(201)
        expect((await api('POST', '/v1/bots', { name: 'keeper', command: agentFor('keeper') })).status).toBe(201)
        fs.writeFileSync(path.join(home, 'bots', 'scout', 'MEMORY.md'), '- 2026-12-20 the release train leaves on Tuesdays\n- 2026-12-21 ask june before tagging\n')
        const made = await api('POST', '/v1/crons', { name: 'Scout weekday check', schedule: '0 9 * * 1-5', mode: 'bot', bot: 'scout', prompt: 'Check the release queue.' })
        expect(made.status).toBe(201)
        const cronId = made.json.cron.id as string
        expect((await api('POST', '/v1/checklists', { title: 'T791 work', items: [{ text: 'Read the changelog', assignee: 'bot:scout' }] })).status).toBe(201)

        const section = page.locator('[data-sidebar-bots]')
        const row = (name: string) => section.locator(`[data-sidebar-bot="${name}"] [data-sidebar-bot-row]`)
        await expect(row('scout')).toBeVisible({ timeout: 15_000 })

        const openMenu = async (p: Page) => {
            await row('scout').click({ button: 'right' })
            await expect(p.locator('[data-sidebar-bot-menu="scout"]')).toBeVisible()
        }
        const closeMenu = async (p: Page) => {
            await p.keyboard.press('Escape')
            await expect(p.locator('[data-sidebar-bot-menu="scout"]')).toHaveCount(0)
        }
        const openView = async (p: Page) => {
            await p.getByTestId('sidebar-view-menu').click()
            await expect(p.getByTestId('sidebar-view-menu-list')).toBeVisible()
        }
        const closeView = async (p: Page) => {
            await p.keyboard.press('Escape')
            await expect(p.getByTestId('sidebar-view-menu-list')).toHaveCount(0)
        }
        await shot(c, 'bot-menu', openMenu, closeMenu)
        await shot(c, 'view-menu', openView, closeView)

        if (BEFORE) {
            // what an older build has: the Loop tab's Autocron is where a bot's job is seen
            await shot(c, 'loop-autocron', async (p) => {
                await p.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:loop', title: 'Loop' } })))
                await p.getByRole('button', { name: /Autocron/ }).first().click()
                await expect(p.getByTestId('autocron-panel')).toBeVisible()
            })
            return
        }

        // right-click → Bot settings… → the Bots tab on scout
        await openMenu(page)
        await page.locator('[data-sidebar-bot-menu="scout"] [data-sidebar-bot-settings]').click()
        const tab = page.locator('[data-bots-page]')
        await expect(tab).toHaveAttribute('data-active', 'true')
        await expect(page.locator('[data-page-tab="app:bots"]')).toBeVisible()
        const detail = page.locator('[data-bot-detail="scout"]')
        await expect(detail).toBeVisible()
        await expect(detail.locator('[data-bot-command]')).toHaveText(agentFor('scout'))
        await expect(detail.locator('[data-bot-text="memory"]')).toContainText('ask june before tagging')
        await expect(detail.locator('[data-bot-text="soul"]')).toContainText('You watch the release queue.')
        await expect(detail.locator('[data-bot-memory-line]')).toContainText('2 lines')
        await expect(detail.locator('[data-bot-detail-items] li')).toHaveText(['plannedRead the changelog'])
        await expect(detail.locator('[data-bot-webhooks-empty]')).toContainText('Settings › Bots')
        const job = detail.locator(`[data-bot-cron="${cronId}"]`)
        await expect(job.locator('[data-bot-cron-name]')).toHaveText('Scout weekday check')
        await expect(job.locator('[data-bot-cron-words]')).toContainText('Weekdays at 09:00')
        await job.locator('[data-bot-cron-summary]').click()
        await expect(job.locator('[data-bot-cron-next]')).toHaveText(/\d+:\d+/)
        await expect(job.locator('[data-bot-cron-last]')).toHaveAttribute('data-bot-cron-last', 'never')
        // both bots in the list; keeper's has no job
        await expect(page.locator('[data-bots-page-row]')).toHaveCount(2)
        await expect(page.locator('[data-bots-page-row="scout"]')).toContainText('1 job')
        await shot(c, 'bots-screen', async (p) => { await expect(p.locator('[data-bot-detail="scout"]')).toBeVisible() })

        // Run now: the job runs, the bot wakes
        await job.locator('[data-bot-cron-run]').click()
        await expect(job.locator('[data-bot-cron-last]')).toHaveAttribute('data-bot-cron-last', 'started', { timeout: 20_000 })
        await expect(job.locator('[data-bot-cron-last]')).toContainText('manual')
        await expect(section.locator('[data-sidebar-bot="scout"]')).toHaveAttribute('data-state', 'awake', { timeout: 15_000 })
        // Pause and Resume, in config.json
        await job.locator('[data-bot-cron-toggle]').click()
        await expect(job).toHaveAttribute('data-enabled', 'false')
        await expect(job.locator('[data-bot-cron-next]')).toHaveText('paused')
        await expect.poll(async () => (await api('GET', `/v1/crons/${cronId}`)).json.cron.enabled).toBe(false)
        await job.locator('[data-bot-cron-toggle]').click()
        await expect(job).toHaveAttribute('data-enabled', 'true')
        await shot(c, 'bot-crons', async (p) => {
            await p.locator('[data-bot-detail="scout"] [data-bot-section="crons"]').scrollIntoViewIfNeeded()
        })

        // a new job made for scout: the Autocron form as a bot job, a prompt filled in
        await detail.locator('[data-bot-cron-new="prompt"]').click()
        const form = page.getByTestId('autocron-form')
        await expect(form).toBeVisible()
        await expect(page.getByTestId('autocron-name')).toHaveValue('Wake scout')
        await expect(page.getByTestId('autocron-mode-bot')).toHaveAttribute('aria-pressed', 'true')
        await expect(page.getByTestId('autocron-prompt')).toHaveValue('Look at your open items (clim items --bot scout) and work on the next one.')
        await shot(c, 'cron-new', async (p) => { await expect(p.getByTestId('autocron-form')).toBeVisible() })
        await page.getByTestId('autocron-schedule').fill('30 7 * * *')
        await page.getByTestId('autocron-save').click()
        await expect(detail.locator('[data-bot-cron]')).toHaveCount(2, { timeout: 10_000 })
        await expect(detail.locator('[data-bot-cron-words]').filter({ hasText: 'Every day at 07:30' })).toHaveCount(1)
        const jobs = (await api('GET', '/v1/crons')).json.crons as Array<{ mode: string; bot?: string; name: string }>
        expect(jobs.filter((j) => j.mode === 'bot' && j.bot === 'scout').map((j) => j.name).sort()).toEqual(['Scout weekday check', 'Wake scout'])

        // keeper: Wake… on the screen
        await page.locator('[data-bots-page-row="keeper"]').click()
        const keeper = page.locator('[data-bot-detail="keeper"]')
        await expect(keeper.locator('[data-bot-cron-empty]')).toBeVisible()
        await expect(keeper.locator('[data-bot-command]')).toContainText(agentFor('keeper'))
        await keeper.locator('[data-bot-wake-input]').fill('say hello')
        await keeper.locator('[data-bot-wake-send]').click()
        await expect(keeper.locator('[data-bot-detail-message]')).toContainText('keeper', { timeout: 15_000 })
        await expect(section.locator('[data-sidebar-bot="keeper"]')).toHaveAttribute('data-state', 'awake', { timeout: 15_000 })

        // Esc sends the tab back; View ▾ › Bots brings it to the front again
        await tab.focus()
        await page.keyboard.press('Escape')
        await expect(tab).not.toHaveAttribute('data-active', 'true')
        await openView(page)
        await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="bots"]').click()
        await expect(tab).toHaveAttribute('data-active', 'true')
        await expect(page.locator('[data-page-tab="app:bots"]')).toHaveCount(1)

        // review ③: a Wake or a Run now still out on one bot does not hold the next bot's buttons
        expect((await api('POST', '/v1/crons', { name: 'Keeper nightly', schedule: '0 22 * * *', mode: 'bot', bot: 'keeper', prompt: 'Night.' })).status).toBe(201)
        await expect(keeper.locator('[data-bot-cron]')).toHaveCount(1, { timeout: 10_000 })
        await c.app.evaluate(({ ipcMain }, channels) => {
            const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers
            for (const channel of channels) {
                const handler = handlers.get(channel)
                if (!handler) throw new Error(`no handler for ${channel}`)
                handlers.set(channel, async (...a: unknown[]) => {
                    await new Promise((resolve) => setTimeout(resolve, 10_000))
                    return handler(...a)
                })
            }
        }, ['wake-bot', 'cron-run'])
        await keeper.locator('[data-bot-wake-input]').fill('a slow line')
        await keeper.locator('[data-bot-wake-send]').click()
        await expect(keeper.locator('[data-bot-wake-send]')).toContainText('Waking')
        await page.locator('[data-bots-page-row="scout"]').click()
        await expect(detail.locator('[data-bot-wake-send]')).not.toContainText('Waking', { timeout: 2000 })
        await expect(detail.locator('[data-bot-talk]')).toBeEnabled({ timeout: 2000 })
        await detail.locator('[data-bot-cron-summary]').first().click()
        await detail.locator('[data-bot-cron-run]').first().click()
        await expect(detail.locator('[data-bot-cron-run]').first()).toContainText('Starting')
        await page.locator('[data-bots-page-row="keeper"]').click()
        await keeper.locator('[data-bot-cron-summary]').click()
        await expect(keeper.locator('[data-bot-cron-run]')).toBeEnabled({ timeout: 2000 })
        await expect(keeper.locator('[data-bot-cron-run]')).not.toContainText('Starting', { timeout: 2000 })
    })
})
