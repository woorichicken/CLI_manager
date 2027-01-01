import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { sandbox } from './fixtures/fake-ssh-host'
import { launchAppWithWorkspaces, closeApp, resizeMainWindow, chooseSidebarView, termText, type LaunchResult, APP_ROOT } from './helpers'

/**
 * T839 — fb-1222 review of 5653fe95: in another Mac's own session a click beside its grid reaches nobody, the size note
 * lets the mouse through, and after the link was down a resize of this window keeps the size the Mac has now. Two real
 * apps, as T834 (the Mini's Control API is off, so its size stays).
 */

// eslint-disable-next-line @typescript-eslint/no-var-requires
const electronBinary = require('electron') as unknown as string
const bridgeEntry = path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js')
const q = (text: string): string => `'${text.replace(/'/g, `'\\''`)}'`

/** A table as wide as the pty, again on every SIGWINCH; reports the mouse and writes down what reaches it. */
const PROGRAM = `
const fs = require('fs')
const draw = () => {
  const { columns: c, rows: r } = process.stdout
  const rows = []
  for (let i = 1; i < r; i++) rows.push((' row ' + i).padEnd(c - 6) + 'end' + String(i).padStart(2))
  process.stdout.write('\\x1b[H\\x1b[2J' + rows.join('\\r\\n'))
}
process.stdout.on('resize', draw)
process.stdout.write('\\x1b[?1000h\\x1b[?1006h')
draw()
process.stdin.setRawMode(true)
process.stdin.on('data', (data) => fs.appendFileSync(__dirname + '/mouse', data.toString().replace(/\\x1b/g, '^') + ' '))
setInterval(() => {}, 1000)
`

test('T839 mouse and reconnect in another Mac\'s session', async () => {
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
        const work = temp('climanager-t839-ws-')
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

        const gate = path.join(work, 'link-down')
        const bridgePid = path.join(work, 'bridge.pid')
        const bridge = `while [ -e ${q(gate)} ]; do sleep 0.1; done; echo $$ > ${q(bridgePid)}; HOME=${q(box.home)} ELECTRON_RUN_AS_NODE=1 exec ${q(electronBinary)} ${q(bridgeEntry)} --user-data ${q(mini.userDataDir)}`
        const mac = await launchAppWithWorkspaces([{ id: 'ws-mac', path: temp('climanager-t839-mac-'), name: 'MacBook work', sessions: [{ id: 'mac-own', name: 'MacBook own' }] }], {
            env: { HOME: temp('climanager-t839-home-'), CLIMANAGER_HOME: temp('climanager-t839-api-'), CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'), CLIMANAGER_TEST_REMOTE_BRIDGE: bridge, CLIMANAGER_TEST_FOREIGN_SESSIONS_MS: '500' },
            config: { remoteHosts: [{ id: 'h-mini', name: 'Mini', target: 'mini-host', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
        apps.push(mac)
        await chooseSidebarView(mac.page, 'list')
        const row = mac.page.locator('[data-session-item="mini-seed"]').first()
        await expect(row).toBeVisible({ timeout: 20_000 })

        await resizeMainWindow(mac.app, 1400, 824)
        await row.click()
        await expect.poll(() => grid(mac), { timeout: 10_000 }).toEqual(host)
        await mac.page.waitForTimeout(800)
        const heard = (): string => (fs.existsSync(path.join(work, 'mouse')) ? fs.readFileSync(path.join(work, 'mouse'), 'utf8') : '')
        const boxOf = (selector: string): Promise<{ left: number; top: number; right: number; bottom: number }> => mac.page.evaluate((sel) => {
            const shown = Array.from(document.querySelectorAll<HTMLElement>(sel)).find((e) => getComputedStyle(e).visibility === 'visible' && e.getBoundingClientRect().width > 0)!
            const { left, top, right, bottom } = shown.getBoundingClientRect()
            return { left, top, right, bottom }
        }, selector)
        const cell = async (col: number, line: number): Promise<{ x: number; y: number }> => {
            const b = await boxOf('.xterm-screen')
            return { x: b.left + ((col - 0.5) * (b.right - b.left)) / host.cols, y: b.top + ((line - 0.5) * (b.bottom - b.top)) / host.rows }
        }

        // control: a cell of the grid
        const inside = await cell(3, 4)
        await mac.page.mouse.click(inside.x, inside.y)
        await expect.poll(heard, { message: 'the press and its release' }).toMatch(/\[<0;3;4M[\s\S]*\[<0;3;4m/)
        const before = heard()
        const edge = await boxOf('.xterm-screen')
        const around = await boxOf('.xterm')
        expect(around.right - edge.right, 'there is room beside the grid').toBeGreaterThan(40)
        await mac.page.mouse.click(edge.right + 24, inside.y)
        await mac.page.waitForTimeout(600)
        expect.soft(heard(), 'a click beside the grid').toBe(before)
        await mac.page.keyboard.type('k')
        await expect.poll(heard, { message: 'the click still gives the terminal the keyboard' }).toContain('k')

        // under the size note: move the window until it covers a cell
        let covered: { x: number; y: number; col: number; line: number } | null = null
        for (const [width, height] of [[1240, 800], [1216, 786], [1210, 800], [1250, 815], [1200, 800], [1190, 790]]) {
            await resizeMainWindow(mac.app, width, height)
            await mac.page.waitForTimeout(350)
            if (await mac.page.locator('[data-host-size-note]:visible').count() === 0) continue
            const note = await boxOf('[data-host-size-note]')
            const fitButton = await boxOf('[data-fit-here]')
            for (let line = host.rows; line > host.rows - 4 && !covered; line--) {
                for (let col = host.cols; col > 0 && !covered; col--) {
                    const at = await cell(col, line)
                    if (at.y < note.top + 1 || at.y > note.bottom - 1 || at.x < note.left) break
                    if (at.x < fitButton.left - 1) covered = { ...at, col, line }
                }
            }
            if (covered) break
        }
        expect(covered, 'a cell of the grid under the note').not.toBeNull()
        await mac.page.mouse.click(covered!.x, covered!.y)
        await mac.page.waitForTimeout(600)
        expect.soft(heard(), 'the cell under the note').toContain(`[<0;${covered!.col};${covered!.line}M`)

        // the link goes down, the Mini's window changes, the link is back, then this window changes
        fs.writeFileSync(gate, '')
        process.kill(Number(fs.readFileSync(bridgePid, 'utf8').trim()), 'SIGTERM')
        await mac.page.waitForTimeout(1000)
        await resizeMainWindow(mini.app, 1000, 720)
        await expect.poll(async () => (await grid(mini)).cols, { timeout: 10_000 }).toBeLessThan(host.cols)
        const now = await grid(mini)
        fs.renameSync(gate, `${gate}-over`)
        await expect.poll(() => grid(mac), { timeout: 30_000 }).toEqual(now)
        await resizeMainWindow(mac.app, 1300, 824)
        await mac.page.waitForTimeout(1500)
        expect.soft(await grid(mac), 'this window resized after the reconnect').toEqual(now)
        await expect.soft(mac.page.locator('[data-host-size-note]:visible')).toContainText(`${now.cols} × ${now.rows}`)
    } finally {
        for (const ctx of apps.splice(0).reverse()) await closeApp(ctx).catch(() => undefined)
        for (const pid of pids) try { process.kill(pid, 'SIGKILL') } catch { /* gone */ }
        for (const made of temps) fs.rmSync(made, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })
    }
})
