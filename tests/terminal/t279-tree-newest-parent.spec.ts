import { test, expect, type Locator, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow, type LaunchResult } from './helpers'
import type { SessionRelation } from '../../src/shared/types'

/**
 * T279 — one parent per session, the app (report a1ff94af, 2026-12-04). The seed is this Mac's shape that day: an old
 * chief first reached three leads (connected 11-17); the chief that leads now reached two of them later and a fourth
 * (12-01 · 12-04); the leads opened their workers; a sibling typed into one worker afterwards. The old chief comes
 * first in the sidebar — the order that used to hang every lead under it.
 *
 * - Sidebar Tree: the chief now holds contest · events · content, the old chief only the CLI lead; the worker stays
 *   under the lead that opened it.
 * - Board (lead group): the chief row is the chief now, with the contest and events lanes and content as its direct card.
 * - Dropping the worker on the sibling whose pair lost to the opener (real mouse) moves it there: the pair is stored
 *   as hand-added (config.json `manual`), and the row sits under the sibling.
 *
 * T279_SHOTS=<dir> + T279_LABEL save the Board and the sidebar Tree at 1280 before any check.
 */

const ids = {
    oldChief: 't279-oldc-4000-8000-000000000001',
    chief: 't279-chie-4000-8000-000000000002',
    cliLead: 't279-clil-4000-8000-000000000003',
    contestLead: 't279-cntl-4000-8000-000000000004',
    contentLead: 't279-cnte-4000-8000-000000000005',
    eventLead: 't279-evtl-4000-8000-000000000006',
    cliWorker: 't279-cliw-4000-8000-000000000007',
    contestWorker: 't279-cntw-4000-8000-000000000008',
    eventWeb: 't279-evtw-4000-8000-000000000009',
    eventInsta: 't279-evti-4000-8000-00000000000a'
}
const NAMES: Record<string, string> = {
    [ids.oldChief]: 'T279 old chief',
    [ids.chief]: 'T279 chief now',
    [ids.cliLead]: 'T279 CLI lead',
    [ids.contestLead]: 'T279 contest lead',
    [ids.contentLead]: 'T279 content lead',
    [ids.eventLead]: 'T279 events lead',
    [ids.cliWorker]: 'T279 CLI worker',
    [ids.contestWorker]: 'T279 contest worker',
    [ids.eventWeb]: 'T279 events web',
    [ids.eventInsta]: 'T279 events insta'
}
const NOV17 = Date.UTC(2026, 10, 17)
const DEC1 = Date.UTC(2026, 11, 1)
const DEC4 = Date.UTC(2026, 11, 4)
const rel = (from: string, to: string, kind: SessionRelation['kind'], at: number): SessionRelation => ({ from, to, kind, at })
const RELATIONS: SessionRelation[] = [
    rel(ids.oldChief, ids.cliLead, 'connected', NOV17),
    rel(ids.oldChief, ids.contestLead, 'connected', NOV17),
    rel(ids.oldChief, ids.contentLead, 'connected', NOV17),
    rel(ids.chief, ids.contestLead, 'connected', DEC1),
    rel(ids.chief, ids.eventLead, 'connected', DEC1),
    rel(ids.chief, ids.contentLead, 'connected', DEC4),
    rel(ids.cliLead, ids.cliWorker, 'opened', DEC1),
    rel(ids.contestLead, ids.contestWorker, 'opened', DEC1),
    rel(ids.eventLead, ids.eventWeb, 'opened', DEC1),
    rel(ids.eventLead, ids.eventInsta, 'opened', DEC1),
    rel(ids.eventWeb, ids.eventInsta, 'connected', DEC4)
]
const LABEL = process.env.T279_LABEL ?? 'after'

let ctx: LaunchResult | undefined
const temps: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const row = (page: Page, id: string): Locator => page.locator(`[data-testid="sidebar-all-sessions"] [data-session-item="${id}"]`)
async function treeRows(page: Page): Promise<string[]> {
    // a root carries no depth (T63)
    return page.locator('[data-testid="session-tree-rows"] [data-session-item]').evaluateAll(
        els => els.map(el => `${el.getAttribute('data-session-item')}@${el.getAttribute('data-tree-depth') ?? 0}`))
}
const name = (entry: string): string => {
    const [id, depth] = entry.split('@')
    return `${NAMES[id] ?? id}@${depth}`
}

async function shot(page: Page, file: string): Promise<void> {
    const dir = process.env.T279_SHOTS
    if (!dir) return
    fs.mkdirSync(dir, { recursive: true })
    await page.waitForTimeout(600)
    await page.screenshot({ path: path.join(dir, `${file}-${LABEL}.png`) })
}

test('T279 the chief that leads now is the parent; Board and Tree agree; a drop on a pair that lost moves the row', async () => {
    test.setTimeout(150_000)
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t279-ws-'))
    temps.push(folder)
    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t279', name: 'T279 project', path: folder, sessions: Object.values(ids).map(id => ({ id, name: NAMES[id] })) }],
        { settings: { showHomeWorkspace: false }, config: { sessionRelations: RELATIONS } }
    )
    const { app, page, userDataDir } = ctx
    await resizeMainWindow(app, 1280, 800)
    await chooseSidebarView(page, 'tree')
    await expect(row(page, ids.eventInsta)).toBeVisible({ timeout: 15_000 })
    await shot(page, 'tree-1280')

    // Board, grouped by lead
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="board"]').click()
    const board = page.locator('[data-board-page], [data-board-group]').first()
    await expect(page.locator('[data-board-chief]').first()).toBeVisible({ timeout: 15_000 })
    await shot(page, 'board-1280')

    // ---- the checks
    expect((await treeRows(page)).map(name)).toEqual([
        'T279 old chief@0', 'T279 CLI lead@1', 'T279 CLI worker@2',
        'T279 chief now@0', 'T279 contest lead@1', 'T279 contest worker@2',
        'T279 events lead@1', 'T279 events web@2', 'T279 events insta@2', 'T279 content lead@1'
    ])
    expect(await page.locator('[data-board-chief]').evaluateAll(els => els.map(el => el.getAttribute('data-board-chief'))))
        .toEqual([ids.oldChief, ids.chief])
    expect(await page.locator('[data-board-lane]:not([data-board-lane="direct"])').evaluateAll(els => els.map(el => el.getAttribute('data-board-lane'))))
        .toEqual([ids.cliLead, ids.contestLead, ids.eventLead])
    await expect(page.locator(`[data-board-direct="${ids.chief}"]`)).toContainText('T279 content lead')
    await expect(board).toBeVisible()
    await page.keyboard.press('Meta+W')

    // Drop the insta worker on the web worker: their pair is stored (connected) but lost to the opener — the
    // drop makes it a hand-added pair, which wins
    const from = (await row(page, ids.eventInsta).boundingBox())!
    const to = (await row(page, ids.eventWeb).boundingBox())!
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + from.width / 2 + 6, from.y + from.height / 2 + 6, { steps: 3 })
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 })
    await page.mouse.up()
    await expect(page.getByText('T279 events insta is now under T279 events web')).toBeVisible({ timeout: 10_000 })
    const stored = (): SessionRelation | undefined =>
        (JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).sessionRelations as SessionRelation[])
            .find(r => r.from === ids.eventWeb && r.to === ids.eventInsta && !r.dismissed)
    await expect.poll(() => stored()?.kind).toBe('manual')
    await expect.poll(async () => (await treeRows(page)).map(name).slice(6, 9))
        .toEqual(['T279 events lead@1', 'T279 events web@2', 'T279 events insta@3'])
    expect(ctx.pageErrors).toEqual([])
})
