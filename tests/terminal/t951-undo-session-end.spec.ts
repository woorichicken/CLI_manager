import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { APP_ROOT, closeApp, LaunchResult, launchAppWithWorkspaces, resizeMainWindow, termText, writeToTerminal } from './helpers'

/**
 * T951 — «세션을 지우고 특히 단축키 그럼 10초~20초간은 밑에서 돌아서, 되돌릴수 있었으면 좋겠음» (5b9c8949, decision 0036), in the app.
 *
 * ⌘W and the sidebar's Delete take the session out of every list at once and show a band with Undo; the shell lives on.
 * Undo: the same shell (pid, a variable), its row, tab and split pane where they were, its pairs. No Undo: the shell is
 * gone when the wait is over. The Control API's DELETE, a quit and the switch off end at once; after a crash the next
 * start ends it, a shell the terminal daemon kept too.
 * `CLIMANAGER_TEST_UNDO_END_MS` sets the wait. `T951_SHOTS=<dir>` leaves `<T951_LABEL>-<scene>.png`; `T951_BEFORE=1`
 * takes the first scenes on an older build and stops.
 */

const SHOTS = process.env.T951_SHOTS
const LABEL = process.env.T951_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T951_BEFORE === '1'
const LONG_WAIT = '90000'

const A = 't951-plan', B = 't951-build', C = 't951-review', D = 't951-notes'
const ALL = [A, B, C, D]
const NAMES: Record<string, string> = { [A]: '기획 정리', [B]: '결제 화면 빌드', [C]: '코드 리뷰', [D]: '메모' }

let ctx: LaunchResult | null = null
let relaunched: ElectronApplication | null = null
const dirs: string[] = []
const pids: number[] = []
test.afterEach(async () => {
    if (relaunched) await relaunched.close().catch(() => undefined)
    relaunched = null
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const pid of pids.splice(0)) try { process.kill(pid, 'SIGKILL') } catch { /* gone, as it should be */ }
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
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
    workspaces: Array<{ sessions: Array<{ id: string }> }>
    sessionRelations?: Array<{ from: string; to: string; at: number }>
    endedSessions?: unknown[]
    settings: Record<string, unknown>
}
const savedIds = (c: LaunchResult): string[] => config(c).workspaces.flatMap((w) => w.sessions.map((s) => s.id))
const pairs = (c: LaunchResult): string[] => (config(c).sessionRelations ?? []).map((r) => `${r.from}>${r.to}@${r.at}`).sort()
const rows = (page: Page): Promise<string[]> => page.locator('[data-session-item]').evaluateAll((els) => els.map((e) => e.getAttribute('data-session-item') ?? ''))
const tabs = (page: Page): Promise<string[]> => page.locator('[data-session-tab]').evaluateAll((els) => els.map((e) => e.getAttribute('data-session-tab') ?? ''))
const band = (page: Page) => page.getByTestId('ended-sessions')
const bandRow = (page: Page, id: string) => page.locator(`[data-ended-session="${id}"]`)
const shownTerminal = (page: Page, id: string) => page.locator(`[data-session-id="${id}"] .xterm`).first()

