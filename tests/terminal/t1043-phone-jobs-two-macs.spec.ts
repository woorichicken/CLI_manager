import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import WebSocket from 'ws'
import { agent, withTwoMacs } from './fixtures/two-macs'

/**
 * T1043 — another Mac's Autocron jobs on the phone (decision 0009 amendment 2026-12-24 over decision 0034), two real
 * apps: the phone is on the MacBook, the job on the Mini. Its whole prompt and runs come from the Mini, Pause and «Run
 * now» happen there once, the run's session opens here when the MacBook shows it, and while the Mini does not answer its
 * job is only looked at. A background session of the Mini written into from this phone is not closed there. T1043_SHOTS=<dir> + T1043_LABEL save captures.
 */

const OWNER = 'owner-t1043@example.com'

async function shot(phone: Page, name: string): Promise<void> {
    if (!process.env.T1043_SHOTS) return
    fs.mkdirSync(process.env.T1043_SHOTS, { recursive: true })
    for (const theme of ['dark', 'light'] as const) {
        await phone.evaluate((given) => {
            document.documentElement.dataset.phoneTheme = given
            document.documentElement.classList.toggle('dark', given === 'dark')
        }, theme)
        await phone.waitForTimeout(250)
        await phone.screenshot({ path: path.join(process.env.T1043_SHOTS, `${process.env.T1043_LABEL ?? 'after'}-${name}-${theme}.png`) })
    }
}

