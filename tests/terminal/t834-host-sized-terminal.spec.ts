import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { sandbox } from './fixtures/fake-ssh-host'
import { launchAppWithWorkspaces, closeApp, resizeMainWindow, chooseSidebarView, termText, type LaunchResult, APP_ROOT } from './helpers'

/**
 * T834 — fb-1222 5653fe95: another Mac's own session in a window of another size, when that Mac's app cannot be asked for
 * this window's size (its Control API is off — T912 is the other case). The pty keeps its Mac's size (decision 0024), so a view fitted to its own window folds the lines and draws repaints on the wrong
 * rows. Two real apps, as T481. T834_SHOTS=<dir> · T834_LABEL.
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')
const q = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`

/** Draws like an agent: on every SIGWINCH the whole screen again, a table as wide as the pty and a box at the foot. */
const PROGRAM = `
const draw = () => {
  const { columns: c, rows: r } = process.stdout
  const line = (l, m, e) => l + m.repeat(c - 2) + e
  const rows = [line('┌', '─', '┐')]
  for (let i = 1; i < r - 5; i++) rows.push('│' + (' row ' + i).padEnd(c - 8) + 'end' + String(i).padStart(2) + ' │')
  rows.push(line('└', '─', '┘'), '─'.repeat(c), '❯ ', '─'.repeat(c))
  process.stdout.write('\\x1b[H\\x1b[2J' + rows.join('\\r\\n'))
}
process.stdout.on('resize', draw); draw(); setInterval(() => {}, 1000)
`

test('T834 another Mac\'s session keeps its lines whole in a narrower and a wider window', async () => {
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
        const work = temp('climanager-t834-ws-')
        fs.writeFileSync(path.join(work, 'agent.cjs'), PROGRAM)
        const api = path.join(box.home, '.climanager')
        const mini = await launchAppWithWorkspaces([{ id: 'ws-mini', path: work, name: 'Mini work', sessions: [{ id: 'mini-seed', name: 'Mini agent' }] }], {
            settings: { controlApi: { enabled: false } },
            env: { HOME: box.home, CLIMANAGER_HOME: api, CLIMANAGER_TEST_PTY_DAEMON: '1', CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500' },
            config: { sessionsFromOtherMacs: { enabled: true } }
        })
        apps.push(mini)
        await resizeMainWindow(mini.app, 1200, 800)
        await mini.page.locator('[data-session-item="mini-seed"]').first().click()
        await mini.page.waitForTimeout(1000)
        const pidFile = path.join(mini.userDataDir, 'pty-daemon', 'daemon.pid')
        await expect.poll(() => fs.existsSync(pidFile), { timeout: 15_000 }).toBe(true)
        pids.push(Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0]))
        await mini.page.evaluate(([id, file]) => window.api.writeTerminal(id, `node '${file}'\r`), ['mini-seed', path.join(work, 'agent.cjs')])
        await expect.poll(() => termText(mini.page, 'mini-seed'), { timeout: 15_000 }).toMatch(/end 9/)
        const grid = (ctx: LaunchResult): Promise<{ cols: number; rows: number }> =>
            ctx.page.evaluate(() => { const s = (window as any).__termDebug.state('mini-seed'); return { cols: s.cols, rows: s.rows } })
        const host = await grid(mini)

        const bridge = `HOME=${q(box.home)} ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(bridgeEntry)} --user-data ${q(mini.userDataDir)}`
        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t834-mac-'), name: 'MacBook work', sessions: [{ id: 'mac-own', name: 'MacBook own' }] }], {
            env: { HOME: temp('climanager-t834-home-'), CLIMANAGER_HOME: temp('climanager-t834-api-'), CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_TEST_REMOTE_BRIDGE: bridge, CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500' },
            config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'mini-host', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
        apps.push(mac)
        await chooseSidebarView(mac.page, 'list')
        const row = mac.page.locator('[data-session-item="mini-seed"]').first()
        await expect(row).toBeVisible({ timeout: 20_000 })

        /** Every table row in one piece: its left edge, its number and its right edge on the same screen line. */
        const wholeRows = async (): Promise<number> =>
            (await termText(mac.page, 'mini-seed')).split('\n').filter((l) => /^│ row \d+ .*end ?\d+ │$/.test(l.trimEnd())).length
        /** Painted, not only in the buffer: every row lies inside the part of the pane that shows. */
        const insideTheView = (): Promise<string> => mac.page.evaluate(() => {
            const screen = Array.from(document.querySelectorAll<HTMLElement>('.xterm-screen')).find((e) => getComputedStyle(e).visibility !== 'hidden' && e.getBoundingClientRect().width > 0)!
            const s = screen.getBoundingClientRect(), pane = screen.closest('.overflow-hidden')!.getBoundingClientRect()
            const past = { left: pane.left - s.left, top: pane.top - s.top, right: s.right - pane.right, bottom: s.bottom - pane.bottom }
            return Object.entries(past).filter(([, by]) => by > 1).map(([side, by]) => `${side} ${Math.round(by)}px`).join(', ')
        })
        const shot = async (name: string): Promise<void> => {
            if (process.env.T834_SHOTS) await mac.page.screenshot({ path: path.join(process.env.T834_SHOTS, `5653fe95-${name}-${process.env.T834_LABEL ?? 'after'}.png`) })
        }
        const own = (await mac.page.evaluate(() => (window as any).__termDebug.fontSize('mac-own'))) as number

        await resizeMainWindow(mac.app, 860, 640)
        await row.click()
        await mac.page.waitForTimeout(1500)
        await shot('narrow')
        expect.soft(await grid(mac), 'narrow window: the Mini\'s grid').toEqual(host)
        expect.soft(await wholeRows(), 'narrow window: rows in one piece').toBe(host.rows - 6)
        expect.soft(await insideTheView(), 'narrow window: nothing past the edge').toBe('')

        await resizeMainWindow(mac.app, 1400, 824)
        await mac.page.waitForTimeout(1500)
        await shot('wide')
        expect.soft(await insideTheView(), 'wide window: nothing past the edge').toBe('')
        expect.soft(await grid(mac), 'wide window: the Mini\'s grid').toEqual(host)
        expect.soft(await mac.page.evaluate(() => (window as any).__termDebug.fontSize('mini-seed')), 'wide window: the person\'s font').toBe(own)
        await expect.soft(mac.page.locator('[data-host-size-note]:visible')).toContainText(`${host.cols} × ${host.rows}`)

        // the Mini's own window changes: the view follows, and the pty never took the MacBook's size
        await resizeMainWindow(mini.app, 1000, 720)
        await expect.poll(async () => (await grid(mini)).cols, { timeout: 10_000 }).toBeLessThan(host.cols)
        await mac.page.waitForTimeout(1500)
        const after = await grid(mini)
        expect.soft(await grid(mac), 'after the Mini resized').toEqual(after)
        expect.soft(await wholeRows()).toBe(after.rows - 6)

        // this Mac's own terminal still fits its window
        await mac.page.locator('[data-session-item="mac-own"]').first().click()
        await mac.page.waitForTimeout(800)
        expect.soft(await mac.page.evaluate(() => (window as any).__termDebug.state('mac-own').cols)).toBeGreaterThan(host.cols)
        await expect.soft(mac.page.locator('[data-host-size-note]:visible')).toHaveCount(0)
    } finally {
        for (const ctx of apps.splice(0).reverse()) await closeApp(ctx).catch(() => undefined)
        for (const pid of pids) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
        for (const made of temps) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
})
