import { _electron as electron, expect, test, type Page } from '@playwright/test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer, type AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { withTwoMacs } from './fixtures/two-macs'
import { APP_ROOT, chooseSidebarView, openMapAround, resizeMainWindow } from './helpers'
import { openPhone, tailscaleStatus } from './opencode-gold/phone'
import { rowsStandStill } from './fixtures/phone-rows'

test('T2034 the owner alone knows the parent in Tree, All, Around and Related', async () => {
    const server = createServer()
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo
    await new Promise<void>(resolve => server.close(() => resolve()))
    const root = mkdtempSync(join(tmpdir(), 't2034-'))
    const parent = 'project-lead'
    const first = 'planning'
    const seed = (id: string, remote?: object) => ({
        workspaces: [{ id, name: remote ? 'Mini work' : 'MacBook work', path: root, createdAt: 1, sessions: [
            ...(remote ? [] : [{ id: first, name: 'Planning', type: 'regular', cwd: root, createdAt: 1 }]),
            { id: parent, name: 'Project lead', role: 'lead', type: 'regular', cwd: root, createdAt: 1, remote }
        ] }]
    })
    const capture = async (page: Page, name: string) => {
        if (process.env.T2034_SHOTS) await page.screenshot({ path: join(process.env.T2034_SHOTS, name + '.png'), animations: 'disabled', scale: 'css' })
    }
    try {
        await withTwoMacs(undefined, async ({ mac, macCall, macSession: sibling, miniCall, miniSession: child }) => {
            const { page } = mac
            expect((await miniCall('POST', `/v1/sessions/${parent}/relations`, { child })).json.added).toBe(true)
            await expect.poll(async () => page.evaluate(async id => (await window.api.retryHostCatalog()).hosts
                .find(h => h.sessionIds.includes(id))?.placed.find(p => p.id === id)?.under, child), { timeout: 30_000 }).toBe(parent)
            const local = () => JSON.parse(readFileSync(join(mac.userDataDir, 'config.json'), 'utf8')).sessionRelations ?? []
            expect(local()).toEqual([])
            const desktop = async (name: string) => {
                if (!process.env.T2034_SHOTS) return
                for (const width of [900, 1280]) {
                    await resizeMainWindow(mac.app, width, 800)
                    await page.mouse.move(2, 2)
                    await capture(page, `mac-${name}-${width}`)
                }
            }
            await chooseSidebarView(page, 'tree')
            const row = page.getByTestId('sidebar-session-tree').locator(`[data-session-item="${child}"]`)
            await expect(row).toBeVisible()
            await desktop('tree')
            expect.soft(await row.getAttribute('data-tree-depth'), 'Mac Tree').toBe('1')
            const catalog = (await macCall('GET', '/v1/sessions?scope=all&view=catalog')).json
            expect(catalog.find((r: { id: string }) => r.id === parent)).toMatchObject({ openedBy: null })
            const ids = catalog.map((r: { id: string }) => r.id)
            expect(ids).not.toContain(child)
            expect(ids.filter((id: string) => id === first || id === parent)).toEqual([first, parent])
            await mac.app.evaluate(({ ipcMain }) => {
                ipcMain.removeHandler('terminal-has-running-process')
                ipcMain.handle('terminal-has-running-process', () => true)
                ipcMain.removeHandler('show-message-box')
                ipcMain.handle('show-message-box', (_, options) => {
                    Object.assign(globalThis, { endButtons: options.buttons })
                    return { response: 0 }
                })
            })
            const lead = page.locator(`[data-session-item="${parent}"]`).first()
            await lead.hover()
            await lead.getByTitle('Delete session').click()
            await expect.poll(() => mac.app.evaluate(() => Reflect.get(globalThis, 'endButtons'))).toEqual(['Cancel', 'Terminate'])

            const tab = async (name: string) => {
                await page.getByTestId('sidebar-view-menu').click()
                await page.getByTestId('sidebar-view-menu-list').locator(`[data-view-tab="${name}"]`).click()
            }
            const work = async (linked: boolean) => {
                await tab('board')
                for (const view of ['tree', 'teams']) {
                    const button = page.locator(`button[data-work-view="${view}"]`)
                    await button.click()
                    await expect(button).toHaveAttribute('aria-pressed', 'true')
                    const card = `[data-board-card="${child}"]`
                    await expect(page.locator(card)).toBeVisible()
                    if (linked) await desktop('work-' + view)
                    const group = view === 'tree' ? `[data-work-branch="session:${parent}"]` : `[data-work-team="${parent}"]`
                    expect.soft(await page.locator(group + ' ' + card).count(), 'Work ' + view).toBe(linked ? 1 : 0)
                }
            }
            await page.evaluate(id => window.api.setSessionLabels(id, { role: 'talk' }), child)
            await expect(row).toHaveAttribute('data-work-role', 'talk')
            await work(true)
            await tab('map')
            const node = page.locator(`[data-map-node="${child}"]`)
            await expect(node).toBeVisible()
            await desktop('all')
            expect.soft(await page.locator(`[data-map-edge="${parent}>${child}"]`).count(), 'Mac All').toBe(1)
            await node.dblclick()
            await expect(page.locator('[data-map-scope]')).toHaveAttribute('data-map-scope', 'around')
            await desktop('around')
            expect.soft(await page.locator(`[data-map-node="${parent}"]`).count(), 'Mac Around').toBe(1)

            const { phone, tap } = await openPhone(mac.app, port)
            const item = phone.locator(`[data-testid="phone-session-row"][data-session-id="${child}"]`)
            await expect(item).toBeVisible({ timeout: 15_000 })
            await tap(phone.getByTestId('phone-tab-tree'))
            await expect(phone.getByTestId('phone-tab-tree')).toHaveAttribute('aria-current', 'page')
            await capture(phone, 'phone-tree')
            expect.soft(await item.evaluate(el => el.closest('[data-tree-depth]')?.getAttribute('data-tree-depth')), 'Phone Tree').toBe('1')
            await rowsStandStill(phone)
            await tap(item)
            await expect(phone.getByTestId('phone-session')).toHaveAttribute('data-session-id', child)
            await tap(phone.getByTestId('phone-tab-map'))
            const pill = (id: string) => phone.locator(`[data-testid="phone-map-node"][data-session-id="${id}"]`)
            await expect(pill(child)).toHaveAttribute('data-role', 'center')
            await capture(phone, 'phone-around')
            expect.soft(await pill(parent).and(phone.locator('[data-role="above"]')).count(), 'Phone Around').toBe(1)
            await tap(phone.getByTestId('phone-map-mode-all'))
            await expect(pill(child)).toHaveAttribute('data-role', 'tree')
            await capture(phone, 'phone-all')
            expect.soft(await phone.locator('.phone-map-edges path').getAttribute('d'), 'Phone All').toBeTruthy()
            await tap(phone.getByTestId('phone-map-close'))
            await tap(phone.getByTestId('phone-session-more'))
            await tap(phone.getByTestId('phone-related-button'))
            await expect(phone.getByTestId('phone-related-self').or(phone.getByTestId('phone-related-empty'))).toBeVisible()
            await capture(phone, 'phone-related')
            expect.soft(await phone.locator(`[data-related-row="${parent}"]`).count(), 'Phone Related').toBe(1)
            expect(local()).toEqual([])

            await tap(phone.getByTestId('phone-related-close'))
            expect(await page.evaluate(id => window.api.removeSessionRelation(id, 'absent'), child)).toBe(false)
            expect(local()).toEqual([])
            await page.locator('[data-map-view-option="list"]').click()
            await page.locator(`[data-related-remove="${parent}"]`).click()
            const marker = [{ from: parent, to: child, dismissed: true }]
            await expect.poll(local).toMatchObject(marker)
            await expect(page.locator('[data-related-empty]')).toBeVisible()
            await page.locator('[data-map-view-option="map"]').click()
            await expect(node).toBeVisible()
            await expect(page.locator(`[data-map-node="${parent}"]`)).toHaveCount(0)
            await page.locator('[data-map-scope-all]').click()
            await expect(page.locator(`[data-map-node="${parent}"]`)).toBeVisible()
            await expect(page.locator('[data-map-edge]')).toHaveCount(0)
            await expect(row).not.toHaveAttribute('data-tree-depth', '1')
            await work(false)
            const blocked = await macCall('POST', `/v1/sessions/${parent}/relations`, { child })
            expect(blocked.status).toBe(409)
            expect(blocked.json.error.code).toBe('removed_by_user')
            await tap(phone.getByTestId('phone-session-more'))
            await tap(phone.getByTestId('phone-related-button'))
            await expect(phone.getByTestId('phone-related-empty')).toBeVisible()
            await tap(phone.getByTestId('phone-related-close'))
            await tap(phone.getByTestId('phone-tab-map'))
            await tap(phone.getByTestId('phone-map-mode-around'))
            await expect(pill(child)).toHaveAttribute('data-role', 'center')
            await expect(pill(parent)).toHaveCount(0)
            await tap(phone.getByTestId('phone-map-mode-all'))
            await expect(pill(child)).toHaveAttribute('data-role', 'tree')
            await expect(phone.locator('.phone-map-edges path')).toHaveAttribute('d', '')
            await tap(phone.getByTestId('phone-map-close'))
            await tap(phone.getByTestId('phone-tab-tree'))
            await expect(item).toBeVisible()
            await expect.poll(() => item.evaluate(el => el.closest('[data-tree-depth]')?.getAttribute('data-tree-depth'))).toBe('0')
            await phone.close()

            const env = await mac.app.evaluate(() => Object.fromEntries(['HOME', 'CLIMANAGER_HOME', 'CLIMANAGER_TEST_MAC_NAME',
                'CLIMANAGER_TEST_SSH', 'CLIMANAGER_TEST_REMOTE_BRIDGE', 'CLIMANGER_TEST_USERDATA', 'CLIMANGER_TEST_HEADLESS',
                'CLIMANAGER_PHONE_TAILSCALE_STATUS'].map(key => [key, process.env[key]])))
            await mac.app.close()
            const again = await electron.launch({ args: [join(APP_ROOT, 'out/main/index.js')], env: { ...process.env, ...env } as Record<string, string> })
            try {
                const next = await again.firstWindow()
                await chooseSidebarView(next, 'tree')
                await expect.poll(() => next.evaluate(async id => (await window.api.retryHostCatalog()).hosts
                    .find(h => h.sessionIds.includes(id))?.placed.find(p => p.id === id)?.under, child), { timeout: 30_000 }).toBe(parent)
                const session = (id: string) => next.getByTestId('sidebar-all-sessions').locator(`[data-session-item="${id}"]`)
                await expect(session(child)).toBeVisible()
                await expect(session(child)).not.toHaveAttribute('data-tree-depth', '1')
                expect(local()).toMatchObject(marker)
                const from = (await session(child).boundingBox())!
                const to = (await session(parent).boundingBox())!
                await next.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
                await next.mouse.down()
                await next.mouse.move(from.x + from.width / 2 + 6, from.y + from.height / 2 + 6, { steps: 3 })
                await next.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 })
                await expect(next.locator(`[data-session-relate-target="${parent}"]`)).toBeVisible()
                await next.mouse.up()
                await expect.poll(local).toEqual([expect.objectContaining({ from: parent, to: child, kind: 'manual' })])
                await expect(session(child)).toHaveAttribute('data-tree-depth', '1')
                await next.evaluate(async ([above, from, to]) => {
                    await window.api.addSessionRelation(from, to)
                    await window.api.addSessionRelation(above, from)
                }, [first, parent, sibling])
                await openMapAround(next, child, 'menu')
                const before = local()
                for (const id of [sibling, first]) await next.locator(`[data-related-remove="${id}"]`).click()
                await next.evaluate(() => window.api.getSessionRelations())
                expect(local()).toEqual(before)
            } finally {
                await again.close()
            }
        }, {
            mini: seed('ws-mini', { host: 'viewer.invalid', via: 'daemon', hostOwned: true }),
            mac: seed('ws-mac'),
            macSettings: { phone: { enabled: true, port }, showHomeWorkspace: false },
            macEnv: { CLIMANAGER_PHONE_TAILSCALE_STATUS: tailscaleStatus(root) }
        })
    } finally {
        rmSync(root, { recursive: true, force: true })
    }
})
