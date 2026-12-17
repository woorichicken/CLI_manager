import { test, expect, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult, REPO_ROOT, resizeMainWindow, waitForBufferText } from './helpers'
import type { SessionRelation } from '../../src/shared/types'

/**
 * T532 — what is picked from the Chat `@` menu is what was highlighted (PR #362, fb-1217-chat W4).
 *
 * The page records, at each ↓ and Tab, the menu rows on screen and the highlighted one. One ↓ means «the row under
 * the highlight as I saw it»; Tab must put that row's words in the box, even when the list grows or reorders after
 * the ↓ (the sessions come from one request, files and plugins from others). Before, the highlight was an index: a
 * list that changed under it moved the pick to another row, and the query's reset ran after a fast ↓.
 *
 *  1. Mac, real keys, 30 rounds: `@kid` typed, ↓, Tab with no wait; 30 more after only the menu has shown; 30 of PR #362's
 *     own sequence (`fill('@')`, ↓, Tab) — there the ↓ often comes before any menu, and Tab rightly takes the first row.
 *  2. Mac, 30 rounds: the second row clicked as soon as it is there — the row pressed is the row picked.
 *  3. Phone (a mouse page): the sessions' answer held 2.5 s — ↓ on the files shown first, then the sessions come in
 *     above them, then Tab: the file stays the pick.
 *
 * 3 fails on PR #362's head merged with main, 11355803 (CLIMANAGER_TEST_APP_ROOT at that build); 1 and 2 pass there too —
 * the reset after a fast ↓ was not seen with real keys (0 of 90), the list moving under the highlight was.
 */

const MOCK = path.join(REPO_ROOT, 'scripts/mock-cli/chat-mock.cjs')
const OWNER = 'owner-t532@example.com'
const CONV = '00000000-0000-4000-8000-0000000c5320'
const ME = '532a0001-0000-4000-8000-000000000001'
const KID_OLD = '532b0002-0000-4000-8000-000000000002'
const KID_NEW = '532b0003-0000-4000-8000-000000000003'
const ROUNDS = 30
const RELATIONS: SessionRelation[] = [
    { from: ME, to: KID_OLD, kind: 'opened', at: 1 },
    { from: ME, to: KID_NEW, kind: 'opened', at: 2 }
]

type Seen = { rows: string[]; highlighted: number } | null
type Round = { down: Seen; tab: Seen; press: string | null; value: string }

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

async function launch(phone: boolean): Promise<{ ctx: LaunchResult; home: string }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t532-'))
    tempDirs.push(home)
    const project = path.join(home, 'project')
    fs.mkdirSync(project, { recursive: true })
    for (const file of ['kid-notes.txt', 'kid-plan.md', 'kid-zeta.txt']) fs.writeFileSync(path.join(project, file), 'x')
    const claudeDir = path.join(home, 'claude')
    const transcript = path.join(claudeDir, 'projects', project.replace(/[^A-Za-z0-9]/g, '-'), `${CONV}.jsonl`)
    fs.mkdirSync(path.dirname(transcript), { recursive: true })
    fs.writeFileSync(transcript, '')
    const statusFile = path.join(home, 'tailscale-status.json')
    fs.writeFileSync(statusFile, JSON.stringify({ BackendState: 'Running', Self: { UserID: 42, DNSName: 'mac.tail1234.ts.net.', TailscaleIPs: ['100.100.1.1'] }, User: { '42': { LoginName: OWNER } } }))
    result = await launchAppWithWorkspaces(
        [{
            id: 'w-t532',
            name: 'T532 project',
            path: project,
            sessions: [
                { id: ME, name: 'T532 Claude', cliSessionId: CONV, cliToolName: 'claude', cliCommand: `node ${MOCK} --transcript ${transcript}` },
                { id: KID_OLD, name: 'T532 kid old' },
                { id: KID_NEW, name: 'T532 kid new' }
            ]
        }],
        {
            config: { sessionRelations: RELATIONS },
            ...(phone ? { settings: { showHomeWorkspace: false, phone: { enabled: true, port: 0 } } } : {}),
            env: { CLAUDE_CONFIG_DIR: claudeDir, CLIMANAGER_PHONE_TAILSCALE_STATUS: statusFile, CLIMANAGER_HOME: path.join(home, 'climanager') }
        }
    )
    await resizeMainWindow(result.app, 1280, 800)
    await waitForBufferText(result.page, ME, 'Claude Code (mock)', 20_000)
    return { ctx: result, home }
}

