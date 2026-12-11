import { test, expect, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, LaunchResult } from './helpers'

/**
 * T463 — 「1->2->3일때, 2를 지우면 1->3이 되어야하는데, 그게 아니라, 부모 세션이 없어짐」 (fb-1212 39d95d19), in the app.
 *
 * Three ways to close the middle of a chain, each ending in the same `SessionRelations.forget`: the sidebar's Delete,
 * the Control API's close, and deleting the workspace the middle sits in (its parent and child in another one). Each
 * time the child hangs under the parent on disk (config.json) and in the sidebar Tree (depth 1 under it, not «Not in a
 * tree»). Handing over (`DELETE …?handTo=`) does not bridge: the child goes to the heir only.
 * Fails on the code before this change: the child lost its parent each time.
 * `T463_SHOTS=<dir>` leaves `<T463_LABEL>-map-1-before-close.png` and `-map-2-after-close.png` (the Map, the sidebar Tree
 * beside it); `T463_BEFORE=1` (with T463_SHOTS, on the build before) takes them and stops.
 */

const SHOTS = process.env.T463_SHOTS
const LABEL = process.env.T463_LABEL ?? 'after'
const BEFORE_ONLY = process.env.T463_BEFORE === '1'

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.waitForTimeout(800)
    await page.screenshot({ path: path.join(SHOTS, `${LABEL}-${name}.png`) })
}

async function openMap(page: Page): Promise<void> {
    await page.getByTestId('sidebar-view-menu').click()
    await page.getByTestId('sidebar-view-menu-list').locator('[data-view-tab="map"]').click()
    await page.locator('[data-map-page] [data-map-node="t463-one"]').waitFor()
}

type Stored = { from: string; to: string; kind: string; at: number; dismissed?: boolean; anchor?: unknown }

let ctx: LaunchResult | null = null
const dirs: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const made of dirs.splice(0)) fs.rmSync(made, { recursive: true, force: true })
})

const disk = (c: LaunchResult): Stored[] =>
    (JSON.parse(fs.readFileSync(path.join(c.userDataDir, 'config.json'), 'utf8')).sessionRelations ?? []) as Stored[]
const pairs = (c: LaunchResult): string[] => disk(c).filter(r => !r.dismissed).map(r => `${r.from}>${r.to}`).sort()
const savedIds = (c: LaunchResult): string[] =>
    (JSON.parse(fs.readFileSync(path.join(c.userDataDir, 'config.json'), 'utf8')).workspaces as Array<{ sessions: Array<{ id: string }> }>)
        .flatMap(w => w.sessions.map(s => s.id))
const treeRow = (page: Page, id: string) => page.locator(`[data-testid="session-tree-rows"] [data-session-item="${id}"]`).first()

