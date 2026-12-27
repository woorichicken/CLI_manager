import { expect, test } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { findChromeLoginProfiles, readChromiumCookies } from '../../src/main/browser/cookieImport'
import { closeApp, launchAppWithWorkspaces, type LaunchResult } from './helpers'

const partition = 'persist:browser-cookie-writer-fixture'
const url = new URL('https://cookie-writer.test/login')
const COOKIE_NAMES = ['fixture-baseline', 'fixture-overlap']

function readStoredNames(file: string): string[] {
    const db = new DatabaseSync(file, { readOnly: true })
    try {
        return db.prepare('SELECT name FROM cookies ORDER BY name').all().map(row => String(row.name))
    } finally {
        db.close()
    }
}

for (const mode of ['suggestion', 'import'] as const) {
    test(`T1760 Chromium persists its cookies when saving during a Browser ${mode} read`, async () => {
        const fixture = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'clim-cookie-writer-')))
        const snapshotDirectory = path.join(fixture, 'snapshots')
        fs.mkdirSync(snapshotDirectory, { mode: 0o700 })
        const trigger = path.join(fixture, 'write-now')
        const finished = path.join(fixture, 'write-complete')
        let ctx: LaunchResult | undefined
        try {
            ctx = await launchAppWithWorkspaces(
                [{ id: 'writer-workspace', name: 'Cookie writer fixture', path: fixture, sessions: [] }],
                {
                    noTerminals: true, settings: { showHomeWorkspace: false },
                    env: {
                        HOME: fixture, CLIMANAGER_HOME: path.join(fixture, 'clim'),
                        CLAUDE_CONFIG_DIR: path.join(fixture, 'claude'), CODEX_HOME: path.join(fixture, 'codex')
                    }
                }
            )
            const profile = await ctx.app.evaluate(async ({ session }, paths) => {
                const fs = process.getBuiltinModule('node:fs')!
                const writer = session.fromPartition(paths.partition)
                const cookie = { url: paths.url, value: 'synthetic', httpOnly: true, expirationDate: Date.now() / 1000 + 3600 }
                await writer.cookies.set({ ...cookie, name: paths.names[0] })
                await writer.cookies.flushStore()
                const timer = setInterval(() => {
                    if (!fs.existsSync(paths.trigger)) return
                    clearInterval(timer)
                    const finish = (state: string) => {
                        fs.writeFileSync(paths.finished + '.tmp', state)
                        fs.renameSync(paths.finished + '.tmp', paths.finished)
                    }
                    void writer.cookies.set({ ...cookie, name: paths.names[1] })
                        .then(() => writer.cookies.flushStore())
                        .then(() => finish('flushed'))
                        .catch(() => finish('error'))
                }, 2)
                timer.unref()
                return writer.getStoragePath()
            }, { partition, url: url.href, names: COOKIE_NAMES, trigger, finished })

            expect(profile).not.toBeNull()
            const cookieFile = path.join(profile!, 'Cookies')
            expect(readStoredNames(cookieFile)).toEqual([COOKIE_NAMES[0]])
            const database = new DatabaseSync(cookieFile, { readOnly: true })
            try {
                expect(database.prepare('PRAGMA journal_mode').get()?.journal_mode).toBe('delete')
            } finally {
                database.close()
            }
            const fakeChrome = path.join(fixture, 'fake-chrome')
            const root = path.join(fakeChrome, 'Google', 'Chrome')
            fs.mkdirSync(root, { recursive: true })
            fs.symlinkSync(profile!, path.join(root, 'Default'), 'dir')

            const prepare = DatabaseSync.prototype.prepare
            let overlapped = false
            let flushResult = ''
            DatabaseSync.prototype.prepare = function (sql: string) {
                const statement = prepare.call(this, sql)
                if (!overlapped && sql.startsWith('SELECT rowid, host_key, name, path')) {
                    overlapped = true
                    const opened = String(prepare.call(this, 'PRAGMA database_list').get()?.file)
                    expect(path.dirname(path.dirname(opened))).toBe(snapshotDirectory)
                    expect(fs.statSync(opened).mode & 0o777).toBe(0o600)
                    statement.setReadBigInts(true)
                    const cursor = statement.iterate()
                    try {
                        expect(cursor.next().done).toBe(false)
                        fs.writeFileSync(trigger, '')
                        const deadline = Date.now() + 4000
                        const pause = new Int32Array(new SharedArrayBuffer(4))
                        while (!fs.existsSync(finished) && Date.now() < deadline) Atomics.wait(pause, 0, 0, 5)
                        flushResult = fs.readFileSync(finished, 'utf8')
                    } finally {
                        cursor.return?.()
                    }
                }
                return statement
            }
            let size: number
            try {
                size = (mode === 'suggestion'
                    ? findChromeLoginProfiles(fakeChrome, url, new Map(), snapshotDirectory)
                    : readChromiumCookies(cookieFile, '', url, snapshotDirectory).cookies).length
            } finally {
                DatabaseSync.prototype.prepare = prepare
            }
            expect(overlapped).toBe(true)
            expect(flushResult).toBe('flushed')
            await ctx.app.close()
            expect(readStoredNames(cookieFile)).toEqual(COOKIE_NAMES)
            expect(size).toBe(1)
            expect(fs.readdirSync(snapshotDirectory)).toEqual([])
        } finally {
            if (ctx) await closeApp(ctx)
            fs.rmSync(fixture, { recursive: true, force: true })
        }
    })
}
