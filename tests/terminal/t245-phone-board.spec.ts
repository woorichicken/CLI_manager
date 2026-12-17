import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, setMainWindowSeen, termText, writeToTerminal } from './helpers'

/**
 * T245 — the phone's Board (agent visualisation r3): ☰ → Board → the Mac Board's Status groups as one list.
 *
 * agent-mock --box sessions, no hooks, the phone server on and a 390×844 touch phone (CDP, scale 3) let in as the
 * Mac's owner (T241's way). One session asks (ASK), one works for minutes, one ended a turn while the Mac looked at
 * HOME (done), one never ran (idle), and one works a few seconds. From the drawer: the groups in the Mac's order with
 * their counts, the yellow question, the panel over the chat (`elementFromPoint`), a row tap opening that session,
 * Back bringing the Board back over the screen it was opened from, ✕ leaving the screen under it the same DOM node,
 * and the short worker moving from Working to Done, not seen at a later list poll — with the Board open.
 *
 * Fails on the code before this change: the drawer has no Board line.
 * `T245_SHOTS=<dir>` + `T245_LABEL` save the 390 drawer, the Board and the session a row opened;
 * `T245_BEFORE=1` only captures the drawer (for the old build).
 *
 * The wide test (1024, a fake Artifact Dock socket): Board, Dock and Usage opened over one another in each order —
 * only the last one is drawn and on top, the address loses `panel=dock` once the Dock is not the one open, and ✕
 * goes back to the session with no panel and no entry of ours left (Codex review: Dock → Usage → Board drew the Dock
 * over the Board).
 */

const SHOTS = process.env.T245_SHOTS
const LABEL = process.env.T245_LABEL ?? 'after'
const BEFORE = process.env.T245_BEFORE === '1'
const OWNER = 'owner-t245@example.com'
const MOCK = `node ${path.join(REPO_ROOT, 'scripts/mock-cli/agent-mock.cjs')} --box`
const HOME = 's-t245-home'
const ASK = 's-t245-ask'
const BUSY = 's-t245-busy'
const DONE = 's-t245-done'
const IDLE = 's-t245-idle'
const MOVE = 's-t245-move'

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) await closeApp(result)
    result = null
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function launch(dockSocket?: string): Promise<{ result: LaunchResult; port: number }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t245-'))
    tempDirs.push(home)
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{
            id: 'w-t245',
            name: 'T245 phone board',
            // not the repository: its git worktrees would come in as workspaces with sessions of their own
            path: home,
            sessions: [
                { id: HOME, name: 'T245 home' },
                { id: ASK, name: 'T245 asks a question', initialCommand: MOCK, cliToolName: 'claude' },
                { id: BUSY, name: 'T245 works a long time', initialCommand: `${MOCK} --work-ms 600000`, cliToolName: 'claude' },
                // long enough for the 1 s status poller to see it working, so its end counts as a turn (T241 uses the same)
                { id: DONE, name: 'T245 finished unseen', initialCommand: `${MOCK} --work-ms 2500`, cliToolName: 'claude' },
                { id: IDLE, name: 'T245 never ran', initialCommand: MOCK, cliToolName: 'claude' },
                { id: MOVE, name: 'T245 works a little', initialCommand: `${MOCK} --work-ms 9000`, cliToolName: 'claude' }
            ]
        }],
        {
            settings: {
                hooks: { enabled: false, claudeCode: { enabled: true, detectRunning: true, detectReady: true, detectError: false, showInSidebar: true, autoDismissSeconds: 5 } },
                showSessionStatus: true,
                showHomeWorkspace: false,
                phone: { enabled: true, port: 0 }
            },
            env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager'), ...(dockSocket ? { ARTIFACT_DOCK_SOCKET: dockSocket } : {}) }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    // the Mac looks at HOME: the other sessions' turns end unseen
    await setMainWindowSeen(result, true)
    await app.evaluate(() => { (globalThis as { __phoneMacInUse?: boolean }).__phoneMacInUse = false })
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port ?? 0
    expect(port).toBeGreaterThan(0)
    for (const id of [ASK, BUSY, DONE, IDLE, MOVE]) await expect.poll(() => termText(page, id), { timeout: 20_000 }).toContain('❯')
    return { result, port }
}

