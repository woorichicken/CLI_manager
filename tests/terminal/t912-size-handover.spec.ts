import { test, expect } from '@playwright/test'
import { spawn } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ptyDaemonPaths } from '../../src/main/ptyDaemon/PtyDaemonClient'
import { sandbox } from './fixtures/fake-ssh-host'
import { launchAppWithWorkspaces, closeApp, resizeMainWindow, setMainWindowSeen, chooseSidebarView, termText, type LaunchResult, APP_ROOT } from './helpers'

/**
 * T912 — 361e4b77, decision 0024 «Whose size a session has»: the Mini's session on the MacBook takes the MacBook's
 * window; the Mini takes it back only when a person brings it on screen there. Two real apps, as T834. Every SIGWINCH
 * the program gets is written down: that count is the point (each one makes Claude redraw).
 * T912_OLD_DAEMON=<1.58.0's ptyDaemon.js>: the Mini's daemon was started before the update, and says no size to the
 * MacBook. T912_SHOTS=<dir> · T912_LABEL · T912_BEFORE=1 (an older build, CLIMANAGER_TEST_APP_ROOT: the shots only).
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')
const q = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`
const OLD_DAEMON = process.env.T912_OLD_DAEMON

/** Draws like an agent: a table as wide as the pty and a box at the foot with the cursor in it, again on every SIGWINCH. */
const PROGRAM = `
const fs = require('fs')
const draw = () => {
  const { columns: c, rows: r } = process.stdout
  const line = (l, m, e) => l + m.repeat(c - 2) + e
  const rows = [line('┌', '─', '┐')]
  for (let i = 1; i < r - 5; i++) rows.push('│' + (' row ' + i).padEnd(c - 8) + 'end' + String(i).padStart(2) + ' │')
  rows.push(line('└', '─', '┘'), '─'.repeat(c), '❯ ', '─'.repeat(c))
  process.stdout.write('\\x1b[H\\x1b[2J' + rows.join('\\r\\n') + '\\x1b[' + (r - 2) + ';3H')
}
process.stdout.on('resize', () => { fs.appendFileSync(__dirname + '/winch', process.stdout.columns + 'x' + process.stdout.rows + '\\n'); draw() })
draw(); setInterval(() => {}, 1000)
`

