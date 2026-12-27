import { test, expect } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import { appendFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { join } from 'path'
import { parseRemoteSync, RemoteTranscripts } from '../../src/main/RemoteTranscripts'
import { showsTyped } from '../../src/main/remoteResume'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { shQuote } from '../../src/shared/remoteSession'
import { sandbox } from './fixtures/fake-ssh-host'

test('T761 only the active pane and foreground process supply OpenCode v2 rows, including edits and undo', async () => {
    const box = sandbox()
    const project = join(box.home, '한글 작업')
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
        const processes = [
            '10 1 10 10 claude', '20 1 20 22 zsh', '21 20 21 22 claude',
            '22 20 22 22 node /usr/bin/opencode', '23 22 22 22 opencode'
        ].join('\n')
        command('ps', processes)
        writeFileSync(join(box.bin, 'tmux'), [
            '#!/bin/sh',
            'echo "0 10 other"',
            'case " $* " in',
            '  *" -u "*) echo "1 20 OC | 한글 제목" ;;',
            '  *) echo "1 20 OC | ____ ____" ;;',
            'esac'
        ].join('\n'))
        command('lsof', `p22\nfcwd\nn${project}\np23\nfcwd\nn${project}\nf8\nn${store}`)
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
        session.run(id, project, '한글 제목')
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
        session.run('ses_duplicate', project, '한글 제목')
        await remote.tick()
        expect(seen.at(-1)).toBeNull()
        expect(statSync(file).size).toBe(0)
    } finally {
        db.close()
        rmSync(box.root, { recursive: true, force: true })
    }
})

test('T761 a stalled OpenCode snapshot does not block Claude on the same host', async () => {
    const box = sandbox()
    const store = join(box.home, 'opencode.db')
    const db = new DatabaseSync(store)
    const claude = 'a50b5e3c-7000-4000-8000-000000000761'
    const project = join(box.home, '.claude/projects/test')
    const transcript = join(project, claude + '.jsonl')
    const ssh = join(box.bin, 'slow-ssh')
    const hold = join(box.root, 'hold')
    const stalled = join(box.root, 'stalled')
    const target = { host: 'fakehost' }
    const remote = new RemoteTranscripts({
        sessions: () => [{ sessionId: 'oc', pid: 10, target }, { sessionId: 'cc', pid: 20, target }],
        onConversation: () => {}, dir: join(box.root, 'copies'), controlDir: join(box.root, 'cm'), sshBinary: ssh
    })
    let first: Promise<void> | undefined
    try {
        mkdirSync(project, { recursive: true })
        mkdirSync(join(box.home, '.claude/sessions'))
        writeFileSync(join(box.home, '.claude/sessions/20.json'), JSON.stringify({ sessionId: claude }))
        writeFileSync(transcript, 'first\n')
        writeFileSync(join(box.bin, 'ps'), '#!/bin/sh\necho "10 1 10 10 opencode -s ses_large"\necho "20 1 20 20 claude"\n', { mode: 0o755 })
        writeFileSync(join(box.bin, 'lsof'), `#!/bin/sh\necho "p10"\necho "f8"\necho "n${store}"\n`, { mode: 0o755 })
        db.exec(`
            CREATE TABLE session(id TEXT, parent_id TEXT, revert TEXT);
            CREATE TABLE message(id TEXT, session_id TEXT, data TEXT, time_created INTEGER, time_updated INTEGER);
            INSERT INTO session VALUES ('ses_large', NULL, NULL);
        `)
        const data = JSON.stringify({ text: 'x'.repeat(1024 * 1024) })
        db.prepare("INSERT INTO message VALUES ('msg', 'ses_large', ?, 1, 1)").run(data)
        writeFileSync(hold, '')
        writeFileSync(ssh, [
            '#!/bin/sh',
            `cd ${shQuote(box.root)} || exit 1`,
            'bin/ssh "$@" > "out-$$" || exit 1',
            'if [ -f hold ] && [ "$(wc -c < "out-$$")" -gt 1048576 ]; then',
            '  echo waiting >> stalled',
            '  while [ -f hold ]; do sleep 0.05; done',
            '  exit 255',
            'fi',
            'cat "out-$$"'
        ].join('\n'), { mode: 0o755 })
        first = remote.tick()
        // macOS checks each command written above the first time it runs (0.3 s apiece, measured): 6 s together on a busy Mac
        await expect.poll(() => existsSync(stalled), { timeout: 20_000 }).toBe(true)
        expect(readFileSync(remote.copyPath('cc'), 'utf8')).toBe('first\n')
        expect(remote.fileFor('ses_large', 'oc')).toBeUndefined()
        appendFileSync(transcript, 'second\n')
        await remote.tick()
        expect(readFileSync(remote.copyPath('cc'), 'utf8')).toBe(readFileSync(transcript, 'utf8'))
        expect(readFileSync(stalled, 'utf8')).toBe('waiting\n')
        rmSync(hold)
        await first
        expect(remote.fileFor('ses_large', 'oc')).toBeUndefined()
        await remote.tick()
        expect(readFileSync(remote.copyPath('oc'), 'utf8')).toContain(data)
    } finally {
        rmSync(hold, { force: true })
        await first
        db.close()
        rmSync(box.root, { recursive: true, force: true })
    }
})

