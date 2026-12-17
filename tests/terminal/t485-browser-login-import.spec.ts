import { test, expect, type Page } from '@playwright/test'
import { createCipheriv, createHash, pbkdf2Sync } from 'crypto'
import fs from 'fs'
import http from 'http'
import os from 'os'
import path from 'path'
import type { AddressInfo } from 'net'
import { createRequire } from 'module'
import { execFileSync } from 'child_process'
import { DatabaseSync } from 'node:sqlite'
import { launchAppWithWorkspaces, closeApp, type LaunchResult } from './helpers'
import { cleanDomains, decryptCookieValue, listCookieSources } from '../../src/main/browser/cookieImport'

/**
 * T485 — «Logins» in the Browser tab (decision 0026, after Orca/Paradev): a Chrome profile's cookies, encrypted the way
 * Chrome on macOS does (PBKDF2 «saltysalt» key, AES-128-CBC, schema 24 host-hash prefix), copied once for the named
 * sites. A fake Chrome folder and key stand in for the real ones (the Keychain prompt needs a person). Judged by the
 * Cookie header the local server receives, and main's cookie store.
 */

const STORAGE_WORD = ['fake', 'safe', 'storage', String(474)].join('-')
const SHOTS = process.env.T485_SHOTS

function encrypt(value: string, hostKey: string): Buffer {
    const key = pbkdf2Sync(STORAGE_WORD, 'saltysalt', 1003, 16, 'sha1')
    const cipher = createCipheriv('aes-128-cbc', key, Buffer.alloc(16, ' '))
    const plain = Buffer.concat([createHash('sha256').update(hostKey).digest(), Buffer.from(value, 'utf-8')])
    return Buffer.concat([Buffer.from('v10'), cipher.update(plain), cipher.final()])
}

/** Chrome's time: microseconds since 1601. */
const chromeTime = (unixSeconds: number): number => Math.round((unixSeconds + 11_644_473_600) * 1_000_000)

