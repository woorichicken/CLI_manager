import { test, expect, type Page } from '@playwright/test'
import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { LaunchResult, closeApp, launchAppWithWorkspaces, resizeMainWindow } from './helpers'

/**
 * T794 — a bot's files edited on the bot screen (decision 0027 round 2; the person: 「여기서 md 파일을 보고 수정할수
 * 있는지 궁금함. 이게 편리해야할듯함」). MEMORY.md, SOUL.md and bot.json's command: Edit → the text box → ⌘S saves the
 * file; a hidden line is kept as it was and touching it turns Save off; the file changed meanwhile → a banner, nothing
 * written over, Keep mine or Read again; an edit after a tidy-up turns Undo off and says so; an unsaved edit outlasts Esc
 * and picking another bot. Open in editor hands the file to main's shell. Under the new-job form, the same job as a
 * `clim cron new` line with Copy for agent — with T794_CLIM=<clim.mjs> the real clim runs it and makes that job.
 *
 * No bot is woken and no job runs, so no shell is needed (T791 covers Talk, Wake and Run now).
 *
 * Fails on the code before this change: the detail has no `[data-bot-edit]`. T794_SHOTS=<folder> saves
 * <screen>-<width>.png at 1280 and 900 wide.
 */

const SHOTS = process.env.T794_SHOTS ?? ''
const CLIM = process.env.T794_CLIM ?? ''
const WIDTHS = [1280, 900] as const

interface Discovery { url: string; token: string }

function apiFor(home: string) {
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as Discovery
    return async <T = any>(method: string, route: string, body?: unknown): Promise<{ status: number; json: T }> => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't794' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
    }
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

