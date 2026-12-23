import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, chooseSidebarView, resizeMainWindow, fakeAgentShell, expectFakeAgents, type LaunchResult, APP_ROOT, REPO_ROOT } from './helpers'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'

/**
 * T742 — a bot on another Mac: its items list here, answered there (decision 0027, 2026-12-20; the person: 「사람이
 * 맥북 한 곳에서 모든 봇의 할 일을 보고 답할 수 있어야 한다」). Two real apps, as T691: the «Mini» holds the bot and its
 * checklist; the «MacBook» has the Mini as a Remote hosts entry that runs CLI Manager. The count on the remote row opens
 * the bot's list read over the Mini's Control API (`GET /v1/checklist-items`); a quick reply goes to the Mini's answer
 * route, which moves the item back to working and wakes the bot there. The list is read only while open (a focus event
 * reads it again; once closed, none). With the Mini gone the last list stays, saying why.
 * `T742_SHOTS=<dir>` keeps screenshots, `T742_LABEL` names them; `T742_BEFORE=1` only takes the before screens.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')
const q = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const SHOTS = process.env.T742_SHOTS
const LABEL = process.env.T742_LABEL ?? 'after'

type Api = (method: string, route: string, body?: unknown) => Promise<{ status: number; json: any }>

async function controlApi(home: string): Promise<Api> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    return async (method, route, body) => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't742' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `t742-${LABEL}-${name}.png`) })
}

/** Counts the MacBook's reads of a remote bot's items (the renderer's IPC to main — each one an ssh call). */
async function countItemReads(ctx: LaunchResult): Promise<() => Promise<number>> {
    await ctx.app.evaluate(({ ipcMain }) => {
        const g = globalThis as unknown as { __t742: number }
        g.__t742 = 0
        const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers
        const handler = handlers.get('list-remote-bot-items')
        if (!handler) throw new Error('no list-remote-bot-items handler')
        handlers.set('list-remote-bot-items', (...a: unknown[]) => {
            g.__t742 += 1
            return handler(...a)
        })
    })
    return () => ctx.app.evaluate(() => (globalThis as unknown as { __t742: number }).__t742)
}