/** In the page: at each ↓, Tab and press on a row, the menu as shown and its highlighted row, for the round's record. */
async function recordMenus(page: Page): Promise<void> {
    await page.evaluate(() => {
        const g = window as unknown as { __t532: { down: unknown; tab: unknown; press: string | null } }
        g.__t532 = { down: null, tab: null, press: null }
        const label = (row: Element): string => (row.querySelector('.chat-complete-name')?.textContent ?? '').trim()
        const menu = (): Seen => {
            const view = document.activeElement?.closest('[data-testid="chat-view"]')
            const rows = Array.from(view?.querySelectorAll('[data-testid="chat-complete-row"]') ?? [])
            if (rows.length === 0) return null
            return { rows: rows.map(label), highlighted: rows.findIndex((row) => row.getAttribute('aria-selected') === 'true') }
        }
        document.addEventListener(
            'keydown',
            (event) => {
                if (event.key === 'ArrowDown' && g.__t532.down === null) g.__t532.down = menu()
                if (event.key === 'Tab' || event.key === 'Enter') g.__t532.tab = menu()
            },
            true
        )
        document.addEventListener(
            'mousedown',
            (event) => {
                const row = (event.target as Element | null)?.closest('[data-testid="chat-complete-row"]')
                if (row) g.__t532.press = label(row)
            },
            true
        )
    })
}

async function round(page: Page, box: ReturnType<Page['locator']>, act: () => Promise<void>): Promise<Round> {
    await box.fill('')
    await page.evaluate(() => {
        ;(window as unknown as { __t532: { down: unknown; tab: unknown; press: unknown } }).__t532 = { down: null, tab: null, press: null }
    })
    await act()
    await page.waitForTimeout(250)
    const value = await box.inputValue()
    const seen = await page.evaluate(() => (window as unknown as { __t532: { down: Seen; tab: Seen; press: string | null } }).__t532)
    return { ...seen, value }
}

/** The row the person meant: after one ↓, the row under the highlight they saw; with no menu at ↓, the one highlighted at Tab. */
function meant(r: Round): string | null {
    if (r.press !== null) return r.press
    if (r.down && r.down.rows.length > 0) return r.down.rows[(Math.max(0, r.down.highlighted) + 1) % r.down.rows.length]
    if (r.tab && r.tab.rows.length > 0) return r.tab.rows[Math.max(0, r.tab.highlighted)]
    return null
}

function wrongPicks(rounds: Round[]): string[] {
    return rounds
        .map((r, index) => ({ index, want: meant(r), value: r.value, r }))
        .filter(({ want, value }) => want !== null && !value.includes(want))
        .map(({ index, want, value, r }) => `round ${index}: meant «${want}», box «${value}» (↓ saw ${JSON.stringify(r.down)}, Tab saw ${JSON.stringify(r.tab)})`)
}

async function macChat(page: Page): Promise<ReturnType<Page['locator']>> {
    await page.getByText('T532 Claude', { exact: true }).first().click()
    await page.waitForTimeout(400)
    await page.getByTestId('view-toggle-chat').click()
    const box = page.locator('[data-testid="chat-view"][data-session-id]:visible').getByTestId('chat-composer')
    await expect(box).toBeVisible({ timeout: 15_000 })
    await box.focus()
    return box
}