test.describe('T794 bot files edited on the bot screen', () => {
    let ctx: LaunchResult | undefined
    let home = ''

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        fs.rmSync(home, { recursive: true, force: true })
    })

    test('MEMORY.md, SOUL.md and the command are edited and saved; hidden lines, a change meanwhile and Undo; the job as a command', async () => {
        test.setTimeout(180_000)
        home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t794-home-')))
        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T794WS', path: home, sessions: [{ id: 't794-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home }
        })
        const c = ctx
        const { page } = c
        await resizeMainWindow(c.app, 1280, 800)
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        expect((await api('POST', '/v1/bots', { name: 'scout', soul: 'You are scout. You watch the release queue.' })).status).toBe(201)
        expect((await api('POST', '/v1/bots', { name: 'keeper' })).status).toBe(201)

        await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:bots', title: 'Bots' } })))
        const tab = page.locator('[data-bots-page]')
        await expect(tab).toHaveAttribute('data-active', 'true')
        await page.locator('[data-bots-page-row="scout"]').click({ timeout: 20_000 })
        const detail = page.locator('[data-bot-detail="scout"]')
        await expect(detail.locator('[data-bot-command]')).toContainText('claude (default')
        await expect(detail.locator('[data-bot-detail-host]')).toHaveCount(0)

        // round 2: MEMORY.md edited in place — a tidy-up before it, so Undo is there to turn off
        const memoryFile = path.join(home, 'bots', 'scout', 'MEMORY.md')
        const secret = ['sk', 'ant', 'Q7w8E9r0T1y2U3i4O5p6'].join('-')
        const notes = Array.from({ length: 8 }, (_, i) => `- 2026-12-${10 + i} release note ${i + 1}`)
        fs.writeFileSync(memoryFile, `${notes.join('\n')}\n`)
        const tidied = await api('POST', '/v1/bots/scout/memory/tidy', { draft: { keep: notes.slice(1), merge: [], retire: [notes[0]], add: [] } })
        expect(tidied.status, JSON.stringify(tidied.json)).toBe(200)
        await detail.locator('[data-bot-refresh]').click()
        const memory = detail.locator('[data-bot-file="memory"]')
        await expect(memory.locator('[data-bot-text="memory"]')).not.toContainText('release note 1', { timeout: 10_000 })
        await expect(detail.locator('[data-bot-detail-undo]')).toBeEnabled({ timeout: 10_000 })
        await memory.locator('[data-bot-edit="memory"]').click()
        const box = memory.locator('[data-bot-edit-text="memory"]')
        await expect(box).toBeFocused()
        await expect(memory.locator('[data-bot-edit-note]')).toHaveText('Saving turns off Undo last tidy-up.')
        await expect(memory.locator('[data-bot-edit-save]')).toBeDisabled()
        await box.press('End')
        await box.press('Meta+ArrowDown')
        await box.pressSequentially('- 2026-12-22 june reviews on Tuesdays')
        await expect(memory.locator('[data-bot-edit-lines]')).toHaveText('8 lines · not saved')
        const toMemory = async (p: Page) => { await p.locator('[data-bot-detail="scout"] [data-bot-section="memory"]').evaluate((el) => el.scrollIntoView({ block: 'start' })) }
        await shot(c, 'bots-screen-edit', toMemory)
        // Esc keeps the edit; another bot and back keeps it too
        await box.press('Escape')
        await expect(tab).toHaveAttribute('data-active', 'true')
        await page.locator('[data-bots-page-row="keeper"]').click()
        await page.locator('[data-bots-page-row="scout"]').click()
        await expect(box).toHaveValue(/june reviews on Tuesdays$/)
        await box.press('Meta+s')
        await expect(memory.locator('[data-bot-edit-message]')).toHaveText('Saved.')
        await expect(box).toHaveCount(0)
        await expect(memory.locator('[data-bot-text="memory"]')).toContainText('june reviews on Tuesdays')
        expect(fs.readFileSync(memoryFile, 'utf-8')).toBe(`${notes.slice(1).join('\n')}\n- 2026-12-22 june reviews on Tuesdays`)
        await expect(detail.locator('[data-bot-undo-off]')).toBeVisible({ timeout: 10_000 })
        await expect(detail.locator('[data-bot-detail-undo]')).toBeDisabled()
        await shot(c, 'bots-screen-saved', toMemory)

        // a hidden line: locked, kept as it was
        fs.writeFileSync(memoryFile, `- the deploy token: ${secret}\n- plain\n`)
        await detail.locator('[data-bot-refresh]').click()
        await expect(memory.locator('[data-bot-text="memory"]')).toContainText('[REDACTED ', { timeout: 10_000 })
        await expect(memory).not.toContainText(secret)
        await memory.locator('[data-bot-edit="memory"]').click()
        await expect(memory.locator('[data-bot-locked-note]')).toContainText('1 line hides a secret')
        const before = await box.inputValue()
        await box.fill(before.replace('[REDACTED ', '[REDACTED x'))
        await expect(memory.locator('[data-bot-edit-locked]')).toBeVisible()
        await expect(memory.locator('[data-bot-edit-save]')).toBeDisabled()
        await box.press('Meta+s')
        expect(fs.readFileSync(memoryFile, 'utf-8')).toBe(`- the deploy token: ${secret}\n- plain\n`)
        await box.fill(before.replace('- plain', '- edited beside it'))
        await memory.locator('[data-bot-edit-save]').click()
        await expect(memory.locator('[data-bot-edit-message]')).toHaveText('Saved.')
        expect(fs.readFileSync(memoryFile, 'utf-8')).toBe(`- the deploy token: ${secret}\n- edited beside it\n`)

        // the file changes under an edit: nothing written over it; Keep mine, then Read again
        fs.writeFileSync(memoryFile, '- the train leaves on Tuesdays\n- ask june before tagging\n')
        await detail.locator('[data-bot-refresh]').click()
        await expect(memory.locator('[data-bot-text="memory"]')).toContainText('ask june', { timeout: 10_000 })
        await memory.locator('[data-bot-edit="memory"]').click()
        await box.fill('- the train leaves on Wednesdays\n- ask june before tagging\n')
        fs.appendFileSync(memoryFile, '- scout added this while you typed\n')
        await box.press('Meta+s')
        const banner = memory.locator('[data-bot-edit-changed]')
        await expect(banner).toBeVisible()
        expect(fs.readFileSync(memoryFile, 'utf-8')).toContain('- scout added this while you typed')
        await expect(box).toHaveValue(/Wednesdays/)
        await expect(memory.locator('[data-bot-edit-save]')).toBeDisabled()
        await shot(c, 'bots-screen-conflict', toMemory)
        await memory.locator('[data-bot-edit-keep-mine]').click()
        await expect(memory.locator('[data-bot-edit-message]')).toHaveText('Saved.')
        expect(fs.readFileSync(memoryFile, 'utf-8')).toBe('- the train leaves on Wednesdays\n- ask june before tagging\n')
        await memory.locator('[data-bot-edit="memory"]').click()
        await box.fill('- mine\n')
        fs.writeFileSync(memoryFile, '- theirs\n')
        await box.press('Meta+s')
        await expect(banner).toBeVisible()
        await memory.locator('[data-bot-edit-read-again]').click()
        await expect(box).toHaveValue('- theirs\n')
        await memory.locator('[data-bot-edit-cancel]').click()
        expect(fs.readFileSync(memoryFile, 'utf-8')).toBe('- theirs\n')

        // SOUL.md, and what a wake starts (bot.json); a shell line is refused while it is typed
        const soul = detail.locator('[data-bot-file="soul"]')
        await soul.locator('[data-bot-edit="soul"]').click()
        await soul.locator('[data-bot-edit-text="soul"]').fill('You are scout. You watch two queues.\n')
        await soul.locator('[data-bot-edit-save]').click()
        await expect(soul.locator('[data-bot-text="soul"]')).toContainText('two queues')
        expect(fs.readFileSync(path.join(home, 'bots', 'scout', 'SOUL.md'), 'utf-8')).toBe('You are scout. You watch two queues.\n')
        await detail.locator('[data-bot-edit="command"]').click()
        const command = detail.locator('[data-bot-edit-text="command"]')
        await command.fill('claude; ls')
        await expect(detail.locator('[data-bot-command-save]')).toBeDisabled()
        await expect(detail.locator('[data-bot-command-rule]')).toContainText('one program and plain arguments')
        await command.fill('claude --model haiku')
        await command.press('Enter')
        await expect(detail.locator('[data-bot-command]')).toHaveText('claude --model haiku')
        expect(JSON.parse(fs.readFileSync(path.join(home, 'bots', 'scout', 'bot.json'), 'utf-8'))).toEqual({ command: 'claude --model haiku' })

        // Open in editor reaches main's shell with the file itself
        await c.app.evaluate(({ shell }) => {
            const g = globalThis as unknown as { __t794opened: string[] }
            g.__t794opened = []
            shell.openPath = async (target: string) => { g.__t794opened.push(target); return '' }
        })
        await soul.locator('[data-bot-open-editor="soul"]').click()
        await expect.poll(() => c.app.evaluate(() => (globalThis as unknown as { __t794opened: string[] }).__t794opened)).toEqual([path.join(home, 'bots', 'scout', 'SOUL.md')])

        // a new job made for scout: the Autocron form as a bot job, a prompt filled in
        await detail.locator('[data-bot-cron-new="prompt"]').click()
        const form = page.getByTestId('autocron-form')
        await expect(form).toBeVisible()
        await expect(page.getByTestId('autocron-name')).toHaveValue('Wake scout')
        await expect(page.getByTestId('autocron-mode-bot')).toHaveAttribute('aria-pressed', 'true')
        await expect(page.getByTestId('autocron-prompt')).toHaveValue('Look at your open items (clim items --bot scout) and work on the next one.')
        await page.getByTestId('autocron-schedule').fill('30 7 * * *')
        // the same job for an agent: the line follows the form, Copy gives it with the API's body
        const line = "clim cron new 'Wake scout' --schedule '30 7 * * *' --bot scout --prompt 'Look at your open items (clim items --bot scout) and work on the next one.'"
        await expect(page.getByTestId('autocron-command')).toHaveText(line)
        await shot(c, 'cron-new', async (p) => { await p.getByTestId('autocron-for-agent').scrollIntoViewIfNeeded() })
        await page.getByTestId('autocron-name').fill('')
        await expect(page.getByTestId('autocron-copy-for-agent')).toBeDisabled()
        await page.getByTestId('autocron-name').fill('Wake scout')
        const clipboardBefore = await c.app.evaluate(({ clipboard }) => clipboard.readText())
        try {
            await page.getByTestId('autocron-copy-for-agent').click()
            await expect(page.getByTestId('autocron-copy-for-agent')).toHaveText('Copied')
            const copied = await c.app.evaluate(({ clipboard }) => clipboard.readText())
            expect(copied).toContain(line)
            expect(copied).toContain('POST /v1/crons {"name":"Wake scout","mode":"bot","schedule":"30 7 * * *"')
        } finally {
            await c.app.evaluate(({ clipboard }, text) => clipboard.writeText(text), clipboardBefore)
        }
        if (CLIM) {
            const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as Discovery
            execFileSync('/bin/sh', ['-c', `clim() { ${JSON.stringify(process.execPath)} ${JSON.stringify(CLIM)} "$@"; }\n${line}`], {
                env: { ...process.env, CLIM_URL: discovery.url, CLIM_TOKEN: discovery.token, CLIMANAGER_HOME: home }
            })
            const byClim = ((await api('GET', '/v1/crons')).json.crons as Array<Record<string, unknown>>).find((j) => j.name === 'Wake scout')
            expect(byClim).toMatchObject({ mode: 'bot', bot: 'scout', schedule: '30 7 * * *', prompt: 'Look at your open items (clim items --bot scout) and work on the next one.' })
            expect((await api('DELETE', `/v1/crons/${byClim!.id as string}`)).status).toBe(200)
        }
    })
})
