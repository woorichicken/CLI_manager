import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { REPO_ROOT, LaunchResult, closeApp, launchAppWithWorkspaces, resizeMainWindow, waitForBufferText } from './helpers'

/**
 * T925 — the person answers a checklist question while its session cannot take it (another question on screen, text in
 * its input box, closed). The row says it was not delivered and why; Send again types it once.
 *
 * Fails on the code before this change: the row reads «Answered» as if it had arrived. T925_SHOTS=<dir> saves captures.
 */
const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const WORKER = 'bbbbbbbb-0925-4000-8000-000000000001'
const OTHER = 'bbbbbbbb-0925-4000-8000-000000000002'

test('T925 an answer its session did not get says so, and Send again delivers it once', async () => {
    test.setTimeout(110_000)
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t925-')))
    const record = (id: string) => path.join(home, 'claude/projects/x', `${id.replace('bbbbbbbb', '00000000')}.jsonl`)
    fs.mkdirSync(path.dirname(record(WORKER)), { recursive: true })
    for (const id of [WORKER, OTHER]) fs.writeFileSync(record(id), '')
    let ctx: LaunchResult | undefined
    try {
        ctx = await launchAppWithWorkspaces([{
            id: 'w-925', name: 'T925WS', path: home,
            sessions: [[WORKER, 'Worker'], [OTHER, 'Other']].map(([id, name]) => ({
                id, name, cliSessionId: path.basename(record(id), '.jsonl'), cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${record(id)} --work-ms 200`
            }))
        }], {
            settings: { controlApi: { enabled: true, port: 0 }, showHomeWorkspace: false },
            env: { HOME: home, CLIMANAGER_HOME: path.join(home, 'clim'), CLAUDE_CONFIG_DIR: path.join(home, 'claude') }
        })
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        for (const id of [WORKER, OTHER]) await waitForBufferText(page, id, 'Claude Code (mock)', 25_000)
        const discovery = JSON.parse(fs.readFileSync(path.join(home, 'clim/control-api.json'), 'utf-8')) as { url: string; token: string }
        const api = async (method: string, route: string, body?: unknown) => {
            const res = await fetch(discovery.url + route, {
                method, headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Caller-Session': WORKER },
                body: body === undefined ? undefined : JSON.stringify(body)
            })
            return { status: res.status, json: await res.json() as any }
        }
        const waiting = (value: boolean) => expect.poll(async () => {
            const { state, awaitingInput } = (await api('GET', `/v1/sessions/${WORKER}`)).json
            return state === 'idle' && awaitingInput === value
        }, { timeout: 15_000 }).toBe(true)
        const got = (id: string, words: string) => fs.readFileSync(record(id), 'utf-8').split('\n').filter((line) => line.includes('"type":"user"') && line.includes(words)).length

        const names = ['Question up', 'Text typed', 'Session closed', 'Not assigned']
        await api('POST', '/v1/checklists', { title: 'Trip', items: names.map((text, i) => ({ text, ...(i < 3 ? { assignee: `session:${WORKER}` } : {}) })) })
        for (const n of [1, 2, 3, 4]) expect((await api('POST', `/v1/checklists/Trip/items/${n}`, { ask: { text: `Go ahead with ${n}?`, replies: ['Yes'] } })).status).toBe(200)
        await page.getByTestId('checklist-chip').click()
        const row = (n: number) => page.getByTestId('checklist-items').locator('li').nth(n - 1)
        const press = (n: number) => row(n).getByTestId('checklist-item-reply').click()
        const failed = (n: number) => row(n).getByTestId('checklist-answer-failed')
        const again = (n: number) => row(n).getByTestId('checklist-answer-again')
        const shot = async (name: string) => {
            if (!process.env.T925_SHOTS) return
            fs.mkdirSync(process.env.T925_SHOTS, { recursive: true })
            await page.waitForTimeout(300)
            await page.screenshot({ path: path.join(process.env.T925_SHOTS, `${name}.png`) })
        }

        await api('POST', `/v1/sessions/${WORKER}/input`, { text: 'ASK' })
        await waiting(true)
        await press(1)
        await expect(row(1).getByTestId('checklist-item-answer')).toHaveText('Answered: Yes')
        await page.waitForTimeout(1_000)
        await shot('dark-first')
        await expect(failed(1)).toContainText('Not delivered: the session was showing another question')
        await again(1).click()
        await expect(failed(1), 'still in the way: it says so again').toBeVisible()
        expect(got(WORKER, 'Question up')).toBe(0)
        await api('POST', `/v1/sessions/${WORKER}/input`, { keys: ['enter'] })
        await waiting(false)
        await again(1).evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
        await expect(failed(1)).toHaveCount(0)
        await expect.poll(() => got(WORKER, 'Question up'), { timeout: 10_000 }).toBe(1)
        await waiting(false)

        await page.evaluate((id) => window.api.writeTerminal(id, 'half a thought'), WORKER)
        await waitForBufferText(page, WORKER, 'half a thought', 5_000)
        await press(2)
        await expect(failed(2)).toContainText('Not delivered: its input box had text in it')
        await api('POST', `/v1/sessions/${WORKER}/input`, { keys: ['ctrl-u'] })
        expect((await api('POST', '/v1/checklists/Trip/items/2/answer', { text: 'No' })).json).toMatchObject({ error: { code: 'not_needs_you' } })
        const sent = await api('POST', '/v1/checklists/Trip/items/2/answer', { text: 'Yes' })
        expect(sent).toMatchObject({ status: 200, json: { wake: { status: 'pending' } } })
        await expect.poll(() => got(WORKER, 'Text typed'), { timeout: 10_000 }).toBe(1)
        await expect(failed(2)).toHaveCount(0)
        expect((await api('POST', '/v1/checklists/Trip/items/2/answer', { text: 'Yes' })).status).toBe(409)
        await waiting(false)

        await press(4)
        await expect.poll(() => got(WORKER, 'Not assigned'), { timeout: 10_000 }).toBe(1)
        await expect(failed(4)).toHaveCount(0)
        await waiting(false)

        await api('DELETE', `/v1/sessions/${WORKER}`)
        await press(3)
        await expect(failed(3)).toContainText('Not delivered: The assignee session is closed.')
        await shot('dark')
        await page.evaluate(() => { document.documentElement.classList.remove('dark'); document.documentElement.classList.add('light') })
        await shot('light')
        await api('POST', '/v1/checklists/Trip/items/3', { assignee: `session:${OTHER}` })
        await again(3).click()
        await expect.poll(() => got(OTHER, 'Session closed'), { timeout: 10_000 }).toBe(1)
        await expect(failed(3)).toHaveCount(0)
        expect([1, 2, 4].map((n) => got(WORKER, names[n - 1]))).toEqual([1, 1, 1])
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})

test('T925 an answer the app was still sending when it quit is not confirmed; only Send anyway sends it', async () => {
    test.setTimeout(60_000)
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t925-')))
    const id = WORKER.replace('bbbbbbbb', '00000000')
    const record = path.join(home, 'claude/projects/x', `${id}.jsonl`)
    fs.mkdirSync(path.dirname(record), { recursive: true })
    fs.writeFileSync(record, '')
    const at = Date.now() - 60_000
    let ctx: LaunchResult | undefined
    try {
        ctx = await launchAppWithWorkspaces([{
            id: 'w-925', name: 'T925WS', path: home,
            sessions: [{ id: WORKER, name: 'Worker', cliSessionId: id, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${record} --work-ms 200` }]
        }], {
            settings: { controlApi: { enabled: true, port: 0 }, showHomeWorkspace: false },
            config: {
                checklists: [{
                    id: 'c-925', title: 'Trip', client: 't925', createdAt: at, updatedAt: at,
                    items: [{
                        id: 'i-925', text: 'Pick', status: 'working', assignee: { kind: 'session', id: WORKER }, ask: { id: 'a-925', text: 'Go ahead?', replies: ['Yes'], at },
                        answer: { id: 'n-925', text: 'Yes', at, client: 'app', wake: { status: 'pending', at } }
                    }]
                }]
            },
            env: { HOME: home, CLIMANAGER_HOME: path.join(home, 'clim'), CLAUDE_CONFIG_DIR: path.join(home, 'claude') }
        })
        const { page, app } = ctx
        await resizeMainWindow(app, 1280, 800)
        await waitForBufferText(page, WORKER, 'Claude Code (mock)', 25_000)
        const got = () => fs.readFileSync(record, 'utf-8').split('\n').filter((line) => line.includes('"type":"user"') && line.includes('Pick')).length
        await page.getByTestId('checklist-chip').click()
        const failed = page.getByTestId('checklist-answer-failed')
        await expect(failed).toContainText('Not confirmed — look in the session: CLI Manager quit while sending it.')
        if (process.env.T925_SHOTS) await page.screenshot({ path: path.join(process.env.T925_SHOTS, 'interrupted.png') })
        await page.waitForTimeout(1_500)
        expect(got(), 'nothing sends it by itself').toBe(0)
        const again = page.getByTestId('checklist-answer-again')
        await expect(again).toHaveText('Send anyway (may arrive twice)')
        const quickReply = await page.evaluate(() => window.api.answerChecklistItem('c-925', 'i-925', 'Yes', 'a-925'))
        expect(quickReply, 'an old quick reply is not Send anyway').toMatchObject({ ok: false })
        await page.waitForTimeout(1_000)
        expect(got()).toBe(0)
        await again.evaluate((button: HTMLButtonElement) => { button.click(); button.click() })
        await expect.poll(got, { timeout: 10_000 }).toBe(1)
        await expect(failed).toHaveCount(0)
        await page.waitForTimeout(1_000)
        expect(got()).toBe(1)
    } finally {
        if (ctx) await closeApp(ctx)
        fs.rmSync(home, { recursive: true, force: true })
    }
})
