import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, LaunchResult, closeApp, launchAppWithWorkspaces, openLoopTab } from './helpers'
import { createBotHome } from '../../src/main/botHomes'
import { botTidyPrompt } from '../../src/shared/botMemoryTidy'

/**
 * T602 — a bot tidies its memory in the app (PR 5 of the bots plan, 2026-12-17; decision 0027 «Tidying»). The bot's
 * agent is tidy-mock: told to tidy, it reads MEMORY.md, writes .climanager/tidy/draft.json (retiring the «in progress»
 * line, adding one) and stops — it calls no API and no clim. Autocron waits for the draft and applies it. In one run:
 *
 * 1. The Loop tab's Autocron form: Wake a bot · Task «Tidy memory» hides the prompt; Save & run now.
 * 2. The bot gets the tidy prompt (after the preamble — a new conversation), writes the draft, the app applies it and
 *    the run records «tidied: 12 → 12 lines»:
 *    MEMORY.md without the retired line and with the new one, the owner's undated lines byte for byte, the line in
 *    memory/archive.md, history/<id>.md the old file, one log line, the draft moved to applied/.
 * 3. The bot's right-click menu in the sidebar's Bots section (2026-12-18, the tab's card before): «Memory: N lines ·
 *    tidied just now» and Undo → MEMORY.md and the archive as before, byte for byte.
 * 4. Over the API: a second tidy, MEMORY.md edited by hand, undo → 409 memory_changed and the edit kept.
 *
 * 5. With the Control API off (a second app): a tidy job made in the Loop tab still wakes the bot, waits for its draft
 *    and applies it — nothing of the tidy-up goes through the API.
 *
 * 6. A MEMORY.md with characters that are not UTF-8 (a third app): the draft is refused with nothing written, the bot is
 *    asked once, the Bots screen and the run say why, and saved as UTF-8 the next run tidies it.
 *
 * Fails on the code before this change: the form has no Task field and `/v1/bots/:name/memory/tidy` is no route.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/tidy-mock.cjs')
const BOT = 'keeper'
const SHOTS = process.env.T602_SHOTS
const LABEL = process.env.T602_LABEL ?? 'after'

const MEMORY = [
    '# keeper',
    '',
    'Call me Hun. Short answers, please.',
    '- Weekly report goes to the lead on Monday',
    ...Array.from({ length: 8 }, (_, i) => `- 2026-12-${String(i + 1).padStart(2, '0')} Fact number ${i + 1} about the project`),
    '- 2026-12-10 Release v1.53 is in progress',
    ''
].join('\n')

interface Discovery { url: string; token: string }
function apiFor(home: string) {
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf-8')) as Discovery
    return async <T = any>(method: string, route: string, body?: unknown): Promise<{ status: number; json: T }> => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't602' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: (text ? JSON.parse(text) : null) as T }
    }
}

test.describe('T602 bot memory tidy-up', () => {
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

    test('Autocron «Tidy memory» → the bot drafts → the app writes it → the bot menu in the sidebar undoes it; an edit after it blocks Undo', async () => {
        test.setTimeout(300_000)
        const home = tempDir('climanger-t602-home-')
        const person = tempDir('climanger-t602-person-')
        const bin = tempDir('climanger-t602-bin-')
        const promptLog = path.join(bin, 'prompts.log')
        const agent = path.join(bin, 'tidy-agent')
        fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} "$@"\n`, { mode: 0o755 })
        const botHome = path.join(home, 'bots', BOT)

        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T602WS', path: person, sessions: [{ id: 't602-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home, TIDY_MOCK_LOG: promptLog }
        })
        const { page } = ctx
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        expect((await api('POST', '/v1/bots', { name: BOT, soul: 'I keep notes.', command: agent })).status).toBe(201)
        fs.writeFileSync(path.join(botHome, 'MEMORY.md'), MEMORY)
        expect((await api('GET', `/v1/bots/${BOT}/memory`)).json.memory).toEqual({ lines: 12, tidiedAt: null, canUndo: false, changedSinceTidy: false, lastRefusal: null })

        // 1. the form
        const loop = await openLoopTab(page)
        await loop.getByTestId('loop-tab-autocron').click()
        await loop.getByTestId('autocron-new').click()
        await loop.getByTestId('autocron-name').fill('T602 night tidy')
        await loop.getByTestId('autocron-mode-bot').click()
        await loop.getByTestId('autocron-bot').selectOption(BOT)
        await expect(loop.getByTestId('autocron-prompt')).toHaveCount(1)
        await loop.getByTestId('autocron-bot-task').selectOption('tidy')
        await expect(loop.getByTestId('autocron-prompt')).toHaveCount(0)
        await expect(loop.getByTestId('autocron-tidy-note')).toContainText('Lines without a date are never touched')
        await loop.getByTestId('autocron-schedule').fill('0 3 * * *')
        if (SHOTS) {
            fs.mkdirSync(SHOTS, { recursive: true })
            await page.screenshot({ path: path.join(SHOTS, `t602-${LABEL}-form.png`) })
        }
        await loop.getByTestId('autocron-save-run').click()
        await expect(loop.getByTestId('autocron-detail')).toContainText(`Tidies the memory of the bot "${BOT}"`, { timeout: 60_000 })

        // 2. the bot gets the tidy prompt and the app writes its draft
        await expect.poll(() => (fs.existsSync(promptLog) ? fs.readFileSync(promptLog, 'utf-8') : ''), { timeout: 90_000 })
            .toContain('CLI Manager checks it and writes MEMORY.md itself')
        const prompt = fs.readFileSync(promptLog, 'utf-8')
        expect(prompt.startsWith(`You are ${BOT}, a bot in CLI Manager.`)).toBe(true)
        expect(prompt).toContain('[Memory tidy-up] Read MEMORY.md and write a tidy-up draft to .climanager/tidy/draft.json')
        expect(prompt).not.toContain('clim bot tidy')
        expect(prompt).toContain(botTidyPrompt(MEMORY))
        expect(prompt).toContain('take out at most ')
        const runs = async () => (await api<{ runs: Array<{ status: string; note?: string }> }>('GET', `/v1/crons/${encodeURIComponent('T602 night tidy')}/runs`)).json.runs
        await expect.poll(async () => (await runs())[0]?.note ?? '', { timeout: 60_000 }).toMatch(/^tidied: 12 → 12 lines/)
        expect((await runs())[0].status).toBe('started')
        const log = path.join(botHome, '.climanager/tidy/log.jsonl')
        await expect.poll(() => fs.existsSync(log), { timeout: 60_000 }).toBe(true)
        const [entry] = fs.readFileSync(log, 'utf-8').trim().split('\n').map((line) => JSON.parse(line))
        expect(entry).toMatchObject({ kind: 'apply', retired: ['- 2026-12-10 Release v1.53 is in progress'], linesBefore: 12, linesAfter: 12 })
        const after = fs.readFileSync(path.join(botHome, 'MEMORY.md'), 'utf-8')
        expect(after).not.toContain('Release v1.53 is in progress')
        expect(after).toMatch(/^- \d{4}-\d{2}-\d{2} Tidied by the mock$/m)
        expect(after.startsWith('# keeper\n\nCall me Hun. Short answers, please.\n- Weekly report goes to the lead on Monday\n')).toBe(true)
        expect(fs.readFileSync(path.join(botHome, 'memory/archive.md'), 'utf-8')).toMatch(/^# Archive\n- 2026-12-10 Release v1\.53 is in progress · retired \d{4}-\d{2}-\d{2}\n$/)
        expect(fs.readFileSync(path.join(botHome, entry.history), 'utf-8')).toBe(MEMORY)
        expect(fs.existsSync(path.join(botHome, '.climanager/tidy/draft.json'))).toBe(false)
        expect(fs.existsSync(path.join(botHome, `.climanager/tidy/applied/${entry.id}.json`))).toBe(true)

        // 3. the sidebar's Bots section: the bot's right-click menu has the memory line and Undo
        const botRow = page.locator(`[data-sidebar-bot="${BOT}"] [data-sidebar-bot-row]`)
        const card = page.locator(`[data-sidebar-bot-menu="${BOT}"]`)
        const openMenu = async (): Promise<void> => {
            if (await card.count()) await page.keyboard.press('Escape')
            await botRow.click({ button: 'right' })
            await expect(card).toBeVisible()
        }
        // the section reads the bots folder every few seconds: the menu shows what was read last
        const menuSays = async (selector: string): Promise<string> => {
            await openMenu()
            return (await card.locator(selector).count()) ? await card.locator(selector).innerText() : ''
        }
        await expect(botRow).toBeVisible({ timeout: 15_000 })
        await expect.poll(() => menuSays('[data-bot-memory-summary]'), { timeout: 20_000 }).toBe('Memory: 12 lines · tidied just now')
        if (SHOTS) await card.screenshot({ path: path.join(SHOTS, `t602-${LABEL}-card.png`) })
        await card.locator('[data-bot-memory-undo]').click()
        await expect(card.locator('[data-bot-memory-message]')).toHaveText('Undone — 12 lines.')
        expect(fs.readFileSync(path.join(botHome, 'MEMORY.md'), 'utf-8')).toBe(MEMORY)
        expect(fs.existsSync(path.join(botHome, 'memory/archive.md'))).toBe(false)
        await expect(card.locator('[data-bot-memory-summary]')).toHaveText('Memory: 12 lines · never tidied', { timeout: 15_000 })
        await expect(card.locator('[data-bot-memory-undo]')).toBeDisabled()
        await page.keyboard.press('Escape')

        // 4. a hand edit after a tidy-up blocks Undo
        const draft = {
            keep: MEMORY.split('\n').filter((line) => /^- \d{4}-/.test(line) && !line.includes('in progress')),
            retire: ['- 2026-12-10 Release v1.53 is in progress'],
            add: []
        }
        const dry = await api('POST', `/v1/bots/${BOT}/memory/tidy?dry=1`, { draft })
        expect(dry.json).toMatchObject({ dry: true, applied: false, linesAfter: 11 })
        expect(fs.readFileSync(path.join(botHome, 'MEMORY.md'), 'utf-8')).toBe(MEMORY)
        const applied = await api('POST', `/v1/bots/${BOT}/memory/tidy`, { draft })
        expect(applied.json).toMatchObject({ applied: true, linesAfter: 11 })
        const refused = await api('POST', `/v1/bots/${BOT}/memory/tidy`, { draft: { ...draft, retire: ['Call me Hun. Short answers, please.'] } })
        expect(refused).toMatchObject({ status: 400, json: { error: { code: 'person_line' } } })
        await expect.poll(async () => { await openMenu(); return card.locator('[data-bot-memory-refused="person_line"]').count() }, { timeout: 20_000 }).toBe(1)
        await page.keyboard.press('Escape')
        const edited = `${fs.readFileSync(path.join(botHome, 'MEMORY.md'), 'utf-8')}- 2026-12-17 Added by hand\n`
        fs.writeFileSync(path.join(botHome, 'MEMORY.md'), edited)
        const undo = await api('POST', `/v1/bots/${BOT}/memory/undo`)
        expect(undo).toMatchObject({ status: 409, json: { error: { code: 'memory_changed' } } })
        expect(fs.readFileSync(path.join(botHome, 'MEMORY.md'), 'utf-8')).toBe(edited)
        expect((await api('GET', `/v1/bots/${BOT}/memory`)).json.memory).toMatchObject({ canUndo: false, changedSinceTidy: true })
        await expect.poll(async () => { await openMenu(); return card.locator('[data-bot-memory-undo]').isDisabled() }, { timeout: 20_000 }).toBe(true)
        await expect(card.locator('[data-bot-memory-undo]').locator('xpath=..')).toHaveAttribute('title', 'MEMORY.md changed after the last tidy-up — Undo would overwrite that edit.')
    })

    test('the Control API off: a tidy job made in the Loop tab wakes the bot and the app applies its draft', async () => {
        test.setTimeout(300_000)
        const home = tempDir('climanger-t602-off-home-')
        const person = tempDir('climanger-t602-off-person-')
        const bin = tempDir('climanger-t602-off-bin-')
        const promptLog = path.join(bin, 'prompts.log')
        const agent = path.join(bin, 'tidy-agent')
        fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} "$@"\n`, { mode: 0o755 })
        const made = createBotHome(path.join(home, 'bots'), { name: BOT, soul: 'I keep notes.', command: agent })
        if (!made.ok) throw new Error(made.message)
        fs.writeFileSync(path.join(made.home, 'MEMORY.md'), MEMORY)

        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T602WS', path: person, sessions: [{ id: 't602-off-person', name: 'Person' }] }], {
            env: { CLIMANAGER_HOME: home, TIDY_MOCK_LOG: promptLog }
        })
        const { page } = ctx
        const loop = await openLoopTab(page)
        await loop.getByTestId('loop-tab-autocron').click()
        await loop.getByTestId('autocron-new').click()
        await loop.getByTestId('autocron-name').fill('T602 tidy, API off')
        await loop.getByTestId('autocron-mode-bot').click()
        await loop.getByTestId('autocron-bot').selectOption(BOT)
        await loop.getByTestId('autocron-bot-task').selectOption('tidy')
        await loop.getByTestId('autocron-schedule').fill('0 3 * * *')
        await loop.getByTestId('autocron-save-run').click()

        await expect.poll(() => (fs.existsSync(promptLog) ? fs.readFileSync(promptLog, 'utf-8') : ''), { timeout: 90_000 })
            .toContain('CLI Manager checks it and writes MEMORY.md itself')
        await expect(loop.getByTestId('autocron-runs')).toContainText('tidied: 12 → 12 lines', { timeout: 60_000 })
        expect(fs.existsSync(path.join(home, 'control-api.json'))).toBe(false)
        const after = fs.readFileSync(path.join(made.home, 'MEMORY.md'), 'utf-8')
        expect(after).not.toContain('Release v1.53 is in progress')
        expect(after).toMatch(/^- \d{4}-\d{2}-\d{2} Tidied by the mock$/m)
        const [entry] = fs.readFileSync(path.join(made.home, '.climanager/tidy/log.jsonl'), 'utf-8').trim().split('\n').map((line) => JSON.parse(line))
        expect(entry).toMatchObject({ kind: 'apply', retired: ['- 2026-12-10 Release v1.53 is in progress'] })
        expect(fs.existsSync(path.join(made.home, '.climanager/tidy/draft.json'))).toBe(false)
        if (SHOTS) await page.screenshot({ path: path.join(SHOTS, `t602-${LABEL}-api-off.png`) })
    })

    test('MEMORY.md that is not UTF-8: the tidy-up is refused, the bot is asked once, the Bots screen and the run say why, and saved as UTF-8 it goes again', async () => {
        test.setTimeout(300_000)
        const home = tempDir('climanger-t602-cp949-home-')
        const person = tempDir('climanger-t602-cp949-person-')
        const bin = tempDir('climanger-t602-cp949-bin-')
        const promptLog = path.join(bin, 'prompts.log')
        const agent = path.join(bin, 'tidy-agent')
        fs.writeFileSync(agent, `#!/bin/sh\nexec node ${MOCK} "$@"\n`, { mode: 0o755 })
        const made = createBotHome(path.join(home, 'bots'), { name: BOT, soul: 'I keep notes.', command: agent })
        if (!made.ok) throw new Error(made.message)
        const memoryFile = path.join(made.home, 'MEMORY.md')
        // «주인: 아침에 보고» as an editor saves it in CP949
        const broken = Buffer.concat([Buffer.from([0xc1, 0xd6, 0xc0, 0xce, 0x3a, 0x20, 0xbe, 0xc6, 0xc4, 0xa7, 0xbf, 0xa1, 0x20, 0xba, 0xb8, 0xb0, 0xed, 0x0a]), Buffer.from(MEMORY)])
        fs.writeFileSync(memoryFile, broken)

        ctx = await launchAppWithWorkspaces([{ id: 'ws-1', name: 'T602WS', path: person, sessions: [{ id: 't602-cp949-person', name: 'Person' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: home, TIDY_MOCK_LOG: promptLog }
        })
        const { page } = ctx
        await expect.poll(() => fs.existsSync(path.join(home, 'control-api.json')), { timeout: 15_000 }).toBe(true)
        const api = apiFor(home)
        const job = await api('POST', '/v1/crons', { name: 'T602 not UTF-8', schedule: '0 3 1 1 *', mode: 'bot', bot: BOT, task: 'tidy', prompt: '', runNow: true })
        expect(job.status).toBe(201)
        const cron = `/v1/crons/${job.json.cron.id}`
        const lastNote = async (): Promise<string> => (await api('GET', `${cron}/runs`)).json.runs[0]?.note ?? ''
        await expect.poll(lastNote, { timeout: 90_000 }).toContain('draft refused: not_editable — MEMORY.md is not plain UTF-8 text')
        expect(fs.readFileSync(memoryFile).equals(broken)).toBe(true)
        expect(fs.existsSync(path.join(made.home, '.climanager/tidy/history'))).toBe(false)

        await page.locator(`[data-sidebar-bot="${BOT}"] [data-sidebar-bot-row]`).click({ button: 'right' })
        await page.locator(`[data-sidebar-bot-menu="${BOT}"] [data-sidebar-bot-settings]`).click()
        const detail = page.locator(`[data-bot-detail="${BOT}"]`)
        await expect(detail.locator('[data-bot-detail-refused="not_editable"]')).toContainText('MEMORY.md is not plain UTF-8 text', { timeout: 20_000 })
        await detail.locator('[data-bot-cron-summary]').filter({ hasText: 'T602 not UTF-8' }).click()
        await expect(detail.locator('[data-bot-cron-last="failed"] [data-bot-cron-note]')).toContainText('Its owner has to save it as UTF-8 in an editor', { timeout: 20_000 })
        if (SHOTS) {
            fs.mkdirSync(SHOTS, { recursive: true })
            await page.screenshot({ path: path.join(SHOTS, `t602-${LABEL}-not-utf8.png`) })
        }
        // Autocron looks at its jobs every half a minute: the refused one is not sent to the bot again
        await page.waitForTimeout(40_000)
        expect(fs.readFileSync(promptLog, 'utf-8').split('[Memory tidy-up] Read MEMORY.md').length - 1).toBe(1)
        expect((await api('GET', `${cron}/runs`)).json.runs).toHaveLength(1)

        fs.writeFileSync(memoryFile, `주인: 아침에 보고\n${MEMORY}`)
        expect((await api('POST', `${cron}/run`)).status).toBe(200)
        await expect.poll(lastNote, { timeout: 90_000 }).toMatch(/^tidied: /)
        await expect(detail.locator('[data-bot-detail-refused]')).toHaveCount(0, { timeout: 20_000 })
        expect(fs.readFileSync(memoryFile, 'utf-8').startsWith('주인: 아침에 보고\n# keeper')).toBe(true)
    })
})
