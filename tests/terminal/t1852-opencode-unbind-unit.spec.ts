import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { OpencodeSessionSync } from '../../src/main/OpencodeSessionSync'

test('T1852 /new before the end of a process scan releases its link immediately and only once', async ({}, info) => {
    const capture = JSON.parse(readFileSync(join(__dirname, 'fixtures/opencode/2.5.1/multi.json'), 'utf8'))
    const name = capture.rows.find((row: { text?: string }) => row.text === 'left-first').title
    const store = info.outputPath('opencode.db')
    const db = new DatabaseSync(store)
    try {
        db.exec(`
            CREATE TABLE session_v2 (id text PRIMARY KEY, parent_id text, directory text, title text, time_updated integer);
            CREATE TABLE session_message (id text PRIMARY KEY);
        `)
        db.prepare('INSERT INTO session_v2 VALUES (?, NULL, ?, ?, ?)').run('ses_one', __dirname, name, Date.now())
    } finally {
        db.close()
    }
    const events: string[] = []
    let title = 'OpenCode'
    let screen = capture.screens['new-home']
    let second = false
    const sync = new OpencodeSessionSync({
        defaultStore: () => store,
        fullScanMs: 0,
        ptyPids: () => new Map([[100, 'main'], [200, 'other']]),
        title: id => id === 'main' ? title : null,
        screen: () => screen,
        processes: async () => [
            { pid: 101, ppid: 100, age: 20, args: 'opencode --session ses_one' },
            { pid: 201, ppid: 200, age: 10, args: 'opencode' }
        ],
        openFiles: async pid => {
            if (pid === 201 && second) {
                title = 'OpenCode'
                sync.noteScreen('main')
                sync.noteScreen('main')
                screen = [] // typing already hid the home hint before lsof returned
            }
            return { cwd: __dirname, files: [store] }
        },
        onSession: (_, id) => events.push(id),
        onUnbound: (_, id) => events.push('clear ' + id)
    })
    await sync.tick()
    sync.noteScreen('main') // redraw during startup, no named conversation seen yet
    expect(events).toEqual(['ses_one'])
    title = 'OC | ' + name
    await sync.tick()
    second = true
    await sync.tick()
    expect(events).toEqual(['ses_one', 'clear ses_one'])
    await sync.tick()
    expect(events).toEqual(['ses_one', 'clear ses_one'])
})
