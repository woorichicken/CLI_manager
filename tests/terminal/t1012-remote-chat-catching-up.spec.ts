import { test, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow } from './helpers'
import { sandbox } from './fixtures/fake-ssh-host'
import { slowSsh } from './fixtures/slow-host'
import { shQuote } from '../../src/shared/remoteSession'

/**
 * T1012 — «Catching up with <Mac>…» in a remote session's Chat (decision 0028): over a slow line and with a host that
 * answers nothing, on this Mac and on a phone; it moves nothing, goes once the copy is level, and gives way to the
 * connection bar. The ssh of T1010 in front of the fake host. `T1012_SHOTS=<dir>` + `T1012_LABEL` keep captures;
 * `T1012_BEFORE=1` only takes them (an older build, CLIMANAGER_TEST_APP_ROOT).
 */

const MB = 1024 * 1024
const OWNER = 'owner-t1012@example.com'
const CONVERSATION = 'c1012e0a-2b3c-4d5e-8f90-a1b2c3d4e101'
const SHOTS = process.env.T1012_SHOTS
const LABEL = process.env.T1012_LABEL ?? 'after'
const BEFORE = process.env.T1012_BEFORE === '1'
const FAST = { bytesPerSecond: 100 * MB }

let ctx: LaunchResult | undefined
const temps: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${name}-${LABEL}.png`) })
}

async function openPhone(app: ElectronApplication, url: string): Promise<Page> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        session.fromPartition('t1012-phone').webRequest.onBeforeSendHeaders((details, callback) =>
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } }))
        void new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: 't1012-phone', backgroundThrottling: false } }).loadURL(o.url)
    }, { url, owner: OWNER })
    const phone = await opened
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    return phone
}

test('T1012 the Chat says it is catching up, on the Mac and the phone, and stops once it has', async () => {
    test.setTimeout(240_000)
    const box = sandbox()
    temps.push(box.root)
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1012-ws-'))
    temps.push(folder)
    const { ssh, speed, openRequests } = slowSsh(box)
    speed(FAST)
    const statusFile = path.join(box.root, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))

    const project = path.join(box.home, '.claude/projects/-h-proj')
    const transcript = path.join(project, `${CONVERSATION}.jsonl`)
    let count = 0
    const record = (role: 'user' | 'assistant', content: unknown): void => {
        const id = `t1012-${++count}`
        fs.appendFileSync(transcript, JSON.stringify({
            type: role, uuid: id, parentUuid: count > 1 ? `t1012-${count - 1}` : null, sessionId: CONVERSATION, cwd: '/h/proj', timestamp: new Date().toISOString(),
            message: role === 'user' ? { role, content } : { id: `m-${id}`, type: 'message', role, model: 'claude-opus-4-7', stop_reason: 'end_turn', content }
        }) + '\n')
    }
    const said = (question: string, answer: string, work = 0): void => {
        record('user', question)
        if (work > 0) {
            record('assistant', [{ type: 'tool_use', id: `tool-${count}`, name: 'Bash', input: { command: 'pnpm test', description: 'Run the tests' } }])
            record('user', [{ type: 'tool_result', tool_use_id: `tool-${count - 1}`, content: 'ok 1 - a test passed\n'.repeat(work / 21) }])
        }
        record('assistant', [{ type: 'text', text: answer }])
    }
    fs.mkdirSync(project, { recursive: true })
    said('Can you look at the checkout tests?', 'Two of them wait for a fixed time instead of the button. I will make them wait for the button.')
    said('Go ahead.', 'Done. Both wait for the button now, and the file runs in 14 seconds instead of 41.')

    const agent = path.join(box.home, 'agent.sh')
    fs.writeFileSync(agent, [
        '#!/bin/sh',
        'mkdir -p "$HOME/.claude/sessions"',
        `printf '{"pid":%s,"sessionId":"%s"}' $$ ${CONVERSATION} > "$HOME/.claude/sessions/$$.json"`,
        `exec ${shQuote(process.execPath)} ${shQuote(path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))} --transcript "$HOME/mock.jsonl"`,
        ''
    ].join('\n'), { mode: 0o755 })

    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t1012', name: 'Shop', path: folder, sessions: [
            { id: 's-t1012-remote', name: 'Checkout tests', remote: { host: 'fakehost', command: agent } },
            { id: 's-t1012-local', name: 'Notes' }
        ] }],
        {
            settings: { showHomeWorkspace: false, phone: { enabled: true, port: 0 } },
            config: { remoteHosts: [{ id: 'h-june', name: 'June', target: 'fakehost', enabled: true, createdAt: 1 }] },
            env: { CLIMANAGER_TEST_SSH: ssh, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(box.root, 'climanager') }
        }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1280, 800)
    await page.locator('[data-session-item="s-t1012-remote"]').first().click()
    await expect(page.getByTestId('view-toggle')).toBeVisible({ timeout: 30_000 })
    await page.getByTestId('view-toggle-chat').click()
    const view = page.locator('[data-testid="chat-view"][data-session-id="s-t1012-remote"]:visible')
    await expect(view).toContainText('14 seconds instead of 41', { timeout: 30_000 })

    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port
    const phone = await openPhone(app, `http://127.0.0.1:${port}/?session=s-t1012-remote&view=chat`)
    await expect(phone.getByTestId('chat-view')).toContainText('14 seconds instead of 41', { timeout: 20_000 })

    const line = view.getByTestId('chat-catching-up')
    const phoneLine = phone.getByTestId('chat-catching-up')
    const layout = (root: Locator): Promise<number[]> => root.evaluate((element) =>
        ['.chat-scroll', '.chat-bottom', 'textarea'].flatMap((part) => {
            const at = element.querySelector(part)!.getBoundingClientRect()
            return [at.x, at.y, at.width, at.height]
        }))
    /** Nothing of the chat lies under the line, and it is within the chat. */
    const coversNothing = (root: Locator): Promise<{ covered: string[]; inside: boolean }> => root.evaluate((element) => {
        const line = element.querySelector('.chat-catching-up')!.getBoundingClientRect()
        const chat = element.getBoundingClientRect()
        const scroll = element.querySelector('.chat-scroll')!
        scroll.scrollTop = scroll.scrollHeight
        const covered: string[] = []
        for (const other of Array.from(element.querySelectorAll('p, button, textarea, .chat-composer-card, .chat-working, [data-testid="chat-answer"]'))) {
            const at = other.getBoundingClientRect()
            if (at.width > 0 && at.left < line.right && at.right > line.left && at.top < line.bottom && at.bottom > line.top && !(other.closest('.chat-scroll') && at.top >= scroll.getBoundingClientRect().bottom)) covered.push(other.className || other.tagName)
        }
        return { covered, inside: line.left >= chat.left && line.right <= chat.right }
    })
    const still = await layout(view)
    if (!BEFORE) {
        await page.waitForTimeout(9_000)
        await expect(line, 'a copy that keeps up says nothing').toHaveCount(0)
        await expect(phoneLine).toHaveCount(0)
    }

    speed({ bytesPerSecond: 400 * 1024 })
    said('Run the whole suite once more, please.', 'All 212 tests pass. The checkout ones took 13 seconds this time.', 12 * MB)
    if (BEFORE) {
        await page.waitForTimeout(8_000)
        await shot(page, 'behind')
        await shot(phone, 'phone-behind')
    } else {
        await expect(line).toHaveText('Catching up with June…', { timeout: 15_000 })
        await expect(phoneLine).toHaveText('Catching up with June…', { timeout: 5_000 })
        await expect(view).not.toContainText('All 212 tests pass')
        expect(await layout(view), 'nothing moved').toEqual(still)
        expect(await coversNothing(view)).toEqual({ covered: [], inside: true })
        expect(await coversNothing(phone.getByTestId('chat-view'))).toEqual({ covered: [], inside: true })
        await shot(page, 'behind')
        await shot(phone, 'phone-behind')
        await page.getByTestId('view-toggle-terminal').click()
        await expect(page.getByTestId('chat-catching-up'), 'not over the terminal').toHaveCount(0)
        await page.getByTestId('view-toggle-chat').click()
        await expect(line).toBeVisible({ timeout: 5_000 })
    }

    speed(FAST)
    await expect(view).toContainText('All 212 tests pass', { timeout: 40_000 })
    await expect(line).toHaveCount(0, { timeout: 3_000 })
    await expect(phone.getByTestId('chat-view')).toContainText('All 212 tests pass', { timeout: 10_000 })
    await expect(phoneLine).toHaveCount(0, { timeout: 3_000 })
    await page.waitForTimeout(500)
    await shot(page, 'level')
    await shot(phone, 'phone-level')
    if (BEFORE) return

    // the outage of 2026-12-24: every request hangs until it is given up, and brings nothing
    speed({ bytesPerSecond: 1, silent: true })
    await expect.poll(openRequests, { message: 'no request from before the outage is open', timeout: 15_000 }).toBe(0)
    said('And the lint?', 'Clean.')
    await expect(line).toBeVisible({ timeout: 15_000 })
    await expect(view).not.toContainText('Clean.')

    // the terminal's own connection goes: its bar speaks, this line does not
    fs.writeFileSync(path.join(box.root, 'ssh-hold'), '')
    fs.writeFileSync(path.join(box.root, 'ssh-drop'), '')
    const panes = path.join(box.home, '.fake-tmux', 'climanager')
    process.kill(Number(fs.readFileSync(path.join(panes, fs.readdirSync(panes)[0]), 'utf8')), 'SIGKILL')
    await expect(page.locator('[data-remote-connection-bar="waiting"]')).toBeVisible({ timeout: 20_000 })
    await expect(line).toHaveCount(0, { timeout: 2_000 })
    await expect(phoneLine).toHaveCount(0, { timeout: 3_000 })
    fs.rmSync(path.join(box.root, 'ssh-hold'))
})