function fakeChrome(root: string): void {
    const profile = path.join(root, 'Google', 'Chrome', 'Default', 'Network')
    fs.mkdirSync(profile, { recursive: true })
    fs.writeFileSync(path.join(root, 'Google', 'Chrome', 'Local State'), JSON.stringify({ profile: { info_cache: { Default: { name: 'Work' } } } }))
    const db = new DatabaseSync(path.join(profile, 'Cookies'))
    db.exec(`CREATE TABLE meta(key TEXT, value TEXT); INSERT INTO meta VALUES ('version', '24');
      CREATE TABLE cookies(host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER)`)
    const insert = db.prepare('INSERT INTO cookies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    const future = chromeTime(Date.now() / 1000 + 86_400)
    insert.run('127.0.0.1', 'sid', '', encrypt('logged-in-42', '127.0.0.1'), '/', future, 0, 1, 1)
    insert.run('127.0.0.1', 'expired', '', encrypt('old', '127.0.0.1'), '/', chromeTime(Date.now() / 1000 - 86_400), 0, 0, 1)
    insert.run('.google.com', 'SID', '', encrypt('google-secret', '.google.com'), '/', future, 1, 1, 0)
    insert.run('other.example', 'nope', '', encrypt('not-asked', 'other.example'), '/', future, 0, 0, 1)
    db.close()
}

test.describe('T485 unit', () => {
    test('domains are cleaned; a value Chrome encrypted comes back; sources list the profile name', () => {
        expect(cleanDomains(['https://www.GitHub.com/x', ' linear.app ', '.example.com', 'bad host', 'localhost', ''])).toEqual(['github.com', 'linear.app', 'example.com', 'localhost'])
        expect(decryptCookieValue(encrypt('hello', 'a.test'), STORAGE_WORD, 'a.test', 24)).toBe('hello')
        expect(decryptCookieValue(encrypt('hello', 'a.test'), 'wrong', 'a.test', 24)).toBeNull()
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t485-root-'))
        try {
            fakeChrome(root)
            expect(listCookieSources(root).map((source) => [source.id, source.label])).toEqual([['chrome:Default', 'Google Chrome — Work']])
        } finally {
            fs.rmSync(root, { recursive: true, force: true })
        }
    })
})

test.describe('T485 in the app', () => {
    let ctx: LaunchResult | undefined
    let server: http.Server | undefined
    const temps: string[] = []
    test.afterEach(async () => {
        if (ctx) await closeApp(ctx)
        ctx = undefined
        await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
        server = undefined
        for (const made of temps.splice(0)) fs.rmSync(made, { recursive: true, force: true })
    })

    test('Logins copies the named site’s cookies once; Google and other sites stay behind', async () => {
        test.setTimeout(120_000)
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t485-root-'))
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t485-ws-'))
        temps.push(root, folder)
        fakeChrome(root)
        server = http.createServer((req, res) => {
            res.setHeader('Content-Type', 'text/html; charset=utf-8')
            res.end(`<!doctype html><title>cookies:${(req.headers.cookie ?? 'none').replace(/[<>]/g, '')}</title>`)
        })
        await new Promise<void>((resolve) => server!.listen(0, '127.0.0.1', resolve))
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`

        ctx = await launchAppWithWorkspaces([{ id: 'ws-t485', name: 'T485', path: folder, sessions: [{ id: 's-t485', name: 'T485 shell' }] }], {
            settings: { showHomeWorkspace: false },
            env: { CLIMANAGER_TEST_BROWSER_COOKIE_ROOT: root, CLIMANAGER_TEST_BROWSER_KEY: STORAGE_WORD }
        })
        const { page, app } = ctx
        await page.setViewportSize({ width: 1280, height: 860 })
        await page.locator('[data-browser-button]').click()
        await page.locator('[data-browser-address]').fill(url)
        await page.locator('[data-browser-address]').press('Enter')
        const title = page.locator('[data-browser-tab]').first().locator('[data-browser-tab-title]')
        await expect(title).toHaveText('cookies:none', { timeout: 20_000 })

        await page.locator('[data-browser-logins]').click()
        const panel = page.locator('[data-browser-logins-panel]')
        await expect(panel.locator('[data-browser-logins-source] option')).toHaveText(['Google Chrome — Work'])
        await expect(panel.locator('[data-browser-logins-domains]')).toHaveValue('127.0.0.1')
        await expect(panel.locator('[data-browser-logins-scope]')).toHaveText('Every agent session can then use these sites as you, in any Browser tab.')
        await panel.locator('[data-browser-logins-domains]').fill('127.0.0.1, google.com, nothing.example')
        await panel.locator('[data-browser-logins-import]').click()
        await expect(panel.locator('[data-browser-logins-message]')).toContainText('Imported 1 cookie for 127.0.0.1. None for nothing.example. Google', { timeout: 10_000 })
        await expect(panel.locator('[data-browser-logins-message]')).toContainText('Google sign-in is not moved (1)')
        if (SHOTS) {
            fs.mkdirSync(SHOTS, { recursive: true })
            await page.screenshot({ path: path.join(SHOTS, 't485-logins.png') })
        }

        // the panel's Reload button: the server sees the login; nothing expired, nothing of Google, nothing unasked
        await panel.locator('[data-browser-logins-reload]').click()
        await expect(title).toHaveText('cookies:sid=logged-in-42', { timeout: 15_000 })
        const stored = await app.evaluate(async ({ session }) => ({
            browser: (await session.fromPartition('persist:climanager-browser').cookies.get({})).map((c) => `${c.domain}:${c.name}:${c.httpOnly}`),
            expires: (await session.fromPartition('persist:climanager-browser').cookies.get({ name: 'sid' }))[0]?.expirationDate ?? null,
            app: (await session.defaultSession.cookies.get({})).map((c) => c.name)
        }))
        expect(stored.browser).toEqual(['127.0.0.1:sid:true'])
        expect(stored.app).not.toContain('sid')
        // the login keeps Chrome's expiry (a day ahead), not a session cookie or a mis-read 1601-based time
        expect(stored.expires).not.toBeNull()
        expect(Math.abs(stored.expires! - (Date.now() / 1000 + 86_400))).toBeLessThan(600)

        // Clear cookies signs out (two presses)
        // the panel may still be open from the import (its Reload keeps it); Esc closes it without leaving the page
        if (!(await panel.isVisible())) await page.locator('[data-browser-logins]').click()
        await expect(panel).toBeVisible()
        await page.keyboard.press('Escape')
        await expect(panel).toHaveCount(0)
        await expect(page.locator('[data-browser-page][data-active="true"]')).toHaveCount(1)
        await page.locator('[data-browser-logins]').click()
        await page.locator('[data-browser-clear-cookies]').click()
        const afterFirst = await app.evaluate(async ({ session }) => (await session.fromPartition('persist:climanager-browser').cookies.get({})).length)
        expect(afterFirst).toBe(1)
        await page.locator('[data-browser-clear-cookies]').click()
        await expect(panel.locator('[data-browser-logins-message]')).toContainText('Signed out')
        await page.locator('[data-browser-toolbar] button[title="Reload"]').click()
        await expect(title).toHaveText('cookies:none', { timeout: 15_000 })
    })

    test('an imported login is not plain text on disk: the shipped fuse encrypts the cookie file', async () => {
        test.setTimeout(240_000)
        const builderConfig = fs.readFileSync(path.join(__dirname, '../../electron-builder.yml'), 'utf-8')
        expect(builderConfig).toMatch(/^electronFuses:\n\s+enableCookieEncryption: true$/m)

        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t485-root-'))
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t485-ws-'))
        const fusedDir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t485-fused-'))
        temps.push(root, folder, fusedDir)
        fakeChrome(root)
        const stock = require('electron') as unknown as string
        const stockApp = stock.slice(0, stock.indexOf('.app/') + 4)
        execFileSync('cp', ['-cR', stockApp, fusedDir])
        const fusedApp = path.join(fusedDir, path.basename(stockApp))
        const fromBuilder = createRequire(require.resolve('app-builder-lib/package.json', { paths: [path.dirname(require.resolve('electron-builder'))] }))
        const fuses = fromBuilder('@electron/fuses') as {
            flipFuses: (app: string, config: Record<string | number, unknown>) => Promise<unknown>
            FuseVersion: { V1: string }
            FuseV1Options: { EnableCookieEncryption: number }
        }
        await fuses.flipFuses(fusedApp, { version: fuses.FuseVersion.V1, resetAdHocDarwinSignature: true, [fuses.FuseV1Options.EnableCookieEncryption]: true })
        const fused = path.join(fusedApp, stock.slice(stock.indexOf('.app/') + 5))
        const keychainItems = (): string => {
            try { return execFileSync('security', ['find-generic-password', '-s', 'Electron Safe Storage'], { stdio: ['ignore', 'pipe', 'ignore'] }).toString() } catch { return 'none' }
        }
        const keychainBefore = keychainItems()

        const importOnce = async (executablePath?: string): Promise<{ bytes: Buffer; value: string; encrypted: Buffer }> => {
            ctx = await launchAppWithWorkspaces([{ id: 'ws-t485', name: 'T485', path: folder, sessions: [{ id: 's-t485', name: 'T485 shell' }] }], {
                settings: { showHomeWorkspace: false },
                env: { CLIMANAGER_TEST_BROWSER_COOKIE_ROOT: root, CLIMANAGER_TEST_BROWSER_KEY: STORAGE_WORD },
                ...(executablePath ? { executablePath, electronArgs: ['--use-mock-keychain'] } : {})
            })
            const { page, app, userDataDir } = ctx
            await page.locator('[data-browser-button]').click()
            await page.locator('[data-browser-logins]').click()
            const panel = page.locator('[data-browser-logins-panel]')
            await panel.locator('[data-browser-logins-domains]').fill('127.0.0.1')
            await panel.locator('[data-browser-logins-import]').click()
            await expect(panel.locator('[data-browser-logins-message]')).toContainText('Imported 1 cookie for 127.0.0.1', { timeout: 10_000 })
            await app.evaluate(async ({ session }) => session.fromPartition('persist:climanager-browser').cookies.flushStore())
            await app.close()
            ctx = undefined
            const file = path.join(userDataDir, 'Partitions', 'climanager-browser', 'Cookies')
            const bytes = Buffer.concat(['', '-journal', '-wal'].filter((end) => fs.existsSync(file + end)).map((end) => fs.readFileSync(file + end)))
            const db = new DatabaseSync(file, { readOnly: true })
            const row = db.prepare("SELECT value, encrypted_value FROM cookies WHERE name = 'sid'").get() as { value: string; encrypted_value: Uint8Array }
            db.close()
            fs.rmSync(userDataDir, { recursive: true, force: true })
            return { bytes, value: row.value, encrypted: Buffer.from(row.encrypted_value) }
        }

        // the control: without the fuse the login sits in the file as text — so the check below can see it
        const plain = await importOnce()
        expect(plain.value).toBe('logged-in-42')
        expect(plain.bytes.includes('logged-in-42')).toBe(true)

        const sealed = await importOnce(fused)
        expect(sealed.value).toBe('')
        expect(sealed.encrypted.subarray(0, 3).toString()).toBe('v10')
        expect(sealed.bytes.includes('logged-in-42')).toBe(false)
        expect(keychainItems()).toBe(keychainBefore)
    })

    test('test mode without a fake browser folder reads none of the real ones', async () => {
        test.setTimeout(90_000)
        const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t485-ws-'))
        temps.push(folder)
        ctx = await launchAppWithWorkspaces([{ id: 'ws-t485', name: 'T485', path: folder, sessions: [{ id: 's-t485', name: 'T485 shell' }] }], { settings: { showHomeWorkspace: false } })
        const { page } = ctx
        await page.locator('[data-browser-button]').click()
        await page.locator('[data-browser-logins]').click()
        await expect(page.locator('[data-browser-logins-none]')).toBeVisible()
    })
})
