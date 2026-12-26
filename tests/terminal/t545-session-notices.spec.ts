import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, REPO_ROOT, resizeMainWindow, termText, waitForBufferText, writeToTerminal } from './helpers'

/**
 * T545 — session notices in the app (decision 0025), with chat-mock agents in real terminals:
 *  · a resting agent gets the notice once, with its deadline in front and the do-not-reply tail
 *  · a working agent gets it after the turn; one with a question open gets it after the answer; one with text in its
 *    input box gets it after the box is emptied — and nothing is typed meanwhile
 *  · a shell session gets nothing (listed as skipped)
 *  · GET ?mine=1 with X-Caller-Session returns only that session's notices and records the read; the plain list
 *    (header sent or not) records nothing
 *  · Release types the release line only into the sessions chosen
 *  · from a stored record (what a restart leaves): a session already reached is not typed into again, a session not
 *    reached yet gets it, an ended notice reaches nobody
 *  · the Notices tab: header button, the session table, a notice posted from the form goes in, Delete
 *
 * T545_SHOTS=<dir> (+ T545_LABEL) saves the tab's captures.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const OPENCODE_MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/opencode-mock.cjs')
const FIXTURES = path.join(__dirname, 'fixtures/transcripts')
const LABEL = process.env.T545_LABEL ?? 'run'
const slug = (cwd: string): string => cwd.replace(/[^A-Za-z0-9]/g, '-')
const pad = (n: number): string => String(n).padStart(2, '0')
const dayKey = (d: Date): string => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const NOTICE_LINE = /ANSWER\[\d+\]: \[Notice · until [^\]]+\]/g

let result: LaunchResult | null = null
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T545_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

interface Sandbox {
    home: string
    project: string
    env: Record<string, string>
    agent(id: string, conversation: string, extra?: string): { id: string; name: string; cliSessionId: string; cliToolName: 'claude'; cliCommand: string }
}

function sandbox(name: string): Sandbox {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), `climanager-${name}-`))
    const project = path.join(home, 'project')
    fs.mkdirSync(project)
    const claudeDir = path.join(home, 'claude')
    return {
        home,
        project,
        env: {
            CLAUDE_CONFIG_DIR: claudeDir,
            CODEX_HOME: path.join(home, 'codex'),
            CLIMANAGER_HOME: path.join(home, 'clim'),
            CLIMANAGER_TEST_NOTICE_TICK_MS: '400'
        },
        agent(id, conversation, extra = '') {
            const transcript = path.join(claudeDir, 'projects', slug(project), `${conversation}.jsonl`)
            fs.mkdirSync(path.dirname(transcript), { recursive: true })
            fs.copyFileSync(path.join(FIXTURES, 'claude/tools.jsonl'), transcript)
            return { id, name: `T545 ${id}`, cliSessionId: conversation, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript} ${extra}`.trim() }
        }
    }
}

async function api(home: string): Promise<(method: string, route: string, body?: unknown, caller?: string) => Promise<{ status: number; json: any }>> {
    const discoveryPath = path.join(home, 'clim', 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as { url: string; token: string }
    return async (method, route, body, caller) => {
        const res = await fetch(`${discovery.url}${route}`, {
            method,
            headers: {
                Authorization: `Bearer ${discovery.token}`,
                'Content-Type': 'application/json',
                'X-Client-Name': 't493',
                ...(caller ? { 'X-Caller-Session': caller } : {})
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {})
        })
        return { status: res.status, json: await res.json().catch(() => null) }
    }
}

const noticeLines = async (page: Page, id: string): Promise<string[]> => (await termText(page, id)).match(NOTICE_LINE) ?? []

test('T545 a notice goes once into each resting agent, waits for work, questions and drafts, never into a shell', async () => {
    test.setTimeout(240_000)
    const box = sandbox('t493')
    const rest = box.agent('rest', '00000000-0000-4000-8000-0000000493a1', '--work-ms 300')
    const busy = box.agent('busy', '00000000-0000-4000-8000-0000000493a2', '--work-ms 9000')
    const asker = box.agent('asker', '00000000-0000-4000-8000-0000000493a3', '--work-ms 300')
    const draft = box.agent('draft', '00000000-0000-4000-8000-0000000493a4', '--work-ms 300')
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t493', name: 'T545 project', path: box.project, sessions: [rest, busy, asker, draft, { id: 'shell', name: 'T545 shell' }] }],
        { settings: { controlApi: { enabled: true, port: 0 } }, env: box.env }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    for (const id of ['rest', 'busy', 'asker', 'draft']) await waitForBufferText(page, id, 'Claude Code (mock)', 20_000)
    const call = await api(box.home)

    // set the scene: one works for a while, one asks, one holds a draft
    await writeToTerminal(page, 'busy', 'long work\r')
    await waitForBufferText(page, 'busy', 'ANSWER[1]: long work', 10_000)
    await writeToTerminal(page, 'asker', 'ASK\r')
    await waitForBufferText(page, 'asker', 'Do you want to proceed?', 10_000)
    await writeToTerminal(page, 'draft', 'half typed')
    await waitForBufferText(page, 'draft', 'half typed', 10_000)
    await writeToTerminal(page, 'shell', 'echo T545-SHELL-READY\r')
    await waitForBufferText(page, 'shell', 'T545-SHELL-READY', 10_000)

    const posted = await call('POST', '/v1/notices', { text: 'Use the work account today', to: { all: true }, days: 1 })
    expect(posted.status).toBe(201)
    const noticeId: string = posted.json.notice.id
    const mmdd = dayKey(new Date()).slice(5)
    expect(posted.json.notice.prefix).toBe(`[Notice · until ${mmdd}]`)
    expect(posted.json.notice.line).toBe(`[Notice · until ${mmdd}] Use the work account today (No reply needed — keep doing what you were doing.)`)

    // the resting agent: once, the whole line
    await waitForBufferText(page, 'rest', `ANSWER[1]: [Notice · until ${mmdd}] Use the work account today (No reply needed`, 15_000)

    // the others wait, with their reason in the list, and nothing goes into them meanwhile
    const rowOf = async (id: string) => (await call('GET', `/v1/notices/${noticeId}`)).json.notice.sessions.find((r: { sessionId: string }) => r.sessionId === id)
    await expect.poll(async () => (await rowOf('asker'))?.reason, { timeout: 10_000 }).toBe('awaiting_input')
    await expect.poll(async () => (await rowOf('draft'))?.reason, { timeout: 10_000 }).toBe('input_busy')
    expect((await rowOf('busy')).state).toBe('pending')
    expect((await rowOf('busy')).reason).toBe('working')
    expect((await rowOf('shell'))).toMatchObject({ state: 'skipped', reason: 'shell' })
    expect(await noticeLines(page, 'busy')).toHaveLength(0)
    expect(await noticeLines(page, 'asker')).toHaveLength(0)
    expect(await noticeLines(page, 'draft')).toHaveLength(0)

    // the work ends: it goes in after the turn
    await waitForBufferText(page, 'busy', 'ANSWER[2]: [Notice · until', 25_000)
    // the question is answered: then it goes in
    await writeToTerminal(page, 'asker', '\r')
    await waitForBufferText(page, 'asker', 'CHOSE:', 10_000)
    await waitForBufferText(page, 'asker', 'ANSWER[2]: [Notice · until', 15_000)
    // the draft is emptied (Ctrl+U): then it goes in, alone
    expect(await noticeLines(page, 'draft')).toHaveLength(0)
    await writeToTerminal(page, 'draft', '\x15')
    await waitForBufferText(page, 'draft', 'ANSWER[1]: [Notice · until', 15_000)
    expect(await termText(page, 'draft')).not.toContain('half typed[Notice')

    // once only: a few more ticks change nothing, and the shell never saw it
    await page.waitForTimeout(2500)
    for (const id of ['rest', 'busy', 'asker', 'draft']) expect(await noticeLines(page, id), id).toHaveLength(1)
    expect(await termText(page, 'shell')).not.toContain('[Notice')
    for (const id of ['rest', 'busy', 'asker', 'draft']) expect((await rowOf(id)).state, id).toBe('sent')

    // the plain list records no read, even with a caller header; ?mine=1 returns only the caller's and records it
    const listed = await call('GET', '/v1/notices', undefined, 'busy')
    expect(listed.status).toBe(200)
    // every session is listed (the app's own Home session too), and reading the list changed none of them
    expect(listed.json.notices[0].sessions.map((r: { sessionId: string }) => r.sessionId)).toEqual(expect.arrayContaining(['rest', 'busy', 'asker', 'draft', 'shell']))
    expect(listed.json.notices[0].sessions.filter((r: { state: string }) => r.state === 'read')).toEqual([])
    expect((await rowOf('busy')).state).toBe('sent')
    expect((await call('GET', '/v1/notices?mine=1')).status).toBe(400)
    const mine = await call('GET', '/v1/notices?mine=1', undefined, 'rest')
    expect(mine.status).toBe(200)
    expect(mine.json.notices.map((n: { id: string }) => n.id)).toEqual([noticeId])
    expect(mine.json.notices[0].sessions.map((r: { sessionId: string }) => r.sessionId)).toEqual(['rest'])
    const read = await rowOf('rest')
    expect(read.state).toBe('read')
    expect(typeof read.readAt).toBe('string')
    expect((await rowOf('busy')).state).toBe('sent')
    // ?session= reads for another session and records that one
    expect((await call('GET', '/v1/notices?session=shell')).json.notices).toHaveLength(1)
    expect((await rowOf('shell')).state).toBe('read')

    // Release: the line goes only to the chosen session
    const released = await call('POST', `/v1/notices/${noticeId}/release`, { sessions: ['asker'], text: 'Back to the personal account' })
    expect(released.status).toBe(200)
    expect(released.json.notice.status).toBe('released')
    await waitForBufferText(page, 'asker', '[Notice released] Back to the personal account', 15_000)
    await page.waitForTimeout(1500)
    for (const id of ['rest', 'busy', 'draft']) expect(await termText(page, id), id).not.toContain('[Notice released]')
    expect((await call('POST', `/v1/notices/${noticeId}/release`, {})).status).toBe(409)

    // refusals in the API's usual shape
    expect((await call('POST', '/v1/notices', { text: 'x', to: { all: true } })).status).toBe(400)
    expect((await call('POST', '/v1/notices', { text: 'x', days: 1 })).status).toBe(400)
    expect((await call('POST', '/v1/notices', { text: 'x', to: { sessions: ['nope'] }, days: 1 })).json.error.code).toBe('bad_target')
    expect((await call('GET', '/v1/notices/nope')).status).toBe(404)
    expect((await call('DELETE', `/v1/notices/${noticeId}`)).status).toBe(200)
    expect((await call('GET', '/v1/notices')).json.notices).toEqual([])
})

test('T545 an agent that gives the line back after a turn without an answer got it once (e901c83a)', async () => {
    test.setTimeout(120_000)
    const box = sandbox('t545-giveback')
    // OpenCode 2.5.1 at its provider's limit: the turn ends at once and the words go back into the input
    const giver = { id: 'giver', name: 'T545 giver', cliToolName: 'opencode', initialCommand: `OPENCODE_MOCK_GIVE_BACK=1 ${process.execPath} ${OPENCODE_MOCK}` }
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t493g', name: 'T545 give back', path: box.project, sessions: [giver] }],
        { settings: { controlApi: { enabled: true, port: 0 } }, env: { ...box.env, XDG_DATA_HOME: path.join(box.home, 'xdg') } }
    )
    const { page } = result
    await waitForBufferText(page, 'giver', 'OpenCode (mock)', 20_000)
    const call = await api(box.home)
    const posted = await call('POST', '/v1/notices', { text: 'Given back once', to: { sessions: ['giver'] }, days: 1 })
    expect(posted.status).toBe(201)
    await waitForBufferText(page, 'giver', 'GAVE BACK[1]: [Notice · until', 15_000)
    // a second Enter (the lost-Enter retry) would send it again, and the mock answers it (ANSWER[1])
    await page.waitForTimeout(7_000)
    expect(await termText(page, 'giver')).not.toContain('ANSWER[1]')
    const row = (await call('GET', `/v1/notices/${posted.json.notice.id}`)).json.notice.sessions.find((r: { sessionId: string }) => r.sessionId === 'giver')
    expect(row.state).toBe('sent')
})

test('T545 after a restart: a session already reached is not typed again, a new one is, an ended notice reaches nobody', async () => {
    test.setTimeout(150_000)
    const box = sandbox('t493r')
    const old = box.agent('old', '00000000-0000-4000-8000-0000000493b1', '--work-ms 300')
    const fresh = box.agent('fresh', '00000000-0000-4000-8000-0000000493b2', '--work-ms 300')
    const yesterday = new Date()
    yesterday.setDate(yesterday.getDate() - 1)
    const now = Date.now()
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t493r', name: 'T545 restart', path: box.project, sessions: [old, fresh] }],
        {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: box.env,
            config: {
                notices: [
                    { id: 'n-live', text: 'Still in effect', target: { all: true }, until: null, createdAt: now - 1000, updatedAt: now - 1000, client: 'app', sessions: { old: { sentAt: now - 500 } } },
                    { id: 'n-ended', text: 'Ended yesterday', target: { all: true }, until: dayKey(yesterday), createdAt: now - 2000, updatedAt: now - 2000, client: 'app', sessions: { old: { pending: { reason: 'working', since: now - 1500 } } } }
                ]
            }
        }
    )
    const { page } = result
    for (const id of ['old', 'fresh']) await waitForBufferText(page, id, 'Claude Code (mock)', 20_000)
    await waitForBufferText(page, 'fresh', 'ANSWER[1]: [Notice · until released] Still in effect', 20_000)
    await page.waitForTimeout(2500)
    expect(await noticeLines(page, 'fresh')).toHaveLength(1)
    expect(await noticeLines(page, 'old')).toHaveLength(0)
    expect(await termText(page, 'fresh')).not.toContain('Ended yesterday')
    const call = await api(box.home)
    const list = (await call('GET', '/v1/notices')).json.notices as Array<{ id: string; status: string }>
    expect(list.map((n) => [n.id, n.status])).toEqual([['n-live', 'active'], ['n-ended', 'expired']])
    // ended before «fresh» was ever seen: only the session it was in effect for has a row (12-17 Q1)
    const ended = (await call('GET', '/v1/notices/n-ended')).json.notice.sessions as Array<{ sessionId: string; state: string }>
    expect(ended.map((r) => [r.sessionId, r.state])).toEqual([['old', 'pending']])

    // an ended card offers no Release (the API still answers for it); a live one does
    await page.locator('[data-notices-button]').click()
    const tab = page.locator('[data-notices-page][data-active="true"]')
    await tab.locator('[data-notice-row="n-ended"]').click()
    await expect(tab.locator('[data-notice="n-ended"]')).toHaveAttribute('data-notice-status', 'expired')
    await expect(tab.locator('[data-notice="n-ended"] [data-notice-release-open]')).toHaveCount(0)
    await expect(tab.locator('[data-notice="n-ended"] [data-notice-session]')).toHaveCount(1)
    await expect(tab.locator('[data-notice="n-ended"] [data-notice-session="old"] [data-notice-session-state]')).toHaveText('Not sent · ended first')
    await tab.locator('[data-notice-row="n-live"]').click()
    await expect(tab.locator('[data-notice="n-live"] [data-notice-release-open]')).toHaveCount(1)
})

test('T545 the Notices tab: header button, the session table, a notice posted from the form, Delete', async () => {
    test.setTimeout(150_000)
    const box = sandbox('t493ui')
    const worker = box.agent('worker', '00000000-0000-4000-8000-0000000493c1', '--work-ms 300')
    const other = box.agent('other', '00000000-0000-4000-8000-0000000493c2', '--work-ms 300')
    result = await launchAppWithWorkspaces(
        [{ id: 'w-t493ui', name: 'T545 tab', path: box.project, sessions: [worker, other, { id: 'shell', name: 'T545 shell' }] }],
        { settings: { controlApi: { enabled: true, port: 0 } }, env: box.env }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    for (const id of ['worker', 'other']) await waitForBufferText(page, id, 'Claude Code (mock)', 20_000)
    await page.getByText('T545 worker', { exact: true }).first().click()

    await page.locator('[data-notices-button]').click()
    const tab = page.locator('[data-notices-page][data-active="true"]')
    await expect(tab).toBeVisible()
    await expect(page.locator('[data-page-tab="app:notices"]')).toHaveAttribute('data-active', 'true')
    await expect(tab.locator('[data-notices-empty]')).toBeVisible()
    await shot(page, 't545-1-empty')

    await tab.locator('[data-notice-new]').click()
    await tab.locator('[data-notice-text]').fill('Only the worker: today the work account')
    await tab.locator('[data-notice-who="sessions"]').click()
    await tab.locator('[data-notice-choice="worker"] input').check()
    await expect(tab.locator('[data-notice-choice="shell"]')).toContainText('shell, skipped')
    await expect(tab.locator('[data-notice-preview]')).toHaveText(`[Notice · until ${dayKey(new Date()).slice(5)}]`)
    await shot(page, 't545-2-form')
    // Days the API would refuse are refused here too, never posted as something else (QA 12-17: 0 became Today only)
    await tab.locator('[data-notice-length="days"]').click()
    for (const value of ['0', '', '367']) {
        await tab.locator('[data-notice-days]').fill(value)
        await expect(tab.locator('[data-notice-preview]')).toHaveText('')
        await tab.locator('[data-notice-post]').click()
        await expect(tab.locator('[data-notice-error]')).toHaveText('Days must be a whole number from 1 (today only) to 366.')
        await expect(tab.locator('[data-notice]')).toHaveCount(0)
    }
    await tab.locator('[data-notice-days]').fill('1')
    await expect(tab.locator('[data-notice-preview]')).toHaveText(`[Notice · until ${dayKey(new Date()).slice(5)}]`)
    await tab.locator('[data-notice-post]').click()
    await expect(tab.locator('[data-notice-form]')).toHaveCount(0)

    await waitForBufferText(page, 'worker', 'ANSWER[1]: [Notice · until', 15_000)
    const card = tab.locator('[data-notice]').first()
    await expect(card.locator('[data-notice-session="worker"]')).toHaveAttribute('data-state', 'sent', { timeout: 10_000 })
    await expect(card.locator('[data-notice-session="other"]')).toHaveCount(0)
    await expect(card.locator('[data-notice-status-label]')).toHaveText('Today only')

    // a notice for all from the API shows every session, the shell as skipped; mine=1 turns a row to Read
    const call = await api(box.home)
    await call('POST', '/v1/notices', { text: 'Everyone: Claude runs on the work account', to: { all: true }, untilReleased: true })
    await tab.locator('[data-notice-row]').filter({ hasText: 'Everyone:' }).click()
    const all = tab.locator('[data-notice]').filter({ hasText: 'Everyone:' })
    await expect(all.locator('[data-notice-session="shell"]')).toHaveAttribute('data-state', 'skipped', { timeout: 10_000 })
    await expect(all.locator('[data-notice-session="other"]')).toHaveAttribute('data-state', 'sent', { timeout: 15_000 })
    await call('GET', '/v1/notices?mine=1', undefined, 'other')
    await expect(all.locator('[data-notice-session="other"]')).toHaveAttribute('data-state', 'read', { timeout: 5_000 })
    await expect(all.locator('[data-notice-session="other"] [data-notice-session-state]')).toContainText('Read')
    await shot(page, 't545-3-table')

    // Release from the tab: tell the worker only
    await all.locator('[data-notice-release-open]').click()
    await all.locator('[data-notice-release-choice="worker"] input').check()
    await all.locator('[data-notice-release-text]').fill('Back to personal')
    await shot(page, 't545-4-release')
    await all.locator('[data-notice-release-confirm]').click()
    await waitForBufferText(page, 'worker', '[Notice released] Back to personal', 15_000)
    await expect(all).toHaveAttribute('data-notice-status', 'released')

    // Delete takes two clicks
    await tab.locator('[data-notice-row]').filter({ hasText: 'Only the worker' }).click()
    const first = tab.locator('[data-notice]').filter({ hasText: 'Only the worker' })
    await first.locator('[data-notice-delete]').click()
    await expect(first.locator('[data-notice-delete]')).toHaveAttribute('data-state', 'confirm')
    await first.locator('[data-notice-delete]').click()
    await expect(tab.locator('[data-notice]').filter({ hasText: 'Only the worker' })).toHaveCount(0)

    // Esc goes back to the session; the tab stays in the row
    await page.keyboard.press('Escape')
    await expect(page.locator('[data-notices-page][data-active="true"]')).toHaveCount(0)
    await expect(page.locator('[data-page-tab="app:notices"]')).toHaveCount(1)
})
