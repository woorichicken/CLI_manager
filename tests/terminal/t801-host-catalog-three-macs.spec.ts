import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { sandbox } from './fixtures/fake-ssh-host'
import { launchAppWithWorkspaces, closeApp, chooseSidebarView, type LaunchResult } from './helpers'

/**
 * T801 — decision 0030 slice 5 (the person's upsert, 2026-12-22): three real apps. A lists only B, B lists only C (each
 * app's fake ssh reaches only the Mac it lists).
 *  ① C's session shows on A — through B — under «OTHER MACS», marked as known through another Mac;
 *  ② C goes off the network (its ssh fails; the app keeps running): A shows «Can't reach C · as of …» too;
 *  ③ C ends a session while off and comes back: the row leaves A, and the mark clears.
 * Fails on slice 1 (#453): A asks only B and never lists C.
 */

const SHOTS = process.env.T801_SHOTS
const LABEL = process.env.T801_LABEL ?? 'after'
/** An older build: the same three apps, A captured where ① looks, nothing asserted (for the before/after review). */
const BEFORE = process.env.T801_BEFORE === '1'

type Api = <T = any>(method: string, route: string, body?: unknown) => Promise<{ status: number; json: T }>

async function controlApi(home: string): Promise<Api> {
    const file = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const discovery = JSON.parse(fs.readFileSync(file, 'utf-8')) as { url: string; token: string }
    return async (method, route, body) => {
        const res = await fetch(discovery.url + route, {
            method,
            headers: { Authorization: `Bearer ${discovery.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't801' },
            body: body === undefined ? undefined : JSON.stringify(body)
        })
        const text = await res.text()
        return { status: res.status, json: text ? JSON.parse(text) : null }
    }
}

async function shot(page: LaunchResult['page'], name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `t801-${name}-${LABEL}.png`) })
}

test.describe('T801 a Mac this Mac does not list shows through one it does', () => {
    const apps: LaunchResult[] = []
    const temps: string[] = []
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }

    test.afterEach(async () => {
        for (const ctx of apps.splice(0)) await closeApp(ctx).catch(() => undefined)
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    })

    test('C through B on A; C off → «Can\'t reach» on A; C ends a session and returns → the row leaves A', async () => {
        test.setTimeout(420_000)
        const toB = sandbox({ tmux: false, apiForward: true })
        const toC = sandbox({ tmux: false, apiForward: true })
        temps.push(toB.root, toC.root)

        // C: a Mac only B lists; its two sessions are held by its app
        const cApi = path.join(toC.home, '.climanager')
        const c = await launchAppWithWorkspaces([{ id: 'ws-c', path: temp('climanager-t801-c-ws-'), name: 'C work', sessions: [] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: toC.home, CLIMANAGER_HOME: cApi, CLIMANAGER_TEST_MAC_NAME: 'Studio C', CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500' }
        })
        apps.push(c)
        const cCall = await controlApi(cApi)
        const kept = await cCall('POST', '/v1/sessions', { workspaceId: 'ws-c', name: 'C keeps running' })
        expect(kept.status, JSON.stringify(kept.json)).toBe(200)
        const ending = await cCall('POST', '/v1/sessions', { workspaceId: 'ws-c', name: 'C ends this one' })
        expect(ending.status, JSON.stringify(ending.json)).toBe(200)
        const keptId = kept.json.session.id as string
        const endingId = ending.json.session.id as string

        // B: lists C
        const bApi = path.join(toB.home, '.climanager')
        const b = await launchAppWithWorkspaces([{ id: 'ws-b', path: temp('climanager-t801-b-ws-'), name: 'B work', sessions: [] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: toB.home, CLIMANAGER_HOME: bApi, CLIMANAGER_TEST_SSH: path.join(toC.bin, 'ssh'), CLIMANAGER_TEST_MAC_NAME: 'Mini B', CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500' },
            config: { remoteHosts: [{ id: 'h-c', name: 'C', target: 'c-host', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
        apps.push(b)
        await controlApi(bApi)

        // A: lists only B
        const a = await launchAppWithWorkspaces([{ id: 'ws-a', path: temp('climanager-t801-a-ws-'), name: 'A work', sessions: [{ id: 'a-own', name: 'A own' }] }], {
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: temp('climanager-t801-a-home-'), CLIMANAGER_HOME: temp('climanager-t801-a-api-'), CLIMANAGER_TEST_SSH: path.join(toB.bin, 'ssh'), CLIMANAGER_TEST_MAC_NAME: 'Book A', CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500' },
            config: { remoteHosts: [{ id: 'h-b', name: 'B', target: 'b-host', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
        apps.push(a)
        await chooseSidebarView(a.page, 'list')

        if (BEFORE) {
            await a.page.waitForTimeout(30_000)
            await shot(a.page, 'through-b')
            return
        }

        // ① C's sessions on A, through B
        const section = a.page.locator('[data-sidebar-host-catalog]')
        const keptRow = section.locator(`[data-host-catalog-row="${keptId}"]`)
        await expect(keptRow).toBeVisible({ timeout: 60_000 })
        await expect(section.locator(`[data-host-catalog-row="${endingId}"]`)).toBeVisible()
        const cGroup = section.locator('[data-host-catalog-host][data-host-passed-on="true"]')
        await expect(cGroup).toHaveCount(1)
        await expect(cGroup).toContainText('Studio C')
        await keptRow.locator('button').first().click()
        await expect(keptRow.locator('[data-host-catalog-note]')).toContainText('through another Mac')
        await expect(cGroup.locator('[data-host-unreachable-label]')).toHaveCount(0)
        const store = JSON.parse(fs.readFileSync(path.join(a.userDataDir, 'host-catalog', 'store.json'), 'utf8'))
        expect(fs.statSync(path.join(a.userDataDir, 'host-catalog', 'store.json')).mode & 0o777).toBe(0o600)
        expect(store.store.rows.some((row: any) => row.id === keptId && typeof row.version === 'number' && row.owner !== store.store.me.id)).toBe(true)
        // A never asked C: its fake ssh reaches only B
        expect(fs.readFileSync(toB.log, 'utf8')).not.toContain('c-host')
        await shot(a.page, 'through-b')

        // ② C goes off the network (B cannot reach it); A shows it as of C's last answer
        const offAt = Date.now()
        fs.writeFileSync(path.join(toC.root, 'fail-hosts'), 'c-host\n')
        const label = cGroup.locator('[data-host-unreachable-label]')
        await expect(label).toContainText("Can't reach · as of", { timeout: 120_000 })
        const shownAfterMs = Date.now() - offAt
        await expect(keptRow).toBeVisible()
        await shot(a.page, 'c-off')

        // ③ C ends a session while off, then comes back: the row leaves A, the mark clears
        expect((await cCall('DELETE', `/v1/sessions/${endingId}`)).status).toBe(200)
        const backAt = Date.now()
        fs.rmSync(path.join(toC.root, 'fail-hosts'))
        await expect(section.locator(`[data-host-catalog-row="${endingId}"]`)).toHaveCount(0, { timeout: 60_000 })
        await expect(label).toHaveCount(0, { timeout: 60_000 })
        const clearedAfterMs = Date.now() - backAt
        await expect(keptRow).toBeVisible()
        await shot(a.page, 'c-back')
        console.log(`[T801] shown unreachable after ${shownAfterMs} ms · cleared after ${clearedAfterMs} ms`)
    })
})
