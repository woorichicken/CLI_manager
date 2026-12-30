import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { closeApp, launchAppWithWorkspaces, REPO_ROOT, setMainWindowSeen, waitForBufferText, writeToTerminal } from './helpers'

const WORKER = 'draft-worker'
const NAME = 'Draft worker'
const OWNER = 'owner-t2106@example.com'
const SIZE = { width: 390, height: 844 }

async function openPhone(app: ElectronApplication, port: number) {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, { size, owner, port }) => {
        const partition = 't2106-phone'
        session.fromPartition(partition).webRequest.onBeforeSendHeaders((details, callback) =>
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': owner, 'X-Forwarded-For': '100.101.102.103' } }))
        const win = new BrowserWindow({ ...size, useContentSize: true, show: false, webPreferences: { partition, backgroundThrottling: false } })
        void win.loadURL(`http://127.0.0.1:${port}/`)
    }, { size: SIZE, owner: OWNER, port })
    const phone = await opened
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { ...SIZE, deviceScaleFactor: 2, mobile: true })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
    await phone.reload()
    const tap = async (target: Locator) => {
        await target.scrollIntoViewIfNeeded()
        if (await target.getAttribute('data-acts') !== null) await phone.waitForTimeout(550)
        const box = await target.boundingBox()
        if (!box) throw new Error('The phone button has no bounds')
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x + box.width / 2, y: box.y + box.height / 2 }] })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    await tap(phone.getByTestId('phone-board-entry'))
    await expect(phone.getByTestId('phone-board-panel')).toBeVisible()
    return { phone, tap }
}

const scenario = async (question = false) => {
    const home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2106-')))
    const project = path.join(home, 'project')
    const claude = path.join(home, 'claude')
    const codex = path.join(home, 'codex')
    const discoveryDir = path.join(home, 'control')
    const id = '00000000-0000-4000-8000-000000002050'
    const transcript = path.join(claude, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), id + '.jsonl')
    for (const dir of [project, codex, discoveryDir, path.dirname(transcript)]) fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(transcript, '')
    const tailscale = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(tailscale, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    const mock = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
    const ctx = await launchAppWithWorkspaces([{
        id: 'w', name: 'Studio', path: project, sessions: [
            { id: WORKER, name: NAME, cliSessionId: id, cliToolName: 'claude', cliCommand: `node ${mock} --transcript ${transcript} --work-ms 4200 --says 'The draft is ready to review.'` },
            { id: 'notes', name: 'Project notes' }
        ]
    }], {
        env: { HOME: home, ZDOTDIR: home, CLAUDE_CONFIG_DIR: claude, CODEX_HOME: codex, CLIMANAGER_HOME: discoveryDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: tailscale },
        settings: { controlApi: { enabled: true, port: 0 }, showHomeWorkspace: false, showSessionStatus: true, phone: { enabled: true, port: 0 } }
    })
    const dispose = () => closeApp(ctx)
    try {
        await setMainWindowSeen(ctx, false)
        await waitForBufferText(ctx.page, WORKER, 'Claude Code (mock)', 20_000)
        await expect.poll(() => ctx.page.evaluate(() => window.api.getPhoneState().then(s => s.running)), { timeout: 15_000 }).toBe(true)
        const port = await ctx.page.evaluate(() => window.api.getPhoneState().then(s => s.port))
        if (port === null) throw new Error('The test phone server did not bind a port')
        const { phone, tap } = await openPhone(ctx.app, port)
        const sessionRow = phone.locator(`[data-testid="phone-board-row"][data-session-id="${WORKER}"]`)
        await expect(sessionRow).toBeVisible()
        await writeToTerminal(ctx.page, WORKER, question ? 'QUESTION\r' : 'Review the draft\r')
        const row = phone.locator(`[data-testid="phone-work-${question ? 'question' : 'turn'}"][data-session-id="${WORKER}"]`)
        await expect(row).toBeVisible({ timeout: 20_000 })
        await tap(row.getByTestId(`phone-work-${question ? 'question' : 'turn'}-open`))
        const end = async () => {
            const discovery = JSON.parse(fs.readFileSync(path.join(discoveryDir, 'control-api.json'), 'utf8')) as { pid: number; url: string; token: string }
            expect(discovery.pid).toBe(ctx.app.process().pid)
            const res = await fetch(`${discovery.url}/v1/sessions/${WORKER}`, {
                method: 'DELETE', headers: { Authorization: `Bearer ${discovery.token}`, 'X-Client-Name': 't2106' }
            })
            expect(res.ok).toBe(true)
            await expect.poll(() => phone.evaluate(async (id) => {
                const data = await (await fetch('/api/phone/sessions')).json()
                return data.sessions.some((session: { id: string }) => session.id === id)
            }, WORKER)).toBe(false)
            await expect(sessionRow).toHaveCount(0, { timeout: 10_000 })
        }
        return { ctx, phone, tap, row, end, dispose, transcript }
    } catch (error) {
        await dispose()
        throw error
    }
}

