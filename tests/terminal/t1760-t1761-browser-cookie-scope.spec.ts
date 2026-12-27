import { expect, test } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
    cleanDomains, cleanStaleCookieSnapshots, CookieSnapshotChangedError, createCookieSnapshotDirectory,
    findChromeLoginProfiles, readChromiumCookies, removeCookieSnapshotDirectory
} from '../../src/main/browser/cookieImport'
import { feedbackSafeElement } from '../../src/renderer/src/components/Feedback/terminalContext'

const chromeTime = (deltaMs: number) => BigInt(Date.now() + deltaMs + 11_644_473_600_000) * 1000n

test('T1760 a stable snapshot can be read while the source holds a write lock', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t1760-busy-'))
    const folder = path.join(root, 'Google', 'Chrome', 'Default', 'Network')
    fs.mkdirSync(folder, { recursive: true })
    const db = new DatabaseSync(path.join(folder, 'Cookies'))
    try {
        db.exec(`CREATE TABLE cookies(host_key TEXT, name TEXT, path TEXT, expires_utc INTEGER,
            is_secure INTEGER, is_httponly INTEGER, samesite INTEGER);
            INSERT INTO cookies VALUES ('demo.test', 'sid', '/', 0, 1, 1, 1);
            BEGIN EXCLUSIVE;`)
        const url = new URL('https://demo.test/login')
        expect(findChromeLoginProfiles(root, url, new Map(), root)).toHaveLength(1)
    } finally {
        db.close()
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('T1760 a changing WAL is retried at most three times and copies are removed', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t1760-revisions-'))
    const folder = path.join(root, 'Google', 'Chrome', 'Default', 'Network')
    const snapshots = path.join(root, 'snapshots')
    fs.mkdirSync(folder, { recursive: true })
    fs.mkdirSync(snapshots)
    const file = path.join(folder, 'Cookies')
    const db = new DatabaseSync(file)
    const copy = fs.copyFileSync
    let copies = 0
    let changeThrough = 1
    try {
        db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
            CREATE TABLE meta(key TEXT, value TEXT); INSERT INTO meta VALUES ('version', '24');
            CREATE TABLE cookies(host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT,
                expires_utc INTEGER, is_secure INTEGER, is_httponly INTEGER, samesite INTEGER);
            INSERT INTO cookies VALUES ('demo.test', 'sid', 'fixture', x'', '/', 0, 1, 1, 1);`)
        const update = db.prepare('UPDATE cookies SET samesite = 3 - samesite')
        fs.copyFileSync = (source, destination, mode) => {
            copy(source, destination, mode)
            expect(mode).toBe(fs.constants.COPYFILE_FICLONE)
            expect(fs.statSync(path.dirname(String(destination))).mode & 0o777).toBe(0o700)
            if (source === file && ++copies <= changeThrough) update.run()
        }
        const url = new URL('https://demo.test/login')
        expect(findChromeLoginProfiles(root, url, new Map(), snapshots)).toHaveLength(1)
        expect(copies).toBe(2)
        expect(fs.readdirSync(snapshots)).toEqual([])

        changeThrough = Infinity
        copies = 0
        expect(findChromeLoginProfiles(root, url, new Map(), snapshots)).toEqual([])
        expect(copies).toBe(3)
        expect(fs.readdirSync(snapshots)).toEqual([])

        copies = 0
        expect(() => readChromiumCookies(file, '', url, snapshots)).toThrow(CookieSnapshotChangedError)
        expect(copies).toBe(3)
        expect(fs.readdirSync(snapshots)).toEqual([])
    } finally {
        fs.copyFileSync = copy
        db.close()
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('T1760 unchanged metadata for 10,000 cookies takes no further snapshots', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t1760-cache-'))
    const folder = path.join(root, 'Google', 'Chrome', 'Default', 'Network')
    const snapshots = path.join(root, 'snapshots')
    fs.mkdirSync(folder, { recursive: true })
    fs.mkdirSync(snapshots)
    const file = path.join(folder, 'Cookies')
    const db = new DatabaseSync(file)
    db.exec(`CREATE TABLE cookies(host_key TEXT, name TEXT, path TEXT, expires_utc INTEGER,
        is_secure INTEGER, is_httponly INTEGER, samesite INTEGER, encrypted_value BLOB);
        WITH RECURSIVE series(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM series WHERE n<10000)
        INSERT INTO cookies SELECT CASE WHEN n=1 THEN 'demo.test' ELSE 'host-'||n||'.demo.test' END,
        'sid', '/', 0, 1, 1, 1, zeroblob(512) FROM series;`)
    db.close()
    const copy = fs.copyFileSync
    const copyTimes: number[] = []
    fs.copyFileSync = (source, destination, mode) => {
        const start = performance.now()
        copy(source, destination, mode)
        copyTimes.push(performance.now() - start)
    }
    try {
        const cache = new Map()
        const url = new URL('https://demo.test/login')
        const measure = () => {
            const start = performance.now()
            expect(findChromeLoginProfiles(root, url, cache, snapshots)).toHaveLength(1)
            return performance.now() - start
        }
        const cold: number[] = []
        for (let sample = 0; sample < 10; sample++) {
            cache.clear()
            cold.push(measure())
        }
        expect(copyTimes).toHaveLength(cold.length)
        const hot = Array.from({ length: 30 }, measure)
        expect(copyTimes).toHaveLength(cold.length)
        expect(fs.readdirSync(snapshots)).toEqual([])
        if (process.env.CLIMANAGER_COOKIE_BENCH === '1') {
            const median = (times: number[]) => [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)].toFixed(2)
            console.log(`T1760 10000 rows / ${fs.statSync(file).size} bytes · clone median ${median(copyTimes)} ms · cold median ${median(cold)} ms · cached median ${median(hot)} ms · cached copies 0`)
        }
    } finally {
        fs.copyFileSync = copy
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('T1760 startup removes only abandoned snapshot directories', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t1760-cleanup-'))
    try {
        const live = createCookieSnapshotDirectory(root)
        const abandoned = path.join(root, 'browser-cookie-snapshots-2147483647-testDb')
        const discarded = path.join(root, 'browser-cookie-snapshots-2147483647-testWl-discarded')
        const unrelated = path.join(root, 'unrelated')
        for (const folder of [live, abandoned, discarded, unrelated]) {
            fs.mkdirSync(folder, { recursive: true })
            fs.writeFileSync(path.join(folder, 'Cookies'), 'test', { mode: 0o600 })
        }
        cleanStaleCookieSnapshots(root)
        expect(fs.readdirSync(root).sort()).toEqual([path.basename(live), 'unrelated'].sort())
        expect(fs.statSync(live).mode & 0o777).toBe(0o700)
        removeCookieSnapshotDirectory(live)
        expect(fs.readdirSync(root)).toEqual(['unrelated'])
    } finally {
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('T1761 feedback omits a selected ancestor or stale description of a private login', () => {
    const doc = { querySelector: (selector: string) => selector === '#toolbar' ? {
        closest: () => null,
        querySelector: (child: string) => child === '[data-feedback-private]' ? {} : null
    } : null }
    const toolbar = { tag: 'div', id: 'toolbar', className: null, selector: '#toolbar', text: 'Browser toolbar', boundingBox: null, attributes: {} }
    expect(feedbackSafeElement(toolbar, doc)).toBeNull()
    expect(feedbackSafeElement({ ...toolbar, selector: '#moved', text: "You're signed in to portal.demo.test in Chrome" }, doc)).toBeNull()
    expect(feedbackSafeElement({ ...toolbar, selector: '#moved', text: 'Chrome may be signed in to portal.demo.test — Work profile.' }, doc)).toBeNull()
    const ordinary = { ...toolbar, selector: '#search', text: 'Search files' }
    expect(feedbackSafeElement(ordinary, doc)).toBe(ordinary)
})

test('T1760 the recommendation reads metadata only, sees WAL commits and ranks usable Chrome profiles', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t1760-'))
    const base = path.join(root, 'Google', 'Chrome')
    const paths = ['Default', 'Profile 3'].map((profile) => path.join(base, profile, 'Network', 'Cookies'))
    const databases = paths.map((file) => {
        fs.mkdirSync(path.dirname(file), { recursive: true })
        const db = new DatabaseSync(file)
        db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
            CREATE TABLE cookies(host_key TEXT, name TEXT, path TEXT, expires_utc INTEGER, is_secure INTEGER,
                is_httponly INTEGER, samesite INTEGER, top_frame_site_key TEXT, is_persistent INTEGER)`)
        return db
    })
    try {
        fs.writeFileSync(path.join(base, 'Local State'), JSON.stringify({ profile: {
            info_cache: { Default: { name: 'Travel profile', active_time: 10 }, 'Profile 3': { name: 'Studio profile', active_time: 20 } },
            last_active_profiles: ['Profile 3', 'Default']
        } }))
        const bad = path.join(base, 'Profile 9', 'Cookies')
        fs.mkdirSync(path.dirname(bad))
        fs.writeFileSync(bad, 'invalid database')
        const [older, recent] = databases.map((db) => db.prepare('INSERT INTO cookies VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'))
        const expires = chromeTime(60_000)
        older.run('ops.demo.test', 'host_login', '/', expires, 1, 1, 1, '', 1)
        recent.run('.demo.test', 'style', '/', expires, 1, 0, 1, '', 1)
        recent.run('.demo.test', 'expired_login', '/', chromeTime(-60_000), 1, 1, 1, '', 1)
        recent.run('ops.demo.test', 'xsrf_token', '/', expires, 1, 1, 1, '', 1)
        recent.run('ops.demo.test', 'cf_clearance', '/', expires, 1, 1, 1, '', 1)
        recent.run('other.demo.test', 'other_login', '/', expires, 1, 1, 1, '', 1)
        recent.run('.test', 'public_suffix', '/', expires, 1, 1, 1, '', 1)
        recent.run('.demo.test', 'private_panel', '/admin', expires, 1, 1, 1, '', 1)
        recent.run('.demo.test', 'partitioned_login', '/', expires, 1, 1, 0, 'https://other.test', 1)
        const cache = new Map()
        const url = new URL('https://ops.demo.test:8443/login')
        expect(findChromeLoginProfiles(root, url, cache, root)).toEqual([{ id: 'chrome:Default', label: 'Travel profile', sharedDomains: [] }])
        const cached = cache.get(paths[0])
        expect(cached).toBeDefined()
        expect(findChromeLoginProfiles(root, url, cache, root)).toHaveLength(1)
        expect(cache.get(paths[0])).toBe(cached)
        recent.run('.demo.test', 'session', '/', 0, 1, 1, -1, '', 0)
        expect(findChromeLoginProfiles(root, url, cache, root)).toEqual([
            { id: 'chrome:Profile 3', label: 'Studio profile', sharedDomains: ['demo.test'] },
            { id: 'chrome:Default', label: 'Travel profile', sharedDomains: [] }
        ])
        expect(findChromeLoginProfiles(root, new URL('https://accounts.google.com/login'), cache, root)).toEqual([])
        expect(findChromeLoginProfiles(root, new URL('http://ops.demo.test/login'), cache, root)).toEqual([])
    } finally {
        for (const db of databases) db.close()
        fs.rmSync(root, { recursive: true, force: true })
    }
})

