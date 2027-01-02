import { expect, test } from '@playwright/test'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

const installed = '2.1.0'
const early = '2.2.0'
const shots = process.env.T2302_SHOTS

async function capture({ page }: LaunchResult, name: string) {
    if (!shots) return
    for (const [width, height] of [[1200, 800], [700, 650]]) {
        await page.setViewportSize({ width, height })
        await page.screenshot({ path: path.join(shots, `${name}-${width}-${process.env.T2302_LABEL ?? 'after'}.png`), animations: 'disabled', scale: 'css' })
    }
}

let home: string
let ctx: LaunchResult
let server: http.Server
let latest: string, first: string, manifestVersion: string | undefined
let offline: boolean, brokenOptional: boolean, failZip: boolean, hold: 'check' | 'zip' | 'optional' | undefined
let resume: (() => void) | undefined
let zips: string[], manifests: string[]

const check = () => ctx.page.evaluate(() => window.api.checkForUpdate())
const download = () => ctx.page.evaluate(() => window.api.downloadUpdate())
const native = () => ctx.app.evaluate(() => (globalThis as any).nativeRequests as string[])
const popup = () => ctx.page.locator('[data-update-notification]')
const modal = () => ctx.page.locator('[data-settings-dialog]')
const toggle = () => modal().getByRole('switch', { name: 'Optional updates' })
const setInstalled = (version: string) => ctx.app.evaluate((_, v) => {
    const updater = (globalThis as any).__updater
    updater.currentVersion = new updater.currentVersion.constructor(v)
}, version)

async function saveToggle() {
    if (!(await modal().isVisible())) await ctx.page.keyboard.press('Meta+,')
    await toggle().click()
    await modal().getByRole('button', { name: 'Save', exact: true }).click()
    await expect(modal()).toHaveCount(0)
}

