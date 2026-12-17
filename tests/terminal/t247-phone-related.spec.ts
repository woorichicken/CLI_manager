import { test, expect, type CDPSession, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, openMapAround, resizeMainWindow } from './helpers'
import type { SessionRelation } from '../../src/shared/types'

/**
 * T247 — the phone's Related sheet in the app (agent visualisation ④, phone gap). CDP touch 390×844, scale 3, let in
 * as the Mac's owner (T153's way).
 *
 *  T246's seed (T40's chief → three leads, lead A → worker → helper, a pair added by hand, one that lost its place
 *  to a hand-added parent, a removed pair and a reply thread). Lead A's session header → Related → a sheet whose
 *  groups and rows, top to bottom, are the Mac's Map › Around lead A › List in its DOM — less the reply thread,
 *  which the phone's list does not send as a row (the one documented difference). «by hand» marks the hand-added
 *  row; a row's dot is the list's state. The sheet is over the chat, inside 390, its rows a finger tall; the header
 *  with memo, Related and Chat | Terminal still fits. A row tap closes the sheet and shows that session; the
 *  phone's Back closes a sheet and leaves the session where it was; a session with no relation says so.
 *
 * Codex review (r3-pr4): on a wide screen the list stays tappable beside the sheet, so Board, Dock and Usage can be
 *  opened over it — each takes the sheet's history entry (only the last one is drawn, on top; one entry; ✕ goes back
 *  to the session), and a list row takes it too. Opened from the keyboard, focus goes into the sheet, Tab walks its
 *  buttons round, and Escape closes the sheet alone (nothing under it hears the key) and gives focus back.
 *
 * T247_SHOTS=<dir> + T247_LABEL save captures before the checks; T247_BEFORE=1 only takes the session screen (the
 * old build: the review's «before»).
 */

const BEFORE = process.env.T247_BEFORE === '1'
const LABEL = process.env.T247_LABEL ?? 'run'
const OWNER = 'owner-t247@example.com'
const PORT = 47947

const CHIEF = 't247-chief-0-4000-8000-000000000001'
const LEAD_A = 't247-lead-a-4000-8000-000000000002'
const LEAD_B = 't247-lead-b-4000-8000-000000000003'
const LEAD_C = 't247-lead-c-4000-8000-000000000004'
const WORKER = 't247-worker-4000-8000-000000000005'
const HELPER = 't247-helper-4000-8000-000000000006'
const HAND = 't247-hand-00-4000-8000-000000000007'
const MOVED = 't247-moved-0-4000-8000-000000000008'
const GONE = 't247-gone-00-4000-8000-000000000009'
const THREAD = 't247-thread-4000-8000-00000000000a'
const SOLO = 't247-solo-00-4000-8000-00000000000b'

const RELATIONS: SessionRelation[] = [
    { from: CHIEF, to: LEAD_A, kind: 'opened', at: 1 },
    { from: CHIEF, to: LEAD_B, kind: 'opened', at: 2 },
    { from: CHIEF, to: LEAD_C, kind: 'opened', at: 3 },
    { from: LEAD_A, to: WORKER, kind: 'opened', at: 4 },
    { from: WORKER, to: HELPER, kind: 'connected', at: 5 },
    { from: LEAD_A, to: HAND, kind: 'manual', at: 6 },
    { from: LEAD_A, to: MOVED, kind: 'opened', at: 7 },
    { from: LEAD_B, to: MOVED, kind: 'manual', at: 8 },
    { from: LEAD_A, to: GONE, kind: 'opened', at: 9, dismissed: true },
    { from: LEAD_A, to: THREAD, kind: 'opened', at: 10, anchor: { turnTs: '2026-12-02T10:00:00.000Z' } }
]

let result: LaunchResult | null = null
const tempDirs: string[] = []
test.afterEach(async () => {
    if (result) {
        const done = result
        result = null
        const closed = await Promise.race([closeApp(done).then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 20_000))])
        if (!closed) {
            done.app.process().kill('SIGKILL')
            fs.rmSync(done.userDataDir, { recursive: true, force: true })
        }
    }
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    const dir = process.env.T247_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(dir, `${name}-${LABEL}.png`) })
}

