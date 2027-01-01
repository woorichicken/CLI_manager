import { test, expect, _electron as electron } from '@playwright/test'
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { APP_ROOT } from './helpers'

async function stop(child: ChildProcess) {
    if (child.exitCode !== null || child.signalCode !== null) return
    const exited = once(child, 'exit')
    child.kill('SIGKILL')
    await exited
}

// AppKit shares saved state across userData directories. Never seed com.github.Electron.
// CLIMANAGER_TEST_RESTORE_CRASH=1 also crashes two probes and checks the native alert.
test('T2072 ApplePersistenceIgnoreState is registered by will-finish-launching for this launch only (alert check only with CLIMANAGER_TEST_RESTORE_CRASH=1)', async () => {
    test.skip(process.platform !== 'darwin', 'AppKit only')
    const crash = process.env.CLIMANAGER_TEST_RESTORE_CRASH === '1'
    const id = 'local.climanager.t2072.' + randomUUID().toLowerCase()
    const plist = path.join(os.homedir(), 'Library/Preferences', id + '.plist')
    expect(fs.existsSync(plist)).toBe(false)
    const dir = path.join(os.tmpdir(), id + '.noindex')
    fs.mkdirSync(dir, { mode: 0o700 })
    const bundle = path.join(dir, 'Electron.app')
    const executablePath = path.join(bundle, 'Contents/MacOS/Electron')
    const probe = path.join(dir, 'window.cjs')
    function isolatedEnv() {
        const data = fs.mkdtempSync(path.join(dir, 'data-'))
        // Never compete with the installed app for its Control API port.
        fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({ settings: { controlApi: { enabled: false } } }))
        return {
            ...process.env,
            ZDOTDIR: data,
            // Skip fixPath's login shell without changing the home that holds this bundle's saved state.
            PATH: [process.env.PATH, '/usr/local/bin'].filter(Boolean).join(path.delimiter),
            CLIMANGER_TEST_USERDATA: data, CLIMANGER_TEST_HEADLESS: '1',
            CLIMANAGER_HOME: path.join(data, 'home'), CLAUDE_CONFIG_DIR: path.join(data, 'claude'), CODEX_HOME: path.join(data, 'codex')
        } as Record<string, string>
    }
    try {
        const stock = require('electron') as string
        expect(stock).toMatch(/\.app\/Contents\/MacOS\/Electron$/)
        execFileSync('/bin/cp', ['-cR', path.resolve(stock, '../../..'), bundle])
        const info = path.join(bundle, 'Contents/Info.plist')
        // A symlink in the copy must never redirect plutil or codesign into the shared installation.
        for (const file of [info, executablePath]) {
            expect(fs.realpathSync(file)).toBe(path.join(fs.realpathSync(dir), path.relative(dir, file)))
        }
        execFileSync('/usr/bin/plutil', ['-replace', 'CFBundleIdentifier', '-string', id, info])
        execFileSync('/usr/bin/codesign', ['-f', '-s', '-', '--identifier', id, bundle])
        expect(execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', info], { encoding: 'utf8' }).trim()).toBe(id)

        fs.writeFileSync(probe, `
            const { app, BrowserWindow, systemPreferences } = require('electron')
            const fs = require('node:fs')
            const data = process.env.CLIMANGER_TEST_USERDATA
            app.setName('CLI Manager')
            app.setPath('userData', data)
            fs.writeFileSync(data + '/ignore', String(systemPreferences.getUserDefault('ApplePersistenceIgnoreState', 'boolean')))
            app.whenReady().then(async () => {
                app.dock.hide()
                global.window = new BrowserWindow({ show: false })
                await global.window.loadURL('data:text/html,window')
                fs.writeFileSync(data + '/ready', '')
                if (process.argv.includes('--crash-probe')) process.crash()
            })
        `)
        async function runProbe(mode: 'seed' | 'crash' | 'check') {
            const env = isolatedEnv()
            const data = env.CLIMANGER_TEST_USERDATA
            const child = spawn(executablePath, mode === 'crash' ? [probe, '--crash-probe'] : [probe], { env, stdio: 'ignore' })
            try {
                await expect.poll(() => fs.existsSync(path.join(data, 'ignore')), { timeout: 10_000 }).toBe(true)
                expect(fs.readFileSync(path.join(data, 'ignore'), 'utf8')).toBe('false')
                if (crash && mode === 'check') {
                    // The very next launch without the app's registration must still be stuck in the alert.
                    const sample = path.join(dir, 'control.txt')
                    await expect.poll(() => {
                        if (child.exitCode !== null || child.signalCode !== null) throw Error('Control exited')
                        execFileSync('/usr/bin/sample', [String(child.pid), '1', '10', '-file', sample], { timeout: 4000 })
                        return fs.readFileSync(sample, 'utf8').includes('promptToIgnorePersistentStateWithCrashHistory:')
                    }, { timeout: 8000 }).toBe(true)
                    expect(fs.readFileSync(sample, 'utf8')).toContain('[NSAlert runModal]')
                    return
                }
                await expect.poll(() => fs.existsSync(path.join(data, 'ready'))).toBe(true)
                if (mode === 'crash') await expect.poll(() => child.signalCode).toBe('SIGSEGV')
                // AppKit's first flush takes about 15 s. A clean quit can discard the saved state.
                if (mode === 'seed') await new Promise(resolve => setTimeout(resolve, 17_000))
            } finally {
                await stop(child)
            }
        }

        if (crash) {
            await runProbe('seed')
            await runProbe('crash')
            await runProbe('crash')
            await new Promise(resolve => setTimeout(resolve, 12_000))
        }
        const env = isolatedEnv()
        const observer = path.join(dir, 'observe.cjs')
        fs.writeFileSync(observer, `
            const { app, systemPreferences } = require('electron')
            app.once('will-finish-launching', () => {
                const ignore = systemPreferences.getUserDefault('ApplePersistenceIgnoreState', 'boolean')
                require('node:fs').writeFileSync(process.env.CLIMANGER_TEST_USERDATA + '/will-finish-launching', String(ignore))
            })
        `)
        const app = await electron.launch({
            executablePath, args: ['-r', observer, path.join(APP_ROOT, 'out/main/index.js')], env, timeout: 10_000
        })
        const child = app.process()
        try {
            const page = await app.firstWindow({ timeout: 5000 })
            await page.waitForLoadState('domcontentloaded')
            expect(await page.evaluate(async () => {
                const { running, port, error } = await window.api.getControlApiState()
                return { running, port, error }
            })).toEqual({ running: false, port: null, error: undefined })
            expect(await app.evaluate(({ systemPreferences }) =>
                systemPreferences.getUserDefault('ApplePersistenceIgnoreState', 'boolean'))).toBe(true)
            expect(fs.readFileSync(path.join(env.CLIMANGER_TEST_USERDATA, 'will-finish-launching'), 'utf8')).toBe('true')
            await app.close()
        } finally {
            await stop(child)
        }
        await runProbe('check')
        if (fs.existsSync(plist)) {
            const saved = execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', plist], { encoding: 'utf8' })
            expect(JSON.parse(saved)).not.toHaveProperty('ApplePersistenceIgnoreState')
        }
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
        // Flush this temporary domain before unlinking. Otherwise cfprefsd can recreate it after the test.
        if (fs.existsSync(plist)) {
            execFileSync('/usr/bin/defaults', ['delete', id])
            fs.rmSync(plist, { force: true })
        }
    }
})
