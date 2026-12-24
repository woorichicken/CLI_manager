import { test, expect, Page } from '@playwright/test'
import { createHash, randomBytes } from 'crypto'
import * as fs from 'fs'
import * as http from 'http'
import * as os from 'os'
import * as path from 'path'
import { launchAppWithWorkspaces, closeApp, LaunchResult } from './helpers'

/**
 * T1007 — a download of an update that breaks off (2026-12-24: the Wi-Fi changed at 1.60.0 → 1.61.0).
 *
 * The app's own electron-updater downloads from a local server that cuts the connection half way. HOME is a
 * temporary folder, so the updater's cache is too; Squirrel is never asked to install (autoInstallOnAppQuit off,
 * quitAndInstall replaced). ELECTRON_FORCE_IS_PACKAGED is Electron's own switch: without it the app answers every
 * check with "dev mode".
 */
const NEW_VERSION = '999.0.0'
const OLDER_VERSION = '0.0.1'
const ZIP_NAME = 'cli-manager-test-mac.zip'
const ZIP = randomBytes(2 * 1024 * 1024)

type ServerMode = 'whole' | 'half' | 'offline'

class UpdateServer {
    /** Offline until a test says otherwise: the app checks by itself two seconds after it opens. */
    mode: ServerMode = 'offline'
    version = NEW_VERSION
    zipRequests = 0
    private held: http.ServerResponse[] = []
    private readonly server = http.createServer((request, response) => this.answer(request, response))

    async start(): Promise<string> {
        await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve))
        const address = this.server.address()
        if (!address || typeof address === 'string') throw new Error('no port')
        return `http://127.0.0.1:${address.port}`
    }

    cut(): void {
        for (const response of this.held.splice(0)) response.destroy()
    }

    stop(): void {
        this.cut()
        this.server.closeAllConnections()
        this.server.close()
    }

    private answer(request: http.IncomingMessage, response: http.ServerResponse): void {
        const url = request.url ?? ''
        if (url.includes('.yml')) {
            if (this.mode === 'offline') return void response.destroy()
            const sha512 = createHash('sha512').update(ZIP).digest('base64')
            response.end(`version: ${this.version}\nfiles:\n  - url: ${ZIP_NAME}\n    sha512: ${sha512}\n    size: ${ZIP.length}\npath: ${ZIP_NAME}\nsha512: ${sha512}\nreleaseDate: '2026-12-24T00:00:00.000Z'\n`)
            return
        }
        if (!url.includes(ZIP_NAME) || url.includes('blockmap')) return void response.writeHead(404).end()
        this.zipRequests++
        response.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': ZIP.length })
        if (this.mode === 'whole') return void response.end(ZIP)
        // The updater reports progress at most once a second, so the first half comes in two pieces.
        response.write(ZIP.subarray(0, ZIP.length / 4))
        setTimeout(() => {
            if (!response.destroyed) response.write(ZIP.subarray(ZIP.length / 4, ZIP.length / 2))
        }, 1200)
        this.held.push(response)
    }
}

