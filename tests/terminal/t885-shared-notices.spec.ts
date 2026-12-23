import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { sandbox } from './fixtures/fake-ssh-host'
import { launchAppWithWorkspaces, closeApp, resizeMainWindow, termText, type LaunchResult, APP_ROOT, REPO_ROOT } from './helpers'

/**
 * T885 — decision 0034 slice 2 in two real apps: a notice posted on the MacBook reaches an agent of the Mini that the
 * MacBook shows too, once — with the Mini listed twice; a Mini that does not answer gets it when it does; a release goes
 * the same way; on the Mini the notice says where it was made. T885_OLD_APP_ROOT=<an older checkout with out/> also runs
 * a Mini on that app. T885_SHOTS · T885_LABEL save captures (1200×800, 900×700).
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')
const q = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`
const NOTICE_LINE = /ANSWER\[\d+\]: \[Notice · until [^\]]+\]/g

type Api = (method: string, route: string, body?: unknown) => Promise<{ status: number; json: any }>
async function controlApi(home: string): Promise<Api> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(file, 'utf8')) as { url: string; token: string }
    return async (method, route, body) => {
        const res = await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't885' }, body: body === undefined ? undefined : JSON.stringify(body) })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

/** chat-mock under the name `claude`, with the registry entry Claude Code writes. */
function agent(home: string, conversation: string): string {
    const file = path.join(home, 'claude')
    fs.writeFileSync(file, `#!/bin/sh
P="$HOME/.claude/projects/-h"; mkdir -p "$P" "$HOME/.claude/sessions"
printf '{"pid":%s,"sessionId":"%s","kind":"interactive","entrypoint":"cli"}' $$ ${conversation} > "$HOME/.claude/sessions/$$.json"
exec ${q(process.execPath)} ${q(path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))} --transcript "$P/${conversation}.jsonl" --work-ms 300
`, { mode: 0o755 })
    return file
}

interface Pair {
    mini: LaunchResult
    mac: LaunchResult
    miniCall: Api
    macCall: Api
    miniSession: string
    macSession: string
    root: string
}

async function withTwoMacs(miniAppRoot: string | undefined, run: (pair: Pair) => Promise<void>): Promise<void> {
    const apps: LaunchResult[] = []
    const temps: string[] = []
    let daemonPid = 0
    const temp = (name: string): string => {
        temps.push(fs.mkdtempSync(path.join(os.tmpdir(), `climanager-t885-${name}-`)))
        return temps.at(-1)!
    }
    try {
        const box = sandbox({ tmux: false, apiForward: true })
        temps.push(box.root)
        const miniApi = path.join(box.home, '.climanager')
        const ticks = { CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500', CLIMANAGER_TEST_NOTICE_TICK_MS: '400' }
        const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: temp('mini'), name: 'Mini work', sessions: [] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { ...ticks, HOME: box.home, CLIMANAGER_HOME: miniApi, CLIMANAGER_TEST_PTY_DAEMON: '1', CLIMANAGER_TEST_MAC_NAME: 'Mini' },
            config: { sessionsFromOtherMacs: { enabled: true } },
            ...(miniAppRoot ? { appRoot: miniAppRoot } : {})
        })
        apps.push(mini)
        const pidFile = path.join(mini.userDataDir, 'pty-daemon', 'daemon.pid')
        await expect.poll(() => fs.existsSync(pidFile), { timeout: 15_000 }).toBe(true)
        daemonPid = Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0])
        const miniCall = await controlApi(miniApi)
        const opened = await miniCall('POST', '/v1/sessions', { workspaceId: 'ws-mini', name: 'Mini lead', command: agent(box.home, '88588588-0000-4000-8000-000000000001') })
        expect(opened.status, JSON.stringify(opened.json)).toBe(200)

        const macHome = temp('mac-home')
        const macApi = temp('mac-api')
        const entry = { target: 'mini-host', enabled: true, runsCliManager: true, createdAt: 1 }
        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('mac'), name: 'MacBook work', sessions: [] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: {
                ...ticks, HOME: macHome, CLIMANAGER_HOME: macApi, CLIMANAGER_TEST_MAC_NAME: 'MacBook', CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'),
                CLIMANAGER_TEST_REMOTE_BRIDGE: `HOME=${q(box.home)} ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(bridgeEntry)} --user-data ${q(mini.userDataDir)}`
            },
            // one Mac under two names, as an alias and an address would be
            config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', ...entry }, { id: 'h-mini2', name: 'Mini by address', ...entry, target: 'mini-address' }] }
        })
        apps.push(mac)
        await resizeMainWindow(mac.app, 1200, 800)
        const macCall = await controlApi(macApi)
        const own = await macCall('POST', '/v1/sessions', { workspaceId: 'ws-mac', name: 'MacBook lead', command: agent(macHome, '88588588-0000-4000-8000-000000000002') })
        expect(own.status, JSON.stringify(own.json)).toBe(200)
        const miniSession = opened.json.session.id as string
        // the Mini's session shows here too: the case in which two Macs could type into it
        await expect.poll(async () => (await macCall('GET', '/v1/sessions?scope=all')).json.map((s: { id: string }) => s.id), { timeout: 40_000 }).toContain(miniSession)
        await run({ mini, mac, miniCall, macCall, miniSession, macSession: own.json.session.id, root: box.root })
    } finally {
        for (const ctx of apps.splice(0).reverse()) await closeApp(ctx).catch(() => undefined)
        if (daemonPid) try { process.kill(daemonPid, 'SIGKILL') } catch { /* gone */ }
        for (const made of temps) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
}

