import { test, expect } from '@playwright/test'
import { mkdtempSync, realpathSync, rmSync } from 'fs'
import { createRequire } from 'module'
import { tmpdir } from 'os'
import path from 'path'
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite'
import { isInteractiveOpencode, OpencodeSessionSync, resumableCommand } from '../../src/main/OpencodeSessionSync'

const { DatabaseSync } = createRequire(__filename)('node:sqlite') as { DatabaseSync: typeof DatabaseSyncType }
const TITLE = 'Compare red and blue'
const CLI = '/opt/homebrew/Cellar/opencode/2.4.3/bin/opencode'
let root: string

test.beforeAll(() => { root = realpathSync(mkdtempSync(path.join(tmpdir(), 't221-'))) })
test.afterAll(() => rmSync(root, { recursive: true, force: true }))

// Keep the familiar 1.x table shape here to isolate process selection from the v2 row adapter tests.
function seedStore(file: string, session: string): void {
    const db = new DatabaseSync(file)
    try {
        db.exec(`
          CREATE TABLE session (id text PRIMARY KEY, parent_id text, directory text, title text, time_updated integer);
          CREATE TABLE message (id text PRIMARY KEY);
          CREATE TABLE part (id text PRIMARY KEY);
        `)
        db.prepare('INSERT INTO session VALUES (?, NULL, ?, ?, ?)').run(session, root, TITLE, Date.now())
    } finally {
        db.close()
    }
}

test('T221 OpenCode 2.4.3 full TUI, service, and CLI commands are distinct', () => {
    expect(isInteractiveOpencode(`${CLI} --standalone --session ses_abc`)).toBe(true)
    expect(isInteractiveOpencode(`${CLI} --server http://127.0.0.1:49374 --session ses_abc`)).toBe(true)
    expect(resumableCommand(`${CLI} --standalone --session ses_abc`)).toBe('opencode --standalone')
    expect(resumableCommand(`${CLI} --server http://127.0.0.1:49374 -s ses_abc`)).toBe('opencode --server http://127.0.0.1:49374')
    for (const args of ['serve --stdio --port 0', 'serve --service', 'service status', 'api --help', 'reload', 'mini --model opencode/big-pickle', '--completions zsh']) {
        expect(isInteractiveOpencode(`${CLI} ${args}`), args).toBe(false)
    }
})

test('T221 standalone TUI is matched through its private server even when the default store is missing', async () => {
    const privateStore = path.join(root, 'private.db')
    seedStore(privateStore, 'ses_private')
    const defaultStore = path.join(root, 'default.db')
    const reports: string[][] = []
    const opened: number[] = []
    const sync = new OpencodeSessionSync({
        defaultStore: () => defaultStore,
        ptyPids: () => new Map([[100, 'term']]),
        title: () => `OC | ${TITLE}`,
        processes: async () => [
            { pid: 10, ppid: 1, age: 900, args: `${CLI} serve --service` },
            { pid: 100, ppid: 20, age: 300, args: '-zsh' },
            { pid: 101, ppid: 100, age: 12, args: `${CLI} --standalone` },
            { pid: 102, ppid: 101, age: 12, args: `${CLI} serve --stdio --port 0` }
        ],
        openFiles: async (pid) => {
            opened.push(pid)
            return { cwd: root, files: pid === 102 ? [privateStore, `${privateStore}-wal`] : [] }
        },
        onSession: (...report) => reports.push(report)
    })
    await sync.tick()
    expect(opened).toEqual([101, 102])
    expect(reports).toEqual([['term', 'ses_private', 'opencode --standalone']])
})

test('T221 default shared store belongs to its full TUI only', async () => {
    const sharedStore = path.join(root, 'shared.db')
    seedStore(sharedStore, 'ses_shared')
    const reports: string[][] = []
    const opened: number[] = []
    const sync = new OpencodeSessionSync({
        defaultStore: () => sharedStore,
        ptyPids: () => new Map([[100, 'remote'], [200, 'private'], [301, 'shared']]),
        title: () => `OC | ${TITLE}`,
        processes: async () => [
            { pid: 10, ppid: 1, age: 900, args: `${CLI} serve --service` },
            { pid: 101, ppid: 100, age: 12, args: `${CLI} --server=http://localhost:9123` },
            { pid: 201, ppid: 200, age: 12, args: `${CLI} --standalone` },
            { pid: 301, ppid: 300, age: 12, args: CLI }
        ],
        openFiles: async (pid) => {
            opened.push(pid)
            return { cwd: root, files: [] }
        },
        onSession: (...report) => reports.push(report)
    })
    await sync.tick()
    expect(opened).toEqual([101, 201, 301])
    expect(reports).toEqual([['shared', 'ses_shared', 'opencode']])
})