/** a 390×844 touch phone let in as `tailscale serve` does */
async function openPhone(app: ElectronApplication, url: string, partition: string, owner = true): Promise<{ phone: Page; cdp: CDPSession }> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        if (o.owner) {
            jar.webRequest.onBeforeSendHeaders((details, callback) => {
                callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
            })
        }
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition, owner: owner ? OWNER : '' })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    const cdp = await phone.context().newCDPSession(phone)
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 3, mobile: true, screenOrientation: { type: 'portraitPrimary', angle: 0 } })
    await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
    await phone.reload()
    await phone.waitForLoadState('domcontentloaded')
    return { phone, cdp }
}

/** a short CDP touch on the middle of the element — a finger, not a mouse */
async function tap(cdp: CDPSession, page: Page, selector: string): Promise<void> {
    const box = await page.locator(selector).first().boundingBox()
    expect(box, selector).not.toBeNull()
    const at = { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 }
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [at] })
    await page.waitForTimeout(60)
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
}

async function launch(dockSocket?: string): Promise<{ app: ElectronApplication; page: Page; base: string }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t247-'))
    tempDirs.push(home)
    const chief = path.join(home, 'chief')
    const lab = path.join(home, 'lab')
    for (const dir of [chief, lab]) fs.mkdirSync(dir, { recursive: true })
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [
            { id: 'ws-chief', name: 'chief', path: chief, sessions: [
                { id: CHIEF, name: 'T247 chief' }, { id: LEAD_C, name: 'T247 lead C' }, { id: GONE, name: 'T247 gone' }, { id: SOLO, name: 'T247 solo' }
            ] },
            { id: 'ws-lab', name: 'lab', path: lab, sessions: [
                // memo + an agent name: the header carries every button it can (memo, Related, Chat | Terminal)
                { id: LEAD_A, name: 'T247 lead A with a longer name', memo: 'T247 memo', cliToolName: 'claude' },
                // the Talk tag reads the role (T289): the worker has it, the helper's old «대화:» name with role work does not
                { id: LEAD_B, name: 'T247 lead B' }, { id: WORKER, name: 'T247 worker', role: 'talk' }, { id: HELPER, name: '대화: T247 helper', role: 'work' },
                { id: HAND, name: 'T247 hand' }, { id: MOVED, name: 'T247 moved' }, { id: THREAD, name: 'T247 lead A · thread' }
            ] }
        ],
        {
            settings: { phone: { enabled: true, port: PORT }, showHomeWorkspace: false },
            config: { sessionRelations: RELATIONS },
            env: { CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager'), ...(dockSocket ? { ARTIFACT_DOCK_SOCKET: dockSocket } : {}) }
        }
    )
    const { app, page } = result
    await resizeMainWindow(app, 1280, 800)
    const state = await page.evaluate(() => window.api.getPhoneState())
    expect(state.running).toBe(true)
    return { app, page, base: `http://127.0.0.1:${state.port}` }
}

type Group = { tree: string | null; rows: Array<string | null> }

/** the Mac's Map › Around › List: its groups and rows, top to bottom */
const macGroups = (page: Page): Promise<Group[]> =>
    page.locator('[data-map-page][data-active="true"] [data-related-list] [data-related-tree]').evaluateAll((groups) =>
        groups.map((g) => ({ tree: g.getAttribute('data-related-tree'), rows: Array.from(g.querySelectorAll('[data-related-row]')).map((r) => r.getAttribute('data-related-row')) }))
    )
const phoneGroups = (phone: Page): Promise<Group[]> =>
    phone.locator('[data-testid="phone-related-group"]').evaluateAll((groups) =>
        groups.map((g) => ({ tree: g.getAttribute('data-related-tree'), rows: Array.from(g.querySelectorAll('[data-related-row]')).map((r) => r.getAttribute('data-related-row')) }))
    )

