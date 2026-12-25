import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, LaunchResult, termText } from './helpers'

/**
 * T313 — 「하위세션이 한개라도 있으면 하위세션까지 제거할거냐고 alert 필요할듯함」 (fb-1204b e2cc5193).
 *
 * Ending a session with sessions under it in the Tree asks first — from the sidebar's Delete and from ⌘W, which asks
 * nothing else — with three buttons: Cancel · End This Only (the default) · End All N. The answers do what they say,
 * on disk (config.json), and a child in another project ends too. A session with nothing under it and nothing running
 * ends without a dialog, as before. Main's native box is replaced in the test: it records what it was asked and
 * answers with `__t313Answer`.
 * Fails on the code before this change: no dialog for a session whose shell has finished starting.
 * `T313_SHOTS=<dir>` leaves `<T313_LABEL>-sidebar.png` (the tree before ending).
 */

const SHOTS = process.env.T313_SHOTS
const LABEL = process.env.T313_LABEL ?? 'after'

const HOME = 't313-home'
const LEAD = 't313-lead'
const WORKER = 't313-worker'
const HELPER = 't313-helper'
const OTHER = 't313-other'
const LEAD2 = 't313-lead2'
const KID2A = 't313-kid2a'
const KID2B = 't313-kid2b'
const LEAF = 't313-leaf'

let ctx: LaunchResult | null = null
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
})

type Box = { title: string; message: string; detail?: string; buttons: string[]; defaultId?: number; cancelId?: number }

const savedIds = (c: LaunchResult): string[] => {
    const config = JSON.parse(fs.readFileSync(path.join(c.userDataDir, 'config.json'), 'utf8')) as { workspaces: Array<{ sessions: Array<{ id: string }> }> }
    return config.workspaces.flatMap(w => w.sessions.map(s => s.id))
}
const boxes = (c: LaunchResult): Promise<Box[]> => c.app.evaluate(() => (globalThis as unknown as { __t313Boxes: Box[] }).__t313Boxes)
const answer = (c: LaunchResult, response: number): Promise<void> =>
    c.app.evaluate((_e, r) => { (globalThis as unknown as { __t313Answer: number }).__t313Answer = r }, response)
const PROMPT = 'T313-READY>'
/** Shells whose start-up is over once PROMPT is drawn, whatever this Mac's own .zshrc does. */
function shellEnv(home: string): Record<string, string> {
    const zdot = path.join(home, 'zdot')
    fs.mkdirSync(zdot)
    fs.writeFileSync(path.join(zdot, '.zshrc'), `PROMPT='${PROMPT} '\n`)
    return { ZDOTDIR: zdot, CLIMANAGER_HOME: path.join(home, 'clim') }
}
/** Nothing runs in it: its prompt is drawn — before that, «nothing runs» is also true of a shell about to run its start-up files. */
async function settled(page: Page, id: string): Promise<void> {
    await expect.poll(() => termText(page, id), { timeout: 30_000 }).toContain(PROMPT)
    await expect.poll(() => page.evaluate((sid) => window.api.hasRunningProcess(sid), id), { timeout: 30_000 }).toBe(false)
}

async function deleteFromSidebar(page: Page, id: string): Promise<void> {
    const row = page.locator(`[data-session-item="${id}"]`).first()
    await row.hover()
    await row.getByTitle('Delete session').click()
}