test('T463 closing the middle of a chain hangs the rest on the parent (fb-1212 39d95d19)', async () => {
    test.setTimeout(150_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t463-'))
    dirs.push(home)
    const pa = path.join(home, 'a')
    const pb = path.join(home, 'b')
    fs.mkdirSync(pa)
    fs.mkdirSync(pb)
    ctx = await launchAppWithWorkspaces(
        [
            { id: 'w-t463a', name: 'T463 a', path: pa, sessions: [
                { id: 't463-one', name: 'T463 one' },
                { id: 't463-two', name: 'T463 two' },
                { id: 't463-three', name: 'T463 three' },
                { id: 't463-lead', name: 'T463 lead' },
                { id: 't463-mid', name: 'T463 mid' },
                { id: 't463-kid', name: 'T463 kid' },
                { id: 't463-heir', name: 'T463 heir' },
                { id: 't463-top', name: 'T463 top' },
                { id: 't463-leaf', name: 'T463 leaf' },
                { id: 't463-top2', name: 'T463 top two' },
                { id: 't463-hmid', name: 'T463 handed' },
                { id: 't463-hkid', name: 'T463 handed kid' }
            ] },
            { id: 'w-t463b', name: 'T463 b', path: pb, sessions: [{ id: 't463-between', name: 'T463 between' }] }
        ],
        {
            settings: { showSessionStatus: false, showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } },
            env: { CLIMANAGER_HOME: path.join(home, 'clim') },
            config: { sessionRelations: [
                { from: 't463-one', to: 't463-two', kind: 'opened', at: 1 },
                { from: 't463-two', to: 't463-three', kind: 'opened', at: 2 },
                { from: 't463-lead', to: 't463-mid', kind: 'opened', at: 3 },
                { from: 't463-mid', to: 't463-kid', kind: 'manual', at: 4 },
                { from: 't463-top', to: 't463-between', kind: 'opened', at: 5 },
                { from: 't463-between', to: 't463-leaf', kind: 'opened', at: 6 },
                { from: 't463-top2', to: 't463-hmid', kind: 'opened', at: 7 },
                { from: 't463-hmid', to: 't463-hkid', kind: 'opened', at: 8 }
            ] }
        }
    )
    const c = ctx
    const { app, page } = c
    // a session with a running shell asks before it ends: answer «Terminate»
    await app.evaluate(({ dialog }) => {
        dialog.showMessageBox = (async (...args: unknown[]) => {
            const options = (args.length > 1 ? args[1] : args[0]) as { buttons?: string[] }
            const end = (options.buttons ?? []).findIndex(b => /Terminate|End This Only/.test(b))
            return { response: end < 0 ? 1 : end, checkboxChecked: false }
        }) as unknown as typeof dialog.showMessageBox
    })
    await chooseSidebarView(page, 'tree')
    await expect(treeRow(page, 't463-three')).toHaveAttribute('data-tree-depth', '2')
    await openMap(page)
    await shot(page, 'map-1-before-close')

    // ① the sidebar's Delete on the middle one
    const row = treeRow(page, 't463-two')
    await row.hover()
    await row.getByTitle('Delete session').click()
    await expect.poll(() => savedIds(c)).not.toContain('t463-two')
    if (BEFORE_ONLY) {
        await openMap(page)
        await shot(page, 'map-2-after-close')
        return
    }
    await expect.poll(() => pairs(c)).toContain('t463-one>t463-three')
    const moved = disk(c).find(r => r.from === 't463-one' && r.to === 't463-three')
    expect(moved).toEqual({ from: 't463-one', to: 't463-three', kind: 'opened', at: 2 })
    await expect(treeRow(page, 't463-three')).toHaveAttribute('data-tree-depth', '1')
    // the Map draws the line the report asked for: one → three, three a column right of one
    await openMap(page)
    await expect(page.locator('[data-map-page] [data-map-edge="t463-one>t463-three"]')).toHaveCount(1)
    const x = async (id: string): Promise<number> => (await page.locator(`[data-map-page] [data-map-node="${id}"]`).boundingBox())!.x
    expect(await x('t463-three')).toBeGreaterThan(await x('t463-one'))
    await shot(page, 'map-2-after-close')

    // ② the Control API's close
    const discoveryPath = path.join(home, 'clim', 'control-api.json')
    await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(discoveryPath, 'utf8')) as { url: string; token: string }
    const api = async (method: string, route: string): Promise<number> =>
        (await fetch(discovery.url + route, { method, headers: { Authorization: `Bearer ${discovery.token}`, 'X-Client-Name': 't463' } })).status
    expect(await api('DELETE', '/v1/sessions/t463-mid')).toBe(200)
    await expect.poll(() => pairs(c)).toContain('t463-lead>t463-kid')
    expect(disk(c).find(r => r.from === 't463-lead' && r.to === 't463-kid')?.kind).toBe('manual')
    await expect(treeRow(page, 't463-kid')).toHaveAttribute('data-tree-depth', '1')

    // handing over moves nothing up: the heir takes the place, above and below
    expect(await api('DELETE', '/v1/sessions/t463-hmid?handTo=t463-heir')).toBe(200)
    await expect.poll(() => pairs(c)).toEqual(expect.arrayContaining(['t463-top2>t463-heir', 't463-heir>t463-hkid']))
    expect(pairs(c)).not.toContain('t463-top2>t463-hkid')

    // ③ deleting the workspace the middle sits in; its parent and child live in another one
    expect(await page.evaluate(() => window.api.removeWorkspace('w-t463b', false))).toBe(true)
    await expect.poll(() => pairs(c)).toContain('t463-top>t463-leaf')
    expect(pairs(c).filter(p => p.includes('t463-between'))).toEqual([])

    // no pair names a closed session
    const alive = new Set(savedIds(c))
    expect(disk(c).filter(r => !alive.has(r.from) || !alive.has(r.to))).toEqual([])
})
