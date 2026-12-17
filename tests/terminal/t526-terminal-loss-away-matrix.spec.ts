import { test, expect, _electron as electron, type ElectronApplication, type Page } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { execFileSync } from 'child_process'
import { PtyDaemonClient, ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { closeApp, launchAppWithWorkspaces, resizeMainWindow, termState, termText, writeToTerminal, APP_ROOT, type LaunchResult } from './helpers'

const LINES = 120
const MOCK = path.join(__dirname, 'fixtures', 'wipe-tui.cjs')
const RESTORED_MARKER = 'Restored from previous session'
const electronBinary = require('electron') as unknown as string
const daemonEntry = path.join(APP_ROOT, 'out/main/ptyDaemon.js')

function parentOf(pid: number): number {
    return Number(execFileSync('ps', ['-o', 'ppid=', '-p', String(pid)]).toString().trim())
}

function daemonPidIn(userDataDir: string): number | null {
    const file = path.join(userDataDir, 'pty-daemon', 'daemon.pid')
    if (!fs.existsSync(file)) return null
    const pid = Number(fs.readFileSync(file, 'utf8').split('\n')[0])
    return Number.isInteger(pid) && pid > 0 ? pid : null
}

async function assertOwner(daemon: 'on' | 'off', userDataDir: string, appPid: number, shellPid: number, sessionId: string): Promise<number | null> {
    const daemonPid = daemonPidIn(userDataDir)
    if (daemon === 'off') {
        expect(daemonPid, 'daemon off: no daemon.pid').toBeNull()
        expect(fs.existsSync(path.join(userDataDir, 'pty-daemon')), 'daemon off: no pty-daemon folder').toBe(false)
        expect(parentOf(shellPid), 'daemon off: the shell is the app\'s own child').toBe(appPid)
        return null
    }
    expect(daemonPid, 'daemon on: daemon.pid exists').not.toBeNull()
    expect(daemonPid, 'daemon on: the daemon is not the app').not.toBe(appPid)
    expect(parentOf(shellPid), 'daemon on: the shell is the daemon\'s child, not the app\'s').toBe(daemonPid)
    const probe = new PtyDaemonClient(ptyDaemonPaths(userDataDir), { execPath: electronBinary, entry: daemonEntry })
    const listed = (await probe.list()) ?? []
    probe.disconnect()
    const mine = listed.filter((t) => t.id === sessionId && !t.exited)
    expect(mine.map((t) => t.pid), 'daemon on: the daemon holds this session\'s pty and it is this shell').toEqual([shellPid])
    return daemonPid
}

function counts(text: string[]): { missing: number[]; repeated: number[] } {
    const seen = new Map<number, number>()
    for (const line of text) {
        const match = /^tui line (\d+)$/.exec(line.trimEnd())
        if (match) seen.set(Number(match[1]), (seen.get(Number(match[1])) ?? 0) + 1)
    }
    const missing: number[] = []
    const repeated: number[] = []
    for (let n = 1; n <= LINES; n++) {
        const c = seen.get(n) ?? 0
        if (c === 0) missing.push(n)
        if (c > 1) repeated.push(n)
    }
    return { missing, repeated }
}

async function mirrorLines(page: Page, id: string): Promise<string[]> {
    const context = await page.evaluate(
        (sessionId) => (window as unknown as { api: { feedbackTerminalContext: (id: string) => Promise<{ terminal: { recentLines: string[] } | null }> } })
            .api.feedbackTerminalContext(sessionId),
        id
    )
    return context.terminal?.recentLines ?? []
}

async function both(page: Page, id: string): Promise<{ renderer: ReturnType<typeof counts>; mirror: ReturnType<typeof counts> }> {
    return { renderer: counts((await termText(page, id)).split('\n')), mirror: counts(await mirrorLines(page, id)) }
}

const clean = { renderer: { missing: [], repeated: [] }, mirror: { missing: [], repeated: [] } }

async function show(page: Page, name: string): Promise<void> {
    await page.getByText(name, { exact: true }).first().click()
    await page.waitForTimeout(1500)
}

async function startTui(page: Page, id: string, name: string, pidFile: string): Promise<void> {
    await show(page, name)
    await writeToTerminal(page, id, `clear; echo $$ > '${pidFile}'; node ${JSON.stringify(MOCK)} ${LINES}\n`)
    await expect.poll(async () => (await termText(page, id)).includes('footer: ready'), { timeout: 20_000 }).toBe(true)
    await page.waitForTimeout(1500)
}

async function compact(page: Page, id: string, label = 'banner: compacted'): Promise<void> {
    await writeToTerminal(page, id, 'c')
    await expect.poll(async () => (await termText(page, id)).includes(label), { timeout: 10_000 }).toBe(true)
    await page.waitForTimeout(400)
}

for (const daemon of ['off', 'on'] as const) {
    test.describe(`T526 terminal loss while away — daemon ${daemon}`, () => {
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
                try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
            }
            for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
        })

        async function launch(): Promise<{ page: Page; dir: string; env: Record<string, string> }> {
            const dir = fs.mkdtempSync(path.join(os.tmpdir(), `climanger-t526-${daemon}-`))
            temps.push(dir)
            const env = { CLIMANAGER_HOME: path.join(dir, 'manager'), CODEX_HOME: path.join(dir, 'codex'), CLIMANAGER_TEST_PTY_DAEMON: daemon === 'on' ? '1' : '0' }
            ctx = await launchAppWithWorkspaces([{
                id: 'ws-t526',
                name: 'T526WS',
                path: dir,
                sessions: [{ id: 't526-a', name: 'T526A' }, { id: 't526-b', name: 'T526B' }]
            }], { settings: { keepSessionsAcrossRestarts: daemon === 'on' }, env })
            await resizeMainWindow(ctx.app, 1200, 800)
            return { page: ctx.page, dir, env }
        }

        async function owned(pidFile: string): Promise<number> {
            const shellPid = Number(fs.readFileSync(pidFile, 'utf8').trim())
            leftovers.push(shellPid)
            const daemonPid = daemonPidIn(ctx!.userDataDir)
            if (daemonPid) leftovers.push(daemonPid)
            await assertOwner(daemon, ctx!.userDataDir, ctx!.app.process().pid!, shellPid, 't526-a')
            return shellPid
        }

        test(`daemon ${daemon}: a compaction while the session is in the background keeps every line when it comes back`, async () => {
            const { page, dir } = await launch()
            const pidFile = path.join(dir, 'a-shell')
            await startTui(page, 't526-a', 'T526A', pidFile)
            await owned(pidFile)
            expect(await both(page, 't526-a'), 'start').toEqual(clean)
            await show(page, 'T526B')
            await page.waitForTimeout(1500)
            await compact(page, 't526-a')
            await page.waitForTimeout(3000)
            await show(page, 'T526A')
            expect(await both(page, 't526-a'), 'back on the session').toEqual(clean)
            await writeToTerminal(page, 't526-a', '\x03')
        })

        test(`daemon ${daemon}: away while the window changed size, back, then a compaction keeps every line`, async () => {
            const { page, dir } = await launch()
            const pidFile = path.join(dir, 'a-shell')
            await startTui(page, 't526-a', 'T526A', pidFile)
            await owned(pidFile)
            const before = await termState(page, 't526-a')
            expect(before).not.toBeNull()
            expect(await both(page, 't526-a'), 'before resizing').toEqual(clean)
            await show(page, 'T526B')
            await resizeMainWindow(ctx!.app, 1200, 600)
            await page.waitForTimeout(1500)
            await resizeMainWindow(ctx!.app, 1400, 900)
            await page.waitForTimeout(1500)
            await show(page, 'T526A')
            await page.waitForTimeout(1500)
            const after = await termState(page, 't526-a')
            expect(after!.cols).toBeGreaterThan(before!.cols)
            expect(after!.rows).toBeGreaterThan(before!.rows)
            expect(await both(page, 't526-a'), 'after coming back at another size').toEqual(clean)
            await compact(page, 't526-a')
            expect(await both(page, 't526-a'), 'after the compaction').toEqual(clean)
            await writeToTerminal(page, 't526-a', '\x03')
        })

        test(`daemon ${daemon}: after a background compaction, the app restarts and the history has every line once`, async () => {
            test.setTimeout(180_000)
            const { page, dir, env } = await launch()
            const pidFile = path.join(dir, 'a-shell')
            await startTui(page, 't526-a', 'T526A', pidFile)
            const shellPid = await owned(pidFile)
            const firstDaemonPid = daemonPidIn(ctx!.userDataDir)
            await show(page, 'T526B')
            await page.waitForTimeout(1500)
            await compact(page, 't526-a')
            await show(page, 'T526A')
            expect(await both(page, 't526-a'), 'before the restart').toEqual(clean)
            const userDataDir = ctx!.userDataDir
            temps.push(userDataDir)
            if (daemon === 'on') {
                const proc = ctx!.app.process()
                const exited = new Promise((resolve) => proc.once('exit', resolve))
                proc.kill('SIGKILL')
                await exited
            } else {
                await page.waitForTimeout(32_000)
                await ctx!.app.close()
            }
            ctx!.userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t526-unused-'))
            temps.push(ctx!.userDataDir)
            relaunched = await electron.launch({
                args: [path.join(APP_ROOT, 'out/main/index.js')],
                env: { ...process.env, CLIMANGER_TEST_USERDATA: userDataDir, CLIMANGER_TERM_DEBUG: '1', CLIMANGER_TEST_HEADLESS: '1', ...env } as Record<string, string>
            })
            const next = await relaunched.firstWindow()
            await next.waitForFunction(() => Boolean((window as unknown as { __termDebug?: { ids: () => string[] } }).__termDebug?.ids().length), undefined, { timeout: 30_000 })
            await next.getByText('T526A', { exact: true }).first().click()
            await expect.poll(async () => (await termText(next, 't526-a')).includes('tui line 1'), { timeout: 30_000 }).toBe(true)
            await next.waitForTimeout(2000)
            const text = await termText(next, 't526-a')
            expect(counts(text.split('\n')), 'renderer after the restart').toEqual({ missing: [], repeated: [] })
            if (daemon === 'off') {
                expect(text).toContain(RESTORED_MARKER)
            } else {
                expect(text, 'taken over from the daemon, not restored from disk').not.toContain(RESTORED_MARKER)
                expect(daemonPidIn(userDataDir), 'the same daemon after the restart').toBe(firstDaemonPid)
                await assertOwner('on', userDataDir, relaunched.process().pid!, shellPid, 't526-a')
            }
            expect(counts(await mirrorLines(next, 't526-a')), 'mirror after the restart').toEqual({ missing: [], repeated: [] })
            if (daemon === 'on') {
                await writeToTerminal(next, 't526-a', '\x03')
                const again = path.join(dir, 'a-shell-after')
                await writeToTerminal(next, 't526-a', `echo $$ > '${again}'\r`)
                await expect.poll(() => fs.existsSync(again) && fs.readFileSync(again, 'utf8').trim() !== '', { timeout: 15_000 }).toBe(true)
                expect(Number(fs.readFileSync(again, 'utf8').trim()), 'the relaunched app types into the daemon shell it took over').toBe(shellPid)
            }
        })
    })
}