test('T247 phone Related sheet: the Mac\'s Around › List, a row opens that session, Back closes it', async () => {
    test.setTimeout(180_000)
    const { app, page, base } = await launch()

    const { phone, cdp } = await openPhone(app, `${base}/?session=${LEAD_A}&view=terminal`, 't247-related')
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${LEAD_A}"]`)).toBeVisible({ timeout: 15_000 })
    await shot(phone, 'A-session-390')
    if (BEFORE) {
        // the Mac's list for the same session, for the review's comparison
        await openMapAround(page, LEAD_A)
        await shot(page, 'M-mac-around-list-1280')
        return
    }

    // the header still fits (mobile-ux-1217): ‹ · the name · ⋯ · Chat | Terminal, memo and Related under ⋯
    const header = await phone.evaluate(() => {
        const box = (sel: string) => document.querySelector(sel)!.getBoundingClientRect()
        const title = box('[data-testid="phone-session-title"]')
        const more = box('[data-testid="phone-session-more"]')
        const lens = box('.phone-lens')
        return { titleWidth: title.width, moreLeft: more.left, moreRight: more.right, lensLeft: lens.left, lensRight: lens.right, width: window.innerWidth }
    })
    console.log(`[T247] header title width ${header.titleWidth.toFixed(1)}px`)
    expect(header.titleWidth, 'the name keeps room').toBeGreaterThanOrEqual(150)
    expect(header.moreRight - header.moreLeft, 'a finger').toBeGreaterThanOrEqual(44)
    expect(header.lensRight - header.lensLeft, 'two finger-wide tabs').toBeGreaterThanOrEqual(88)
    await expect(phone.getByTestId('phone-lens-chat')).toHaveAttribute('aria-label', 'Chat')
    await expect(phone.getByTestId('phone-lens-terminal')).toHaveAttribute('title', 'Terminal')
    expect(header.lensLeft).toBeGreaterThanOrEqual(header.moreRight - 0.5)
    expect(header.lensRight).toBeLessThanOrEqual(header.width)

    // the Mac's list around lead A — Newest first, every group (the defaults)
    await openMapAround(page, LEAD_A)
    await expect.poll(async () => (await macGroups(page)).length).toBeGreaterThan(0)
    const mac = await macGroups(page)
    await shot(page, 'M-mac-around-list-1280')
    // the reply thread is in the Mac's Below (its Around takes every session); the phone's list has no row for it
    expect(mac.flatMap((g) => g.rows)).toContain(THREAD)
    const macWithoutThread = mac.map((g) => ({ ...g, rows: g.rows.filter((id) => id !== THREAD) })).filter((g) => g.rows.length > 0)

    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-related-button"]')
    const sheet = phone.getByTestId('phone-related-sheet')
    await expect(sheet).toBeVisible()
    await expect(phone.getByTestId('phone-related-owner')).toHaveText('T247 lead A with a longer name')
    await expect.poll(() => phoneGroups(phone)).toEqual(macWithoutThread)
    const shown = (await phoneGroups(phone)).flatMap((g) => g.rows)
    expect(shown).not.toContain(GONE)
    expect(shown).not.toContain(THREAD)
    expect(new Set(shown)).toEqual(new Set([WORKER, HELPER, HAND, CHIEF, LEAD_B, LEAD_C, MOVED]))
    // «this session» between Above and Beside, as on the Mac
    await expect(phone.getByTestId('phone-related-self')).toContainText('(this session)')
    // «by hand» on the hand-added row only
    await expect(phone.locator(`[data-related-row="${HAND}"] [data-testid="phone-related-by-hand"]`)).toHaveCount(1)
    await expect(phone.getByTestId('phone-related-by-hand')).toHaveCount(1)
    // T289: Talk by role, not by name
    await expect(phone.locator(`[data-related-row="${WORKER}"] .phone-related-tag.is-talk`)).toHaveText('Talk')
    await expect(phone.locator('.phone-related-tag.is-talk')).toHaveCount(1)
    // a row's dot is the list's state
    const listed = await phone.evaluate(async () => (await (await fetch('/api/phone/sessions')).json()).sessions as Array<{ id: string; state: string }>)
    const dot = await phone.locator(`[data-related-row="${WORKER}"] .phone-dot`).getAttribute('data-state')
    expect(dot).toBe(listed.find((s) => s.id === WORKER)?.state)
    await shot(phone, 'B-related-sheet-390')

    // over the chat, inside 390, rows a finger tall
    const geometry = await phone.evaluate(() => {
        const el = document.querySelector('[data-testid="phone-related-sheet"]')!
        const r = el.getBoundingClientRect()
        const onTop = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('[data-testid="phone-related-sheet"]') !== null
        const rows = Array.from(document.querySelectorAll('[data-testid="phone-related-row"]')).map((row) => row.getBoundingClientRect().height)
        return { onTop, left: r.left, right: r.right, top: r.top, width: window.innerWidth, minRow: Math.min(...rows), sideways: document.documentElement.scrollWidth > window.innerWidth }
    })
    expect(geometry.onTop, 'the sheet is over the session view').toBe(true)
    expect(geometry.left).toBeGreaterThanOrEqual(0)
    expect(geometry.right).toBeLessThanOrEqual(geometry.width)
    expect(geometry.top).toBeGreaterThan(0)
    expect(geometry.minRow, 'a finger').toBeGreaterThanOrEqual(44)
    expect(geometry.sideways).toBe(false)

    // a row tap: the sheet closes, that session shows
    await tap(cdp, phone, `[data-related-row="${WORKER}"]`)
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${WORKER}"]`)).toBeVisible()
    await expect(sheet).toHaveCount(0)
    await shot(phone, 'C-after-tap-390')
    // the worker's own sheet; the phone's Back closes it and the worker stays
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-related-button"]')
    await expect(sheet).toBeVisible()
    await expect.poll(async () => (await phoneGroups(phone)).flatMap((g) => g.rows)).toContain(HELPER)
    await phone.goBack()
    await expect(sheet).toHaveCount(0)
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${WORKER}"]`)).toBeVisible()
    // Back once more is the move itself: back to lead A
    await phone.goBack()
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${LEAD_A}"]`)).toBeVisible()

    // ✕ closes it too — once the rows are in: the sheet grows up from the bottom as they come, moving ✕
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-related-button"]')
    await expect(sheet).toBeVisible()
    await expect.poll(async () => (await phoneGroups(phone)).flatMap((g) => g.rows).length).toBe(7)
    await tap(cdp, phone, '[data-testid="phone-related-close"]')
    await expect(sheet).toHaveCount(0)
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${LEAD_A}"]`)).toBeVisible()

    // a session with no relation says so
    await phone.goto(`${base}/?session=${SOLO}&view=terminal`)
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${SOLO}"]`)).toBeVisible({ timeout: 15_000 })
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-related-button"]')
    await expect(phone.getByTestId('phone-related-empty')).toBeVisible()
    await expect(phone.getByTestId('phone-related-group')).toHaveCount(0)
    await shot(phone, 'D-related-empty-390')
})