test('T532 Mac: @kid ↓ Tab at typing speed picks the row under the highlight that was seen', async () => {
    test.setTimeout(300_000)
    const { ctx } = await launch(false)
    const { page } = ctx
    const box = await macChat(page)
    await recordMenus(page)
    const menu = page.locator('[data-testid="chat-view"][data-session-id]:visible').getByTestId('chat-complete')
    const noWait: Round[] = []
    for (let i = 0; i < ROUNDS; i++) {
        noWait.push(await round(page, box, async () => {
            await page.keyboard.type('@kid')
            await page.keyboard.press('ArrowDown')
            await page.keyboard.press('Tab')
        }))
    }
    const menuShown: Round[] = []
    for (let i = 0; i < ROUNDS; i++) {
        menuShown.push(await round(page, box, async () => {
            await page.keyboard.type('@kid')
            await expect(menu).toBeVisible()
            await page.keyboard.press('ArrowDown')
            await page.keyboard.press('Tab')
        }))
    }
    const filled: Round[] = []
    for (let i = 0; i < ROUNDS; i++) {
        filled.push(await round(page, box, async () => {
            await box.fill('@')
            await page.keyboard.press('ArrowDown')
            await page.keyboard.press('Tab')
        }))
    }
    const opened = [...noWait, ...menuShown].filter((r) => r.down !== null).length
    const filledBefore = filled.filter((r) => r.down === null).length
    console.log(`T532 keys: menu open at ↓ in ${opened}/${ROUNDS * 2} typed rounds; fill('@') then ↓ came before the menu in ${filledBefore}/${ROUNDS}`)
    expect(opened).toBeGreaterThan(ROUNDS)
    expect([...wrongPicks(noWait), ...wrongPicks(menuShown), ...wrongPicks(filled)]).toEqual([])
})

test('T532 Mac: a row clicked as soon as it is there is the row picked', async () => {
    test.setTimeout(300_000)
    const { ctx } = await launch(false)
    const { page } = ctx
    const box = await macChat(page)
    await recordMenus(page)
    const rows = page.locator('[data-testid="chat-view"][data-session-id]:visible [data-testid="chat-complete-row"]')
    const rounds: Round[] = []
    for (let i = 0; i < ROUNDS; i++) rounds.push(await round(page, box, async () => {
        await page.keyboard.type('@kid')
        await rows.nth(1).click()
    }))
    expect(rounds.every((r) => r.press !== null)).toBe(true)
    expect(wrongPicks(rounds)).toEqual([])
})

async function openPhone(app: ElectronApplication, url: string): Promise<Page> {
    const opened = app.waitForEvent('window')
    await app.evaluate(({ BrowserWindow, session }, o) => {
        const jar = session.fromPartition(o.partition)
        jar.webRequest.onBeforeSendHeaders((details, callback) => {
            callback({ requestHeaders: { ...details.requestHeaders, 'Tailscale-User-Login': o.owner, 'X-Forwarded-For': '100.101.102.103' } })
        })
        jar.webRequest.onHeadersReceived((details, callback) => {
            const hold = (globalThis as unknown as { __t532Hold?: string }).__t532Hold
            if (hold && details.url.includes(hold)) setTimeout(() => callback({}), 2_500)
            else callback({})
        })
        const win = new BrowserWindow({ width: 390, height: 844, useContentSize: true, show: false, webPreferences: { partition: o.partition, backgroundThrottling: false } })
        void win.loadURL(o.url)
    }, { url, partition: 't532-phone', owner: OWNER })
    const phone = await opened
    await phone.waitForLoadState('domcontentloaded')
    return phone
}

test('T532 phone: ↓ on the files shown first, the sessions come in above them, Tab keeps the file', async () => {
    test.setTimeout(240_000)
    const { ctx } = await launch(true)
    const { app, page } = ctx
    await expect.poll(() => page.evaluate(() => window.api.getPhoneState().then((s) => s.running)), { timeout: 15_000 }).toBe(true)
    const port = (await page.evaluate(() => window.api.getPhoneState())).port ?? 0
    const phone = await openPhone(app, `http://127.0.0.1:${port}/?session=${ME}&view=chat`)
    const box = phone.getByTestId('chat-composer')
    await expect(box).toBeVisible({ timeout: 20_000 })
    await box.focus()
    await recordMenus(phone)
    await app.evaluate(() => {
        ;(globalThis as unknown as { __t532Hold?: string }).__t532Hold = '/mentions'
    })
    const files = phone.locator('[data-testid="chat-complete"] [data-kind="file"]')
    const sessions = phone.locator('[data-testid="chat-complete"] [data-kind="session"]')
    const r = await round(phone, box, async () => {
        await phone.keyboard.type('@kid')
        await expect(files).toHaveCount(3, { timeout: 10_000 })
        await expect(sessions).toHaveCount(0)
        await phone.keyboard.press('ArrowDown')
        await expect(sessions.first()).toBeVisible({ timeout: 10_000 })
        await phone.keyboard.press('Tab')
    })
    expect(r.down?.rows.length).toBe(3)
    expect(wrongPicks([r])).toEqual([])
    expect(r.value).toContain(meant(r)!)
})