test.describe('T742 a bot on another Mac: its items list here, answered there', () => {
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

    test('the remote count opens the Mini\'s list; a quick reply answers there and wakes the bot; read only while open; the last list kept', async () => {
        test.setTimeout(300_000)
        box = sandbox({ tmux: false, apiForward: true })
        const miniApiHome = path.join(box.home, '.climanager')
        const fake = fakeAgentShell(temp('climanager-t742-fake-'))
        const conversation = '7a42c0de-0b07-4e1b-9c3a-2f6d1e0c7a42'
        const agent = path.join(box.home, 'event-agent.sh')
        fs.writeFileSync(agent, [
            '#!/bin/sh',
            `ID=${conversation}`,
            'P="$HOME/.claude/projects/-h-event"; mkdir -p "$P" "$HOME/.claude/sessions"',
            'printf \'{"pid":%s,"sessionId":"%s"}\' $$ "$ID" > "$HOME/.claude/sessions/$$.json"',
            `exec ${q(process.execPath)} ${q(path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs'))} --transcript "$P/$ID.jsonl"`,
            ''
        ].join('\n'), { mode: 0o755 })

        const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: temp('climanager-t742-mini-ws-'), name: 'Mini work', sessions: [{ id: 'mini-seed', name: 'Mini seed' }] }], {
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
        expect((await miniCall('POST', '/v1/bots', { name: 'event', command: agent })).status).toBe(201)
        const made = await miniCall('POST', '/v1/checklists', {
            title: 'Year-end event',
            items: [
                { text: 'Pick the venue', assignee: 'bot:event' },
                { text: 'Send the invitations', assignee: 'bot:event' },
                { text: 'Order the cake', assignee: 'bot:event' },
                { text: 'Book the photographer', assignee: 'bot:event' }
            ]
        })
        expect(made.status, JSON.stringify(made.json)).toBe(201)
        const listId = made.json.checklist.id as string
        expect((await miniCall('POST', `/v1/checklists/${listId}/items/1`, { ask: { text: 'Seoul or Busan for the year-end event?', replies: ['Seoul', 'Busan'] } })).status).toBe(200)
        expect((await miniCall('POST', `/v1/checklists/${listId}/items/2`, { status: 'working' })).status).toBe(200)
        expect((await miniCall('POST', `/v1/checklists/${listId}/items/4`, { done: true })).status).toBe(200)

        const macApi = temp('climanager-t742-mac-api-')
        const bridge = `HOME=${q(box.home)} ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(bridgeEntry)} --user-data ${q(mini.userDataDir)}`
        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t742-mac-ws-'), name: 'MacBook work', sessions: [{ id: 'mac-own', name: 'MacBook own' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: {
                HOME: temp('climanager-t742-mac-home-'),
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
        const row = page.locator('[data-sidebar-remote-bot="h-mini/event"]')
        await expect(row.locator('[data-sidebar-bot-needs]')).toHaveText('1', { timeout: 30_000 })
        await shot(page, 'rows-1280')
        if (process.env.T742_BEFORE) {
            await row.locator('[data-sidebar-bot-needs]').click()
            await sleep(800)
            await shot(page, 'badge-pressed-1280')
            return
        }
        // a long host name gives way to the bot's name beside two counts (9d5a3314) — as «Mac mini june» · 26 · 13 would
        const fit = await row.evaluate((drawn) => {
            const el = drawn.cloneNode(true) as HTMLElement
            drawn.parentElement!.append(el)
            const mark = el.querySelector<HTMLElement>('[data-session-host]')!
            const name = el.querySelector<HTMLElement>('[data-sidebar-bot-name]')!
            ;(mark.querySelector('span:last-child') ?? mark).textContent = 'Mac mini june'
            name.textContent = 'contest'
            Array.from(el.querySelectorAll<HTMLElement>('[data-sidebar-bot-items-button]')).forEach((count, i) => { count.lastChild!.textContent = ['26', '13'][i] })
            const line = el.querySelector<HTMLElement>('[data-sidebar-bot-row]')!
            const result = { name: name.scrollWidth <= name.clientWidth, line: line.scrollWidth <= line.clientWidth, mark: mark.getBoundingClientRect().width }
            el.remove()
            return result
        })
        expect(fit).toMatchObject({ name: true, line: true })
        expect(fit.mark).toBeGreaterThanOrEqual(18)
        const reads = await countItemReads(mac)

        // ① nothing is read before the list opens; the count opens it, read from the Mini
        await sleep(1_500)
        expect(await reads()).toBe(0)
        await expect(row.locator('[data-sidebar-bot-needs]')).toHaveAttribute('title', '1 waiting for you on Mini — show items')
        await row.locator('[data-sidebar-bot-needs]').click()
        const list = page.locator('[data-bot-items="Mini/event"]')
        await expect(list).toBeVisible()
        await expect(list.locator('[data-session-host="fakehost"]')).toHaveCount(1)
        await expect(list.locator('[data-testid="checklist-item-ask-text"]')).toHaveText('Seoul or Busan for the year-end event?', { timeout: 20_000 })
        await expect(list.locator('[data-testid="checklist-item-reply"]')).toHaveText(['Seoul', 'Busan'])
        expect((await list.locator('[data-bot-items-section="up-next"] [data-bot-item]').allInnerTexts()).map((t) => t.split('\n')[0])).toEqual(['Working', 'Planned'])
        await expect(list.locator('[data-bot-items-section="done"] [data-bot-item]')).toContainText('Book the photographer')
        // another Mac's checklists are not here: its rows open nothing
        await expect(list.locator('button[data-bot-item]')).toHaveCount(0)
        expect(await reads()).toBe(1)
        await shot(page, 'remote-list-1280')

        // ② a quick reply answers on the Mini: working again, the bot woken there; the list and the count follow
        await list.locator('[data-testid="checklist-item-reply"]', { hasText: 'Seoul' }).click()
        const item = async (): Promise<any> => (await miniCall('GET', '/v1/checklist-items?assignee=bot:event')).json.items.find((i: any) => i.n === 1)
        await expect.poll(async () => (await item()).status, { timeout: 20_000 }).toBe('working')
        expect((await item()).answer.text).toBe('Seoul')
        expect((await item()).answer.client).toContain('bots@')
        await expect.poll(async () => (await item()).answer?.wake?.status ?? 'none', { timeout: 30_000 }).toMatch(/^(typed|opened|resumed)$/)
        await expect(list.locator('[data-bot-items-section="needs-you"]')).toHaveCount(0, { timeout: 20_000 })
        await expect(row.locator('[data-sidebar-bot-needs]')).toHaveCount(0, { timeout: 30_000 })
        await expect(row.locator('[data-sidebar-bot-todo="3"]')).toHaveText('3', { timeout: 30_000 })
        await shot(page, 'remote-answered-1280')

        // ③ open: a focus reads it again; closed: nothing, a focus included
        const openReads = await reads()
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await expect.poll(reads).toBeGreaterThan(openReads)
        await page.keyboard.press('Escape')
        await expect(list).toHaveCount(0)
        const closedReads = await reads()
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await sleep(2_000)
        expect(await reads(), 'no read of the items while the list is closed').toBe(closedReads)

        // ④ 390 wide: the list opens in the window
        await resizeMainWindow(mac.app, 390, 844)
        await sleep(600)
        await row.locator('[data-sidebar-bot-items-button]').click()
        await expect(list).toBeVisible()
        const narrow = (await list.boundingBox())!
        expect(narrow.x).toBeGreaterThanOrEqual(0)
        expect(narrow.x + narrow.width).toBeLessThanOrEqual(await page.evaluate(() => window.innerWidth))
        await expect(list.locator('[data-bot-items-section="up-next"] [data-bot-item]').first()).toBeVisible({ timeout: 20_000 })
        await shot(page, 'remote-list-390')
        await page.keyboard.press('Escape')
        await expect(list).toHaveCount(0)
        await resizeMainWindow(mac.app, 1280, 800)
        await sleep(600)

        // ⑤ a question asked again there shows on the next read; the Mini gone, the last list stays with why
        expect((await miniCall('POST', `/v1/checklists/${listId}/items/3`, { ask: { text: 'Chocolate or vanilla?', replies: ['Chocolate', 'Vanilla'] } })).status).toBe(200)
        await row.locator('[data-sidebar-bot-items-button]').click()
        await expect(list.locator('[data-testid="checklist-item-ask-text"]')).toHaveText('Chocolate or vanilla?', { timeout: 20_000 })
        await closeApp(mini)
        apps.splice(apps.indexOf(mini), 1)
        await page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await expect(list.locator('[data-bot-items-problem]')).toContainText('Last list shown', { timeout: 30_000 })
        await expect(list.locator('[data-testid="checklist-item-ask-text"]')).toHaveText('Chocolate or vanilla?')
        await shot(page, 'remote-gone-1280')
    })
})