test('T313 ending a session with sessions under it asks about them (fb-1204b e2cc5193)', async () => {
    test.setTimeout(150_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t313-'))
    const p1 = path.join(home, 'one')
    const p2 = path.join(home, 'two')
    fs.mkdirSync(p1)
    fs.mkdirSync(p2)
    ctx = await launchAppWithWorkspaces(
        [
            { id: 'w-t313a', name: 'T313 one', path: p1, sessions: [
                { id: HOME, name: 'T313 home' },
                { id: LEAD, name: 'T313 lead' },
                { id: WORKER, name: 'T313 worker' },
                { id: HELPER, name: 'T313 helper' },
                { id: LEAD2, name: 'T313 lead two' },
                { id: KID2A, name: 'T313 kid 2a' },
                { id: LEAF, name: 'T313 leaf' }
            ] },
            { id: 'w-t313b', name: 'T313 two', path: p2, sessions: [
                { id: OTHER, name: 'T313 other project' },
                { id: KID2B, name: 'T313 kid 2b' }
            ] }
        ],
        {
            settings: { showSessionStatus: false },
            config: { sessionRelations: [
                { from: LEAD, to: WORKER, kind: 'opened', at: 1 },
                { from: WORKER, to: HELPER, kind: 'opened', at: 2 },
                { from: LEAD, to: OTHER, kind: 'opened', at: 3 },
                { from: LEAD2, to: KID2A, kind: 'opened', at: 4 },
                { from: LEAD2, to: KID2B, kind: 'manual', at: 5 }
            ] },
            env: shellEnv(home)
        }
    )
    const c = ctx
    const { app, page } = c
    await app.evaluate(({ dialog }) => {
        const g = globalThis as unknown as { __t313Boxes: unknown[]; __t313Answer: number }
        g.__t313Boxes = []
        g.__t313Answer = 1
        dialog.showMessageBox = (async (...args: unknown[]) => {
            const options = (args.length > 1 ? args[1] : args[0]) as Record<string, unknown>
            g.__t313Boxes.push({ title: options.title, message: options.message, detail: options.detail, buttons: options.buttons, defaultId: options.defaultId, cancelId: options.cancelId })
            return { response: g.__t313Answer, checkboxChecked: false }
        }) as unknown as typeof dialog.showMessageBox
    })
    await page.locator(`[data-session-item="${HOME}"]`).first().click()
    await settled(page, LEAD)
    if (SHOTS) {
        fs.mkdirSync(SHOTS, { recursive: true })
        await page.screenshot({ path: path.join(SHOTS, `${LABEL}-sidebar.png`) })
    }

    // Cancel: nothing ends. The question names the three under it and makes «this one only» the default.
    await answer(c, 0)
    await deleteFromSidebar(page, LEAD)
    await expect.poll(async () => (await boxes(c)).length).toBe(1)
    const asked = (await boxes(c))[0]
    expect(asked.title).toBe('End Session')
    expect(asked.message).toBe('End “T313 lead”?')
    expect(asked.buttons).toEqual(['Cancel', 'End This Only', 'End All 4'])
    expect(asked.defaultId).toBe(1)
    expect(asked.cancelId).toBe(0)
    expect(asked.detail).toContain('3 sessions sit under it:')
    for (const name of ['T313 worker', 'T313 helper', 'T313 other project']) expect(asked.detail).toContain(`• ${name}`)
    await page.waitForTimeout(400)
    expect(savedIds(c)).toEqual(expect.arrayContaining([LEAD, WORKER, HELPER, OTHER]))

    // End This Only: the lead goes, the sessions under it stay
    await answer(c, 1)
    await deleteFromSidebar(page, LEAD)
    await expect.poll(() => savedIds(c)).not.toContain(LEAD)
    expect(savedIds(c)).toEqual(expect.arrayContaining([WORKER, HELPER, OTHER]))
    await expect(page.locator(`[data-session-item="${WORKER}"]`)).toHaveCount(1)

    // ⌘W asks nothing else, but asks this: End All ends the hand-added child in the other project too
    await page.locator(`[data-session-item="${LEAD2}"]`).first().click()
    await expect(page.locator(`[data-session-tab="${LEAD2}"]`)).toHaveAttribute('data-active', 'true')
    await answer(c, 2)
    await page.keyboard.press('Meta+w')
    await expect.poll(async () => (await boxes(c)).length).toBe(3)
    expect((await boxes(c))[2].buttons).toEqual(['Cancel', 'End This Only', 'End All 3'])
    await expect.poll(() => savedIds(c).filter(id => [LEAD2, KID2A, KID2B].includes(id))).toEqual([])
    for (const id of [LEAD2, KID2A, KID2B]) await expect(page.locator(`[data-session-item="${id}"]`)).toHaveCount(0)
    // landed on a session that is still there, not on one that just ended
    const tabs = await page.locator('[data-session-tab][data-active="true"]').evaluateAll(els => els.map(el => el.getAttribute('data-session-tab')))
    expect(tabs.length).toBe(1)
    expect([LEAD2, KID2A, KID2B]).not.toContain(tabs[0])
    expect(savedIds(c)).toEqual(expect.arrayContaining([HOME, WORKER, HELPER, OTHER, LEAF]))

    // nothing under it and nothing running: no dialog, as before
    await settled(page, LEAF)
    await deleteFromSidebar(page, LEAF)
    await expect.poll(() => savedIds(c)).not.toContain(LEAF)
    expect((await boxes(c)).length).toBe(3)
})

// PR #291 review 1: with Show Worktrees off the Tree draws neither the worktree's session nor what hangs under it, so
// ending the lead asks nothing and ends the lead alone — the person never saw those as «under» it.
test('T313 sessions the sidebar hides are not «under» (Show Worktrees off)', async () => {
    test.setTimeout(120_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t313w-'))
    const main = path.join(home, 'main')
    const tree = path.join(home, 'main-worktrees', 'feature')
    fs.mkdirSync(main)
    fs.mkdirSync(tree, { recursive: true })
    const L = 't313w-lead'
    const W = 't313w-in-worktree'
    const C = 't313w-its-kid'
    ctx = await launchAppWithWorkspaces(
        [
            { id: 'w-t313w', name: 'T313 main', path: main, sessions: [{ id: HOME, name: 'T313 home' }, { id: L, name: 'T313 lead' }, { id: C, name: 'T313 kid' }] },
            { id: 'w-t313w-tree', name: 'feature', path: tree, parentWorkspaceId: 'w-t313w', branchName: 'feature', sessions: [{ id: W, name: 'T313 in worktree' }] }
        ],
        {
            settings: { showSessionStatus: false, showWorktrees: false },
            config: { sessionRelations: [{ from: L, to: W, kind: 'opened', at: 1 }, { from: W, to: C, kind: 'opened', at: 2 }] },
            env: shellEnv(home)
        }
    )
    const c = ctx
    const { app, page } = c
    await app.evaluate(({ dialog }) => {
        const g = globalThis as unknown as { __t313Boxes: unknown[] }
        g.__t313Boxes = []
        dialog.showMessageBox = (async (...args: unknown[]) => {
            g.__t313Boxes.push((args.length > 1 ? args[1] : args[0]) as unknown)
            return { response: 2, checkboxChecked: false }
        }) as unknown as typeof dialog.showMessageBox
    })
    await page.locator(`[data-session-item="${HOME}"]`).first().click()
    await expect(page.locator(`[data-session-item="${W}"]`)).toHaveCount(0)
    await settled(page, L)
    await deleteFromSidebar(page, L)
    await expect.poll(() => savedIds(c)).not.toContain(L)
    await page.waitForTimeout(400)
    expect((await boxes(c)).length).toBe(0)
    expect(savedIds(c)).toEqual(expect.arrayContaining([W, C]))
})
