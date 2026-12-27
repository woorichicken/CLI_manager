import { expect, test, type ElectronApplication, type Locator } from '@playwright/test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { closeApp, launchAppWithWorkspaces } from './helpers'
import { checkCapture, Gold, until } from './opencode-gold/live'
import { provider, question, reply } from './opencode-gold/provider'

test.skip(!process.env.GOLD_OUT, 'Opt in with GOLD_OUT and OpenCode v2.5.1')

const owner = 'phone@example.invalid'
const session = { id: 't1830', name: 'Gold terminal', initialCommand: 'opencode --standalone' }

// Same isolated owner and mobile viewport as T212, with the real phone server and Chat page.
async function openPhone(app: ElectronApplication, port: number) {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, { owner, port }) => {
        const partition = 't1853-phone'
        session.fromPartition(partition).webRequest.onBeforeSendHeaders({ urls: ['http://127.0.0.1/*'] }, (details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({
            width: 390, height: 844, useContentSize: true, show: false,
            webPreferences: { partition, backgroundThrottling: false }
        })
        void win.loadURL('http://127.0.0.1:' + port + '/')
    }, { owner, port })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', {
        width: 390, height: 844, deviceScaleFactor: 2, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 }
    })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    async function tap(target: Locator) {
        await expect(target).toBeInViewport()
        await expect(target).toBeEnabled()
        const box = await target.boundingBox()
        if (!box) throw new Error('Missing touch target')
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] })
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    }
    async function capture(name: string) {
        checkCapture(await phone.locator('body').innerText())
        await phone.screenshot({ path: join(process.env.GOLD_OUT!, name + '.png'), animations: 'disabled' })
    }
    return { phone, tap, capture }
}

test('T1853 phone Chat answers a real OpenCode question by touch', async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'gold-phone-')))
    const server = await provider()
    let gold: Gold | undefined
    try {
        const g = gold = new Gold(root, server.config)
        const status = join(root, 'tailscale-status.json')
        writeFileSync(status, JSON.stringify({
            BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] },
            User: { '42': { LoginName: owner } }
        }))
        g.app = await launchAppWithWorkspaces([{ id: 'gold', name: 'Gold workspace', path: g.project, sessions: [session] }], {
            env: { ...g.env, CLIMANAGER_PHONE_TAILSCALE_STATUS: status, CLIMANAGER_TEST_MAC_NAME: 'Gold Mac' },
            settings: { controlApi: { enabled: true, port: 0 }, phone: { enabled: true, port: 0 }, showHomeWorkspace: false }
        })
        await g.page.getByText(session.name, { exact: true }).first().click()
        expect(await until(async () => (await g.screen()).includes('Alpha Gold'), 12000)).toBe(true)
        await g.key('first-message')
        await g.key('\r')
        expect(await until(() => !!g.saved()?.cliSessionId, 8000)).toBe(true)
        g.id = g.saved().cliSessionId

        const state = await g.page.evaluate(() => window.api.getPhoneState())
        if (!state.running || !state.port) throw new Error('Test phone server did not start')
        const { phone, tap, capture } = await openPhone(g.app.app, state.port)
        await tap(phone.locator('[data-testid="phone-session-row"][data-session-id="' + session.id + '"]'))
        await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-lens', 'chat')
        const chat = phone.getByTestId('chat-view')
        const answer = (text: string) => chat.getByTestId('chat-answer').filter({ hasText: reply(text) })
        await expect(answer('first-message')).toBeVisible()
        await chat.getByTestId('chat-composer').fill('question')
        await tap(chat.getByTestId('chat-send'))
        const card = chat.getByTestId('chat-prompt-card')
        await expect(card).toHaveAttribute('data-answerable', 'true')
        await expect(card.getByTestId('chat-prompt-question')).toContainText(question)
        const options = card.getByTestId('chat-prompt-option')
        await expect(options.filter({ hasText: 'Blue' })).toBeInViewport()
        const red = options.filter({ hasText: 'Red' })
        await expect(red).toBeInViewport()
        const heading = phone.getByTestId('phone-header-status')
        await expect(heading).toHaveAttribute('data-state', 'waiting')
        const pending = await g.capture('phone-question')
        expect(pending.text).toContain(question)
        expect(pending.waiting).toBe(true)
        mkdirSync(process.env.GOLD_OUT!, { recursive: true })
        await capture('phone-question')
        await expect(chat.getByText(/Could not confirm submission/)).toHaveCount(0)
        await tap(red)
        await expect(card).toHaveCount(0)
        await expect(answer('question')).toBeInViewport()
        expect(await until(async () => (await g.output()).session.state === 'idle')).toBe(true)
        await expect(heading).toHaveAttribute('data-state', /^(idle|done)$/)
        await capture('phone-answered')
        await expect(chat.getByText(/Could not confirm submission/)).toHaveCount(0)
        expect(g.count('question')).toBe(1)
        const results = g.rows().flatMap(row => row.parts).filter(part => part.name === 'question')
        expect(results).toHaveLength(1)
        expect(results[0].state?.status).toBe('completed')
        const recorded = results[0].state?.content?.[0].text?.includes('"' + question + '"="Red"') === true
        g.score('phone-question', 'Phone Chat → question → Red', 'Phone answer matches SQLite and the question card closes',
            recorded, 'Red recorded=' + recorded + ', response shown on phone')
        await g.finish('phone')
        expect(recorded).toBe(true)
    } finally {
        try {
            if (gold?.app) await closeApp(gold.app)
        } finally {
            server.close()
            rmSync(root, { recursive: true, force: true, maxRetries: 5 })
        }
    }
})