/** a 390×844 touch phone let in as `tailscale serve` lets the Mac's owner in */
async function openPhone(app: ElectronApplication, url: string, width = 390, height = 844): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        const win = new BrowserWindow({ width: o.width, height: o.height, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: `t245-phone-${width}`, owner: OWNER, width, height })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 3, mobile: width < 768, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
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
    await page.waitForTimeout(600)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

const boardRow = (id: string) => `[data-testid="phone-board-row"][data-session-id="${id}"]`
const groupIds = (phone: Page, key: string) =>
    phone.locator(`[data-board-group="${key}"] [data-testid="phone-board-row"]`).evaluateAll((els) => els.map((el) => el.getAttribute('data-session-id')))

test('T245 app: ☰ → Board groups the sessions as the Mac Board does; a row opens it, Back returns, ✕ leaves the screen', async () => {
    test.setTimeout(240_000)
    const { result: ctx, port } = await launch()
    const { app, page } = ctx
    await chooseSidebarView(page, 'list')
    await page.locator(`[data-session-item="${HOME}"]`).click()

    // the states: a question, a long turn, a turn that ended off the Mac's screen; IDLE never runs
    await writeToTerminal(page, ASK, 'ASK\r')
    await writeToTerminal(page, BUSY, 'go\r')
    await writeToTerminal(page, DONE, 'go\r')
    await expect.poll(() => termText(page, DONE), { timeout: 20_000 }).toContain('ANSWER[1]: go')

    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/?session=${HOME}&view=terminal`)
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-session-id', HOME, { timeout: 15_000 })
    await tap(cdp, phone, '[data-testid="phone-menu-button"]')
    await expect(phone.getByTestId('phone-board-entry')).toBeVisible()
    await shot(phone, 'drawer-390')
    if (BEFORE) return
    // the Board line sits with Dock and Usage, a full-height touch target
    const entry = phone.getByTestId('phone-board-entry')
    await expect(entry).toBeVisible()
    expect((await entry.boundingBox())!.height).toBeGreaterThanOrEqual(44)

    // the screen under it, to see it is the same node after ✕
    await phone.evaluate(() => { (window as unknown as { __under: Element | null }).__under = document.querySelector('[data-testid="phone-session"]') })
    await tap(cdp, phone, '[data-testid="phone-board-entry"]')
    const panel = phone.getByTestId('phone-board-panel')
    await expect(panel).toBeVisible()
    await expect(phone.getByTestId('phone-sidebar')).toHaveCount(0)

    // the groups in the Mac Board's order and words, with counts; the long worker and the short one not started yet
    await expect(phone.getByTestId('phone-board-group')).toHaveCount(4)
    await expect.poll(() => phone.getByTestId('phone-board-group').evaluateAll((els) => els.map((el) => el.getAttribute('data-board-group')))).toEqual(['needs', 'done', 'working', 'idle'])
    await expect.poll(() => groupIds(phone, 'needs'), { timeout: 15_000 }).toEqual([ASK])
    await expect.poll(() => groupIds(phone, 'done'), { timeout: 15_000 }).toEqual([DONE])
    await expect.poll(() => groupIds(phone, 'working'), { timeout: 15_000 }).toEqual([BUSY])
    await expect.poll(async () => (await groupIds(phone, 'idle')).sort()).toEqual([HOME, IDLE, MOVE].sort())
    await expect(phone.locator('[data-board-group="needs"] .phone-board-group-title')).toHaveText('Needs you (1)')
    await expect(phone.locator('[data-board-group="done"] .phone-board-group-title')).toHaveText('Done, not seen (1)')
    await expect(phone.locator('[data-board-group="working"] .phone-board-group-title')).toHaveText('Working (1)')
    await expect(phone.locator('[data-board-group="idle"] .phone-board-group-title')).toHaveText('Idle (3)')
    // the yellow question line, from the list's `question`
    const question = phone.locator(boardRow(ASK)).getByTestId('phone-board-question')
    await expect(question).toBeVisible()
    await expect(question).toHaveCSS('color', 'rgb(161, 92, 7)')
    await expect(phone.locator(boardRow(ASK)).locator('.phone-dot')).toHaveClass(/phone-dot-waiting/)
    await expect(phone.locator(boardRow(DONE)).locator('.phone-dot')).toHaveAttribute('title', 'Finished — not viewed yet')
    await expect(phone.locator(boardRow(ASK))).toContainText('T245 phone board')
    for (const id of [ASK, BUSY, DONE, IDLE]) expect((await phone.locator(boardRow(id)).boundingBox())!.height).toBeGreaterThanOrEqual(44)
    // drawn on top: toBeVisible also passes for an element under the chat
    const onTop = await phone.evaluate(() => {
        const r = document.querySelector('[data-testid="phone-board-panel"]')!.getBoundingClientRect()
        return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('[data-testid="phone-board-panel"]') !== null
    })
    expect(onTop, 'the Board is over the session').toBe(true)
    expect(await phone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll').toBe(true)
    await shot(phone, 'board-390')

    // a row opens its session (Chat for an agent); Back brings the Board back over the screen it was opened from
    await tap(cdp, phone, boardRow(ASK))
    await expect(panel).toHaveCount(0)
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-session-id', ASK, { timeout: 10_000 })
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-lens', 'chat')
    await shot(phone, 'row-opened-390')
    await phone.goBack()
    await expect(panel).toBeVisible()
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-session-id', HOME)

    // with the Board open, the short worker moves Working → Done, not seen at a later poll (the Mac looks at HOME)
    await writeToTerminal(page, MOVE, 'go\r')
    await expect.poll(() => groupIds(phone, 'working'), { timeout: 15_000 }).toContain(MOVE)
    await expect(phone.locator('[data-board-group="working"] .phone-board-group-title')).toHaveText('Working (2)')
    await expect.poll(() => groupIds(phone, 'done'), { timeout: 30_000 }).toEqual([DONE, MOVE])
    await expect(phone.locator('[data-board-group="idle"] .phone-board-group-title')).toHaveText('Idle (2)')

    // ✕ closes it; the screen under it is the same DOM node, and the Board's entry is gone from history
    await tap(cdp, phone, '[data-testid="phone-board-close"]')
    await expect(panel).toHaveCount(0)
    await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-session-id', HOME)
    expect(await phone.evaluate(() => (window as unknown as { __under: Element | null }).__under === document.querySelector('[data-testid="phone-session"]'))).toBe(true)
    await expect.poll(() => phone.evaluate(() => window.history.state)).not.toBe('phone-board')
})

test('T245 app: with no session on the Mac the Board says so instead of four empty headings', async () => {
    test.setTimeout(120_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t245-'))
    tempDirs.push(home)
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces([{ id: 'w-t245b', name: 'T245 empty', path: home, sessions: [] }], {
        noTerminals: true,
        settings: { showHomeWorkspace: false, phone: { enabled: true, port: 0 } },
        env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
    })
    const { app, page } = result
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port ?? 0
    const { phone, cdp } = await openPhone(app, `http://127.0.0.1:${port}/`)
    // no session open: the list is the page, and the Board line is in it
    await expect(phone.getByTestId('phone-board-entry')).toBeVisible({ timeout: 15_000 })
    await tap(cdp, phone, '[data-testid="phone-board-entry"]')
    await expect(phone.getByTestId('phone-board-panel')).toBeVisible()
    await expect(phone.getByTestId('phone-board-empty')).toHaveText('No sessions on the Mac.')
    await expect(phone.getByTestId('phone-board-group')).toHaveCount(0)
    // Back closes it onto the list
    await phone.goBack()
    await expect(phone.getByTestId('phone-board-panel')).toHaveCount(0)
    await expect(phone.getByTestId('phone-board-entry')).toBeVisible()
})