test('T247 wide screen (1024): the sheet sits beside the list; ✕ and Back close it', async () => {
    test.setTimeout(180_000)
    const { app, base } = await launch()
    const { phone, cdp } = await openPhone(app, `${base}/?session=${LEAD_A}&view=terminal`, 't247-wide')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false })
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${LEAD_A}"]`)).toBeVisible({ timeout: 15_000 })
    await expect(phone.getByTestId('phone-sidebar')).toBeVisible()
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-related-button"]')
    const sheet = phone.getByTestId('phone-related-sheet')
    await expect(sheet).toBeVisible()
    await expect.poll(async () => (await phoneGroups(phone)).flatMap((g) => g.rows).length).toBe(7)
    await shot(phone, 'E-related-wide-1024')
    // beside the list, inside the screen, and the list is still what a tap lands on
    const sidebar = (await phone.getByTestId('phone-sidebar').boundingBox())!
    const box = (await sheet.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(sidebar.x + sidebar.width - 1)
    expect(box.x + box.width).toBeLessThanOrEqual(1024)
    const listOnTop = await phone.evaluate(() => {
        const r = document.querySelector('[data-testid="phone-sidebar"]')!.getBoundingClientRect()
        return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('[data-testid="phone-sidebar"]') !== null
    })
    expect(listOnTop, 'the list beside the sheet is not under its scrim').toBe(true)
    // ✕ closes it
    await tap(cdp, phone, '[data-testid="phone-related-close"]')
    await expect(sheet).toHaveCount(0)
    // Back closes it, the session stays
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-related-button"]')
    await expect(sheet).toBeVisible()
    await phone.goBack()
    await expect(sheet).toHaveCount(0)
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${LEAD_A}"]`)).toBeVisible()
    // a row still opens its session here
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-related-button"]')
    await tap(cdp, phone, `[data-related-row="${CHIEF}"]`)
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${CHIEF}"]`)).toBeVisible()
    await expect(sheet).toHaveCount(0)
})