async function shot(page: Page, scene: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(500)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${scene}.png`) })
}

async function start(options: { wait: string; settings?: Record<string, unknown>; env?: Record<string, string> }): Promise<{ c: LaunchResult; home: string; env: Record<string, string> }> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t951-'))
    dirs.push(home)
    const env = { CLIMANAGER_HOME: path.join(home, 'clim'), CLIMANAGER_TEST_UNDO_END_MS: options.wait, ...options.env }
    ctx = await launchAppWithWorkspaces(
        [{ id: 'w-t951', name: '쇼핑몰', path: home, sessions: ALL.map((id) => ({ id, name: NAMES[id], ...(id === B ? { initialCommand: 'echo START-$((40+2))' } : {}) })) }],
        {
            settings: { undoSessionEnd: true, previewSessionTabs: false, showHomeWorkspace: false, controlApi: { enabled: true, port: 0 }, ...options.settings },
            env,
            config: { sessionRelations: [{ from: A, to: B, kind: 'opened', at: 1 }, { from: B, to: C, kind: 'manual', at: 2 }] }
        }
    )
    await resizeMainWindow(ctx.app, 1200, 800)
    // «Terminate running processes?» — yes
    await ctx.app.evaluate(({ dialog }) => {
        dialog.showMessageBox = (async (...args: unknown[]) => {
            const box = (args.length > 1 ? args[1] : args[0]) as { buttons?: string[] }
            return { response: Math.max(0, (box.buttons ?? []).findIndex((b) => /^(Terminate|End This Only)$/.test(b))), checkboxChecked: false }
        }) as unknown as typeof dialog.showMessageBox
    })
    return { c: ctx, home, env }
}

async function show(page: Page, id: string): Promise<void> {
    await page.locator(`[data-session-item="${id}"]`).first().click()
    await expect(shownTerminal(page, id)).toBeVisible()
}

/** The session's shell, marked with a variable only this shell has. */
async function shellOf(page: Page, home: string, id: string): Promise<number> {
    const file = path.join(home, `${id}.pid`)
    await expect.poll(async () => {
        if (!fs.existsSync(file)) await writeToTerminal(page, id, `MARK=kept-${id}; echo $$ > '${file}'\r`)
        return fs.existsSync(file) && fs.readFileSync(file, 'utf8').trim() !== ''
    }, { timeout: 20_000, intervals: [1500] }).toBe(true)
    const pid = Number(fs.readFileSync(file, 'utf8').trim())
    pids.push(pid)
    return pid
}

async function endWithKeyboard(page: Page, id: string): Promise<void> {
    await show(page, id)
    await page.locator(`[data-session-id="${id}"] .xterm-helper-textarea`).focus()
    await page.keyboard.press('Meta+w')
}

async function endFromSidebar(page: Page, id: string): Promise<void> {
    const row = page.locator(`[data-session-item="${id}"]`).first()
    await row.hover()
    await row.getByTitle('Delete session').click()
}

async function sameShell(page: Page, id: string, pid: number): Promise<void> {
    await writeToTerminal(page, id, 'echo "$MARK-$$"\r')
    await expect.poll(() => termText(page, id), { timeout: 15_000 }).toContain(`kept-${id}-${pid}`)
}

async function api(home: string, method: string, route: string): Promise<number> {
    const file = path.join(home, 'clim', 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(file, 'utf8')) as { url: string; token: string }
    return (await fetch(url + route, { method, headers: { Authorization: `Bearer ${token}`, 'X-Client-Name': 't951' } })).status
}

test('T951 ⌘W then Undo: the same shell, in its row, tab, pair and pane', async () => {
    test.setTimeout(150_000)
    const { c, home } = await start({ wait: LONG_WAIT })
    const { page } = c
    const pid = await shellOf(page, home, B)
    await writeToTerminal(page, B, 'for i in 1 2 3 4; do echo "build step $i ok"; done\r')
    for (const id of ALL) await show(page, id)
    const rowsBefore = await rows(page)
    const tabsBefore = await tabs(page)
    expect(tabsBefore).toEqual(ALL)
    await show(page, B)
    await shot(page, 'screen')

    await endWithKeyboard(page, B)
    await expect(page.locator(`[data-session-item="${B}"]`)).toHaveCount(0)
    if (BEFORE_ONLY) {
        await shot(page, 'ended')
        return
    }
    await expect(bandRow(page, B)).toContainText(`Ended ${NAMES[B]}`)
    await shot(page, 'ended')
    const box = (await band(page).boundingBox())!
    expect(box.y + box.height).toBeLessThan(800)
    expect(box.y).toBeGreaterThan(600)
    expect(await tabs(page)).toEqual([A, C, D])
    await expect.poll(() => savedIds(c)).toEqual([A, C, D])
    expect(pairs(c)).toEqual([`${A}>${C}@2`])
    expect(await api(home, 'GET', `/v1/sessions/${B}`)).toBe(404)
    expect(alive(pid)).toBe(true)

    await bandRow(page, B).getByTestId('undo-session-end').click()
    await expect(band(page)).toHaveCount(0)
    await expect(shownTerminal(page, B)).toBeVisible()
    await expect.poll(() => rows(page)).toEqual(rowsBefore)
    await expect.poll(() => tabs(page)).toEqual(tabsBefore)
    await expect.poll(() => savedIds(c)).toEqual(ALL)
    expect(pairs(c)).toEqual([`${B}>${C}@2`, `${A}>${B}@1`])
    const text = await termText(page, B)
    expect(text).toContain('build step 4 ok')
    expect(text.match(/START-42/g), 'its start command is not typed again').toHaveLength(1)
    await shot(page, 'undone')
    await sameShell(page, B, pid)
    expect(await api(home, 'GET', `/v1/sessions/${B}`)).toBe(200)

    // two at once, from the sidebar, taken back in the order they went; nothing on screen changes for them
    await show(page, A)
    for (const id of [C, D]) await endFromSidebar(page, id)
    await expect(band(page).locator('[data-ended-session]')).toHaveCount(2)
    await shot(page, 'two')
    for (const id of [C, D]) await bandRow(page, id).getByTestId('undo-session-end').click()
    await expect.poll(() => savedIds(c)).toEqual(ALL)
    await expect.poll(() => tabs(page)).toEqual(ALL)
    await expect(shownTerminal(page, A)).toBeVisible()

    // a split pane comes back beside the one that stayed
    await page.locator(`[data-session-tab="${B}"]`).click({ button: 'right' })
    await page.locator('[data-tab-menu-item="side-by-side"]').click()
    await expect(shownTerminal(page, B)).toBeVisible()
    await expect(shownTerminal(page, A)).toBeVisible()
    await page.locator(`[data-session-id="${B}"] .xterm-helper-textarea`).focus()
    await endFromSidebar(page, B)
    await expect(bandRow(page, B)).toBeVisible()
    await expect(shownTerminal(page, A)).toBeVisible()
    await bandRow(page, B).getByTestId('undo-session-end').click()
    await expect(shownTerminal(page, B)).toBeVisible()
    await expect(shownTerminal(page, A)).toBeVisible()
    await sameShell(page, B, pid)
    expect(c.pageErrors).toEqual([])
})

/** What main says when an Undo that failed works once the time is up. */
async function putBackLater(c: LaunchResult, session: unknown): Promise<void> {
    await c.app.evaluate(({ BrowserWindow }, said) => {
        for (const window of BrowserWindow.getAllWindows()) window.webContents.send('session-restored', said)
    }, { workspaceId: 'w-t951', session, order: ALL, later: true })
    await expect(c.page.locator(`[data-session-item="${B}"]`)).toHaveCount(1)
    await expect.poll(() => tabs(c.page)).toEqual(ALL)
    await c.page.waitForTimeout(500)
}
const storedSession = (c: LaunchResult, id: string): unknown => config(c).workspaces.flatMap((w) => w.sessions).find((s) => s.id === id)
const keyboardIn = (page: Page): Promise<string | null | undefined> => page.evaluate(() => document.activeElement?.closest('[data-session-id]')?.getAttribute('data-session-id'))

test('T951 put back later by itself: its row and tab, and the screen and the keyboard stay where the person is', async () => {
    test.setTimeout(120_000)
    const { c } = await start({ wait: LONG_WAIT })
    const { page } = c
    for (const id of ALL) await show(page, id)
    const session = storedSession(c, B)
    await endWithKeyboard(page, B)
    await expect(bandRow(page, B)).toBeVisible()
    await show(page, A)
    await page.locator(`[data-session-id="${A}"] .xterm-helper-textarea`).focus()
    await putBackLater(c, session)
    await expect(shownTerminal(page, A)).toBeVisible()
    await expect(shownTerminal(page, B)).not.toBeVisible()
    expect(await keyboardIn(page)).toBe(A)
})

test('T951 put back later by itself, ended in a split pane: the panes that stayed and the keyboard are left as they are', async () => {
    test.setTimeout(120_000)
    const { c } = await start({ wait: LONG_WAIT })
    const { page } = c
    for (const id of ALL) await show(page, id)
    const session = storedSession(c, B)
    await show(page, A)
    for (const id of [B, C]) {
        await page.locator(`[data-session-tab="${id}"]`).click({ button: 'right' })
        await page.locator('[data-tab-menu-item="side-by-side"]').click()
        await expect(shownTerminal(page, id)).toBeVisible()
    }
    const left = () => shownTerminal(page, A).boundingBox()
    await endFromSidebar(page, B)
    await expect(bandRow(page, B)).toBeVisible()
    for (const id of [A, C]) await expect(shownTerminal(page, id)).toBeVisible()
    await page.locator(`[data-session-id="${C}"] .xterm-helper-textarea`).focus()
    await page.waitForTimeout(500)
    const before = await left()
    await putBackLater(c, session)
    for (const id of [A, C]) await expect(shownTerminal(page, id)).toBeVisible()
    await expect(shownTerminal(page, B)).not.toBeVisible()
    expect(await left()).toEqual(before)
    expect(await keyboardIn(page)).toBe(C)
    expect(c.pageErrors).toEqual([])
})

test('T951 no Undo ends the shell after the wait; the API, a quit and the switch off end at once', async () => {
    test.setTimeout(150_000)
    const { c, home } = await start({ wait: '4000' })
    const { page } = c
    const shells = new Map<string, number>()
    for (const id of ALL) shells.set(id, await shellOf(page, home, id))

    await endWithKeyboard(page, B)
    await expect(bandRow(page, B)).toBeVisible()
    expect(alive(shells.get(B)!)).toBe(true)
    await expect(band(page)).toHaveCount(0, { timeout: 10_000 })
    await expect.poll(() => alive(shells.get(B)!), { timeout: 10_000 }).toBe(false)
    expect(savedIds(c)).toEqual([A, C, D])
    expect(pairs(c)).toEqual([`${A}>${C}@2`])
    expect(config(c).endedSessions).toEqual([])

    expect(await api(home, 'DELETE', `/v1/sessions/${C}`)).toBe(200)
    await expect(band(page)).toHaveCount(0)
    await expect.poll(() => alive(shells.get(C)!), { timeout: 3000 }).toBe(false)

    // the switch is in Settings › Sidebar
    await page.locator('button[title^="Settings"]').first().click()
    await page.getByTestId('settings-category-sidebar').click()
    const toggle = page.getByTestId('settings-undo-session-end')
    await toggle.scrollIntoViewIfNeeded()
    await expect(toggle).toHaveAttribute('aria-pressed', 'true')
    await shot(page, 'settings')
    await toggle.click()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect.poll(() => config(c).settings.undoSessionEnd).toBe(false)
    await endFromSidebar(page, D)
    await expect.poll(() => alive(shells.get(D)!), { timeout: 3000 }).toBe(false)
    await expect(band(page)).toHaveCount(0)
    expect(savedIds(c)).toEqual([A])
})

test('T951 quitting ends what waits; after a crash the next start does, the daemon\'s shell too', async () => {
    test.setTimeout(150_000)
    const first = await start({ wait: LONG_WAIT })
    const quitPid = await shellOf(first.c.page, first.home, B)
    await endWithKeyboard(first.c.page, B)
    await expect(bandRow(first.c.page, B)).toBeVisible()
    const file = path.join(first.c.userDataDir, 'config.json')
    const gone = first.c.app.waitForEvent('close')
    await first.c.app.evaluate(({ app }) => { setTimeout(() => app.quit(), 50) })
    await gone
    expect(alive(quitPid)).toBe(false)
    const left = JSON.parse(fs.readFileSync(file, 'utf8')) as ReturnType<typeof config>
    expect([left.workspaces.flatMap((w) => w.sessions.map((s) => s.id)), left.endedSessions]).toEqual([[A, C, D], []])
    ctx = null

    const second = await start({ wait: LONG_WAIT, env: { CLIMANAGER_TEST_PTY_DAEMON: '1' } })
    const kept = await shellOf(second.c.page, second.home, B)
    const daemon = Number(fs.readFileSync(path.join(second.c.userDataDir, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0])
    pids.push(daemon)
    await endWithKeyboard(second.c.page, B)
    await expect(bandRow(second.c.page, B)).toBeVisible()
    await expect.poll(() => config(second.c).endedSessions?.length).toBe(1)
    const died = second.c.app.waitForEvent('close')
    process.kill(second.c.app.process().pid!, 'SIGKILL')
    await died
    expect(alive(kept)).toBe(true)
    relaunched = await electron.launch({
        args: [path.join(APP_ROOT, 'out/main/index.js')],
        env: { ...process.env, ...second.env, CLIMANGER_TEST_USERDATA: second.c.userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1' } as Record<string, string>
    })
    const page = await relaunched.firstWindow()
    await expect(page.locator(`[data-session-item="${A}"]`).first()).toBeVisible({ timeout: 30_000 })
    await expect.poll(() => alive(kept), { timeout: 15_000 }).toBe(false)
    expect(savedIds(second.c)).toEqual([A, C, D])
    expect(config(second.c).endedSessions).toEqual([])
    await expect(page.getByTestId('ended-sessions')).toHaveCount(0)
})

test('T951 a memo typed right before ⌘W is there after Undo, and with the closed memos when nobody undoes', async () => {
    test.setTimeout(90_000)
    const { c } = await start({ wait: '5000' })
    const { page } = c
    const kept = (): unknown[] => ((config(c) as { closedMemos?: Array<{ sessionId: string; folder: string; pages: string[] }> }).closedMemos ?? []).map((m) => [m.sessionId, m.folder, m.pages])
    const typeAndClose = async (text: string): Promise<void> => {
        await show(page, B)
        const pad = page.locator(`[data-session-memo-panel="${B}"] textarea`)
        if (!(await page.locator(`[data-session-memo-panel="${B}"]`).isVisible())) await page.locator(`[data-session-memo-toggle="${B}"]`).click()
        // written before: it shows as a read view until a click
        const read = page.locator(`[data-session-memo-panel="${B}"]`).getByTestId('session-memo-read')
        if (await read.isVisible()) await read.click()
        await pad.fill(text)
        await page.keyboard.press('Meta+w')
        await expect(bandRow(page, B)).toBeVisible()
    }

    await typeAndClose('before the undo')
    await page.waitForTimeout(1200)
    await bandRow(page, B).getByRole('button', { name: /Undo/ }).click()
    await expect(page.locator(`[data-session-item="${B}"]`)).toHaveCount(1)
    await show(page, B)
    if (!(await page.locator(`[data-session-memo-panel="${B}"]`).isVisible())) await page.locator(`[data-session-memo-toggle="${B}"]`).click()
    await expect(page.locator(`[data-session-memo-panel="${B}"]`)).toContainText('before the undo')
    expect(kept()).toEqual([])

    await typeAndClose('kept for later')
    await expect(band(page)).toHaveCount(0, { timeout: 12_000 })
    await expect.poll(kept).toEqual([[B, '쇼핑몰', ['kept for later']]])
})

test('T951 after a crash the next start cannot save: the window opens and the band says that the session goes on; it is ended once it can be', async () => {
    test.setTimeout(150_000)
    const { c, env } = await start({ wait: LONG_WAIT, env: { CLIMANAGER_TEST_PTY_DAEMON: '1' } })
    for (const id of [A, B]) await show(c.page, id)
    pids.push(Number(fs.readFileSync(path.join(c.userDataDir, 'pty-daemon', 'daemon.pid'), 'utf8').split('\n')[0]))
    await endWithKeyboard(c.page, B)
    await expect(bandRow(c.page, B)).toBeVisible()
    await expect.poll(() => config(c).endedSessions?.length).toBe(1)
    const died = c.app.waitForEvent('close')
    process.kill(c.app.process().pid!, 'SIGKILL')
    await died

    const full = path.join(c.userDataDir, 'disk-is-full')
    fs.writeFileSync(full, '')
    relaunched = await electron.launch({
        args: ['-r', path.join(__dirname, 'fixtures/full-disk.cjs'), path.join(APP_ROOT, 'out/main/index.js')],
        env: { ...process.env, ...env, CLIMANAGER_TEST_UNDO_END_MS: '3000', FULL_DISK_WHILE: full, CLIMANGER_TEST_USERDATA: c.userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1' } as Record<string, string>
    })
    const page = await relaunched.firstWindow({ timeout: 30_000 })
    await expect(page.locator(`[data-session-item="${A}"]`).first()).toBeVisible({ timeout: 30_000 })
    await expect(bandRow(page, B).locator('[data-end-failed]')).toBeVisible()
    expect(config(c).endedSessions).toHaveLength(1)
    fs.rmSync(full)
    await expect(band(page)).toHaveCount(0, { timeout: 15_000 })
    expect([savedIds(c), config(c).endedSessions]).toEqual([[A, C, D], []])
})