test.beforeEach(async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 't2302-'))
    latest = installed
    first = early
    manifestVersion = undefined
    hold = undefined
    resume = undefined
    offline = brokenOptional = failZip = false
    zips = []
    manifests = []
    server = http.createServer((req, res) => {
        const url = req.url!.split('?')[0]
        if (offline) return void res.writeHead(503).end()
        if (url.endsWith('.atom')) {
            const entries = [first, latest].map(v => `<entry><link href="/test/app/releases/tag/v${v}"/><title>v${v}</title><content>Test</content></entry>`)
            return void res.end(`<feed>${entries.join('')}</feed>`)
        }
        if (url.endsWith('/latest')) {
            const reply = () => res.end(JSON.stringify({ tag_name: 'v' + latest }))
            if (hold === 'check') resume = reply
            else reply()
            return
        }
        const version = url.match(/\/download\/v([\d.]+)\//)?.[1]
        const zip = Buffer.from('isolated update ' + version)
        if (version && url.endsWith('/latest-mac.yml')) {
            manifests.push(version)
            if (brokenOptional && version === early) return void res.writeHead(404).end()
            const digest = createHash('sha512').update(zip).digest('base64')
            const advertised = version === early ? manifestVersion ?? version : version
            const reply = () => res.end(`version: ${advertised}\nfiles:\n  - url: app-${version}.zip\n    sha512: ${digest}\n    size: ${zip.length}\n`)
            if (hold === 'optional' && version === early) resume = reply
            else reply()
            return
        }
        if (version && url.endsWith('.zip')) {
            zips.push(version)
            const reply = () => failZip ? res.writeHead(500).end() : res.writeHead(200, { 'Content-Length': zip.length }).end(zip)
            if (hold === 'zip') resume = reply
            else reply()
            return
        }
        res.writeHead(404).end()
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw Error('no port')
    const config = path.join(home, 'app-update.yml')
    fs.writeFileSync(config, `provider: github\nhost: 127.0.0.1:${address.port}\nprotocol: http\nowner: test\nrepo: app\nupdaterCacheDirName: t2302\n`)
    ctx = await launchAppWithWorkspaces([{ id: 'demo', name: 'Studio', path: home, sessions: [{ id: 'draft', name: 'Notes', memo: 'Keep this' }] }], {
        settings: { showHomeWorkspace: false, portMonitorEnabled: false },
        env: { HOME: home, CLIMANAGER_HOME: path.join(home, '.climanager'), ELECTRON_FORCE_IS_PACKAGED: '1', T1007_UPDATE_CONFIG: config },
        electronArgs: ['-r', path.join(__dirname, 'fixtures/capture-updater.cjs')]
    })
    await setInstalled(installed)
    // Read the actual loopback file MacUpdater serves. Never invoke the native installer.
    const defaults = await ctx.app.evaluate(({ autoUpdater }) => {
        const g = globalThis as any
        g.nativeRequests = []
        autoUpdater.setFeedURL = options => { g.feedOptions = options }
        autoUpdater.checkForUpdates = () => {
            const { url, headers } = g.feedOptions
            g.nativeRequests.push('stage')
            if (g.refuse) return void autoUpdater.emit('error', new Error('Squirrel refused'))
            void fetch(url, { headers }).then(response => response.json()).then(async body => {
                g.nativeRequests.push(await (await fetch(body.url)).text())
                const native = autoUpdater as NodeJS.EventEmitter
                native.emit('update-downloaded')
            })
        }
        autoUpdater.quitAndInstall = () => { g.nativeRequests.push('install') }
        const updater = g.__updater
        return [updater.allowPrerelease, updater.channel, updater.autoDownload, updater.autoInstallOnAppQuit, updater.app.baseCachePath]
    })
    expect(defaults).toEqual([false, null, false, true, expect.stringContaining(home)])
})

test.afterEach(async () => {
    server.closeAllConnections()
    server.close()
    await closeApp(ctx)
    fs.rmSync(home, { recursive: true, force: true })
})

test('T2302 turning off during an optional check makes a recheck ask for the new required version', async () => {
    hold = 'optional'
    await saveToggle()
    await expect.poll(() => !!resume).toBe(true)
    await saveToggle()
    first = latest = '2.3.0'
    const recheck = check()
    await ctx.page.evaluate(() => window.api.getSettings())
    hold = undefined
    resume!()
    expect(await recheck).toMatchObject({ success: true, hasUpdate: true, version: latest })
    // A window focus may also check the required feed before the switch is turned on.
    expect(manifests.slice(-3)).toEqual([installed, early, latest])
    await expect(popup()).not.toContainText('Optional')
    expect(await download()).toMatchObject({ success: true })
    expect(zips).toEqual([latest])
})

test('T2302 Try Again after switching off retries the failed optional ZIP', async () => {
    await saveToggle()
    await expect(popup()).toContainText('Optional')
    hold = 'zip'
    await popup().getByRole('button', { name: 'Download' }).click()
    await expect.poll(() => !!resume).toBe(true)
    await saveToggle()
    hold = undefined
    failZip = true
    resume!()
    const retry = popup().getByRole('button', { name: 'Try Again' })
    await expect(retry).toBeVisible()
    failZip = false
    await retry.click()
    await expect.poll(() => zips, { timeout: 2500 }).toEqual([early, early])
    await expect(popup()).toContainText('Update Ready')
    await expect.poll(native).toContain('isolated update ' + early)
})

for (const optional of [true, false]) {
    test(`T2302 a newer required offer replaces the ${optional ? 'optional' : 'required'} Ready label only`, async () => {
        if (optional) {
            await saveToggle()
            await expect(popup()).toContainText('Optional')
        } else {
            latest = first = early
            expect(await check()).toMatchObject({ version: early })
        }
        expect(await download()).toMatchObject({ success: true })
        await expect(popup()).toContainText('Update Ready')
        await expect.poll(native).toContain('isolated update ' + early)
        if (optional) await saveToggle()
        latest = first = '2.3.0'
        await ctx.page.evaluate(() => window.dispatchEvent(new Event('focus')))
        await expect(popup()).toContainText(latest)
        await expect(popup()).toContainText('Update Available', { timeout: 1000 })
        await expect(popup()).not.toContainText('Optional')
        await expect(popup().getByRole('button', { name: 'Download' })).toBeVisible()
        expect(zips).toEqual([early])
        expect(await ctx.app.evaluate(() => (globalThis as any).__updater.autoInstallOnAppQuit)).toBe(true)
    })
}

test('T2302 switching off gives back the staged version, or the failed one to try again', async () => {
    await saveToggle()
    await expect(popup()).toContainText('Optional')
    failZip = true
    await popup().getByRole('button', { name: 'Download' }).click()
    const retry = popup().getByRole('button', { name: 'Try Again' })
    await expect(retry).toBeVisible()
    await saveToggle()
    await expect(retry).toBeVisible()
    failZip = false
    await retry.click()
    await expect(popup()).toContainText('Update Ready')
    await saveToggle()
    first = '2.4.0'
    expect(await check()).toMatchObject({ version: first, optional: true })
    await expect(popup()).toContainText('Update Available')
    await saveToggle()
    await expect(popup()).toContainText('Update Ready')
    await expect(popup()).toContainText(early)
    await expect(popup().getByRole('button', { name: 'Install' })).toBeVisible()
})

test('T2302 a failed download names the version Try Again will take', async () => {
    latest = first = early
    await ctx.page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect(popup()).toContainText(early)
    hold = 'zip'
    await popup().getByRole('button', { name: 'Download' }).click()
    await expect.poll(() => !!resume).toBe(true)
    latest = first = '2.3.0'
    await ctx.page.clock.install({ time: Date.now() + 86_400_000 })
    await ctx.page.evaluate(() => window.dispatchEvent(new Event('focus')))
    await expect.poll(() => manifests.at(-1)).toBe('2.3.0')
    await ctx.page.evaluate(() => window.api.getSettings())
    hold = undefined
    failZip = true
    resume!()
    await expect(popup().getByRole('button', { name: 'Try Again' })).toBeVisible()
    expect(await popup().textContent()).toContain('2.3.0')
    failZip = false
    await popup().getByRole('button', { name: 'Try Again' }).click()
    await expect.poll(() => zips).toEqual([early, '2.3.0'])
})

test('T2302 off: a pending recheck never holds a required download', async () => {
    latest = '2.1.1'
    expect(await check()).toMatchObject({ hasUpdate: true, version: latest })
    hold = 'check'
    const pending = check()
    await expect.poll(() => !!resume).toBe(true)
    const clicked = download()
    try {
        await expect.poll(() => zips, { timeout: 2500 }).toEqual(['2.1.1'])
    } finally {
        hold = undefined
        resume!()
        await Promise.all([pending, clicked])
    }
})

test('T2302 off: another required update can replace a staged download', async () => {
    for (const version of ['2.1.1', '2.3.0']) {
        latest = first = version
        expect(await check()).toMatchObject({ version, hasUpdate: true })
        expect(await download()).toMatchObject({ success: true })
        await expect.poll(native).toContain('isolated update ' + version)
    }
    expect(zips).toEqual(['2.1.1', '2.3.0'])
})

test('T2302 required first, even with a higher optional tag and a conflicting manifest', async () => {
    latest = '2.1.1'
    await saveToggle()
    await expect(popup()).toContainText('Update Available')
    expect.soft(await check()).toMatchObject({ version: latest, hasUpdate: true })
    manifestVersion = latest
    expect(await check()).toMatchObject({ version: latest, hasUpdate: true })
    expect.soft(manifests).not.toContain(early)
    expect(await download()).toMatchObject({ success: true })
    expect(zips).toEqual([latest])
    await setInstalled(latest)
    manifestVersion = undefined
    expect(await check()).toMatchObject({ version: early, optional: true })
})

test('T2302 an optional tag must match its manifest and optional failures preserve the required answer', async () => {
    manifestVersion = '2.1.9'
    await saveToggle()
    expect.soft(await check()).toMatchObject({ success: true, hasUpdate: false })
    await expect.soft(popup()).toHaveCount(0, { timeout: 500 })
    brokenOptional = true
    expect(await check()).toMatchObject({ success: true, hasUpdate: false })
    expect(zips).toEqual([])
})

test('T2302 optional: Squirrel can reject the file during Download, before Install', async () => {
    await saveToggle()
    await expect(popup()).toContainText('Optional')
    await ctx.app.evaluate(() => { (globalThis as any).refuse = true })
    const result = await download()
    expect(await native()).toEqual(['stage'])
    expect(result.success).toBe(false)
    await expect(ctx.page.locator('[data-busy-overlay]')).toHaveCount(0)
})

test('T2302 disabling while downloading keeps the transfer and the Squirrel handoff', async () => {
    await saveToggle()
    await expect(popup()).toContainText('Optional')
    hold = 'zip'
    const pending = download()
    await expect.poll(() => !!resume).toBe(true)
    await saveToggle()
    resume!()
    expect(await pending).toMatchObject({ success: true })
    expect(await native()).toContain('stage')
    await expect(popup()).toContainText('Update Ready')
    await expect.poll(native).toContain('isolated update ' + early)
    expect(await check()).toMatchObject({ hasUpdate: false })
})

test('T2302 optional: promotion and switching off after download leave installation on quit enabled', async () => {
    await saveToggle()
    await expect(popup()).toContainText('Optional')
    expect(await download()).toMatchObject({ success: true })
    latest = early
    expect(await check()).toMatchObject({ version: early, hasUpdate: true, optional: false })
    await saveToggle()
    await expect(popup()).toContainText('Update Ready')
    expect(await ctx.app.evaluate(() => (globalThis as any).__updater.autoInstallOnAppQuit)).toBe(true)
    await expect.poll(native).toContain('isolated update ' + early)
    await popup().getByRole('button', { name: 'Install' }).click()
    await expect.poll(native).toEqual(['stage', 'isolated update ' + early, 'install'])
})

test('T2302 GitHub feed, optional notice, saved sessions and the next required version', async () => {
    const { page, userDataDir } = ctx
    expect(await check()).toMatchObject({ success: true, hasUpdate: false })
    await page.keyboard.press('Meta+,')
    await expect(modal().getByText('Check Updates')).toBeVisible()
    await capture(ctx, 'updates')
    await expect(toggle()).toHaveAttribute('aria-checked', 'false')
    await expect(modal().getByText('Downloads still install on quit.')).toHaveCount(0)
    await saveToggle()
    await expect(popup()).toContainText('Optional')
    await expect(popup()).toContainText(early)
    await capture(ctx, 'notice')
    expect(zips).toEqual([])
    offline = true
    expect(await check()).toMatchObject({ success: false })
    await saveToggle()
    await expect(popup()).toHaveCount(0)
    offline = false
    latest = early
    expect(await check()).toEqual({ success: true, hasUpdate: true, version: early })
    await setInstalled(early)
    expect(await check()).toMatchObject({ hasUpdate: false })
    first = latest = '2.1.1'
    expect(await check()).toMatchObject({ hasUpdate: false })
    first = latest = '2.3.0'
    expect(await check()).toMatchObject({ hasUpdate: true, version: latest })
    const saved = JSON.parse(fs.readFileSync(path.join(userDataDir, 'config.json'), 'utf8'))
    expect(saved.settings.optionalUpdates).toBe(false)
    expect(saved.workspaces).toContainEqual(expect.objectContaining({
        id: 'demo', sessions: [expect.objectContaining({ id: 'draft', memo: 'Keep this' })]
    }))
    expect(ctx.pageErrors).toEqual([])
    await closeApp(ctx)
    ctx = await launchAppWithWorkspaces([{ id: 'demo', name: 'Studio', path: home, sessions: [] }], {
        env: { HOME: home, CLIMANAGER_HOME: path.join(home, '.climanager') },
        userDataFiles: { 'config.json': JSON.stringify(saved) }
    })
    const restored = await ctx.page.evaluate(async () => ({
        settings: await window.api.getSettings(), workspaces: await window.api.getWorkspaces()
    }))
    expect(restored.settings.optionalUpdates).toBe(false)
    expect(restored.workspaces.find(w => w.id === 'demo')?.sessions).toContainEqual(
        expect.objectContaining({ id: 'draft', memo: 'Keep this' })
    )
})
