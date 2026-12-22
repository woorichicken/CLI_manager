import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
    asOfWords,
    cannotReachWords,
    catalogOnlyRows,
    hostUnreachable,
    readHostCatalogCopy,
    readHostCatalogRows,
    type HostCatalogState
} from '../../src/shared/hostCatalog'
import { HostCatalog, HOST_CATALOG_PATH } from '../../src/main/HostCatalog'
import { HostSessions, type HostSessionsHost } from '../../src/main/HostSessions'
import type { PtyDaemonTerminalInfo } from '../../src/main/ptyDaemon/protocol'

/**
 * T803 — decision 0030 (2026-12-21): each Mac keeps the last session list of each Remote host that runs CLI Manager,
 * and a host that does not answer is shown as of its last answer. No Electron: the host's Control API is a function,
 * the copy goes to a temp folder. Fails on the code before 0030: the modules do not exist.
 */

const KEY = ['sk', 'ant', 'api03', 'T803abcdefghijklmnopqrstuvwxyz0123456789'].join('-')

const catalogRow = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    id,
    name: `session ${id}`,
    workspaceName: 'proj',
    sessionFolder: null,
    role: null,
    tags: [],
    openedBy: null,
    from: null,
    state: 'idle',
    awaitingInput: false,
    lastLine: '',
    lastOutputAt: 0,
    bot: null,
    ...extra
})

const HOST: HostSessionsHost = { target: 'mini', hostId: 'h-mini', name: 'Mac mini' }

function tempDir(): string {
    return fs.mkdtempSync(path.join(os.tmpdir(), 't803-'))
}