test('T1043 the Mini\'s job on the MacBook\'s phone page', async () => {
    test.setTimeout(300_000)
    const statusDir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1043-'))
    const statusFile = path.join(statusDir, 'status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, HostName: 'MacBook', DNSName: 'macbook.tail1234.ts.net.', OS: 'macOS' }, User: { '42': { LoginName: OWNER } } }))
    try {
        await withTwoMacs(undefined, async ({ mac, miniCall, macCall, root, miniHome }) => {
            const command = agent(miniHome, '10431043-0000-4000-8000-000000000001')
            const made = await miniCall('POST', '/v1/crons', { name: '이벤트 웹 레인 아침 회차', schedule: '0 8 1 1 *', agent: command, cwd: miniHome, prompt: `목록을 적어줘. ${'한 줄씩 두 번 확인한다. '.repeat(30)}끝까지` })
            expect(made.status, JSON.stringify(made.json)).toBe(201)
            const id = made.json.cron.id as string
            expect((await macCall('POST', '/v1/crons', { name: '맥북 작업', schedule: '0 9 1 1 *', agent: 'claude', cwd: root, prompt: 'own' })).status).toBe(201)
            const there = async (): Promise<any> => (await miniCall('GET', `/v1/crons/${id}`)).json.cron
            const runsThere = async (): Promise<any[]> => (await miniCall('GET', `/v1/crons/${id}/runs`)).json.runs

            await expect.poll(() => mac.page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
            const base = `http://127.0.0.1:${(await mac.page.evaluate(() => window.api.getPhoneState())).port}/`
            const opened = mac.app.waitForEvent('window')
            await mac.app.evaluate(({ BrowserWindow, session }, o) => {
                session.fromPartition('t1043').webRequest.onBeforeSendHeaders((details, callback) =>
                    callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } }))
                void new BrowserWindow({ width: 344, height: 746, useContentSize: true, show: false, webPreferences: { partition: 't1043', backgroundThrottling: false } }).loadURL(o.base)
            }, { base, owner: OWNER })
            const phone = await opened
            const cdp = await phone.context().newCDPSession(phone)
            await cdp.send('Emulation.setDeviceMetricsOverride', { width: 344, height: 746, deviceScaleFactor: 2, mobile: true })
            await phone.reload()
            const at = (testId: string) => phone.getByTestId(testId)
            await at('phone-list-more').click()
            await at('phone-jobs-entry').click()

            const row = phone.locator(`[data-testid="phone-job-row"][data-job-id="${id}"]`)
            await expect(row).toBeVisible({ timeout: 40_000 })
            await expect(at('phone-job-group-title')).toHaveText(['MacBook', 'Mini'])
            await shot(phone, 'macs')
            await row.click()
            const detail = at('phone-job-detail')
            // the copy's text is cut; the whole one comes from the Mini
            await expect(at('phone-job-prompt')).toContainText('끝까지', { timeout: 20_000 })
            await expect(detail).toContainText('Mini')
            // each read is two ssh connections to the Mini: looked at rarely while nothing goes on, at once on coming back
            let asked = 0
            phone.on('request', (request) => {
                if (request.method() === 'GET' && request.url().includes(`/api/phone/jobs/`)) asked++
            })
            await phone.waitForTimeout(13_000)
            expect(asked).toBe(0)
            await phone.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
            await expect.poll(() => asked).toBe(1)

            const toggle = at('phone-job-toggle')
            await toggle.click()
            await expect(toggle).toHaveText(/Resume/, { timeout: 20_000 })
            expect((await there()).enabled).toBe(false)
            await toggle.click()
            await expect(toggle).toHaveText(/Pause/, { timeout: 20_000 })
            expect((await there()).enabled).toBe(true)

            await at('phone-job-run-now').click()
            await at('phone-job-run-now').click()
            await expect(at('phone-job-notice')).toHaveText('It started.', { timeout: 90_000 })
            const [run, ...more] = await runsThere()
            expect(more).toEqual([])
            expect(run).toMatchObject({ status: 'started', trigger: 'manual' })
            await shot(phone, 'mini-ran')
            // nothing of it is a job or a run of the MacBook's
            expect((await macCall('GET', '/v1/crons')).json.runs).toEqual([])
            // the MacBook shows the Mini's sessions, so this one opens on this page
            await expect.poll(async () => (await macCall('GET', '/v1/sessions?scope=all')).json.map((s: { id: string }) => s.id), { timeout: 40_000 }).toContain(run.sessionId)
            await expect(at('phone-job-run-open')).toHaveText('Open session')
            await expect(async () => {
                await expect(at('phone-job-run-open').locator('svg')).toHaveCount(0)
            }).toPass({ timeout: 20_000 })
            await at('phone-job-run-open').click()
            await expect.poll(() => new URL(phone.url()).searchParams.get('session')).toBe(run.sessionId)
            await phone.goBack()
            await expect(detail).toBeVisible()

            // the Mini stops answering: looked at only
            fs.writeFileSync(path.join(root, 'fail-hosts'), 'mini-host\nmini-address\n')
            await expect(at('phone-job-readonly')).toContainText('Can\'t reach Mini · as of ', { timeout: 100_000 })
            await expect(at('phone-job-run-now')).toBeDisabled()
            await expect(toggle).toBeDisabled()
            await shot(phone, 'mini-off')
            await phone.goBack()
            await expect(at('phone-job-group-note')).toContainText('Can\'t reach Mini · as of ')
            await expect(row).toBeVisible()
            await shot(phone, 'macs-off')
        }, { macSettings: { phone: { enabled: true, port: 0 } }, macEnv: { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile } })
    } finally {
        fs.rmSync(statusDir, { recursive: true, force: true })
    }
})

