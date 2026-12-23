import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { sandbox } from './fixtures/fake-ssh-host'
import { APP_ROOT, closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'

/**
 * T952 — Undo for another Mac's own session (5b9c8949, decision 0036): two real apps, as T481. Ending it on the MacBook only
 * lets go of it; while it waits the look at the Mini does not show it again, Undo shows the same shell, and with no Undo
 * it stays closed here and runs on there.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')
const q = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`
const WAIT_MS = 6000
const LOOK_MS = 500

const apps: LaunchResult[] = []
const temps: string[] = []
const pids: number[] = []
const temp = (name: string): string => {
    const made = fs.mkdtempSync(path.join(os.tmpdir(), `climanager-t952-${name}-`))
    temps.push(made)
    return made
}
test.afterEach(async () => {
    for (const ctx of apps.splice(0)) await closeApp(ctx).catch(() => undefined)
    for (const pid of pids.splice(0)) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
    for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
})

const alive = (pid: number): boolean => {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}
const config = (c: LaunchResult) => JSON.parse(fs.readFileSync(path.join(c.userDataDir, 'config.json'), 'utf8')) as {
    workspaces: Array<{ sessions: Array<{ id: string; memo?: string }> }>
    closedMemos?: Array<{ sessionId: string; pages: string[]; base?: string[] }>
    hostSessions?: { dismissed: Record<string, string[]> }
}
const has = (c: LaunchResult, id: string): boolean => config(c).workspaces.some((w) => w.sessions.some((s) => s.id === id))

async function api(home: string) {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(file, 'utf8')) as { url: string; token: string }
    return async (method: string, route: string, body?: unknown) => {
        const res = await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't952' }, body: body === undefined ? undefined : JSON.stringify(body) })
        const text = await res.text()
        return text ? JSON.parse(text) : null
    }
}

test('T952 another Mac\'s session ended here waits, comes back with Undo, and is only let go of without it', async () => {
    test.setTimeout(150_000)
    const box = sandbox({ tmux: false, apiForward: true })
    temps.push(box.root)
    const miniApi = path.join(box.home, '.climanager')
    const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: temp('mini'), name: 'Mini work', sessions: [{ id: 't952-mini', name: '맥미니 빌드', memo: 'on the Mini' }] }], {
        settings: { controlApi: { enabled: true, port: 0 } },
        env: { HOME: box.home, CLIMANAGER_HOME: miniApi, CLIMANAGER_TEST_PTY_DAEMON: '1' }
    })
    apps.push(mini)
    const call = await api(miniApi)
    const tail = async (): Promise<string> => ((await call('GET', '/v1/sessions/t952-mini/output?mode=tail'))?.lines ?? []).join('\n')
    await call('POST', '/v1/sessions/t952-mini/input', { text: 'echo MINI-PID=$$', submit: true })
    await expect.poll(tail, { timeout: 15_000 }).toMatch(/MINI-PID=\d+/)
    const shell = Number(/MINI-PID=(\d+)/.exec(await tail())![1])
    pids.push(shell, Number(fs.readFileSync(path.join(mini.userDataDir, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0]))

    const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('mac'), name: 'MacBook work', sessions: [{ id: 't952-own', name: 'MacBook own' }] }], {
        settings: { undoSessionEnd: true },
        env: {
            HOME: temp('home'), CLIMANAGER_HOME: temp('api'), CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'),
            CLIMANAGER_TEST_REMOTE_BRIDGE: `HOME=${q(box.home)} ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(bridgeEntry)} --user-data ${q(mini.userDataDir)}`,
            CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: String(LOOK_MS), CLIMANAGER_TEST_UNDO_END_MS: String(WAIT_MS)
        },
        config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'mini-host', enabled: true, runsCliManager: true, createdAt: 1 }] }
    })
    apps.push(mac)
    const { page } = mac
    await resizeMainWindow(mac.app, 1200, 800)
    await mac.app.evaluate(({ dialog }) => { dialog.showMessageBox = (async () => ({ response: 1, checkboxChecked: false })) as unknown as typeof dialog.showMessageBox })
    const row = page.locator('[data-session-item="t952-mini"]').first()
    const band = page.locator('[data-ended-session="t952-mini"]')
    const end = async (): Promise<void> => {
        await row.hover()
        await row.getByTitle('Delete session').click()
        await expect(band).toContainText('Closed here 맥미니 빌드')
    }
    await expect(row).toBeVisible({ timeout: 20_000 })
    await row.click()

    await end()
    await page.waitForTimeout(LOOK_MS * 4)
    expect(has(mac, 't952-mini'), 'four looks at the Mini later it is still gone here').toBe(false)
    if (process.env.T952_SHOTS) {
        fs.mkdirSync(process.env.T952_SHOTS, { recursive: true })
        await page.screenshot({ path: path.join(process.env.T952_SHOTS, 'after-other-mac.png') })
    }
    await band.getByTestId('undo-session-end').click()
    await expect(row).toBeVisible()
    expect(config(mac).hostSessions?.dismissed ?? {}).toEqual({})
    await expect(page.locator('[data-session-id="t952-mini"] .xterm').first()).toBeVisible()
    await page.locator('[data-session-id="t952-mini"] .xterm-helper-textarea').focus()
    await page.keyboard.type('echo SAME=$$\n')
    await expect.poll(tail, { timeout: 15_000 }).toContain(`SAME=${shell}`)

    // the memo is the Mini's: words typed just before the end wait with it, and Undo sends them there
    const miniMemo = (): string | undefined => config(mini).workspaces.flatMap((w) => w.sessions).find((s) => s.id === 't952-mini')?.memo
    const pad = page.locator('[data-session-memo-panel="t952-mini"] textarea')
    await page.locator('[data-session-memo-toggle="t952-mini"]').click()
    await expect(pad).toHaveValue('on the Mini', { timeout: 15_000 })
    await pad.fill('typed as it was closed')
    await page.keyboard.press('Meta+w')
    await expect(band).toBeVisible()
    await page.waitForTimeout(800)
    expect(miniMemo(), 'it waits').toBe('on the Mini')
    await band.getByTestId('undo-session-end').click()
    await expect.poll(miniMemo, { timeout: 15_000 }).toBe('typed as it was closed')

    // without Undo they stay here as not sent
    await row.click()
    if (await pad.count() === 0) await page.locator('[data-session-memo-toggle="t952-mini"]').click()
    await expect(pad).toHaveValue('typed as it was closed')
    await pad.fill('typed at the very end')
    await page.keyboard.press('Meta+w')
    await expect(band).toBeVisible()
    await expect(band).toHaveCount(0, { timeout: WAIT_MS + 5000 })
    await page.waitForTimeout(LOOK_MS * 4)
    expect(has(mac, 't952-mini')).toBe(false)
    expect(config(mac).hostSessions?.dismissed).toEqual({ 'mini-host': ['t952-mini'] })
    expect(alive(shell)).toBe(true)
    expect(has(mini, 't952-mini')).toBe(true)
    expect(config(mac).closedMemos).toMatchObject([{ sessionId: 't952-mini', pages: ['typed at the very end'], base: ['typed as it was closed'] }])
})