test.describe('T803 host catalog rows', () => {
    test('the catalog view and an older host’s full records read the same; other Macs’ rows and bad ids are dropped', () => {
        const rows = readHostCatalogRows([
            catalogRow('aaaa1111', { lastLine: `export TOKEN=${KEY}`, lastOutputAt: 1234, sessionFolder: 'Work', from: 'MacBook' }),
            { id: 'bbbb2222', name: 'old host', workspaceName: 'w', state: 'busy', awaitingInput: true, sessionFolder: { id: 'f', name: 'Folder' }, remote: null, memo: 'secret memo', cwd: '/Users/x' },
            { id: 'cccc3333', name: 'runs elsewhere', remote: { host: 'third' } },
            { id: '../etc', name: 'bad id' },
            { id: 'dddd4444', name: '   ' },
            catalogRow('aaaa1111', { name: 'duplicate' }),
            'junk'
        ], (line) => line.replace(KEY, '[REDACTED]'))
        expect(rows.map((r) => r.id)).toEqual(['aaaa1111', 'bbbb2222'])
        expect(rows[0]).toMatchObject({ sessionFolder: 'Work', from: 'MacBook', lastOutputAt: 1234, lastLine: 'export TOKEN=[REDACTED]' })
        expect(rows[1]).toMatchObject({ sessionFolder: 'Folder', state: 'busy', awaitingInput: true, lastLine: '' })
        expect(JSON.stringify(rows)).not.toContain('secret memo')
        expect(JSON.stringify(rows)).not.toContain('/Users/x')
        expect(readHostCatalogRows({ not: 'a list' })).toEqual([])
    })

    test('a copy on disk reads back; a broken one is no copy', () => {
        expect(readHostCatalogCopy({ readAt: 5, sessions: [catalogRow('aaaa1111')] })?.sessions).toHaveLength(1)
        expect(readHostCatalogCopy({ readAt: 0, sessions: [] })).toBeNull()
        expect(readHostCatalogCopy('nope')).toBeNull()
    })

    test('list rows are the host’s sessions with no session here, not dismissed, not a bot', () => {
        const copy = { readAt: 1, sessions: readHostCatalogRows([catalogRow('a1'), catalogRow('a2'), catalogRow('a3'), catalogRow('a4', { bot: 'event' })]) }
        expect(catalogOnlyRows(copy, new Set(['a1']), ['a2']).map((r) => r.id)).toEqual(['a3'])
        expect(catalogOnlyRows(null, new Set())).toEqual([])
    })

    test('unreachable means neither the daemon nor the API answered', () => {
        expect(hostUnreachable('down', 'down')).toBe(true)
        expect(hostUnreachable('down', 'unknown')).toBe(true)
        expect(hostUnreachable('down', 'ok')).toBe(false) // the host's daemon is off, its app answers
        expect(hostUnreachable('ok', 'down')).toBe(false) // its app is closed, the daemon keeps its sessions
        expect(hostUnreachable('unsupported', 'down')).toBe(true)
        expect(hostUnreachable('unsupported', 'unknown')).toBe(false)
        expect(hostUnreachable('unknown', 'unknown')).toBe(false)
        // review: the first daemon look still under way, the host's app closed — not a verdict yet
        expect(hostUnreachable('unknown', 'down')).toBe(false)
    })

    test('as-of words: the time today, then yesterday, the weekday, the date', () => {
        const now = new Date(2026, 11, 22, 9, 30).getTime()
        const time = (at: number): string => new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' }).format(at)
        const today = new Date(2026, 11, 22, 0, 5).getTime()
        const yesterday = new Date(2026, 11, 21, 23, 50).getTime()
        const fourDays = new Date(2026, 11, 18, 12, 0).getTime()
        const old = new Date(2026, 11, 10, 12, 0).getTime()
        expect(asOfWords(today, now, 'en-US')).toBe(time(today))
        expect(asOfWords(yesterday, now, 'en-US')).toBe(`yesterday, ${time(yesterday)}`)
        expect(asOfWords(fourDays, now, 'en-US')).toBe(new Intl.DateTimeFormat('en-US', { weekday: 'long' }).format(fourDays))
        expect(asOfWords(old, now, 'en-US')).toBe(new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric' }).format(old))
        expect(cannotReachWords('Mac mini', today, now, 'en-US')).toBe(`Can't reach Mac mini · as of ${time(today)}`)
        expect(cannotReachWords('Mac mini', null, now, 'en-US')).toBe("Can't reach Mac mini")
    })
})

test.describe('T803 HostCatalog', () => {
    function make(options: { dir?: string; visible?: boolean; here?: Array<string | { id: string; remote: { host: string; via?: string } }>; hosts?: HostSessionsHost[] } = {}) {
        const dir = options.dir ?? path.join(tempDir(), 'host-catalog')
        const calls: string[] = []
        let answer: () => Promise<{ status: number; body: Buffer }> = async () => ({
            status: 200,
            body: Buffer.from(JSON.stringify([catalogRow('a1'), catalogRow('a2', { lastLine: `key ${KEY}` })]))
        })
        const sent: HostCatalogState[] = []
        let now = 1_000_000
        let visible = options.visible ?? true
        const catalog = new HostCatalog({
            dir,
            hosts: () => options.hosts ?? [HOST],
            call: async (_host, requestPath) => {
                calls.push(requestPath)
                return answer()
            },
            visible: () => visible,
            sessionsHere: () => (options.here ?? []).map((entry) => (typeof entry === 'string' ? { id: entry } : entry)),
            dismissed: () => [],
            onChange: (state) => sent.push(state),
            now: () => now
        })
        return {
            catalog,
            dir,
            calls,
            sent,
            answer: (next: typeof answer) => (answer = next),
            setNow: (at: number) => (now = at),
            setVisible: (on: boolean) => (visible = on)
        }
    }

    test('a look keeps the list in <hostId>.json, 0600 in a 0700 folder, masked', async () => {
        const t = make({ here: ['a1'] })
        await t.catalog.tick()
        expect(t.calls).toEqual([HOST_CATALOG_PATH])
        const file = path.join(t.dir, 'h-mini.json')
        expect(fs.statSync(file).mode & 0o777).toBe(0o600)
        expect(fs.statSync(t.dir).mode & 0o777).toBe(0o700)
        const text = fs.readFileSync(file, 'utf8')
        expect(text).not.toContain(KEY)
        expect(JSON.parse(text)).toMatchObject({ readAt: 1_000_000 })
        const state = t.catalog.state()
        expect(state.hosts[0]).toMatchObject({ hostId: 'h-mini', name: 'Mac mini', unreachable: false, asOf: 1_000_000 })
        expect(state.hosts[0].rows.map((r) => r.id)).toEqual(['a2'])
        expect(t.sent.length).toBeGreaterThan(0)
    })

    test('a failed read keeps the last copy; with the daemon down too the host is unreachable as of its last answer', async () => {
        const t = make()
        await t.catalog.tick()
        t.setNow(2_000_000)
        t.answer(async () => ({ status: 409, body: Buffer.from('{"error":"remote_api_off"}') }))
        await t.catalog.tick()
        t.catalog.noteDaemon('h-mini', 'down')
        let host = t.catalog.state().hosts[0]
        expect(host).toMatchObject({ unreachable: true, asOf: 1_000_000 })
        expect(host.rows.map((r) => r.id)).toEqual(['a1', 'a2'])
        expect(JSON.parse(fs.readFileSync(path.join(t.dir, 'h-mini.json'), 'utf8')).readAt).toBe(1_000_000)
        t.answer(async () => {
            throw new Error('ssh: connect to host mini port 22: Operation timed out')
        })
        await t.catalog.tick()
        expect(t.catalog.state().hosts[0].rows).toHaveLength(2)
        // the daemon answers again: reachable, as of now
        t.setNow(3_000_000)
        t.catalog.noteDaemon('h-mini', 'ok')
        host = t.catalog.state().hosts[0]
        expect(host).toMatchObject({ unreachable: false, asOf: 3_000_000 })
    })

    test('no window showing: the API is not asked — Retry asks anyway', async () => {
        const t = make({ visible: false })
        await t.catalog.tick()
        expect(t.calls).toEqual([])
        await t.catalog.retry()
        expect(t.calls).toEqual([HOST_CATALOG_PATH])
    })

    test('the copy is read back at start; a removed host’s copy is deleted', async () => {
        const dir = path.join(tempDir(), 'host-catalog')
        const first = make({ dir })
        await first.catalog.tick()
        fs.writeFileSync(path.join(dir, 'h-gone.json'), JSON.stringify({ readAt: 5, sessions: [] }), { mode: 0o600 })
        const second = make({ dir, visible: false })
        second.catalog.load()
        expect(second.catalog.state().hosts[0]).toMatchObject({ asOf: 1_000_000, unreachable: false })
        expect(second.catalog.state().hosts[0].rows).toHaveLength(2)
        expect(fs.existsSync(path.join(dir, 'h-gone.json'))).toBe(false)
        const third = make({ dir, hosts: [] })
        await third.catalog.tick()
        expect(fs.existsSync(path.join(dir, 'h-mini.json'))).toBe(true) // never loaded into this one: kept for load()
        third.catalog.load()
        expect(fs.existsSync(path.join(dir, 'h-mini.json'))).toBe(false)
    })

    test('an unchanged list is written again only after a minute', async () => {
        const t = make()
        await t.catalog.tick()
        const file = path.join(t.dir, 'h-mini.json')
        t.setNow(1_030_000)
        await t.catalog.tick()
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).readAt).toBe(1_000_000)
        t.setNow(1_061_000)
        await t.catalog.tick()
        expect(JSON.parse(fs.readFileSync(file, 'utf8')).readAt).toBe(1_061_000)
    })
})

