import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import path from 'node:path'
import { shQuote } from '../../src/shared/remoteSession'
import { sandbox } from './fixtures/fake-ssh-host'
import { removeFolder } from './fixtures/remove-folder'
import {
    APP_ROOT, chooseSidebarView, closeApp, launchAppWithWorkspaces, resizeMainWindow,
    termState, waitForBufferText, writeToTerminal, type LaunchResult
} from './helpers'

const id = 'paint'
const program = String.raw`
const out = process.stdout
const at = (y, x) => '\x1b[' + y + ';' + x + 'H'
const draw = () => {
    let frame = ''
    for (let i = 1; i <= 8; i++) {
        frame += at(i, 1) + (i % 2 ? '\x1b[48;2;18;18;18m' : '\x1b[48;2;8;8;8m') + '\x1b[K'
        frame += at(i, 3) + (i === 7 ? 'esc interrupt' : '한글 row ' + i) + '\x1b[3X'
        frame += at(i, out.columns - 4) + 'end ' + i
    }
    out.write(frame + '\x1b[0m' + at(10, 1) + 'width ' + out.columns)
}
process.stdin.setRawMode(true)
process.stdin.on('data', () => out.write(at(7, 7) + '\x1b[48;2;18;18;18mI\x1b[0m' + at(11, 1) + 'updated'))
out.write('\x1b[?1049h\x1b[?25l\x1b[H' + ' '.repeat(out.columns * 8))
out.on('resize', draw)
draw()
`

const show = async (page: Page, session = id) => {
    await page.locator(`[data-session-item="${session}"]`).first().click()
    await expect(page.locator(`[data-session-id="${session}"] .xterm-rows`)).toBeVisible()
}

async function paint(page: Page, cols: number, name: string) {
    const rows = page.locator(`[data-session-id="${id}"] .xterm-rows`)
    await expect(rows).toBeVisible()
    await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))))
    if (process.env.T2242_SHOTS) await rows.screenshot({ path: path.join(process.env.T2242_SHOTS, name + '.png') })
    return rows.locator(':scope > div').evaluateAll((lines, width) => lines.slice(0, 8).map(line => {
        const cells: string[] = []
        for (const span of Array.from(line.querySelectorAll('span'))) {
            const color = getComputedStyle(span).backgroundColor
            for (const ch of span.textContent ?? '') {
                cells.push(ch + color)
                if (/[가-힣]/.test(ch)) cells.push(color)
            }
        }
        return cells.slice(0, width)
    }), cols)
}

test('T2242 another Mac attaches after an alternate screen narrows and updates one cell', async () => {
    const box = sandbox({ tmux: false, apiForward: true })
    const apps: LaunchResult[] = []
    let daemon = 0
    try {
        const script = path.join(box.home, 'paint.cjs')
        fs.writeFileSync(script, program)
        const host = await launchAppWithWorkspaces([{
            id: 'host', name: 'Host', path: box.home, sessions: [{ id, name: 'Paint' }, { id: 'away', name: 'Away' }]
        }], {
            env: { HOME: box.home, CLIMANAGER_HOME: path.join(box.home, '.climanager'), CLIMANAGER_TEST_PTY_DAEMON: '1' },
            config: { sessionsFromOtherMacs: { enabled: true } }
        })
        apps.push(host)
        await resizeMainWindow(host.app, 1460, 800)
        await show(host.page)
        const pidFile = path.join(host.userDataDir, 'pty-daemon', 'daemon.pid')
        await expect.poll(() => fs.existsSync(pidFile)).toBe(true)
        daemon = Number(fs.readFileSync(pidFile, 'utf8').split('\n')[0])
        await writeToTerminal(host.page, id, `node ${shQuote(script)}\r`)
        await waitForBufferText(host.page, id, 'esc interrupt', 15_000)
        const wide = (await termState(host.page, id))!.cols
        await resizeMainWindow(host.app, 1200, 800)
        await expect.poll(async () => (await termState(host.page, id))!.cols).toBeLessThan(wide)
        const { cols, rows } = (await termState(host.page, id))!
        await waitForBufferText(host.page, id, 'width ' + cols, 15_000)
        const original = await paint(host.page, cols, 'host')
        expect(original.every(row => row.length === cols)).toBe(true)
        expect(original[0][0]).toContain('rgb(18, 18, 18)')
        await show(host.page, 'away')
        await show(host.page)
        expect(await paint(host.page, cols, 'back')).toEqual(original)

        const home = path.join(box.root, 'guest')
        fs.mkdirSync(home)
        const bridge = [require('electron'), path.join(APP_ROOT, 'out/main/ptyDaemonBridge.js'), '--user-data', host.userDataDir]
        const guest = await launchAppWithWorkspaces([{
            id: 'guest', name: 'Guest', path: home, sessions: [{ id: 'own', name: 'Own' }]
        }], {
            env: {
                HOME: home, CLIMANAGER_HOME: path.join(home, '.climanager'), CLIMANAGER_TEST_SSH: path.join(box.bin, 'ssh'),
                CLIMANAGER_TEST_REMOTE_BRIDGE: `HOME=${shQuote(box.home)} ELECTRON_RUN_AS_NODE=1 exec ${bridge.map(shQuote).join(' ')}`
            },
            config: { remoteHosts: [{ id: 'mini', name: 'Mini', target: 'mini-host', enabled: true, runsCliManager: true, createdAt: 1 }] }
        })
        apps.push(guest)
        await resizeMainWindow(guest.app, 1200, 800)
        await chooseSidebarView(guest.page, 'list')
        await show(guest.page)
        await expect.poll(() => termState(guest.page, id), { timeout: 15_000 }).toMatchObject({ cols, rows, bufferType: 'alternate' })
        const remote = await paint(guest.page, cols, 'guest')
        await writeToTerminal(host.page, id, 'a')
        await waitForBufferText(guest.page, id, 'updated', 15_000)
        await waitForBufferText(host.page, id, 'esc Interrupt', 15_000)
        const updated = await paint(host.page, cols, 'updated-host')
        const received = await paint(guest.page, cols, 'updated-guest')
        await host.page.reload()
        await show(host.page)
        await expect.poll(() => termState(host.page, id)).toMatchObject({ cols, rows, bufferType: 'alternate' })
        expect.soft(await paint(host.page, cols, 'reloaded'), 'local reattach').toEqual(updated)
        expect.soft(remote, 'first screen').toEqual(original)
        expect(received, 'one changed cell').toEqual(updated)
    } finally {
        for (const app of apps.reverse()) await closeApp(app)
        if (daemon > 0) try { process.kill(daemon, 'SIGTERM') } catch {}
        await removeFolder(box.root)
    }
})
