import { expect, test } from '@playwright/test'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { batchRemoteConversations, RemoteTranscripts } from '../../src/main/RemoteTranscripts'
import type { Workspace } from '../../src/shared/types'
import { sandbox } from './fixtures/fake-ssh-host'

test('T1851 a remote OpenCode /new clears even a --session conversation on the viewing Mac', async () => {
    const box = sandbox({ tmux: false })
    const database = join(box.home, 'opencode.db')
    const db = new DatabaseSync(database)
    const [one, two] = ['ses_old', 'ses_new']
    const input = JSON.parse(readFileSync(join(__dirname, 'fixtures/opencode/2.5.1/multi.json'), 'utf8'))
    const sessionId = 's1'
    const target = { host: 'fakehost' }
    const session = { sessionId, target, title: '', pid: 10, opencodeHome: false }
    const workspaces = [{ sessions: [{ id: sessionId, remote: target }] }] as Workspace[]
    const changes: (string | null)[] = []
    const remote = new RemoteTranscripts({
        sessions: () => [session],
        onConversation: batchRemoteConversations({
            workspaces: () => workspaces, save: () => {}, defaults: () => () => undefined,
            remember: (id, value) => remote.remember(id, value),
            publish: updates => changes.push(...updates.map(update => update.conversation?.id ?? null))
        }),
        dir: join(box.root, 'copies'), controlDir: join(box.root, 'cm'), sshBinary: join(box.bin, 'ssh')
    })
    try {
        writeFileSync(join(box.bin, 'ps'), '#!/bin/sh\necho "10 1 10 10 opencode --session ses_old"\n', { mode: 0o755 })
        writeFileSync(join(box.bin, 'lsof'), `#!/bin/sh\nprintf '%s\\n' p10 fcwd 'n${box.home}' f8 'n${database}'\n`, { mode: 0o755 })
        db.exec(`
            CREATE TABLE session_v2(id TEXT, directory TEXT, parent_id TEXT, title TEXT, revert TEXT);
            CREATE TABLE session_message(id TEXT, session_id TEXT, type TEXT, seq INTEGER, data TEXT, time_created INTEGER, time_updated INTEGER);
        `)
        const title = (text: string) => input.rows.find((row: { text?: string }) => row.text === text).title
        for (const [id, text] of [[one, 'left-first'], [two, 'new-first']]) {
            db.prepare('INSERT INTO session_v2 VALUES (?, ?, NULL, ?, NULL)').run(id, box.home, title(text))
            db.prepare("INSERT INTO session_message VALUES (?, ?, 'user', 0, ?, 1, 1)").run('msg_' + id, id, JSON.stringify({ text }))
        }
        await remote.tick() // --session before the first named frame
        session.title = 'OC | ' + title('left-first')
        await remote.tick()
        expect(changes).toEqual([one])
        session.title = 'OpenCode'
        session.opencodeHome = true
        await remote.tick()
        expect(changes).toEqual([one, null])
        expect(workspaces[0].sessions[0].remote?.conversation).toBeUndefined()
        expect(remote.fileFor(one, sessionId)).toBeUndefined()
        session.opencodeHome = false // typing hides the home hint
        await remote.tick()
        expect(changes).toEqual([one, null])
        session.title = 'OC | ' + title('new-first')
        await remote.tick()
        expect(changes).toEqual([one, null, two])
        expect(workspaces[0].sessions[0].remote?.conversation?.id).toBe(two)
        expect(remote.fileFor(one, sessionId)).toBeUndefined()
        const text = readFileSync(remote.fileFor(two, sessionId)!, 'utf8')
        expect(text).toContain('new-first')
        expect(text).not.toContain('left-first')
    } finally {
        db.close()
        rmSync(box.root, { recursive: true, force: true })
    }
})