test.describe('T803 review fixes', () => {
    test('only sessions in the host\'s daemon are greyed and refused; an ssh + tmux one to the same Mac is not', async () => {
        const dir = path.join(tempDir(), 'host-catalog')
        let now = 1_000_000
        const catalog = new HostCatalog({
            dir,
            hosts: () => [HOST],
            call: async () => ({ status: 409, body: Buffer.from('{}') }),
            visible: () => true,
            sessionsHere: () => [
                { id: 'daemon-1', remote: { host: 'mini', via: 'daemon' } },
                { id: 'tmux-1', remote: { host: 'mini' } },
                { id: 'local-1' }
            ],
            dismissed: () => [],
            onChange: () => {},
            now: () => now
        })
        await catalog.tick()
        catalog.noteDaemon('h-mini', 'down')
        expect(catalog.state().hosts[0]).toMatchObject({ unreachable: true, sessionIds: ['daemon-1'] })
        expect(catalog.inputRefusal('mini', 'daemon-1')).toContain("Can't reach Mac mini")
        expect(catalog.inputRefusal('mini', 'tmux-1')).toBeNull()
        expect(catalog.inputRefusal('other', 'local-1')).toBeNull()
        // a verdict nobody renewed for over three looks says nothing any more
        now += 60_000
        expect(catalog.state().hosts[0].unreachable).toBe(false)
    })

    test('a kept copy that cannot be removed or read does not throw out of start or a look', async () => {
        const dir = path.join(tempDir(), 'host-catalog')
        fs.mkdirSync(path.join(dir, 'h-gone.json'), { recursive: true })
        fs.writeFileSync(path.join(dir, 'h-gone.json', 'inside'), 'x')
        const catalog = new HostCatalog({
            dir,
            hosts: () => [],
            call: async () => ({ status: 200, body: Buffer.from('[]') }),
            visible: () => true,
            sessionsHere: () => [],
            dismissed: () => [],
            onChange: () => {}
        })
        expect(() => catalog.load()).not.toThrow()
        await expect(catalog.tick()).resolves.toBeUndefined()
    })

    test('a host removed while it was being asked: its copy is not written back', async () => {
        const dir = path.join(tempDir(), 'host-catalog')
        let hosts = [HOST]
        let release: () => void = () => {}
        const catalog = new HostCatalog({
            dir,
            hosts: () => hosts,
            call: () => new Promise((resolve) => {
                release = () => resolve({ status: 200, body: Buffer.from(JSON.stringify([catalogRow('a1')])) })
            }),
            visible: () => true,
            sessionsHere: () => [],
            dismissed: () => [],
            onChange: () => {}
        })
        const first = catalog.tick()
        await new Promise((resolve) => setTimeout(resolve, 10))
        hosts = []
        const second = catalog.retry()
        release()
        await first
        await second
        expect(fs.existsSync(path.join(dir, 'h-mini.json'))).toBe(false)
    })
})

test.describe('T803 HostSessions tells how its look went', () => {
    test('ok · down (threw) · unsupported (null)', async () => {
        const looks: string[] = []
        let list: () => Promise<PtyDaemonTerminalInfo[] | null> = async () => []
        const store = { data: {} as Record<string, unknown>, get(k: string) { return this.data[k] }, set(k: string, v: unknown) { this.data[k] = v } }
        const sessions = new HostSessions({
            store,
            hosts: () => [HOST],
            list: () => list(),
            open: async () => {},
            close: () => {},
            noteLook: (_host, look) => looks.push(look)
        })
        await sessions.tick()
        list = async () => {
            throw new Error('no answer')
        }
        await sessions.tick()
        list = async () => null
        await sessions.tick()
        expect(looks).toEqual(['ok', 'down', 'unsupported'])
    })
})
