import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, chooseSidebarView, resizeMainWindow, fakeAgentShell, expectFakeAgents, type LaunchResult, APP_ROOT, REPO_ROOT } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'

/**
 * T792 — a bot on another Mac: its row's right-click menu and its bot screen (decision 0027, 2026-12-22; the person:
 * 「bot 이 외부에 있을때, 우클릭이 안되는데」). Two real apps, as T691: the «Mini» holds the bot `event` and an Autocron
 * job that wakes it; the «MacBook» has the Mini as a Remote hosts entry that runs CLI Manager, reached by a fake ssh
 * whose `-W` reaches the Mini's Control API port.
 *
 * Right-click on the remote row → the menu (Items…, Wake…, Bot settings…, Go to session, View memory…, Undo last
 * tidy-up, Remove from Sidebar), its memory line read on the Mini (the summary only — review ④), Undo off with its reason. Bot settings… → the Bots
 * tab on `event` «On Mini — connected»: MEMORY.md and SOUL.md read there, the Mini's job in words and its webhook by name (no address: that Mac's port is not told); Edit and New off with the reason;
 * Run now → the Mini's job ran; Pause / Resume → the Mini's job off and on. Wake… from the menu → the bot wakes on the
 * Mini. Remove from Sidebar → no row, `hiddenBots: ['h-mini/event']`; Show brings it back.
 *
 * Fails on the code before this change: the row swallows the right-click (no `[data-sidebar-remote-bot-menu]`).
 * T792_SHOTS=<folder> saves <screen>-<width>.png at 1280 and 900; T792_BEFORE=1 only saves the right-click (run it
 * with CLIMANAGER_TEST_APP_ROOT on an older build).
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')
const q = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`
const SHOTS = process.env.T792_SHOTS ?? ''
const BEFORE = process.env.T792_BEFORE === '1'
const WIDTHS = [1280, 900] as const

type Api = (method: string, route: string, body?: unknown) => Promise<{ status: number; json: any }>

async function controlApi(home: string): Promise<Api> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    return async (method, route, body) => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't792' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

const readConfig = (userDataDir: string): any => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf-8'))

async function shot(ctx: LaunchResult, name: string, open: (page: Page) => Promise<void>, close?: (page: Page) => Promise<void>): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    for (const width of WIDTHS) {
        await resizeMainWindow(ctx.app, width, 800)
        await ctx.page.waitForTimeout(300)
        await open(ctx.page)
        await ctx.page.waitForTimeout(300)
        await ctx.page.screenshot({ path: path.join(SHOTS, `${name}-${width}.png`) })
        if (close) await close(ctx.page)
    }
    await resizeMainWindow(ctx.app, 1280, 800)
}

test.describe('T792 a bot on another Mac: its menu and its bot screen', () => {
    const apps: LaunchResult[] = []
    const temps: string[] = []
    const pids: number[] = []
    let box: Sandbox | undefined
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }

    test.afterEach(async () => {
        for (const ctx of apps.splice(0)) await closeApp(ctx).catch(() => undefined)
        for (const pid of pids.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* gone */ }
        }
        if (box) fs.rmSync(box.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
        box = undefined
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    })

    test('right-click menu through the Mini\'s API, Bot settings… on its notes and jobs, Wake…, Remove from Sidebar', async () => {
        test.setTimeout(300_000)
        box = sandbox({ tmux: false, apiForward: true })
        const miniApiHome = path.join(box.home, '.climanager')
        const fake = fakeAgentShell(temp('climanager-t792-fake-'))
        const conversation = '7b92c0de-0b07-4e1b-9c3a-2f6d1e0c7a92'
        const agent = path.join(box.home, 'event-agent.sh')
        fs.writeFileSync(agent, [
            '#!/bin/sh',
            `ID=${conversation}`,
            'P="$HOME/.claude/projects/-h-event"; mkdir -p "$P" "$HOME/.claude/sessions"',
            'printf \'{"pid":%s,"sessionId":"%s"}\' $$ "$ID" > "$HOME/.claude/sessions/$$.json"',
            `exec ${q(process.execPath)} ${q(path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))} --transcript "$P/$ID.jsonl"`,
            ''
        ].join('\n'), { mode: 0o755 })

        const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: temp('climanager-t792-mini-ws-'), name: 'Mini work', sessions: [{ id: 'mini-seed', name: 'Mini seed' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { ...fake.env, HOME: box.home, CLIMANAGER_HOME: miniApiHome, CLIMANAGER_TEST_PTY_DAEMON: '1' },
            config: { sessionsFromOtherMacs: { enabled: true } }
        })
        apps.push(mini)
        const pidFile = path.join(mini.userDataDir, 'pty-daemon', 'daemon.pid')
        await expect.poll(() => fs.existsSync(pidFile), { timeout: 15_000 }).toBe(true)
        pids.push(Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0]))
        const miniCall = await controlApi(miniApiHome)
        await expectFakeAgents(miniCall, 'mini-seed', fake.bin)
        expect((await miniCall('POST', '/v1/bots', { name: 'event', soul: 'You are event. You plan the meetups.', command: agent })).status).toBe(201)
        fs.writeFileSync(path.join(miniApiHome, 'bots', 'event', 'MEMORY.md'), '- 2026-12-20 the venue holds 40\n- 2026-12-21 send the poll on Mondays\n')
        const job = await miniCall('POST', '/v1/crons', { name: 'Event Monday poll', schedule: '0 10 * * 1', mode: 'bot', bot: 'event', prompt: 'Send the poll.' })
        expect(job.status, JSON.stringify(job.json)).toBe(201)
        const cronId = job.json.cron.id as string

        const hooked = await miniCall('POST', '/v1/webhooks', { action: 'create', name: 'Venue mail', bot: 'event', auth: 'header' })
        expect(hooked.status, JSON.stringify(hooked.json)).toBe(200)
        const hookId = hooked.json.hooks[0].id as string

        const macApi = temp('climanager-t792-mac-api-')
        const bridge = `HOME=${q(box.home)} ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(bridgeEntry)} --user-data ${q(mini.userDataDir)}`
        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t792-mac-ws-'), name: 'MacBook work', sessions: [{ id: 'mac-own', name: 'MacBook own' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: {
                HOME: temp('climanager-t792-mac-home-'),
                CLIMANAGER_HOME: macApi,
                CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'),
                CLIMANAGER_TEST_REMOTE_BRIDGE: bridge,
                CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500'
            },
            config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'fakehost', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
        apps.push(mac)
        const { page } = mac
        await resizeMainWindow(mac.app, 1280, 800)
        await chooseSidebarView(page, 'folders')

        const remoteRow = page.locator('[data-sidebar-remote-bot="h-mini/event"]')
        await expect(remoteRow).toHaveCount(1, { timeout: 30_000 })
        const menu = page.locator('[data-sidebar-remote-bot-menu="h-mini/event"]')
        const openMenu = async (p: Page) => {
            await remoteRow.locator('[data-sidebar-bot-row]').click({ button: 'right' })
            if (!BEFORE) await expect(p.locator('[data-sidebar-remote-bot-memory="read"]')).toBeVisible({ timeout: 20_000 })
        }
        const closeMenu = async (p: Page) => {
            await p.keyboard.press('Escape')
            await expect(menu).toHaveCount(0)
        }
        await shot(mac, 'remote-bot-menu', openMenu, closeMenu)
        if (BEFORE) return

        // ① the right-click menu, through the Mini's API — its memory line is the summary only (review ④): the bot screen's
        // read (SOUL and MEMORY's text) is not asked for
        await mac.app.evaluate(({ ipcMain }) => {
            const g = globalThis as unknown as { __t792: Record<string, number> }
            g.__t792 = {}
            const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers
            for (const channel of ['remote-bot-details', 'remote-bot-memory']) {
                const handler = handlers.get(channel)
                if (!handler) continue
                handlers.set(channel, (...a: unknown[]) => {
                    g.__t792[channel] = (g.__t792[channel] ?? 0) + 1
                    return handler(...a)
                })
            }
        })
        await openMenu(page)
        expect(await mac.app.evaluate(() => (globalThis as unknown as { __t792: Record<string, number> }).__t792['remote-bot-details'] ?? 0)).toBe(0)
        await expect(menu).toBeVisible()
        await expect(menu.locator('button')).toHaveText(['Items…', 'Wake…', 'Bot settings…', 'Go to session', 'View memory…', 'Undo last tidy-up', 'Remove from Sidebar'])
        await expect(menu.locator('[data-sidebar-remote-bot-memory]')).toHaveText('Memory: 2 lines · never tidied')
        await expect(menu.locator('[data-bot-memory-undo]')).toBeDisabled()
        await expect(menu.locator('span[title="Nothing to undo: it was never tidied."]')).toHaveCount(1)
        await expect(menu.locator('[data-sidebar-bot-go]')).toBeEnabled()

        // ② Bot settings… → the Bots tab on event, on Mini
        await menu.locator('[data-sidebar-bot-settings]').click()
        const detail = page.locator('[data-bot-detail="h-mini/event"]')
        await expect(detail).toBeVisible()
        await expect(detail.locator('[data-bot-detail-host]')).toHaveText('On Mini — connected')
        await expect(detail.locator('[data-bot-text="memory"]')).toContainText('send the poll on Mondays', { timeout: 20_000 })
        await expect(detail.locator('[data-bot-text="soul"]')).toContainText('You plan the meetups.')
        await expect(detail.locator('[data-bot-command]')).toHaveText(agent)
        const row = detail.locator(`[data-bot-cron="${cronId}"]`)
        await expect(row.locator('[data-bot-cron-words]')).toContainText('Mondays at 10:00')
        // edited here, in the form that is asked to save on Mini (decision 0034)
        await expect(detail.locator('[data-bot-cron-new="prompt"]')).toBeEnabled({ timeout: 20_000 })
        await row.locator('[data-bot-cron-summary]').click()
        await row.locator('[data-bot-cron-edit]').click()
        await expect(page.getByTestId('autocron-form')).toContainText('Edit job on ')
        await page.getByTestId('autocron-form').getByRole('button', { name: 'Cancel' }).click()
        const hook = detail.locator(`[data-bot-webhook="${hookId}"]`)
        await expect(hook.locator('[data-bot-webhook-name]')).toHaveText('Venue mail')
        await expect(hook).toContainText('X-Webhook-Secret')
        await expect(detail.getByTestId('bot-webhook-url')).toHaveCount(0)
        await expect(detail.locator('[data-bot-webhooks-settings]')).toHaveCount(0)
        await expect(detail.locator('[data-bot-section="webhooks"]')).toContainText('Made and changed on Mini')
        await expect(detail.locator('[data-bot-webhooks-receiver]')).toHaveText('Webhooks are off on Mini — nothing is received until they are turned on.')
        const taken = net.createServer()
        const takenPort = await new Promise<number>((resolve) => taken.listen(0, '127.0.0.1', () => resolve((taken.address() as net.AddressInfo).port)))
        try {
            expect((await miniCall('POST', '/v1/webhooks', { action: 'configure', enabled: true, port: takenPort })).json).toMatchObject({ enabled: true, listening: false })
            await detail.locator('[data-bot-refresh]').click()
            await expect(detail.locator('[data-bot-webhooks-receiver="off"]'), 'a reason from another Mac names that Mac').toHaveText(/^Mini: /, { timeout: 20_000 })
        } finally {
            taken.close()
        }
        await expect(page.locator('[data-bots-page-host="h-mini"] [data-bots-page-row="h-mini/event"]')).toHaveAttribute('aria-current', 'true')
        await shot(mac, 'bots-screen-remote', async (p) => { await expect(p.locator('[data-bot-detail="h-mini/event"] [data-bot-text="memory"]')).toBeVisible() })

        // Run now and Pause / Resume on the Mini's job
        await row.locator('[data-bot-cron-run]').click()
        await expect.poll(async () => (await miniCall('GET', `/v1/crons/${cronId}`)).json.cron.lastRun?.status ?? null, { timeout: 20_000 }).toBe('started')
        await expect(row.locator('[data-bot-cron-last]')).toHaveAttribute('data-bot-cron-last', 'started', { timeout: 20_000 })
        await row.locator('[data-bot-cron-toggle]').click()
        await expect.poll(async () => (await miniCall('GET', `/v1/crons/${cronId}`)).json.cron.enabled).toBe(false)
        await expect(row).toHaveAttribute('data-enabled', 'false', { timeout: 20_000 })
        await row.locator('[data-bot-cron-toggle]').click()
        await expect.poll(async () => (await miniCall('GET', `/v1/crons/${cronId}`)).json.cron.enabled).toBe(true)

        await row.locator('[data-bot-cron-all]').click()
        await expect(page.getByTestId('autocron-owner-detail')).toContainText('Event Monday poll', { timeout: 30_000 })
        await page.locator('[data-page-tab="app:bots"]').click()

        // ③ Wake… from the menu: the bot is woken on the Mini with that line
        await page.locator('[data-page-tab-close="app:bots"]').click()
        await openMenu(page)
        await menu.locator('[data-sidebar-bot-wake]').click()
        const input = remoteRow.locator('[data-sidebar-bot-wake-input]')
        await expect(input).toBeFocused()
        await input.fill('say hello from the MacBook')
        await input.press('Enter')
        await expect(input).toHaveCount(0, { timeout: 20_000 })
        await expect.poll(async () => (await miniCall('GET', '/v1/bots')).json.bots.find((b: any) => b.name === 'event')?.sessionId ?? null, { timeout: 30_000 }).not.toBeNull()
        const sessionId = (await miniCall('GET', '/v1/bots')).json.bots.find((b: any) => b.name === 'event').sessionId as string
        await expect.poll(async () => ((await miniCall('GET', `/v1/sessions/${sessionId}/output?mode=tail`)).json?.lines ?? []).join('\n'), { timeout: 20_000 })
            .toContain('say hello from the MacBook')

        // ④ Remove from Sidebar: the row only, kept as h-mini/event; Show brings it back
        await openMenu(page)
        await menu.locator('[data-sidebar-bot-remove]').click()
        await expect(remoteRow).toHaveCount(0)
        await expect.poll(() => readConfig(mac.userDataDir).settings.hiddenBots).toEqual(['h-mini/event'])
        await expect(page.locator('[data-sidebar-bots-hidden]')).toHaveText('1 removed —Show')
        await page.locator('[data-sidebar-bots-show]').click()
        await expect(remoteRow).toHaveCount(1)
        await expect.poll(() => readConfig(mac.userDataDir).settings.hiddenBots).toEqual([])
    })
})