for (const python of [true, false]) {
    test(`T761 the command this app typed is known in front before it has a conversation, and nothing else is (${python ? 'python' : 'no python on the host'})`, async () => {
        const box = sandbox()
        const seen: unknown[] = []
        let typed = ''
        const remote = new RemoteTranscripts({
            sessions: () => [{ sessionId: 's', pid: 20, target: { host: 'fakehost' } }],
            onConversation: (_, conversation) => seen.push(conversation),
            onAgent: (sessionId, front) => {
                if (!front || showsTyped({ mark: '', since: 0, agent: true, typed }, front)) seen.push(sessionId)
            },
            dir: join(box.root, 'copies'), controlDir: join(box.root, 'cm'), sshBinary: join(box.bin, 'ssh')
        })
        try {
            if (!python) writeFileSync(join(box.bin, 'python3'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
            writeFileSync(join(box.bin, 'lsof'), '#!/bin/sh\nprintf "p21\\nfcwd\\nn/tmp\\n"\n', { mode: 0o755 })
            const look = async (own: string, group: number, command: string, child?: string): Promise<unknown[]> => {
                typed = own
                // pid, ppid, pgid, tpgid and the arguments; the plain fallback first asks for the first two alone
                writeFileSync(join(box.bin, 'ps'), `#!/bin/sh\ncase "$*" in *args=*) printf '20 1 20 21 -zsh\\n21 20 ${group} 21 ${command}\\n${child ? `22 21 ${group} 21 ${child}\\n` : ''}' ;; *) printf '20 1\\n21 20\\n' ;; esac\n`, { mode: 0o755 })
                seen.length = 0
                await remote.tick()
                return [...seen]
            }
            for (const [own, front] of [
                ['codex', 'codex'], ['codex --model x', 'node /opt/bin/codex --model x'], ['codex', '/v/codex-aarch64-apple-darwin'], ['codex resume --last', 'codex resume --last'],
                ['codex "fix  the bug; then run it"', 'codex fix  the bug; then run it'], ['opencode', 'opencode'], ['opencode', 'opencode.exe'], ['node /opt/bin/opencode', 'opencode'],
                ['opencode --prompt "please run it"', 'bun /opt/bin/opencode --prompt please run it'], ['agy', 'agy'], ['claude --worktree mcp', 'node /opt/bin/claude --worktree mcp']
            ]) {
                expect.soft(await look(own, 21, front), front).toEqual(['s'])
            }
            for (const [own, front] of [
                ['codex', 'vim codex'], ['codex', 'codex completion zsh'], ['codex', 'codex --version'], ['codex', 'opencode'], ['opencode', 'opencode --version'], ['opencode', 'opencode serve'],
                ['claude', 'claude auth status --json'], ['claude', 'claude -p hello'], ['claude', 'claude-helper'], ['codex', 'node server.js'], ['', 'codex'],
                [`codex ${'x'.repeat(5000)}`, `codex ${'x'.repeat(5000)}`]
            ]) {
                expect.soft(await look(own, 21, front), front).toEqual([])
            }
            expect.soft(await look('codex', 22, 'codex'), 'in the background').toEqual([])
            expect.soft(await look('codex', 21, 'vim', 'codex app-server'), 'the server of an editor').toEqual([])
            expect.soft(await look('codex', 21, 'node /opt/bin/codex', '/v/codex-aarch64-apple-darwin'), 'its launcher and itself').toEqual(['s'])
            expect(existsSync(join(box.root, 'copies')), 'what runs there is not written down').toBe(false)
        } finally {
            rmSync(box.root, { recursive: true, force: true })
        }
    })
}

test('T761 a missing copy never consults the local store, even when two hosts share a conversation ID', () => {
    const box = sandbox()
    try {
        const remote = new RemoteTranscripts({
            sessions: () => [], onConversation: () => {}, dir: box.root, controlDir: box.root
        })
        const id = 'ses_shared'
        remote.remember('first', { agent: 'opencode', id })
        remote.remember('second', { agent: 'opencode', id })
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
