import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, resizeMainWindow, termText, waitForBufferText, writeToTerminal, type LaunchResult } from './helpers'

/**
 * T945 — a notice's card: Edit changes its words, who gets it and how long it lasts (ef8742af); a session that already
 * has it is not typed into again and one still waiting gets the new words (decision 0025). Copy for agent (4cd2d872).
 *
 * T945_SHOTS · T945_LABEL save captures; T945_BEFORE=1 only takes them (CLIMANAGER_TEST_APP_ROOT = an older build).
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const FIXTURE = path.join(__dirname, 'fixtures/transcripts/claude/tools.jsonl')
const SHOTS = process.env.T945_SHOTS ?? ''
const LABEL = process.env.T945_LABEL ?? 'after'
const BEFORE = process.env.T945_BEFORE === '1'
const NOTICE_LINE = /ANSWER\[\d+\]: \[Notice · [^\]]+\][^\n]*/g

let ctx: LaunchResult | null = null
let home = ''
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    if (home) fs.rmSync(home, { recursive: true, force: true })
    home = ''
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

test('T945 a notice is edited on its card and copied for an agent', async () => {
    test.setTimeout(150_000)
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t945-')))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    const agent = (id: string, name: string, n: number, role: 'lead' | 'work') => {
        const conversation = `94594594-0000-4000-8000-00000000000${n}`
        const transcript = path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), `${conversation}.jsonl`)
        fs.mkdirSync(path.dirname(transcript), { recursive: true })
        fs.copyFileSync(FIXTURE, transcript)
        return { id, name, role, cliSessionId: conversation, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} --work-ms 300` }
    }
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t945', name: 'Company', path: project, sessions: [agent('lead', '제품 팀장', 1, 'lead'), agent('draft', '공모전 팀장', 2, 'lead'), agent('work', '로그인 고치기', 3, 'work')] }],
        {
            settings: { controlApi: { enabled: true, port: 0 }, showHomeWorkspace: false },
            env: { CLAUDE_CONFIG_DIR: claudeDir, CODEX_HOME: path.join(home, 'codex'), CLIMANAGER_HOME: path.join(home, 'clim'), CLIMANAGER_TEST_NOTICE_TICK_MS: '400' }
        }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    for (const id of ['lead', 'draft', 'work']) await waitForBufferText(page, id, 'Claude Code (mock)', 20_000)
    await writeToTerminal(page, 'draft', 'half typed')
    await waitForBufferText(page, 'draft', 'half typed', 10_000)

    const discovery = path.join(home, 'clim', 'control-api.json')
    await expect.poll(() => fs.existsSync(discovery), { timeout: 15_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(discovery, 'utf8')) as { url: string; token: string }
    const call = async (method: string, route: string, body?: unknown): Promise<any> =>
        (await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })).json()
    const id: string = (await call('POST', '/v1/notices', { text: 'Open new work on the MacBook', to: { roles: ['lead'] }, days: 3 })).notice.id
    const notice = async (): Promise<any> => (await call('GET', `/v1/notices/${id}`)).notice
    const lines = async (session: string): Promise<string[]> => (await termText(page, session)).match(NOTICE_LINE) ?? []
    await waitForBufferText(page, 'lead', 'Open new work on the MacBook', 15_000)

    await page.locator('[data-notices-button]').first().click()
    const card: Locator = page.locator(`[data-notice="${id}"]`)
    await expect(card).toBeVisible()
    await expect(card.locator('[data-notice-session="lead"]')).toHaveAttribute('data-state', 'sent')
    await shot(page, 'notice-card')
    if (BEFORE) return

    const clipboard = (): Promise<string> => app.evaluate(({ clipboard: board }) => board.readText())
    const kept = await clipboard()
    try {
        await card.locator('[data-notice-copy]').click()
        await expect(card.locator('[data-notice-copy]')).toHaveText('Copied')
        const copied = await clipboard()
        for (const part of ['Open new work on the MacBook', 'For: role lead', `Until: ${(await notice()).until}`, `Notice id: ${id}`]) expect(copied).toContain(part)
    } finally {
        await app.evaluate(({ clipboard: board }, text) => board.writeText(text), kept)
    }

    // --- the form starts as the notice is; saving it unchanged changes nothing
    const version = (await notice()).updatedAt
    await card.locator('[data-notice-edit]').click()
    const form = page.locator(`[data-notice-editing="${id}"] [data-notice-form]`)
    await expect(form.locator('[data-notice-text]')).toHaveValue('Open new work on the MacBook')
    await expect(form.locator('[data-notice-who="roles"]')).toHaveAttribute('aria-checked', 'true')
    await expect(form.locator('[data-notice-choice="lead"] input')).toBeChecked()
    await expect(form.locator('[data-notice-days]')).toHaveValue('3')
    await expect(form.locator('[data-notice-edit-tip]')).toContainText('1 session has it already and is not told again')
    await shot(page, 'notice-edit')
    await form.locator('[data-notice-post]').click()
    await expect(form).toHaveCount(0)
    expect((await notice()).updatedAt).toBe(version)

    // --- words, who and how long, together
    await card.locator('[data-notice-edit]').click()
    await form.locator('[data-notice-text]').fill('Open new work on june')
    await form.locator('[data-notice-choice="work"] input').check()
    await form.locator('[data-notice-length="released"]').click()
    await form.locator('[data-notice-post]').click()
    await expect(form).toHaveCount(0)
    await expect(card.locator('[data-notice-title]')).toHaveText('Open new work on june')
    expect(await notice()).toMatchObject({ text: 'Open new work on june', until: null, target: { roles: expect.arrayContaining(['lead', 'work']) } })

    // the newly chosen one and the one that was waiting get the new words; the first is left alone
    await waitForBufferText(page, 'work', '[Notice · until released] Open new work on june', 15_000)
    await writeToTerminal(page, 'draft', '\x15')
    await waitForBufferText(page, 'draft', '[Notice · until released] Open new work on june', 15_000)
    await page.waitForTimeout(1_500)
    expect(await lines('lead')).toHaveLength(1)
    expect((await lines('lead'))[0]).toContain('the MacBook')
    expect(await lines('draft')).toHaveLength(1)
    await shot(page, 'notice-edited')

    // --- a target of two kinds, which only an agent makes, stays as it is while the words change
    await call('PATCH', `/v1/notices/${id}`, { to: { roles: ['lead'], tags: ['night'] } })
    await expect(card).toContainText('tag night · role lead')
    await card.locator('[data-notice-edit]').click()
    await expect(form.locator('[data-notice-who="now"]')).toHaveAttribute('aria-checked', 'true')
    await form.locator('[data-notice-text]').fill('Open new work on june, please')
    await form.locator('[data-notice-post]').click()
    await expect(form).toHaveCount(0)
    expect(await notice()).toMatchObject({ text: 'Open new work on june, please', target: { roles: ['lead'], tags: ['night'] } })

    // --- a refusal stays in the form; Cancel keeps the notice
    await card.locator('[data-notice-edit]').click()
    await form.locator('[data-notice-text]').fill('  ')
    await form.locator('[data-notice-post]').click()
    await expect(form.locator('[data-notice-error]')).toBeVisible()
    await form.getByRole('button', { name: 'Cancel' }).click()
    await expect(card.locator('[data-notice-title]')).toHaveText('Open new work on june, please')
})
