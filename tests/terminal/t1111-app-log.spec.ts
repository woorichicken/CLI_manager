import { expect, test } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T1111 — the app's own log in the app (decision 0039): on without being asked, in userData/app-log, with no word that
 * was typed or printed. T1110 has the units.
 */

const SAID = 'canary-머리글-9137'
const SESSION = '11110000-aaaa-4bbb-8ccc-ddddeeeeffff'
const SHOTS = process.env.T1111_SHOTS

const logDir = (ctx: LaunchResult): string => path.join(ctx.userDataDir, 'app-log')
const text = (dir: string): string => (fs.existsSync(dir) ? fs.readdirSync(dir).map((name) => fs.readFileSync(path.join(dir, name), 'utf8')).join('') : '')
const lines = (dir: string): Record<string, unknown>[] => text(dir).split('\n').filter(Boolean).map((line) => JSON.parse(line))
const events = (dir: string): unknown[] => lines(dir).map((line) => line.event)

let ctx: LaunchResult | undefined
let home: string
test.beforeEach(() => { home = fs.mkdtempSync(path.join(os.tmpdir(), 't1111-')) })
test.afterEach(async () => {
    if (ctx) await closeApp(ctx)
    ctx = undefined
    fs.rmSync(home, { recursive: true, force: true })
})

const launch = (settings: Record<string, unknown> = {}): Promise<LaunchResult> =>
    launchAppWithWorkspaces([{ id: 'ws', name: 'T1111', path: home, sessions: [{ id: SESSION, name: 'ended agent', cliToolName: 'claude' }] }], {
        settings: { showHomeWorkspace: false, controlApi: { enabled: true, port: 0 }, ...settings },
        env: { CLIMANAGER_HOME: path.join(home, 'manager'), CODEX_HOME: path.join(home, 'codex') }
    })

async function input(body: unknown): Promise<number> {
    const file = path.join(home, 'manager/control-api.json')
    await expect.poll(() => fs.existsSync(file), { timeout: 15_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(file, 'utf8')) as { url: string; token: string }
    const res = await fetch(`${url}/v1/sessions/${SESSION}/input`, {
        method: 'POST', body: JSON.stringify(body), headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }
    })
    return res.status
}

test('T1111 start, an error, a line a shell took, a renderer crash and the quit are in the log; what was said is not', async () => {
    test.setTimeout(120_000)
    ctx = await launch()
    const dir = logDir(ctx)
    expect(lines(dir)[0]).toMatchObject({ event: 'app-start', version: expect.stringMatching(/^v\d+\.\d+\.\d+/) })
    expect(fs.statSync(dir).mode & 0o777).toBe(0o700)
    expect(fs.readdirSync(dir).map((name) => fs.statSync(path.join(dir, name)).mode & 0o777)).toEqual([0o600])

    await ctx.app.evaluate((_electron, said) => {
        console.error(`[t1111] could not open ${said}:`, Object.assign(new Error(said), { code: 'ENOENT' }))
        for (const code of ['ECONNRESET', 'EPIPE']) void Promise.reject(Object.assign(new Error(said), { code }))
    }, SAID)
    await expect.poll(() => lines(dir)).toContainEqual(expect.objectContaining({ event: 'error', tag: 't1111', error: 'Error', code: 'ENOENT' }))
    for (const code of ['ECONNRESET', 'EPIPE']) {
        await expect.poll(() => lines(dir)).toContainEqual(expect.objectContaining({ event: 'error', tag: 'unhandled-rejection', code }))
    }

    // the session is an agent's, and only its shell is in front (2026-12-23 22:47: the shell ran a scheduled message)
    expect(await input({ text: `echo ${SAID}` })).toBe(200)
    await expect.poll(() => lines(dir), { timeout: 15_000 }).toContainEqual(expect.objectContaining({ event: 'input-into-shell', session: SESSION.slice(0, 8) }))

    await ctx.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.forcefullyCrashRenderer())
    await expect.poll(() => lines(dir)).toContainEqual(expect.objectContaining({ event: 'process-gone', type: 'renderer-window' }))

    // read before closeApp removes the folder
    await ctx.app.evaluate(({ app }) => app.exit(0)).catch(() => undefined)
    await expect.poll(() => events(dir).at(-1), { timeout: 15_000 }).toBe('app-exit')
    for (const part of [SAID, 'canary', '9137', '머리글', os.homedir(), home]) expect(text(dir), part).not.toContain(part)
})

test('T1111 a killed app leaves no app-exit line; an ordinary quit does', async () => {
    test.setTimeout(120_000)
    ctx = await launch()
    const dir = logDir(ctx)
    const child = ctx.app.process()
    const gone = new Promise((done) => child.once('exit', done))
    child.kill('SIGKILL')
    await gone
    expect(events(dir)).toContain('app-start')
    expect(events(dir)).not.toContain('app-exit')
    await closeApp(ctx)
    ctx = await launch()
    const next = logDir(ctx)
    await ctx.app.evaluate(({ app }) => { setTimeout(() => app.exit(0), 50) })
    await expect.poll(() => events(next).at(-1), { timeout: 15_000 }).toBe('app-exit')
})

test('T1111 Settings › General: on to begin with; off and Save stops it, on starts it again; Open folder', async () => {
    test.setTimeout(120_000)
    ctx = await launch()
    const { page, app, userDataDir } = ctx
    const dir = logDir(ctx)
    const saved = (): unknown => JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8')).settings.appLog
    const print = (tag: string): Promise<void> => app.evaluate((_electron, name) => console.error(`[${name}] x`), tag)
    const set = async (from: 'true' | 'false'): Promise<void> => {
        await page.locator('button[title^="Settings"]').first().click()
        await page.getByTestId('settings-category-general').click()
        const toggle = page.getByTestId('settings-app-log')
        await expect(toggle).toHaveAttribute('aria-checked', from)
        await toggle.scrollIntoViewIfNeeded()
        if (SHOTS && from === 'true') await page.screenshot({ path: path.join(SHOTS, 'app-log-setting.png') })
        await toggle.click()
        await page.getByRole('button', { name: 'Save', exact: true }).click()
        await expect(toggle).toHaveCount(0)
    }
    await app.evaluate(({ shell }) => {
        shell.openPath = async (target) => { (globalThis as { __opened?: string }).__opened = target; return '' }
    })
    await page.locator('button[title^="Settings"]').first().click()
    await page.getByTestId('settings-app-log-folder').click()
    await expect.poll(() => app.evaluate(() => (globalThis as { __opened?: string }).__opened)).toBe(dir)
    await page.keyboard.press('Escape')

    await set('true')
    expect(saved()).toBe(false)
    await print('while-off')
    await set('false')
    expect(saved()).toBe(true)
    await print('while-on')
    await expect.poll(() => lines(dir).map((line) => line.tag)).toContain('while-on')
    expect(text(dir)).not.toContain('while-off')
})