async function checkKept(phone: Page, inputId: string, words: string) {
    const input = phone.getByTestId(inputId)
    await expect(input, 'the draft remains visible after its session leaves Work').toHaveValue(words, { timeout: 10_000 })
    const kept = phone.getByTestId('phone-work-unavailable-draft')
    await expect(kept).toContainText(NAME)
    await expect(kept.getByRole('status')).toContainText('This session is unavailable in Work.')
    await expect(kept.getByRole('button')).toHaveCount(0)
    await input.selectText()
    expect(await input.evaluate((el: HTMLTextAreaElement) => el.value.slice(el.selectionStart, el.selectionEnd))).toBe(words)
    await input.fill('')
    await expect(kept).toHaveCount(0)
}

test('T2106 a reply being written stays visible after the session closes', async () => {
    const { phone, end, dispose } = await scenario()
    try {
        const words = 'Keep the notes for tomorrow.'
        await phone.getByTestId('phone-work-reply-input').fill(words)
        await end()
        await checkKept(phone, 'phone-work-reply-input', words)
    } finally {
        await dispose()
    }
})

test('T2106 a reply being sent stays visible after the session closes', async () => {
    const { phone, tap, end, dispose, transcript } = await scenario()
    try {
        const words = 'Please keep the last paragraph.'
        await phone.getByTestId('phone-work-reply-input').fill(words)
        let letThrough!: () => void
        let seen!: () => void
        const sending = new Promise<void>((resolve) => { seen = resolve })
        const hold = new Promise<void>((resolve) => { letThrough = resolve })
        const routePath = `**/api/phone/chat/${WORKER}/send`
        await phone.route(routePath, async (route) => {
            seen()
            await hold
            await route.continue()
        })
        const [response] = await Promise.all([
            phone.waitForResponse((reply) => reply.url().endsWith(`/api/phone/chat/${WORKER}/send`)),
            (async () => {
                try {
                    await tap(phone.getByTestId('phone-work-reply-send'))
                    await sending
                    await end()
                    await expect.soft(phone.getByTestId('phone-work-reply-input'), 'the in-flight draft remains visible while the result is pending')
                        .toHaveValue(words, { timeout: 1_000 })
                } finally {
                    letThrough()
                }
            })()
        ])
        expect(response.status()).toBe(404)
        expect(await response.json()).toMatchObject({ error: 'unknown_session' })
        expect(fs.readFileSync(transcript, 'utf8')).not.toContain(words)
        await expect(phone.getByTestId('phone-work-unavailable-draft').getByRole('alert')).toHaveText('That session is gone from the Mac.')
        if (process.env.T2106_SHOT) {
            await phone.waitForTimeout(350)
            await phone.screenshot({ path: process.env.T2106_SHOT })
        }
        await checkKept(phone, 'phone-work-reply-input', words)
    } finally {
        await dispose()
    }
})

test('T2106 a draft answer stays available while its question session is hidden and returns to the question when shown', async () => {
    const { ctx, phone, row, end, dispose } = await scenario(true)
    try {
        const words = 'Let us use the original color.'
        const input = phone.getByTestId('phone-work-own-input')
        const kept = phone.getByTestId('phone-work-unavailable-draft')
        await input.fill(words)
        const putAway = (group: string | null) => ctx.page.evaluate(({ id, group }) => window.api.setSessionsPutAway([id], group), { id: WORKER, group })
        expect(await putAway('drafts')).toContain(WORKER)
        await expect(row).toHaveCount(0, { timeout: 10_000 })
        await expect(kept).toBeVisible()
        await expect(input).toHaveValue(words)
        expect(await putAway(null)).toContain(WORKER)
        await expect(kept).toHaveCount(0, { timeout: 10_000 })
        await expect(row.getByTestId('phone-work-own-input')).toHaveValue(words)
        await end()
        await checkKept(phone, 'phone-work-own-input', words)
    } finally {
        await dispose()
    }
})