test('T1761 cookie transfer preserves request scope, prefixes, SameSite and session lifetime', () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'clim-t1761-'))
    const file = path.join(folder, 'Cookies')
    const db = new DatabaseSync(file)
    try {
        db.exec(`CREATE TABLE meta(key TEXT, value TEXT); INSERT INTO meta VALUES ('version', '24');
          CREATE TABLE cookies(host_key TEXT, name TEXT, value TEXT, encrypted_value BLOB, path TEXT, expires_utc INTEGER,
            is_secure INTEGER, is_httponly INTEGER, samesite INTEGER, top_frame_site_key TEXT, is_persistent INTEGER, source_port INTEGER)`)
        const insert = db.prepare("INSERT INTO cookies VALUES (?, ?, 'fixture', x'', ?, ?, ?, 1, ?, ?, ?, ?)")
        const expires = chromeTime(60_000)
        insert.run('ops.demo.co.kr', '__Host-studio', '/', expires, 1, 2, '', 0, 443)
        insert.run('ops.demo.co.kr', '__Host-wrong-path', '/login', expires, 1, 2, '', 1, 443)
        insert.run('.demo.co.kr', '__Host-domain', '/', expires, 1, 1, '', 1, 443)
        insert.run('.demo.co.kr', '__Secure-login', '/login', expires, 1, 0, '', 1, 443)
        insert.run('.demo.co.kr', 'bad_none', '/', expires, 0, 0, '', 1, 443)
        insert.run('.demo.co.kr', 'generic_login', '/', expires, 1, -1, '', 1, 443)
        insert.run('.demo.co.kr', 'wrong_path', '/log', expires, 1, 1, '', 1, 443)
        insert.run('.demo.co.kr', 'chip', '/', expires, 1, 0, 'https://demo.co.kr', 1, 443)
        insert.run('ops.demo.co.kr', 'cf_clearance', '/', expires, 1, 1, '', 1, 443)
        insert.run('.co.kr', 'suffix', '/', expires, 1, 1, '', 1, 443)
        insert.run('demo.co.kr', 'parent_host_only', '/', expires, 1, 1, '', 1, 443)
        insert.run('other.demo.co.kr', 'sibling', '/', expires, 1, 1, '', 1, 443)
        insert.run('.github.io', 'private_suffix', '/', expires, 1, 1, '', 1, 443)
        expect.soft(cleanDomains(['co.kr', 'github.io', 'demo.co.kr'])).toEqual(['demo.co.kr'])
        const manual = readChromiumCookies(file, '', ['demo.co.kr'], folder)
        expect.soft(manual.cookies.map((cookie) => cookie.name)).not.toContain('chip')
        expect.soft(manual.cookies.map((cookie) => cookie.name)).not.toContain('bad_none')
        expect.soft(manual.cookies.map((cookie) => cookie.name)).not.toContain('__Host-domain')
        expect.soft(manual.cookies.find((cookie) => cookie.name === '__Host-studio')?.expirationDate).toBeUndefined()
        const byUrl = readChromiumCookies(file, '', new URL('https://ops.demo.co.kr:8443/login/step'), folder)
        expect(byUrl.cookies.map((cookie) => cookie.name)).toEqual(['__Host-studio', '__Secure-login', 'generic_login'])
        expect(byUrl.cookies[0]).toMatchObject({ url: 'https://ops.demo.co.kr:8443/login/step', path: '/', secure: true, sameSite: 'strict' })
        expect(byUrl.cookies[0].domain).toBeUndefined()
        expect(byUrl.cookies[0].expirationDate).toBeUndefined()
        expect(byUrl.cookies[1]).toMatchObject({ domain: '.demo.co.kr', path: '/login', secure: true, sameSite: 'no_restriction' })
        expect(byUrl.cookies[1].expirationDate).toBeGreaterThan(Date.now() / 1000)
        expect(byUrl.cookies[2].sameSite).toBe('unspecified')
        expect(readChromiumCookies(file, '', new URL('https://ops.github.io/login'), folder).cookies).toEqual([])
        expect(readChromiumCookies(file, '', new URL('http://ops.demo.co.kr/login'), folder).cookies).toEqual([])
    } finally {
        db.close()
        fs.rmSync(folder, { recursive: true, force: true })
    }
})