const openNotices = async (page: Page): Promise<void> => {
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('climanager:open-app-page-tab', { detail: { id: 'app:notices', title: 'Notices' } })))
    await page.locator('[data-notices-page]').waitFor()
}
const typed = async (page: Page, id: string): Promise<number> => ((await termText(page, id)).match(NOTICE_LINE) ?? []).length
async function shot(page: Page, name: string): Promise<void> {
    if (!process.env.T885_SHOTS) return
    fs.mkdirSync(process.env.T885_SHOTS, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(process.env.T885_SHOTS, `${name}-${process.env.T885_LABEL ?? 'run'}.png`) })
}

test('T885 posted on the MacBook: once in each session of both Macs, later on one that was off, released the same way', async () => {
    test.setTimeout(240_000)
    await withTwoMacs(undefined, async ({ mini, mac, miniCall, macCall, miniSession, macSession, root }) => {
        const { page } = mac
        if (process.env.T885_BEFORE === '1') {
            await openNotices(page)
            await page.locator('[data-notice-new]').click()
            await page.locator('[data-notice-text]').fill('Use the work account today')
            await shot(page, '1-form')
            await page.locator('[data-notice-post]').click()
            await page.waitForTimeout(6000)
            return shot(page, '2-sent')
        }
        await expect.poll(async () => (await page.evaluate(() => window.api.getNoticeMacs())).map((entry) => entry.name), { timeout: 30_000 }).toEqual(['Mini'])
        await openNotices(page)
        await page.locator('[data-notice-new]').click()
        await page.locator('[data-notice-text]').fill('Use the work account today')
        await expect(page.locator('[data-notice-mac="all"]')).toHaveAttribute('aria-pressed', 'true')
        await shot(page, '1-form')
        await page.locator('[data-notice-who="folders"]').click()
        await expect(page.locator('[data-notice-macs]')).toHaveCount(0)
        await expect(page.locator('[data-notice-folder-local]')).toBeVisible()
        await page.locator('[data-notice-who="all"]').click()
        await page.locator('[data-notice-post]').click()

        await expect.poll(() => typed(mini.page, miniSession), { timeout: 30_000 }).toBe(1)
        await expect.poll(() => typed(page, macSession), { timeout: 30_000 }).toBe(1)
        const card = page.locator('[data-notice]').first()
        await expect(card.locator('[data-notice-mac-state="sent"]')).toHaveText('Mini has it', { timeout: 20_000 })
        await expect(card.locator(`[data-notice-session="${miniSession}"]`)).toHaveAttribute('data-state', /sent|read/, { timeout: 30_000 })
        await expect(card.locator(`[data-notice-session="${miniSession}"] [data-notice-session-mac]`)).toContainText('Mini · Mini work')
        await shot(page, '2-sent')
        // many rounds of both apps later: still once
        await page.waitForTimeout(4000)
        expect(await typed(mini.page, miniSession)).toBe(1)
        expect(await typed(page, macSession)).toBe(1)

        const id = (await card.getAttribute('data-notice'))!
        const there = (await miniCall('GET', '/v1/notices')).json.notices
        expect(there.map((notice: { id: string }) => notice.id)).toEqual([id])
        await openNotices(mini.page)
        await expect(mini.page.locator('[data-notice]')).toContainText('on MacBook')
        await shot(mini.page, '3-on-the-mini')
        // the Mini does not list the MacBook: it cannot ask it, and says so
        const refused = await miniCall('POST', `/v1/notices/${id}/release`, {})
        expect(refused.status).toBe(502)
        expect(refused.json.error.message).toMatch(/nothing was changed/i)

        // the Mini stops answering
        fs.writeFileSync(path.join(root, 'fail-hosts'), 'mini-host\nmini-address\n')
        const later = await macCall('POST', '/v1/notices', { text: 'Second notice', to: { all: true }, days: 1 })
        expect(later.status, JSON.stringify(later.json)).toBe(201)
        await expect.poll(() => typed(page, macSession), { timeout: 30_000 }).toBe(2)
        await expect(page.locator(`[data-notice="${later.json.notice.id}"] [data-notice-mac-state="waiting"]`)).toHaveText('Mini gets it when it answers')
        await shot(page, '4-waiting')
        expect(await typed(mini.page, miniSession)).toBe(1)
        fs.rmSync(path.join(root, 'fail-hosts'))
        await expect.poll(() => typed(mini.page, miniSession), { timeout: 60_000 }).toBe(2)

        const released = await macCall('POST', `/v1/notices/${id}/release`, { sessions: [miniSession], text: 'Back to normal' })
        expect(released.status, JSON.stringify(released.json)).toBe(200)
        await expect.poll(() => termText(mini.page, miniSession), { timeout: 40_000 }).toContain('[Notice released] Back to normal')
        expect(await termText(page, macSession)).not.toContain('[Notice released]')
        await resizeMainWindow(mac.app, 900, 700)
        await shot(page, '5-narrow')
        expect((await macCall('DELETE', `/v1/notices/${id}`)).status).toBe(200)
        await expect.poll(async () => (await miniCall('GET', '/v1/notices')).json.notices.map((notice: { id: string }) => notice.id), { timeout: 40_000 }).toEqual([later.json.notice.id])
        expect(await typed(mini.page, miniSession)).toBe(2)
    })
})

test('T885 a Mini on an older app is typed into from here, once', async () => {
    test.skip(!process.env.T885_OLD_APP_ROOT, 'needs an older checkout with a build')
    test.setTimeout(180_000)
    await withTwoMacs(process.env.T885_OLD_APP_ROOT, async ({ mini, mac, macCall, miniSession, macSession }) => {
        await expect.poll(async () => (await mac.page.evaluate(() => window.api.getNoticeMacs())).length, { timeout: 30_000 }).toBeGreaterThanOrEqual(0)
        expect((await macCall('POST', '/v1/notices', { text: 'For all', to: { all: true }, days: 1 })).status).toBe(201)
        await expect.poll(() => typed(mini.page, miniSession), { timeout: 60_000 }).toBe(1)
        await expect.poll(() => typed(mac.page, macSession), { timeout: 30_000 }).toBe(1)
        await mac.page.waitForTimeout(4000)
        expect(await typed(mini.page, miniSession)).toBe(1)
    })
})
