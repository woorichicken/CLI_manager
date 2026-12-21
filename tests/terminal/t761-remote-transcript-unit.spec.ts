import { test, expect } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { parseRemoteSync, RemoteTranscripts } from '../../src/main/RemoteTranscripts'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { sandbox } from './fixtures/fake-ssh-host'

test('T761 only the active pane and foreground process supply OpenCode v2 rows, including edits and undo', async () => {
    const box = sandbox()
    const project = join(box.home, 'project')
    const store = join(box.home, 'opencode.db')
    const db = new DatabaseSync(store)
    const sid = 'active'
    const id = 'ses_remote'
    const seen: unknown[] = []
    const remote = new RemoteTranscripts({
        sessions: () => [{ sessionId: sid, target: { host: 'fakehost' } }],
        onConversation: (_, conversation) => seen.push(conversation),
        dir: join(box.root, 'copies'), controlDir: join(box.root, 'cm'), sshBinary: join(box.bin, 'ssh')
    })
    const reader = new TranscriptReader({
        claudeConfigDir: () => '', codexHome: () => '',
        pinnedFile: (conversation, key) => remote.fileFor(conversation, key),
        opencodeStore: () => { throw new Error('read local database') }
    })
    const read = () => reader.read(sid, 'opencode', id)
    const command = (name: string, output: string) =>
        writeFileSync(join(box.bin, name), "#!/bin/sh\ncat <<'END'\n" + output + "\nEND\n", { mode: 0o755 })
    try {
        mkdirSync(project)
        const processes = '10 1 10 10 claude\n20 1 20 22 zsh\n21 20 21 22 claude\n22 20 22 22 opencode'
        command('ps', processes)
        command('tmux', '0 10 other\n1 20 OC | Project')
        command('lsof', `p22\nfcwd\nn${project}\nf8\nn${store}`)
        const registry = join(box.home, '.claude/sessions')
        mkdirSync(registry, { recursive: true })
        for (const pid of [10, 21]) writeFileSync(join(registry, pid + '.json'), JSON.stringify({ sessionId: 'a50b5e3c-7000-4000-8000-000000000761' }))
        db.exec(`
            PRAGMA journal_mode=WAL;
            CREATE TABLE session_v2(id TEXT, directory TEXT, parent_id TEXT, title TEXT, revert TEXT);
            CREATE TABLE session_message(id TEXT, session_id TEXT, type TEXT, seq INTEGER, data TEXT, time_created INTEGER, time_updated INTEGER);
            CREATE TABLE session_part(message_id TEXT, session_id TEXT, ordinal INTEGER, data TEXT, time_updated INTEGER);
            INSERT INTO session_message VALUES ('msg_reply','ses_remote','assistant',1,'{"finish":"stop"}',2,2);
            INSERT INTO session_message VALUES ('msg_prompt','ses_remote','user',0,'{"text":"hello"}',1,1);
            INSERT INTO session_message VALUES ('msg_other','ses_other','user',0,'{"text":"private"}',1,1);
            INSERT INTO session_part VALUES ('msg_reply','ses_remote',1,'{"type":"text","text":"first"}',2);
        `)
        const session = db.prepare('INSERT INTO session_v2 VALUES (?, ?, NULL, ?, NULL)')
        session.run(id, project, 'Project')
        session.run('ses_other', project, 'Other')
        await remote.tick()
        expect(seen).toEqual([{ agent: 'opencode', id }])
        const file = remote.copyPath(sid)
        expect(statSync(file).mode & 0o777).toBe(0o600)
        expect(readFileSync(file, 'utf8')).not.toContain('private')
        expect(read()?.turns.map(t => t.parts[0])).toMatchObject([{ text: 'hello' }, { text: 'first' }])
        await remote.tick()
        expect(read()?.changed).toBe(false)
        db.exec(`UPDATE session_part SET data='{"type":"text","text":"again"}', time_updated=3`)
        await remote.tick()
        expect(read()?.turns[1].parts[0]).toMatchObject({ text: 'again' })
        command('ps', '')
        await remote.tick()
        expect(read()?.turns).toHaveLength(2)
        command('ps', processes)
        db.exec(`UPDATE session_v2 SET revert='{"messageID":"msg_reply"}' WHERE id='ses_remote'`)
        await remote.tick()
        expect(read()?.turns).toHaveLength(1)
        expect(readFileSync(file, 'utf8')).not.toContain('again')
        session.run('ses_duplicate', project, 'Project')
        await remote.tick()
        expect(seen.at(-1)).toBeNull()
        expect(statSync(file).size).toBe(0)
    } finally {
        db.close()
        rmSync(box.root, { recursive: true, force: true })
    }
})

test('T761 a missing copy never consults the local store, even when two hosts share a conversation ID', () => {
    const box = sandbox()
    try {
        const remote = new RemoteTranscripts({
            sessions: () => [], onConversation: () => {}, dir: box.root, controlDir: box.root
        })
        const id = 'ses_shared'
        remote.remember('first', id)
        remote.remember('second', id)
        remote.forget('second')
        const reader = new TranscriptReader({
            claudeConfigDir: () => '', codexHome: () => '',
            pinnedFile: (conversation, key) => remote.fileFor(conversation, key),
            opencodeStore: () => { throw new Error('read local database') }
        })
        expect(reader.read('first', 'opencode', id)).toBeNull()
        expect(remote.fileFor(id, 'local')).toBeUndefined()
    } finally {
        rmSync(box.root, { recursive: true, force: true })
    }
})

test('T761 a cross-agent ID, partial database snapshot or invalid byte range is refused', () => {
    for (const header of ['codex ses_other 0 0 0', 'opencode ses_other 8 0 2', 'opencode ses_other 1 0 2', 'unknown ses_other 2 0 2']) {
        expect(parseRemoteSync(Buffer.from(`MARK\n@@ id ${header}\n[]`), 'MARK')).toEqual([])
    }
})