test('T912 another Mac\'s session takes the window it is looked at in', async () => {
    test.setTimeout(240_000)
    const apps: LaunchResult[] = []
    const temps: string[] = []
    const pids: number[] = []
    const temp = (prefix: string): string => {
        const made = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
        temps.push(made)
        return made
    }
    try {
        const box = sandbox({ tmux: false, apiForward: true })
        temps.push(box.root)
        const work = temp('climanager-t912-ws-')
        fs.writeFileSync(path.join(work, 'agent.cjs'), PROGRAM)
        const startOldDaemon = async (miniData: string): Promise<void> => {
            if (!OLD_DAEMON) return
            const paths = ptyDaemonPaths(miniData)
            fs.mkdirSync(paths.dir, { recursive: true, mode: 0o700 })
            fs.mkdirSync(path.dirname(paths.socket), { recursive: true, mode: 0o700 })
            const daemon = spawn(electronBinary, [OLD_DAEMON], {
                detached: true, stdio: 'ignore', cwd: paths.dir,
                env: { ...process.env, ELECTRON_RUN_AS_NODE: '1', CLIMANAGER_PTY_DAEMON_DIR: paths.dir, CLIMANAGER_PTY_DAEMON_SOCKET: paths.socket }
            })
            daemon.unref()
            pids.push(daemon.pid!)
            await expect.poll(() => fs.existsSync(path.join(paths.dir, 'token')), { timeout: 15_000 }).toBe(true)
        }
        const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: work, name: 'Mini work', sessions: [{ id: 'mini-seed', name: 'Mini agent' }, { id: 'mini-other', name: 'Mini other' }] }], {
            beforeLaunch: startOldDaemon,
            settings: { controlApi: { enabled: true, port: 0 } },
            env: { HOME: box.home, CLIMANAGER_HOME: path.join(box.home, '.climanager'), CLIMANAGER_TEST_PTY_DAEMON: '1', CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500' },
            config: { sessionsFromOtherMacs: { enabled: true } }
        })
        apps.push(mini)
        const miniData = mini.userDataDir
        await resizeMainWindow(mini.app, 1100, 760)
        const miniRow = (id: string) => mini.page.locator(`[data-session-item="${id}"]`).first()
        await miniRow('mini-seed').click()
        await mini.page.waitForTimeout(1000)
        const pidFile = path.join(miniData, 'pty-daemon', 'daemon.pid')
        await expect.poll(() => fs.existsSync(pidFile), { timeout: 15_000 }).toBe(true)
        const daemonPid = Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0])
        if (OLD_DAEMON) expect(daemonPid, 'the Mini goes on with the daemon that was there').toBe(pids[0])
        else pids.push(daemonPid)
        await mini.page.evaluate(([id, file]) => window.api.writeTerminal(id, `node '${file}'\r`), ['mini-seed', path.join(work, 'agent.cjs')])
        await expect.poll(() => termText(mini.page, 'mini-seed'), { timeout: 15_000 }).toMatch(/end 9/)

        const grid = (ctx: LaunchResult, id = 'mini-seed'): Promise<{ cols: number; rows: number }> =>
            ctx.page.evaluate((s) => { const t = (window as any).__termDebug.state(s); return { cols: t.cols, rows: t.rows } }, id)
        const winches = (): string[] => (fs.existsSync(path.join(work, 'winch')) ? fs.readFileSync(path.join(work, 'winch'), 'utf8').trim().split('\n') : [])
        const asText = (size: { cols: number; rows: number }): string => `${size.cols}x${size.rows}`
        /** The table on the screen (above it is what the program drew at its earlier sizes): its rows, each in one piece. */
        const rowsOnScreen = async (ctx: LaunchResult): Promise<number[]> =>
            (await termText(ctx.page, 'mini-seed')).split('\n').slice(-(await grid(ctx)).rows).flatMap((l) => /^│ row (\d+) .*end ?\1 │$/.exec(l.trimEnd())?.[1] ?? []).map(Number)
        const allRows = (size: { rows: number }): number[] => Array.from({ length: size.rows - 6 }, (_, i) => i + 1)
        const note = (ctx: LaunchResult) => ctx.page.locator('[data-host-size-note]:visible')
        const shot = async (ctx: LaunchResult, name: string): Promise<void> => {
            if (process.env.T912_SHOTS) await ctx.page.screenshot({ path: path.join(process.env.T912_SHOTS, `${name}-${process.env.T912_LABEL ?? 'after'}.png`) })
        }
        const settled = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 1500))
        const miniOwn = await grid(mini)
        await shot(mini, 'mini-before-macbook')

        const bridge = `HOME=${q(box.home)} ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(bridgeEntry)} --user-data ${q(miniData)}`
        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t912-mac-'), name: 'MacBook work', sessions: [{ id: 'mac-own', name: 'MacBook own' }] }], {
            env: { HOME: temp('climanager-t912-home-'), CLIMANAGER_HOME: temp('climanager-t912-api-'), CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_TEST_REMOTE_BRIDGE: bridge, CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500' },
            config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'mini-host', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
        apps.push(mac)
        await chooseSidebarView(mac.page, 'list')
        const row = mac.page.locator('[data-session-item="mini-seed"]').first()
        const ownRow = mac.page.locator('[data-session-item="mac-own"]').first()
        await expect(row).toBeVisible({ timeout: 20_000 })
        await resizeMainWindow(mac.app, 1500, 900)
        await settled()
        const start = winches().length
        expect(asText(await grid(mac)), 'listed, not looked at: the Mini\'s size').toBe(asText(miniOwn))

        await row.click()
        await settled()
        await settled()
        await shot(mac, 'macbook-wide')
        if (process.env.T912_BEFORE) {
            await shot(mini, 'mini-while-macbook')
            await resizeMainWindow(mac.app, 900, 700)
            await settled()
            await settled()
            await shot(mac, 'macbook-narrow')
            return
        }
        const wide = await grid(mac)
        expect(wide.cols, 'wider than the Mini').toBeGreaterThan(miniOwn.cols)
        expect(winches().slice(start), 'looked at once: one change').toEqual([asText(wide)])
        await expect(note(mac)).toHaveCount(0)
        const font = (id: string): Promise<number> => mac.page.evaluate((s) => (window as any).__termDebug.fontSize(s), id)
        expect(await font('mini-seed'), 'the person\'s own font').toBe(await font('mac-own'))
        expect(await rowsOnScreen(mac), 'wide: rows in one piece').toEqual(allRows(wide))
        expect(asText(await grid(mini)), 'the Mini draws the same grid').toBe(asText(wide))
        expect(await rowsOnScreen(mini)).toEqual(allRows(wide))
        await expect(note(mini)).toContainText(`${wide.cols} × ${wide.rows}`)
        await shot(mini, 'mini-while-macbook')

        let count = winches().length
        for (let i = 0; i < 3; i++) {
            await ownRow.click()
            await mac.page.waitForTimeout(500)
            await row.click()
            await mac.page.waitForTimeout(700)
        }
        await ownRow.click()
        await settled()
        const own = await grid(mac, 'mac-own')
        // one column of play: xterm rounds a cell's width over the grid it has when the box is measured
        expect(Math.abs(own.cols - wide.cols), 'the width of a session of the MacBook itself').toBeLessThanOrEqual(1)
        expect(own.rows).toBe(wide.rows)
        await row.click()
        await settled()
        expect(winches().length - count, 'back and forth between sessions: no change').toBe(0)

        for (let width = 1460; width >= 900; width -= 80) {
            await resizeMainWindow(mac.app, width, 700)
            await mac.page.waitForTimeout(40)
        }
        await settled()
        await settled()
        await shot(mac, 'macbook-narrow')
        const narrow = await grid(mac)
        expect(narrow.cols).toBeLessThan(wide.cols)
        expect(winches().slice(count), 'one drag: one change').toEqual([asText(narrow)])
        expect(await rowsOnScreen(mac), 'narrow: rows in one piece').toEqual(allRows(narrow))
        await expect(note(mac)).toHaveCount(0)

        count = winches().length
        await mac.page.keyboard.press('Meta+4')
        await expect(mac.page.locator('[data-board-page]').first()).toBeVisible()
        await resizeMainWindow(mac.app, 1300, 820)
        await settled()
        expect(winches().length - count, 'under the Board: no change').toBe(0)
        await mac.page.keyboard.press('Meta+4')
        await row.click()
        await settled()
        await settled()
        const middle = await grid(mac)
        expect(winches().slice(count), 'the terminal is on screen again').toEqual([asText(middle)])

        count = winches().length
        await setMainWindowSeen(mini, true, false)
        await miniRow('mini-other').click()
        await mini.page.waitForTimeout(500)
        await miniRow('mini-seed').click()
        await settled()
        expect(winches().length - count, 'nobody at the Mini: its app changes nothing').toBe(0)

        await setMainWindowSeen(mini, true, true)
        await miniRow('mini-other').click()
        await mini.page.waitForTimeout(500)
        await miniRow('mini-seed').click()
        await settled()
        expect(winches().slice(count), 'a person at the Mini looks at it: the Mini\'s window').toEqual([asText(miniOwn)])
        await expect(note(mini)).toHaveCount(0)
        await expect.poll(async () => asText(await grid(mac)), { timeout: 8_000 }).toBe(asText(miniOwn))
        await settled()
        expect(winches().slice(count), 'the MacBook does not take it straight back').toEqual([asText(miniOwn)])
        await expect(note(mac)).toContainText(`${miniOwn.cols} × ${miniOwn.rows}`)
        expect(await rowsOnScreen(mac)).toEqual(allRows(miniOwn))
        await shot(mac, 'macbook-mini-took-it')

        await mac.page.locator('[data-fit-here]:visible').click()
        await expect.poll(async () => asText(await grid(mac)), { timeout: 8_000 }).toBe(asText(middle))
        await settled()
        await expect(note(mac)).toHaveCount(0)
        expect(await rowsOnScreen(mac)).toEqual(allRows(middle))

        // the MacBook leaves: the size stays until someone looks at the Mini
        count = winches().length
        await closeApp(apps.pop()!)
        await settled()
        expect(winches().length - count, 'the MacBook quit').toBe(0)
        expect(asText(await grid(mini))).toBe(asText(middle))
        await mini.page.locator('[data-fit-here]:visible').click()
        await expect.poll(async () => asText(await grid(mini)), { timeout: 8_000 }).toBe(asText(miniOwn))
        await settled()
        expect(winches().slice(count)).toEqual([asText(miniOwn)])
    } finally {
        for (const ctx of apps.splice(0).reverse()) await closeApp(ctx).catch(() => undefined)
        for (const pid of pids) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
        for (const made of temps) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
})
