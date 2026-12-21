import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { launchAppWithWorkspaces, closeApp, LaunchResult } from './helpers'

/**
 * T474 — the built app starts the Control API without anyone turning it on.
 * The saved setting names only `port: 0` (the real default port 47821 may be held by the
 * app the person is using); `enabled` is left out, so the default decides.
 */
test.describe('T474 Control API default on', () => {
    let ctx: LaunchResult | undefined
    const tempDirs: string[] = []

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    const workspace = (folder: string) => [{ id: 'ws-t474', name: 'T474', path: folder, sessions: [{ id: 's-t474', name: 'T474SESS' }] }]

    test('no enabled saved → the app listens and writes the owner-only discovery file', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t474-home-'))
        tempDirs.push(home)
        ctx = await launchAppWithWorkspaces(workspace(home), { settings: { controlApi: { port: 0 } }, env: { CLIMANAGER_HOME: home } })

        const discoveryPath = path.join(home, 'control-api.json')
        await expect.poll(() => fs.existsSync(discoveryPath), { timeout: 15_000 }).toBe(true)
        expect(fs.statSync(discoveryPath).mode & 0o777).toBe(0o600)
        const { url, token } = JSON.parse(fs.readFileSync(discoveryPath, 'utf-8')) as { url: string; token: string }
        const health = await fetch(`${url}/v1/health`, { headers: { Authorization: `Bearer ${token}` } })
        expect(health.status).toBe(200)
        expect((await fetch(`${url}/v1/health`)).status).toBe(401)
    })

    test('a saved enabled:false keeps it down', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t474-off-'))
        tempDirs.push(home)
        ctx = await launchAppWithWorkspaces(workspace(home), { settings: { controlApi: { enabled: false, port: 0 } }, env: { CLIMANAGER_HOME: home } })
        await ctx.page.waitForTimeout(3_000)
        expect(fs.existsSync(path.join(home, 'control-api.json'))).toBe(false)
    })
})