test.describe('T1007 an update download that breaks off', () => {
    let ctx: LaunchResult
    let server: UpdateServer
    let home: string

    test.beforeEach(async () => {
        home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t1007-'))
        server = new UpdateServer()
        const url = await server.start()
        const configPath = path.join(home, 'app-update.yml')
        fs.writeFileSync(configPath, `provider: generic\nurl: ${url}\nupdaterCacheDirName: cli-manager-updater-test\n`)
        ctx = await launchAppWithWorkspaces(
            [{ id: 'ws-1', name: 'T1007', path: home, sessions: [{ id: 's-1', name: 'T1007A' }] }],
            {
                electronArgs: ['-r', path.join(__dirname, 'fixtures/capture-updater.cjs')],
                env: { HOME: home, CLIMANAGER_HOME: path.join(home, '.climanager'), T1007_UPDATE_CONFIG: configPath, ELECTRON_FORCE_IS_PACKAGED: '1' }
            }
        )
        const cachePath = await ctx.app.evaluate(() => {
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            const g = globalThis as { __updater?: any; __quitAndInstall?: number }
            g.__quitAndInstall = 0
            g.__updater.autoInstallOnAppQuit = false
            g.__updater.quitAndInstall = () => { g.__quitAndInstall!++ }
            return g.__updater.app.baseCachePath as string
        })
        expect(cachePath.startsWith(home), 'the updater writes under the temporary HOME').toBe(true)
    })

    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        server?.stop()
        fs.rmSync(home, { recursive: true, force: true })
    })

    const popup = (page: Page) => page.locator('[data-update-notification], .fixed.bottom-4.left-4').filter({ hasText: /Update|Download/ })
    const check = (page: Page) => page.evaluate(() => (window as unknown as { api: { checkForUpdate: () => Promise<{ success: boolean; hasUpdate?: boolean; error?: string }> } }).api.checkForUpdate())
    /** The app checks again when its window comes to the front (at most once per 30 minutes, so once per test). */
    const comeBackToTheApp = (page: Page) => page.evaluate(() => { window.dispatchEvent(new Event('focus')) })
    const shot = async (page: Page, name: string) => {
        if (process.env.T1007_SHOTS) await page.screenshot({ path: path.join(process.env.T1007_SHOTS, `${name}-${process.env.T1007_LABEL ?? 'after'}.png`) })
    }

    test('the popup says why, and Try Again goes on to Install', async () => {
        const { page, app } = ctx
        server.mode = 'whole'
        await comeBackToTheApp(page)
        await expect(popup(page)).toContainText('Update Available')

        server.mode = 'half'
        expect(server.zipRequests, 'nothing is downloaded before the person asks').toBe(0)
        await popup(page).getByRole('button', { name: 'Download' }).click()
        await expect(popup(page)).toContainText(/Downloading\.\.\. [1-9]\d?%/)

        // a check that fails beside a running download is not the download failing
        server.mode = 'offline'
        expect((await check(page)).success).toBe(false)
        await page.waitForTimeout(500)
        await expect(popup(page)).toContainText('Downloading...')

        server.cut()
        await page.waitForTimeout(1500)
        await shot(page, 'popup')
        await expect(popup(page)).toContainText('Download Failed')
        await expect(popup(page).locator('[data-update-error]')).toContainText('net::ERR_')
        await expect(popup(page)).toContainText(`v${NEW_VERSION}`)
        await expect(popup(page).getByRole('button', { name: 'Later' })).toBeVisible()

        server.mode = 'whole'
        await popup(page).getByRole('button', { name: 'Try Again' }).click()
        await expect(popup(page)).toContainText('Update Ready')
        expect(server.zipRequests).toBe(2)

        // neither a failed check nor anything else the updater reports takes a finished download away
        server.mode = 'offline'
        expect((await check(page)).success).toBe(false)
        await page.waitForTimeout(500)
        await expect(popup(page)).toContainText('Update Ready')

        await popup(page).getByRole('button', { name: 'Install' }).click()
        await expect(page.locator('[data-busy-overlay]')).toContainText('Installing update…')
        await expect.poll(() => app.evaluate(() => (globalThis as { __quitAndInstall?: number }).__quitAndInstall)).toBe(1)
        expect(ctx.pageErrors).toEqual([])
    })

    test('a check that fails offline shows nothing, and Later puts a failed download away', async () => {
        const { page } = ctx
        server.mode = 'offline'
        expect((await check(page)).success).toBe(false)
        await page.waitForTimeout(500)
        await expect(popup(page)).toHaveCount(0)

        server.mode = 'whole'
        await comeBackToTheApp(page)
        await expect(popup(page)).toContainText('Update Available')
        server.mode = 'offline'
        expect((await check(page)).success).toBe(false)
        await page.waitForTimeout(500)
        await expect(popup(page)).toContainText('Update Available')

        server.mode = 'half'
        expect(server.zipRequests, 'nothing is downloaded before the person asks').toBe(0)
        await popup(page).getByRole('button', { name: 'Download' }).click()
        await expect.poll(() => server.zipRequests).toBe(1)
        server.cut()
        await expect(popup(page)).toContainText('Download Failed')
        server.mode = 'offline'
        await popup(page).getByRole('button', { name: 'Later' }).click()
        await expect(popup(page)).toHaveCount(0)
        expect((await check(page)).success).toBe(false)
        await page.waitForTimeout(500)
        await expect(popup(page)).toHaveCount(0)
    })

    test('a published version below this one is not offered', async () => {
        const { page } = ctx
        server.version = OLDER_VERSION
        server.mode = 'whole'
        expect(await check(page)).toMatchObject({ success: true, hasUpdate: false })
        await comeBackToTheApp(page)
        await page.waitForTimeout(3000)
        await expect(popup(page)).toHaveCount(0)

        const settings = page.locator('[data-settings-dialog]')
        await page.keyboard.press('Meta+,')
        await settings.getByRole('button', { name: 'Check Updates' }).click()
        await expect(settings).toContainText('Up to date')
        await expect(settings.getByRole('button', { name: /^Download/ })).toHaveCount(0)
    })

    test('a download started in Settings that fails after Settings closed', async () => {
        const { page } = ctx
        const settings = page.locator('[data-settings-dialog]')
        await page.keyboard.press('Meta+,')
        server.mode = 'half'
        await settings.getByRole('button', { name: 'Check Updates' }).click()
        await settings.getByRole('button', { name: `Download v${NEW_VERSION}` }).click()
        await expect(settings).toContainText(/Downloading\.\.\. [1-9]\d?%/)
        await page.keyboard.press('Escape')
        await expect(settings).toHaveCount(0)

        server.cut()
        await page.waitForTimeout(1500)
        await expect.soft(popup(page)).toContainText('Download Failed')

        await page.keyboard.press('Meta+,')
        await expect(settings).toContainText('Update error')
        await expect(settings.getByRole('button', { name: 'Check Updates' })).toBeVisible()
    })
})