test('T1043 a background session of the Mini written into from the MacBook\'s phone is not closed there', async () => {
    test.setTimeout(300_000)
    const IDLE_MS = 15_000
    const statusDir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1043-'))
    const statusFile = path.join(statusDir, 'status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, HostName: 'MacBook', DNSName: 'macbook.tail1234.ts.net.', OS: 'macOS' }, User: { '42': { LoginName: OWNER } } }))
    try {
        await withTwoMacs(undefined, async ({ mac, mini, miniCall, macCall, miniHome }) => {
            const NAMES = ['nobody', 'chat', 'terminal'] as const
            const jobs = await Promise.all(NAMES.map(async (name, index) => {
                const folder = path.join(miniHome, name)
                fs.mkdirSync(folder)
                const command = agent(folder, `10431043-0000-4000-8000-00000000010${index}`)
                const made = await miniCall('POST', '/v1/crons', { name, schedule: '0 8 1 1 *', agent: command, cwd: folder, prompt: `first words for ${name}` })
                expect(made.status, JSON.stringify(made.json)).toBe(201)
                return { name, id: made.json.cron.id as string }
            }))
            const runs = await Promise.all(jobs.map(async (job) => {
                const { run } = (await miniCall('POST', `/v1/crons/${job.id}/run`)).json
                expect(run.status, JSON.stringify(run)).toBe('started')
                return { ...job, sessionId: run.sessionId as string }
            }))
            const [, chat, terminal] = runs
            const storedOnMini = (): Array<{ id: string; hidden?: boolean }> =>
                JSON.parse(fs.readFileSync(path.join(mini.userDataDir, 'config.json'), 'utf8')).workspaces.flatMap((w: { sessions?: unknown[] }) => w.sessions ?? [])
            const hiddenThere = (id: string): boolean | null => {
                const found = storedOnMini().find((session) => session.id === id)
                return found ? found.hidden === true : null
            }
            expect(runs.map((run) => hiddenThere(run.sessionId))).toEqual([true, true, true])
            await expect.poll(async () => {
                const here = (await macCall('GET', '/v1/sessions?scope=all')).json.map((s: { id: string }) => s.id)
                return runs.every((run) => here.includes(run.sessionId))
            }, { timeout: 15_000 }).toBe(true)

            const base = `http://127.0.0.1:${(await mac.page.evaluate(() => window.api.getPhoneState())).port}`
            const headers = { 'Tailscale-User-Login': OWNER, 'X-Forwarded-For': '100.101.102.103', Origin: base, 'Content-Type': 'application/json' }
            const typed = new WebSocket(`${base.replace('http', 'ws')}/api/phone/terminal?session=${terminal.sessionId}`, { headers })
            await new Promise((resolve, reject) => {
                typed.once('message', resolve)
                typed.once('error', reject)
            })
            for (const data of ['h', 'i', '\r']) typed.send(JSON.stringify({ type: 'input', data }))
            await expect(async () => {
                const sent = await fetch(`${base}/api/phone/chat/${chat.sessionId}/send`, { method: 'POST', headers, body: JSON.stringify({ text: 'words from the phone' }) })
                expect((await sent.json()).status).toBe('sent')
            }).toPass({ timeout: 10_000 })

            await expect.poll(() => [hiddenThere(chat.sessionId), hiddenThere(terminal.sessionId)], { timeout: 10_000 }).toEqual([false, false])
            typed.close()
            const runNow = async (id: string): Promise<{ closedAt?: number }> => (await miniCall('GET', `/v1/crons/${id}/runs`)).json.runs[0]
            // the one nobody wrote into goes as ever; the others are quiet for twice as long and stay
            await expect.poll(async () => typeof (await runNow(jobs[0].id)).closedAt, { timeout: 60_000 }).toBe('number')
            await mac.page.waitForTimeout(IDLE_MS + 5_000)
            for (const run of [chat, terminal]) {
                expect((await runNow(run.id)).closedAt, run.name).toBeUndefined()
                expect(hiddenThere(run.sessionId), run.name).toBe(false)
            }
        }, {
            macSettings: { phone: { enabled: true, port: 0 } }, macEnv: { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile },
            miniEnv: { CLIMANAGER_TEST_CRON_TIMING: `1000,${IDLE_MS}`, CLIMANAGER_CLAUDE_SYNC_MS: '1000' }
        })
    } finally {
        fs.rmSync(statusDir, { recursive: true, force: true })
    }
})