test('T247 a view-only device: the sheet opens and a row goes to that session, with nothing to type in', async () => {
    test.setTimeout(180_000)
    const { app, page, base } = await launch()
    await page.locator('[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-phone').click()
    await page.getByTestId('phone-pair-watch').click()
    const watchCode = (await page.getByTestId('phone-pair-code-mac').textContent())!.replace(/\D/g, '')
    const { phone, cdp } = await openPhone(app, `${base}/`, 't247-watch', false)
    await phone.getByTestId('phone-pair-code').fill(watchCode)
    await phone.getByTestId('phone-pair-submit').click()
    expect(await phone.evaluate(async () => (await (await fetch('/api/phone/me')).json()).role)).toBe('watch')
    await phone.goto(`${base}/?session=${LEAD_A}&view=terminal`)
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${LEAD_A}"]`)).toBeVisible({ timeout: 15_000 })
    // a view-only header: the name is not a rename button
    await expect(phone.getByTestId('phone-session-rename')).toHaveCount(0)
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-related-button"]')
    await expect(phone.getByTestId('phone-related-sheet')).toBeVisible()
    await expect.poll(async () => (await phoneGroups(phone)).flatMap((g) => g.rows).length).toBe(7)
    // read-only: no field, no add or remove in the sheet
    await expect(phone.locator('[data-testid="phone-related-sheet"] input, [data-testid="phone-related-sheet"] textarea')).toHaveCount(0)
    await shot(phone, 'F-related-watch-390')
    await tap(cdp, phone, `[data-related-row="${WORKER}"]`)
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${WORKER}"]`)).toBeVisible()
    await expect(phone.getByTestId('phone-related-sheet')).toHaveCount(0)
    await expect(phone.getByTestId('phone-session-rename')).toHaveCount(0)
})

/** an Artifact Dock that answers with an empty list (T245's), so the Dock row shows */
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

const PANELS = { related: 'phone-related-sheet', board: 'phone-board-panel', dock: 'phone-dock-panel', usage: 'phone-usage-panel' } as const
const ENTRIES = { related: 'phone-related-button', board: 'phone-board-entry', dock: 'phone-dock-entry', usage: 'phone-usage-entry' } as const
const CLOSES = { related: 'phone-related-close', board: 'phone-board-close', dock: 'phone-dock-close', usage: 'phone-usage-close' } as const
type Panel = keyof typeof PANELS

