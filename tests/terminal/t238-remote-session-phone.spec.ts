import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { shQuote } from '../../src/shared/remoteSession'
import type { PhoneSession } from '../../src/shared/phone'

/**
 * T238 — a remote session on the phone (decision 0018, 2nd stage ③). A session on a fake ssh host runs a
 * Claude-shaped agent that registers itself as Claude Code does. The phone's list shows the host as a tag
 * beside the workspace (as the Mac's row), its colour the connection; the session opens in Chat, which
 * reads the host's conversation through the Mac's copy and sends there; when the connection drops the
 * tag turns to 대기 (waiting) on the phone too. `T238_SHOTS=<dir>` keeps captures.
 */

const OWNER = 'owner-t238@example.com'
const CONVERSATION = '3b6a9c02-3f9c-4176-db34-6272e6aa0f0e'
const SHOTS = process.env.T238_SHOTS

let result: LaunchResult | null = null
const temps: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function openPhone(app: ElectronApplication, url: string): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(
        ({ BrowserWindow, session }, o) => {
            const jar = session.fromPartition(o.partition)
            jar.webRequest.onBeforeSendHeaders((details, callback) => {
                callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
            })
            const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
            void win.loadURL(o.url)
        },
        { url, partition: 't238-phone', owner: OWNER }
    )
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

async function tap(cdp: CDPSession, page: Page, selector: string): Promise<void> {
    const box = await page.locator(selector).first().boundingBox()
    expect(box, selector).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `${name}.png`) })
}

