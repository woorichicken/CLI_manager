import { test, expect } from '@playwright/test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { OpencodeSessionSync } from '../../src/main/OpencodeSessionSync'

const home: string[] = JSON.parse(readFileSync(join(__dirname, 'fixtures/opencode/2.5.1/multi.json'), 'utf8')).screens['new-home']

test('T1845 a confirmed OpenCode home releases the previous conversation without undoing a resume', async ({}, info) => {
    const store = info.outputPath('opencode.db')
    const db = new DatabaseSync(store)
    try {
        db.exec(`
            CREATE TABLE session_v2 (id text PRIMARY KEY, parent_id text, directory text, title text, time_updated integer);
            CREATE TABLE session_message (id text PRIMARY KEY);
        `)
        const add = db.prepare('INSERT INTO session_v2 VALUES (?, NULL, ?, ?, ?)')
        for (const [id, title] of [['ses_one', 'First'], ['ses_two', 'Second'], ['ses_left', 'Shared'], ['ses_right', 'Shared']]) {
            add.run(id, __dirname, title, Date.now())
        }
    } finally {
        db.close()
    }

    let title = 'OpenCode'
    let screen = home
    let pid = 101
    let resume = 'ses_one'
    const events: string[] = []
    const sync = new OpencodeSessionSync({
        defaultStore: () => store,
        ptyPids: () => new Map([[100, 'terminal']]),
        title: () => title,
        screen: () => screen,
        processes: async () => [{ pid, ppid: 100, age: 20, args: 'opencode --session ' + resume }],
        openFiles: async () => ({ cwd: __dirname, files: [store] }),
        onSession: (_, id) => events.push(id),
        onUnbound: (_, id) => events.push('clear ' + id)
    })
    // A startup redraw still belongs to the command line's conversation.
    await sync.tick()
    title = 'OC | First'
    await sync.tick()
    title = 'OpenCode'
    // A quoted hint outside the composer is not evidence of a new conversation.
    const hint = home.find(line => line.includes('Ask anything'))!
    screen = [hint, ...home.filter(line => line !== hint)]
    await sync.tick()
    expect(events).toEqual(['ses_one'])

    // The home frame can land a tick after the title. Even a full scan must not restore --session.
    screen = home
    await sync.tick()
    await sync.tick(Date.now() + 35_000)
    expect(events).toEqual(['ses_one', 'clear ses_one'])
    title = 'OC | Second'
    await sync.tick()
    expect(events.at(-1)).toBe('ses_two')

    // The new command has its own resume argument and may start on the home frame.
    pid++
    resume = 'ses_two'
    title = 'OpenCode'
    await sync.tick()
    title = 'OC | Second'
    await sync.tick()
    expect(events).toEqual(['ses_one', 'clear ses_one', 'ses_two'])

    // A quick switch between scans may miss the home screen entirely.
    title = 'OC | Shared'
    await sync.tick()
    expect(events).toEqual(['ses_one', 'clear ses_one', 'ses_two', 'clear ses_two'])
})