test('T247 wide: Board, Dock or Usage opened over the sheet take its place — only the last is drawn, one entry, ✕ goes back clean', async () => {
    test.setTimeout(240_000)
    const file = path.join('/tmp', `t247-${process.pid}.sock`)
    const dock = await startDock(file)
    try {
        const { app, base } = await launch(file)
        const { phone, cdp } = await openPhone(app, `${base}/?session=${LEAD_A}&view=terminal`, 't247-panels')
        await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false })
        const leadA = phone.locator(`[data-testid="phone-session"][data-session-id="${LEAD_A}"]`)
        await expect(leadA).toBeVisible({ timeout: 15_000 })
        await expect(phone.getByTestId('phone-list-more')).toBeVisible({ timeout: 15_000 })
        const depth = await phone.evaluate(() => window.history.length)
        const onTop = (testId: string): Promise<boolean> =>
            phone.evaluate((id) => {
                const el = document.querySelector(`[data-testid="${id}"]`)
                if (!el) return false
                const r = el.getBoundingClientRect()
                return document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest(`[data-testid="${id}"]`) !== null
            }, testId)

        // the Related button is under an open panel, so the sheet comes first; the panels follow it in any order
        const orders: Panel[][] = [
            ['related', 'board'],
            ['related', 'dock'],
            ['related', 'usage'],
            ['related', 'board', 'dock'],
            ['related', 'usage', 'board'],
            ['related', 'dock', 'usage']
        ]
        for (const order of orders) {
            const name = order.join(' → ')
            for (const step of order) {
                if (step === 'dock' || step === 'usage') await tap(cdp, phone, '[data-testid="phone-list-more"]')
                if ((step as string) === 'related') await tap(cdp, phone, '[data-testid="phone-session-more"]')
                await tap(cdp, phone, `[data-testid="${ENTRIES[step]}"]`)
                await expect(phone.getByTestId(PANELS[step]), name).toBeVisible()
                for (const other of Object.keys(PANELS) as Panel[]) {
                    if (other !== step) await expect(phone.getByTestId(PANELS[other]), `${name}: ${other} at ${step}`).toHaveCount(0)
                }
                expect(await onTop(PANELS[step]), `${name}: ${step} on top`).toBe(true)
                expect(new URL(phone.url()).searchParams.get('panel'), `${name}: address at ${step}`).toBe(step === 'dock' ? 'dock' : null)
                expect(await phone.evaluate(() => window.history.length), `${name}: entries at ${step}`).toBe(depth + 1)
            }
            if (order === orders[0]) await shot(phone, 'G-related-then-board-1024')
            // one ✕ and the session is back, no panel, no entry of ours
            await tap(cdp, phone, `[data-testid="${CLOSES[order[order.length - 1]]}"]`)
            for (const panel of Object.values(PANELS)) await expect(phone.getByTestId(panel), `${name} ✕`).toHaveCount(0)
            await expect(leadA).toBeVisible()
            await expect.poll(() => phone.evaluate(() => window.history.state), `${name}: state after ✕`).toBeNull()
            // the sheet opens again, and its ✕ closes it in one press
            await tap(cdp, phone, '[data-testid="phone-session-more"]')
            await tap(cdp, phone, '[data-testid="phone-related-button"]')
            await expect(phone.getByTestId('phone-related-sheet'), `${name}: reopened`).toBeVisible()
            await expect.poll(async () => (await phoneGroups(phone)).flatMap((g) => g.rows).length).toBe(7)
            await tap(cdp, phone, '[data-testid="phone-related-close"]')
            await expect(phone.getByTestId('phone-related-sheet'), `${name}: reopened ✕`).toHaveCount(0)
            await expect.poll(() => phone.evaluate(() => window.history.state), `${name}: state after the second ✕`).toBeNull()
            await expect(leadA).toBeVisible()
        }

        // a list row tapped beside the sheet takes the sheet's entry too: Back then leaves the session the sheet was over
        await tap(cdp, phone, '[data-testid="phone-session-more"]')
        await tap(cdp, phone, '[data-testid="phone-related-button"]')
        await expect(phone.getByTestId('phone-related-sheet')).toBeVisible()
        await tap(cdp, phone, `[data-testid="phone-session-row"][data-session-id="${CHIEF}"]`)
        await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${CHIEF}"]`)).toBeVisible()
        await expect(phone.getByTestId('phone-related-sheet')).toHaveCount(0)
        expect(await phone.evaluate(() => window.history.length), 'a row over the sheet: one entry').toBe(depth + 1)
        await phone.goBack()
        await expect(leadA).toBeVisible()
        await expect(phone.getByTestId('phone-related-sheet'), 'Back does not bring the sheet back').toHaveCount(0)
    } finally {
        await new Promise<void>((resolve) => dock.close(() => resolve()))
        fs.rmSync(file, { force: true })
    }
})