test('T238 phone: the host tag on the row and header, Chat read from the host and sent there, 대기 when it drops', async () => {
    test.setTimeout(150_000)
    const box: Sandbox = sandbox()
    temps.push(box.root)
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t238-ws-'))
    temps.push(folder)
    const statusFile = path.join(box.root, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    // the host's own skill (T300): the phone's `/` lists it as the Mac's menu does
    fs.mkdirSync(path.join(box.home, '.claude', 'skills', 'host-only-t238'), { recursive: true })
    fs.writeFileSync(path.join(box.home, '.claude', 'skills', 'host-only-t238', 'SKILL.md'), '---\nname: host-only-t238\ndescription: Lives on the host\n---\n')
    const agent = path.join(box.home, 'agent.sh')
    fs.writeFileSync(agent, [
        '#!/bin/sh',
        `ID=${CONVERSATION}`,
        'P="$HOME/.claude/projects/-h-proj"; mkdir -p "$P" "$HOME/.claude/sessions"',
        'printf \'{"pid":%s,"sessionId":"%s"}\' $$ "$ID" > "$HOME/.claude/sessions/$$.json"',
        `exec ${shQuote(process.execPath)} ${shQuote(path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))} --transcript "$P/$ID.jsonl"`,
        ''
    ].join('\n'), { mode: 0o755 })

    result = await launchAppWithWorkspaces(
        [{ id: 'ws-t238', name: 'T238 project', path: folder, sessions: [
            { id: 's-t238-remote', name: 'T238 remote', remote: { host: 'fakehost', command: agent } },
            { id: 's-t238-local', name: 'T238 local' }
        ] }],
        {
            settings: { phone: { enabled: true, port: 0 }, showHomeWorkspace: false },
            env: { CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(box.root, 'climanager') }
        }
    )
    const { app, page, userDataDir } = result
    await resizeMainWindow(app, 1280, 800)
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port
    const stored = (): any => (JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8')).workspaces as Array<{ sessions: any[] }>)
        .flatMap((w) => w.sessions).find((s) => s.id === 's-t238-remote')
    await expect.poll(() => stored()?.remote?.conversation?.id, { timeout: 25_000 }).toBe(CONVERSATION)

    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    const row = '[data-testid="phone-session-row"][data-session-id="s-t238-remote"]'
    await expect(phone.locator(row)).toBeVisible({ timeout: 15_000 })
    const sessions = await phone.evaluate(async () => ((await (await fetch('/api/phone/sessions')).json()) as { sessions: PhoneSession[] }).sessions)
    expect(sessions.find((s) => s.id === 's-t238-remote')).toMatchObject({ host: 'fakehost', hostState: 'connected', agent: 'claude' })
    expect(sessions.find((s) => s.id === 's-t238-local')?.host).toBeUndefined()
    // the `@` file names: a remote session's files are on its host — the server gives none, even before the Chat's
    // first snapshot has said «remote» (review 12-03); a local session in the same folder still gets this Mac's
    fs.writeFileSync(path.join(folder, 'notes-t238.md'), 'x')
    const fileNames = (id: string) => phone.evaluate(async (sessionId) =>
        ((await (await fetch(`/api/phone/chat/${encodeURIComponent(sessionId)}/files?q=notes-t238`)).json()) as { files: string[] }).files, id)
    expect(await fileNames('s-t238-local')).toContain('notes-t238.md')
    expect(await fileNames('s-t238-remote')).toEqual([])
    // `/` (T300): the host's skills and the built-ins, the same list the Mac's menu gets
    const phoneCommands = await phone.evaluate(async () =>
        ((await (await fetch('/api/phone/chat/s-t238-remote/commands')).json()) as { commands: Array<{ name: string; source: string }> }).commands)
    expect(phoneCommands.map((c) => c.name)).toContain('host-only-t238')
    expect(phoneCommands.find((c) => c.name === 'clear')?.source).toBe('builtin')
    expect(phoneCommands.map((c) => c.name)).toEqual((await page.evaluate(() => window.api.listChatCommands('s-t238-remote'))).map((c) => c.name))
    const tag = phone.locator(`${row} [data-testid="phone-host-tag"]`)
    await expect(tag).toHaveText('fakehost')
    await expect(tag).toHaveAttribute('data-remote-state', 'connected')
    await expect(phone.locator('[data-testid="phone-session-row"][data-session-id="s-t238-local"] [data-testid="phone-host-tag"]')).toHaveCount(0)
    // the tag never pushes the session name off a 390 row
    const nameBox = await phone.locator(`${row} .phone-row-name`).boundingBox()
    expect(nameBox!.x + nameBox!.width).toBeLessThanOrEqual(390)
    await shot(phone, 'phone-list')
    // the phone's Board says it too, as the Mac's Board card does (fb-1205 2081d033)
    if (!(await phone.getByTestId('phone-board-entry').isVisible())) await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await tap(cdp, phone, '[data-testid="phone-board-entry"]')
    const boardRow = (id: string) => phone.locator(`[data-testid="phone-board-panel"] [data-testid="phone-board-row"][data-session-id="${id}"]`)
    await expect(boardRow('s-t238-remote').getByTestId('phone-host-tag')).toHaveText('fakehost')
    await expect(boardRow('s-t238-remote').getByTestId('phone-host-tag')).toHaveAttribute('data-remote-state', 'connected')
    await expect(boardRow('s-t238-local').getByTestId('phone-host-tag')).toHaveCount(0)
    await tap(cdp, phone, '[data-testid="phone-board-close"]')
    await expect(phone.getByTestId('phone-board-panel')).toHaveCount(0)
    if (!(await phone.locator(row).isVisible())) await tap(cdp, phone, '[data-testid="phone-menu-button"]')

    // Opens in Chat: the host's conversation through the Mac's copy; sending goes to the host.
    await tap(cdp, phone, row)
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-lens', 'chat', { timeout: 10_000 })
    await expect(phone.locator('[data-testid="phone-session-title"] [data-testid="phone-host-tag"]')).toHaveText('fakehost')
    const chat = phone.getByTestId('chat-view')
    await chat.getByTestId('chat-composer').fill('hello from the phone')
    await tap(cdp, phone, '[data-testid="chat-send"]')
    await expect(chat.locator('[data-testid="chat-answer"]', { hasText: 'Echo: hello from the phone' })).toBeVisible({ timeout: 25_000 })
    await expect(chat.getByTestId('chat-fork')).toHaveCount(0)
    await shot(phone, 'phone-chat')

    // The connection drops and the host does not answer: the phone's tag turns to 대기 (waiting).
    fs.writeFileSync(path.join(box.root, 'ssh-hold'), '')
    fs.writeFileSync(path.join(box.root, 'ssh-drop'), '')
    const pane = Number(fs.readFileSync(path.join(box.home, '.fake-tmux', 'climanager', 'clim-st238rem'), 'utf8'))
    process.kill(pane, 'SIGKILL')
    await expect.poll(async () => (await phone.evaluate(async () => ((await (await fetch('/api/phone/sessions')).json()) as { sessions: PhoneSession[] }).sessions))
        .find((s) => s.id === 's-t238-remote')?.hostState, { timeout: 20_000 }).toBe('waiting')
    await expect(phone.locator('[data-testid="phone-session-title"] [data-testid="phone-host-tag"]')).toHaveAttribute('data-remote-state', 'waiting', { timeout: 20_000 })
    await shot(phone, 'phone-waiting')
    fs.rmSync(path.join(box.root, 'ssh-hold'))
})
