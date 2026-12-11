import { test, expect, type Page } from '@playwright/test'
import { spawn, type ChildProcess } from 'child_process'
import fs from 'fs'
import net from 'net'
import os from 'os'
import path from 'path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

/**
 * T456 — fb-1212 95e0e361 «(상태 막대 포트) 각 copy 가능해야 함».
 * A real server listens on a free port in a folder of its own; the status bar shows it (the port filter keeps only
 * that one). Right-click → Copy URL · Copy Port · Copy Path put `http://localhost:<port>`, `<port>` and the server's
 * folder on the system clipboard, each confirmed with «Copied …». The menu stays inside the window although it
 * now holds more rows (the bar is at the window's bottom). The clipboard is put back afterwards.
 *
 * FB1212_SHOTS=<dir> (+ FB1212_LABEL) saves the open menu before the checks. Fails on the code before this change: the
 * menu has no Copy rows.
 */

const SHOTS = process.env.FB1212_SHOTS ?? ''
const LABEL = process.env.FB1212_LABEL ?? 'after'

let result: LaunchResult | null = null
let server: ChildProcess | null = null
let savedClipboard: string | null = null

test.afterEach(async () => {
    if (result && savedClipboard !== null) {
        const text = savedClipboard
        await result.app.evaluate(({ clipboard }, value) => clipboard.writeText(value), text).catch(() => {})
    }
    savedClipboard = null
    if (result) await closeApp(result)
    result = null
    if (server && server.exitCode === null) server.kill('SIGTERM')
    server = null
})

async function shot(page: Page, name: string): Promise<void> {
    if (!SHOTS) return
    fs.mkdirSync(SHOTS, { recursive: true })
    await page.screenshot({ path: path.join(SHOTS, `95e0e361-${name}-${LABEL}.png`) })
}

function freePort(): Promise<number> {
    return new Promise((resolve, reject) => {
        const probe = net.createServer()
        probe.listen(0, '127.0.0.1', () => {
            const address = probe.address()
            const port = typeof address === 'object' && address ? address.port : 0
            probe.close(() => resolve(port))
        })
        probe.on('error', reject)
    })
}

test('T456 95e0e361: a port\'s menu copies its URL, its number and its folder', async () => {
    test.setTimeout(150_000)
    const folder = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t456-srv-')))
    const port = await freePort()
    server = spawn(process.execPath, ['-e', `require('http').createServer((q, s) => s.end('ok')).listen(${port}, '127.0.0.1')`], { cwd: folder, stdio: 'ignore' })
    const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t456-ws-'))
    result = await launchAppWithWorkspaces([{ id: 'ws-a', name: 'T456WS', path: workspace, sessions: [{ id: 's-a', name: 'T456SESS' }] }], {
        settings: { portFilter: { enabled: true, minPort: port, maxPort: port } }
    })
    const { app, page } = result
    savedClipboard = await app.evaluate(({ clipboard }) => clipboard.readText())
    await page.setViewportSize({ width: 1280, height: 800 })

    // the bar polls lsof every 5 s; Refresh asks at once
    const entry = page.locator('span.text-blue-300.font-mono', { hasText: new RegExp(`^${port}$`) })
    await expect.poll(async () => {
        if ((await entry.count()) === 0) await page.locator('button[title="Refresh ports"]').click().catch(() => {})
        return entry.count()
    }, { timeout: 30_000 }).toBe(1)
    await expect(entry.locator('xpath=..')).toContainText(path.basename(folder), { timeout: 15_000 })

    const readClipboard = (): Promise<string> => app.evaluate(({ clipboard }) => clipboard.readText())
    const openMenu = async (): Promise<void> => {
        await entry.click({ button: 'right' })
        await expect(page.getByTestId('port-menu')).toBeVisible()
    }

    await openMenu()
    await shot(page, 'menu')
    const menu = page.getByTestId('port-menu')
    await expect(menu.getByTestId('port-menu-copy-url')).toBeVisible()
    // inside the window, all of it
    await expect.poll(async () => {
        const box = await menu.boundingBox()
        return box ? box.y >= 0 && box.y + box.height <= 800 && box.x >= 0 && box.x + box.width <= 1280 : false
    }).toBe(true)

    await menu.getByTestId('port-menu-copy-url').click()
    await expect(menu).toHaveCount(0)
    await expect.poll(readClipboard).toBe(`http://localhost:${port}`)
    await expect(page.getByTestId('sidebar-copy-notice')).toContainText('Copied URL')
    await shot(page, 'copied-url')

    await openMenu()
    await page.getByTestId('port-menu-copy-port').click()
    await expect.poll(readClipboard).toBe(String(port))
    await expect(page.getByTestId('sidebar-copy-notice')).toContainText('Copied port')

    await openMenu()
    await page.getByTestId('port-menu-copy-path').click()
    await expect.poll(readClipboard).toBe(folder)
    await expect(page.getByTestId('sidebar-copy-notice')).toContainText('Copied path')

    // the old rows are still there
    await openMenu()
    await expect(menu).toContainText('Kill Process')
    await expect(menu).toContainText(`Ignore Port ${port}`)
    await page.keyboard.press('Escape')
    await page.mouse.click(640, 300)
    await expect(menu).toHaveCount(0)
    expect(result.pageErrors).toEqual([])
    fs.rmSync(folder, { recursive: true, force: true })
})
