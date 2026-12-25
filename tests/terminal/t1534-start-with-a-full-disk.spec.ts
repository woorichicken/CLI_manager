import { test, expect, _electron as electron, type ElectronApplication } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { APP_ROOT, closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T1534 — the disk is full as the app starts, and a request in the inbox was read more than a week ago: the window opens,
 * and the request goes at the next start that can save. `fixtures/full-disk.cjs` refuses the app's writes of config.json.
 */

const SESSION = 't1534-shop'
const EIGHT_DAYS_MS = 8 * 24 * 60 * 60 * 1000

let ctx: LaunchResult | null = null
let relaunched: ElectronApplication | null = null
test.afterEach(async () => {
    await relaunched?.close().catch(() => undefined)
    relaunched = null
    if (ctx) await closeApp(ctx)
    ctx = null
})

test('T1534 the disk is full and the inbox has a request read long ago: the window opens, and the next start tidies it up', async () => {
    test.setTimeout(150_000)
    const now = Date.now()
    const request = { id: 'r-1', sessionId: SESSION, kind: 'question', text: 'Which colour?', at: now, createdAt: now, readAt: now, client: 't1534' }
    ctx = await launchAppWithWorkspaces([{ id: 'w-t1534', name: 'Shop', sessions: [{ id: SESSION, name: 'Checkout page' }] }], { config: { inbox: [request] } })
    const { userDataDir } = ctx
    const file = path.join(userDataDir, 'config.json')
    const inbox = (): Array<{ id: string }> => JSON.parse(fs.readFileSync(file, 'utf8')).inbox
    expect(inbox().map(({ id }) => id)).toEqual(['r-1'])
    await ctx.app.close()

    const long = now - EIGHT_DAYS_MS
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), inbox: [{ ...request, at: long, createdAt: long, readAt: long }] }))
    const full = path.join(userDataDir, 'disk-is-full')
    fs.writeFileSync(full, '')
    const start = async (): Promise<void> => {
        relaunched = await electron.launch({
            args: ['-r', path.join(__dirname, 'fixtures/full-disk.cjs'), path.join(APP_ROOT, 'out/main/index.js')],
            env: { ...process.env, FULL_DISK_WHILE: full, CLIMANGER_TEST_USERDATA: userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1' } as Record<string, string>
        })
        const page = await relaunched.firstWindow({ timeout: 30_000 })
        await expect(page.locator(`[data-session-item="${SESSION}"]`).first()).toBeVisible({ timeout: 30_000 })
    }

    await start()
    expect(inbox().map(({ id }) => id)).toEqual(['r-1'])
    fs.rmSync(full)
    await relaunched!.close()
    await start()
    expect(inbox()).toEqual([])
})
