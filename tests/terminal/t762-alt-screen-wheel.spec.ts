import { test, expect, _electron as electron, ElectronApplication, Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { launchAppWithWorkspaces, closeApp, termText, termState, LaunchResult, APP_ROOT, REPO_ROOT } from './helpers'

/**
 * T762 — codex-scroll-1221 «아스트라 세션에서 스크롤이 안 된다». Codex 0.178 runs full screen (?1049h) and asks for the
 * mouse with SGR reports (?1003h ?1006h); it scrolls its own transcript on an SGR wheel and drops a wheel in the
 * default X10 encoding (measured with codex 0.178.0, 12-21). A view laid down from a snapshot had the tracking mode but
 * not the encoding, so after a renderer reload, an app restart that takes daemon sessions over, or another Mac's view
 * of a host session, the wheel went out as X10 and did nothing.
 *
 * `fixtures/mouse-tui.cjs` asks for the mouse the same way and logs what each wheel turn sends.
 */

const FIXTURE = path.join(REPO_ROOT, 'tests/terminal/fixtures/mouse-tui.cjs')

type Logged = { kind: string; bytes: string }

function readLog(file: string): Logged[] {
    if (!fs.existsSync(file)) return []
    return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Logged)
}

function wheelKinds(file: string, from: number): string[] {
    return readLog(file).slice(from).map((entry) => entry.kind).filter((kind) => kind.includes('wheel'))
}

async function showSession(page: Page, name: string, id: string, olderBuild = false): Promise<void> {
    await page.getByText(name, { exact: true }).first().click()
    await expect.poll(() => termText(page, id), { timeout: 20_000 }).toContain('MOUSE-TUI READY')
    if (olderBuild) return
    // Soft: a build from before T762 has no bufferType in __termDebug and should still reach the wheel.
    expect.soft((await termState(page, id))?.bufferType, 'the program runs in the alternate buffer').toBe('alternate')
}

async function wheelUp(page: Page, id: string): Promise<void> {
    const screen = page.locator(`[data-session-id="${id}"] .xterm-screen`)
    const box = (await screen.boundingBox())!
    await page.mouse.move(box.x + 40, box.y + 40)
    await page.mouse.wheel(0, -240)
}

async function expectSgrWheel(page: Page, id: string, log: string, what: string): Promise<void> {
    const from = readLog(log).length
    await wheelUp(page, id)
    // What reached the program after the turn, all of it — the failure shows the X10 reports or the nothing that came instead.
    await expect.poll(() => readLog(log).slice(from).map((entry) => entry.kind), { timeout: 10_000, message: `${what}: an SGR wheel report reached the program` }).toContain('sgr-wheel-up')
    const kinds = wheelKinds(log, from)
    expect(kinds, `${what}: every wheel report is SGR`).toEqual(kinds.map(() => 'sgr-wheel-up'))
}

function parentOf(pid: number): number {
    return Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)]).toString().trim())
}

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

test.describe('T762 wheel in a full-screen program that asked for SGR mouse reports', () => {
    let ctx: LaunchResult | null = null
    let relaunched: ElectronApplication | null = null
    const temps: string[] = []
    const leftovers: number[] = []

    test.afterEach(async () => {
        if (relaunched) await relaunched.close().catch(() => undefined)
        relaunched = null
        if (ctx) await closeApp(ctx)
        ctx = null
        for (const pid of leftovers.splice(0)) {
            try {
                process.kill(pid, 'SIGKILL')
            } catch { /* already gone */ }
        }
        for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    test('the wheel goes out as SGR on a live view and after the renderer reloads', async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t762-'))
        temps.push(dir)
        const log = path.join(dir, 'input.jsonl')
        ctx = await launchAppWithWorkspaces([{
            id: 'ws',
            name: 'T762WS',
            path: dir,
            sessions: [{ id: 's-tui', name: 'mouse tui', initialCommand: `node '${FIXTURE}' '${log}'` }]
        }], { env: { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex'), CLIMANAGER_TEST_PTY_DAEMON: '0' } })
        const page = ctx.page
        await showSession(page, 'mouse tui', 's-tui')
        expect.soft((await termState(page, 's-tui'))?.mouseTracking).toBe('any')
        await expectSgrWheel(page, 's-tui', log, 'live view')

        await page.reload()
        await showSession(page, 'mouse tui', 's-tui')
        expect.soft((await termState(page, 's-tui'))?.mouseTracking, 'the snapshot carried the tracking mode').toBe('any')
        await expectSgrWheel(page, 's-tui', log, 'view attached from the snapshot')
        expect(readLog(log).some((entry) => entry.kind.startsWith('arrow')), 'no wheel turned into arrow keys').toBe(false)
    })

    // T762_OLD_APP_ROOT=<checkout built before the fix>: its daemon (no `mouse-encoding`) holds the session and this
    // build's client fills the encoding in — a host Mac whose daemon outlived the update.
    for (const daemonFrom of ['this build', 'an older build'] as const) test(`the wheel goes out as SGR after a new app takes the session over from the daemon (${daemonFrom})`, async () => {
        const firstRoot = daemonFrom === 'this build' ? undefined : process.env.T762_OLD_APP_ROOT
        test.skip(daemonFrom === 'an older build' && !firstRoot, 'T762_OLD_APP_ROOT is not set')
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t762d-'))
        temps.push(dir)
        const log = path.join(dir, 'input.jsonl')
        const pidFile = path.join(dir, 'pid')
        const env = { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex') }
        ctx = await launchAppWithWorkspaces([{
            id: 'ws',
            name: 'T762D',
            path: dir,
            sessions: [{ id: 's-tui', name: 'mouse tui', initialCommand: `echo $$ > '${pidFile}'; node '${FIXTURE}' '${log}'` }]
        }], { settings: { keepSessionsAcrossRestarts: true }, env, appRoot: firstRoot })
        await showSession(ctx.page, 'mouse tui', 's-tui', firstRoot !== undefined)
        const shellPid = Number(fs.readFileSync(pidFile, 'utf8').trim())
        const daemonPid = parentOf(shellPid)
        leftovers.push(shellPid, daemonPid)
        expect(daemonPid, 'the program runs in the daemon').not.toBe(ctx.app.process().pid)

        const proc = ctx.app.process()
        const exited = new Promise((resolve) => proc.once('exit', resolve))
        proc.kill('SIGKILL')
        await exited
        const userDataDir = ctx.userDataDir
        temps.push(userDataDir)
        ctx.userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t762-unused-'))
        temps.push(ctx.userDataDir)
        expect(alive(shellPid)).toBe(true)

        relaunched = await electron.launch({
            args: [path.join(APP_ROOT, 'out/main/index.js')],
            env: { ...process.env, CLIMANGER_TEST_USERDATA: userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1', ...env } as Record<string, string>
        })
        const next = await relaunched.firstWindow()
        await next.getByText('T762D').first().waitFor({ timeout: 30_000 })
        await showSession(next, 'mouse tui', 's-tui')
        expect.soft((await termState(next, 's-tui'))?.mouseTracking).toBe('any')
        await expectSgrWheel(next, 's-tui', log, 'view of a session taken over from the daemon')

        await relaunched.close()
        relaunched = null
        await expect.poll(() => alive(shellPid), { timeout: 10_000 }).toBe(false)
    })
})