/** a stand-in for the Artifact Dock extension's socket: an empty list, so /me says the Dock is there */
async function startDock(file: string): Promise<net.Server> {
    fs.rmSync(file, { force: true })
    const reply = `${JSON.stringify({ id: 'x', ok: true, protocol: 1, extVersion: '0.7.0', missingSupported: true, open: [], closed: [] })}\n`
    const server = net.createServer((socket) => {
        socket.on('error', () => undefined)
        socket.on('data', () => socket.write(reply))
    })
    await new Promise<void>((resolve) => server.listen(file, resolve))
    return server
}

const PANELS = { board: 'phone-board-panel', dock: 'phone-dock-panel', usage: 'phone-usage-panel' } as const
const ENTRIES = { board: 'phone-board-entry', dock: 'phone-dock-entry', usage: 'phone-usage-entry' } as const
const CLOSES = { board: 'phone-board-close', dock: 'phone-dock-close', usage: 'phone-usage-close' } as const
type Panel = keyof typeof PANELS

test('T245 app wide: Board, Dock and Usage over one another in any order — only the last is drawn, on top; ✕ goes back clean', async () => {
    test.setTimeout(180_000)
    const file = path.join('/tmp', `t245-${process.pid}.sock`)
    const dock = await startDock(file)
    try {
        const { result: ctx, port } = await launch(file)
        const { phone, cdp } = await openPhone(ctx.app, `http://127.0.0.1:${port}/?session=${HOME}&view=terminal`, 1024, 768)
        await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-session-id', HOME, { timeout: 15_000 })
        await expect(phone.getByTestId('phone-list-more')).toBeVisible({ timeout: 15_000 })
        const depth = await phone.evaluate(() => window.history.length)
        const onTop = (testId: string): Promise<boolean> =>
            phone.evaluate((id) => {
                const el = document.querySelector(`[data-testid="${id}"]`)
                if (!el) return false
                const r = el.getBoundingClientRect()
                return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest(`[data-testid="${id}"]`) !== null
            }, testId)

        const orders: Panel[][] = [
            ['dock', 'usage', 'board'],
            ['board', 'usage', 'dock'],
            ['usage', 'dock', 'board'],
            ['dock', 'board', 'usage'],
            ['board', 'dock', 'usage'],
            ['usage', 'board', 'dock']
        ]
        for (const order of orders) {
            for (const step of order) {
                if (step === 'dock' || step === 'usage') await tap(cdp, phone, '[data-testid="phone-list-more"]')
                if ((step as string) === 'related') await tap(cdp, phone, '[data-testid="phone-session-more"]')
                await tap(cdp, phone, `[data-testid="${ENTRIES[step]}"]`)
                // only the panel opened last is drawn, and it is the one on top
                await expect(phone.getByTestId(PANELS[step]), order.join(' → ')).toBeVisible()
                for (const other of Object.keys(PANELS) as Panel[]) {
                    if (other !== step) await expect(phone.getByTestId(PANELS[other]), `${order.join(' → ')}: ${other} at ${step}`).toHaveCount(0)
                }
                expect(await onTop(PANELS[step]), `${order.join(' → ')}: ${step} on top`).toBe(true)
                // the address says the Dock only while the Dock is the panel open
                expect(new URL(phone.url()).searchParams.get('panel'), `${order.join(' → ')}: address at ${step}`).toBe(step === 'dock' ? 'dock' : null)
                // one entry of ours, however many panels took turns
                expect(await phone.evaluate(() => window.history.length), `${order.join(' → ')}: entries at ${step}`).toBe(depth + 1)
            }
            await tap(cdp, phone, `[data-testid="${CLOSES[order[order.length - 1]]}"]`)
            for (const panel of Object.values(PANELS)) await expect(phone.getByTestId(panel), `${order.join(' → ')} ✕`).toHaveCount(0)
            await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-session-id', HOME)
            await expect.poll(() => phone.evaluate(() => window.history.state)).toBeNull()
            expect(new URL(phone.url()).searchParams.get('panel')).toBeNull()
        }
    } finally {
        await new Promise<void>((resolve) => dock.close(() => resolve()))
        fs.rmSync(file, { force: true })
    }
})
