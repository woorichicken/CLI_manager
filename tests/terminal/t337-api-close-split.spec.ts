import { test, expect, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { chooseSidebarView, closeApp, launchAppWithWorkspaces, LaunchResult, resizeMainWindow } from './helpers'

/**
 * T337 — 58428d34 «분할 화면의 세션들이 Control API 로 모두 닫히면 빈 분할 틀만 남고 헤더 버튼이 사라짐» (found-defects
 * 10-03, its split half), in the app.
 *
 * Sessions put side by side (All sessions › pick › Side by side), then closed through the Control API
 * (`DELETE /v1/sessions/:id` — what `clim close`, a lead and a phone's End session use):
 *  - both of two, in one go (two closes in one tick — not judged from a stale layout): the single view comes back —
 *    «please select a terminal» and the full header (Settings);
 *  - one of two: the single view of the one left.
 * Judged in the DOM (the panes' terminals, the header's Settings button, the empty-view text). On origin/main the panes
 * stay as an empty split frame and the header keeps only the split row's icons.
 * T337_SHOTS=<folder> keeps `<T337_LABEL or after>-*.png` there before the checks.
 */

const LABEL = process.env.T337_LABEL ?? 'after'
const IDS = ['s-t337-a', 's-t337-b', 's-t337-c', 's-t337-d']

let ctx: LaunchResult | null = null
const dirs: string[] = []
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = null
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

async function shot(page: Page, name: string): Promise<void> {
    const out = process.env.T337_SHOTS
    if (!out) return
    fs.mkdirSync(out, { recursive: true })
    await page.waitForTimeout(400)
    await page.screenshot({ path: path.join(out, `${LABEL}-${name}.png`) })
}

/** sessions whose terminal is on screen */
async function onScreen(page: Page): Promise<string[]> {
    return page.evaluate((ids) => ids.filter((id) => {
        const el = document.querySelector<HTMLElement>(`[data-session-id="${id}"] .xterm`)
        return Boolean(el && el.checkVisibility({ visibilityProperty: true }) && el.getBoundingClientRect().width > 0)
    }), IDS)
}

async function sideBySide(page: Page, ids: string[]): Promise<void> {
    for (const id of ids) {
        await page.locator(`[data-testid="sidebar-all-sessions"] [data-session-item="${id}"]`).hover()
        await page.locator(`[data-session-select="${id}"]`).click()
    }
    await page.getByTestId('session-selection-split').click()
    await expect.poll(() => onScreen(page), { timeout: 10_000 }).toEqual(ids)
}

test('T337 58428d34: split panes closed through the Control API leave split view as the sidebar\'s Delete does', async () => {
    test.setTimeout(180_000)
    const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t337-ws-'))
    dirs.push(ws)
    const home = path.join(ws, '.clim')
    ctx = await launchAppWithWorkspaces(
        [{ id: 'ws-t337', name: 'T337WS', path: ws, sessions: IDS.map((id, i) => ({ id, name: `T337 ${'ABCD'[i]}` })) }],
        { settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 } }, env: { CLIMANAGER_HOME: home } }
    )
    const { app, page } = ctx
    await resizeMainWindow(app, 1200, 800)
    await page.waitForFunction((ids) => {
        const debug = (window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug
        return ids.every((id) => debug?.ids().includes(id))
    }, IDS, { timeout: 30_000 })
    const discovery = JSON.parse(fs.readFileSync(path.join(home, 'control-api.json'), 'utf8')) as { url: string; token: string }
    const close = async (id: string): Promise<void> => {
        const res = await fetch(`${discovery.url}/v1/sessions/${id}`, { method: 'DELETE', headers: { Authorization: `Bearer ${discovery.token}`, 'X-Client-Name': 't337' } })
        expect(res.status).toBe(200)
    }
    const settingsButton = page.locator('[title^="Settings"]')
    await chooseSidebarView(page, 'list')

    // two side by side, both closed in one go
    await sideBySide(page, [IDS[0], IDS[1]])
    await Promise.all([close(IDS[0]), close(IDS[1])])
    await expect(page.locator(`[data-session-item="${IDS[1]}"]`)).toHaveCount(0, { timeout: 10_000 })
    await shot(page, '58428d34-split2-closed')
    await expect(page.getByText('please select a terminal')).toBeVisible({ timeout: 5_000 })
    await expect(settingsButton.first()).toBeVisible()
    expect(await onScreen(page)).toEqual([])

    // two again, one closed
    await sideBySide(page, [IDS[2], IDS[3]])
    await close(IDS[3])
    await expect(page.locator(`[data-session-item="${IDS[3]}"]`)).toHaveCount(0, { timeout: 10_000 })
    // the one left is shown on its own, with the full header
    await expect.poll(() => onScreen(page), { timeout: 5_000 }).toEqual([IDS[2]])
    await expect(settingsButton.first()).toBeVisible()
})
