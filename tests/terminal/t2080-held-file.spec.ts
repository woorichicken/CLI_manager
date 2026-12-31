import { test, expect } from '@playwright/test'
import { execFileSync, spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T2080 in the app — its four file threads are held first, then a bot's picture is named that does not open: the window
 * and the API go on, and the picture is refused in its time with the threads still held.
 */

const HELD = path.join(__dirname, 'fixtures/held-open.cjs')
const WAIT_MS = 10_000
const QUICK_MS = 1500

let ctx: LaunchResult | null = null
let home = ''
let pipes: string[] = []

test.beforeEach(() => {
    home = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 't2080-app-')))
})
test.afterEach(async () => {
    const release = spawn('/bin/sh', ['-c', 'for pipe in "$@"; do sleep 0.5 <> "$pipe" & done; wait', 'sh', ...pipes], { stdio: 'ignore' })
    if (ctx) await closeApp(ctx)
    release.kill('SIGKILL')
    ctx = null
    fs.rmSync(home, { recursive: true, force: true })
})

test('T2080 with the app\'s four file threads held, a held bot picture is refused in time and the window and the API go on', async () => {
    test.setTimeout(90_000)
    fs.mkdirSync(path.join(home, 'bots/event'), { recursive: true })
    fs.writeFileSync(path.join(home, 'bots/event/SOUL.md'), '# event\n')
    ctx = await launchAppWithWorkspaces([{ id: 'ws', name: 'T2080 app', path: home, sessions: [{ id: 't2080-one', name: 'One' }, { id: 't2080-two', name: 'Two' }] }], {
        settings: { controlApi: { enabled: true, port: 0 }, portMonitorEnabled: false },
        env: { HOME: home, CLIMANAGER_HOME: home }
    })
    const { app, page } = ctx
    const discovery = path.join(home, 'control-api.json')
    await expect.poll(() => fs.existsSync(discovery), { timeout: 15_000 }).toBe(true)
    const { url, token } = JSON.parse(fs.readFileSync(discovery, 'utf-8')) as { url: string; token: string }
    const headers = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' }

    pipes = [0, 1, 2, 3].map((at) => path.join(home, `thread-${at}`)).concat(path.join(home, 'face.held'))
    execFileSync('mkfifo', pipes)
    await app.evaluate(async (_electron, { threads, held }) => {
        const files = process.getBuiltinModule('fs')
        const state = globalThis as { t2080Free?: boolean }
        for (const name of threads) files.open(name, 'r', (_error, fd) => files.close(fd))
        files.readFile(held, () => (state.t2080Free = true))
        process.env.NODE_OPTIONS = `--require ${JSON.stringify(held)}`
    }, { threads: pipes.slice(0, 4), held: HELD })

    const from = Date.now()
    let answer: { status: number; json: { error?: { code: string; message: string } }; ms: number } | null = null
    void fetch(`${url}/v1/bots/event/profile`, { method: 'POST', headers, body: JSON.stringify({ displayName: 'Late', picturePath: pipes[4] }) })
        .then(async (response) => (answer = { status: response.status, json: await response.json(), ms: Date.now() - from }))
    const longest = { api: 0, window: 0, press: 0 }
    const timed = async (what: keyof typeof longest, work: () => Promise<unknown>): Promise<void> => {
        const asked = Date.now()
        await work()
        longest[what] = Math.max(longest[what], Date.now() - asked)
    }
    for (let at = 0; !answer && Date.now() - from < WAIT_MS * 2; at++) {
        await timed('api', async () => expect((await fetch(`${url}/v1/health`, { headers })).status).toBe(200))
        await timed('window', () => page.evaluate(() => window.api.getSettings()))
        const one = page.locator(`[data-session-item="${at % 2 ? 't2080-one' : 't2080-two'}"]`).first()
        await timed('press', () => one.click())
        await page.waitForTimeout(200)
    }
    console.log(`[t2080] refused after ${answer!.ms} ms · longest wait`, longest)
    expect(answer).toMatchObject({ status: 409, json: { error: { code: 'file_not_opened', message: expect.stringContaining('this or another file') } } })
    expect(answer!.ms).toBeLessThan(WAIT_MS + QUICK_MS)
    expect(Math.max(...Object.values(longest))).toBeLessThan(QUICK_MS)
    expect(await app.evaluate(() => (globalThis as { t2080Free?: boolean }).t2080Free), 'the four were held all along').toBeUndefined()
    expect(fs.existsSync(path.join(home, 'bots/event/bot.json'))).toBe(false)
})