test('T247 keyboard: focus goes into the sheet, Tab stays in it, Escape closes the sheet alone and gives focus back', async () => {
    test.setTimeout(180_000)
    const { app, base } = await launch()
    const { phone } = await openPhone(app, `${base}/?session=${LEAD_A}&view=terminal`, 't247-keys')
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${LEAD_A}"]`)).toBeVisible({ timeout: 15_000 })
    const inSheet = (): Promise<boolean> => phone.evaluate(() => document.activeElement?.closest('[data-testid="phone-related-sheet"]') !== null)

    await phone.getByTestId('phone-session-more').click()
    await phone.getByTestId('phone-related-button').focus()
    await phone.keyboard.press('Enter')
    const sheet = phone.getByTestId('phone-related-sheet')
    await expect(sheet).toBeVisible()
    expect(await inSheet(), 'focus moves into the sheet when it opens').toBe(true)
    await expect.poll(async () => (await phoneGroups(phone)).flatMap((g) => g.rows).length).toBe(7)
    // every button of the sheet once round, and past it: focus never leaves for the page under it
    const buttons = await sheet.locator('button').count()
    for (let i = 0; i < buttons + 2; i++) {
        await phone.keyboard.press('Tab')
        expect(await inSheet(), `Tab ${i + 1}`).toBe(true)
    }
    for (let i = 0; i < 3; i++) {
        await phone.keyboard.press('Shift+Tab')
        expect(await inSheet(), `Shift+Tab ${i + 1}`).toBe(true)
    }
    await shot(phone, 'H-related-keyboard-390')

    // Escape is the sheet's: nothing under it (the composer's Stop, a page listener) hears it
    await phone.evaluate(() => {
        const w = window as unknown as { escHeard: number }
        w.escHeard = 0
        document.addEventListener('keydown', (event) => {
            if (event.key === 'Escape') w.escHeard++
        })
    })
    await phone.keyboard.press('Escape')
    await expect(sheet).toHaveCount(0)
    expect(await phone.evaluate(() => (window as unknown as { escHeard: number }).escHeard), 'Escape reached the page under the sheet').toBe(0)
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${LEAD_A}"]`)).toBeVisible()
    await expect.poll(() => phone.evaluate(() => window.history.state)).toBeNull()
    // focus back where the sheet was opened from
    await expect.poll(() => phone.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('phone-session-more')
})

test('T247 wide: End session asked over the sheet keeps the keys — Escape closes only it, Tab stays in it, the sheet stays', async () => {
    test.setTimeout(180_000)
    const { app, base } = await launch()
    const { phone, cdp } = await openPhone(app, `${base}/?session=${LEAD_A}&view=terminal`, 't247-end-over')
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1024, height: 768, deviceScaleFactor: 1, mobile: false })
    await expect(phone.locator(`[data-testid="phone-session"][data-session-id="${LEAD_A}"]`)).toBeVisible({ timeout: 15_000 })
    const related = phone.getByTestId('phone-related-sheet')
    const end = phone.getByTestId('phone-end-sheet')
    await tap(cdp, phone, '[data-testid="phone-session-more"]')
    await tap(cdp, phone, '[data-testid="phone-related-button"]')
    await expect(related).toBeVisible()
    // the list beside the sheet: a row's ⋯ → End session, a second sheet over the first
    await tap(cdp, phone, `[data-testid="phone-row-more"][data-session-id="${SOLO}"]`)
    await tap(cdp, phone, '[data-testid="phone-row-menu-end"]')
    await expect(end).toBeVisible()
    const inEnd = (): Promise<boolean> => phone.evaluate(() => document.activeElement?.closest('[data-testid="phone-end-sheet"]') !== null)
    expect(await inEnd(), 'End session focuses its Cancel').toBe(true)
    // Tab walks End session's buttons, not the sheet behind it
    for (let i = 0; i < 4; i++) {
        await phone.keyboard.press('Tab')
        expect(await inEnd(), `Tab ${i + 1} stays in End session`).toBe(true)
    }
    await expect.poll(() => phone.evaluate(() => document.activeElement?.getAttribute('data-testid'))).toBe('phone-end-cancel')
    await phone.keyboard.press('Tab')
    await expect.poll(() => phone.evaluate(() => document.activeElement?.getAttribute('data-testid')), 'Tab moves on from Cancel').toBe('phone-end-confirm')
    await shot(phone, 'I-end-over-related-1024')
    // Escape is End session's: it closes, the Related sheet behind it stays
    await phone.keyboard.press('Escape')
    await expect(end).toHaveCount(0)
    await expect(related, 'the sheet behind End session stays').toBeVisible()
    await expect(phone.locator(`[data-testid="phone-session-row"][data-session-id="${SOLO}"]`)).toHaveCount(1)
})
