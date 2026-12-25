import { test, expect } from '@playwright/test'
import { DatabaseSync } from 'node:sqlite'
import { mkdirSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { RemoteTranscripts } from '../../src/main/RemoteTranscripts'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { opencodeTerminalTitles } from '../../src/main/transcript/opencodeTranscript'
import { sandbox } from './fixtures/fake-ssh-host'

/**
 * T1329 — The Chat of an OpenCode session on another Mac, with emoji: half of one, left where a text was cut, does not
 * keep the whole conversation away; and a long title with one is known by the terminal title OpenCode makes of it.
 */

const ID = 'ses_remote'

async function readThere(title: string, text: string): Promise<string[]> {
    const box = sandbox()
    const store = join(box.home, 'opencode.db')
    const project = join(box.home, 'work')
    const db = new DatabaseSync(store)
    const remote = new RemoteTranscripts({
        sessions: () => [{ sessionId: 's1', pid: 10, title: opencodeTerminalTitles(title)[0], target: { host: 'fakehost' } }],
        onConversation: () => {}, dir: join(box.root, 'copies'), controlDir: join(box.root, 'cm'), sshBinary: join(box.bin, 'ssh')
    })
    try {
        mkdirSync(project)
        writeFileSync(join(box.bin, 'ps'), '#!/bin/sh\necho "10 1 10 10 opencode"\n', { mode: 0o755 })
        writeFileSync(join(box.bin, 'lsof'), `#!/bin/sh\nprintf '%s\\n' p10 fcwd 'n${project}' f8 'n${store}'\n`, { mode: 0o755 })
        db.exec(`
            CREATE TABLE session_v2(id TEXT, directory TEXT, parent_id TEXT, title TEXT, revert TEXT);
            CREATE TABLE session_message(id TEXT, session_id TEXT, type TEXT, seq INTEGER, data TEXT, time_created INTEGER, time_updated INTEGER);
        `)
        db.prepare('INSERT INTO session_v2 VALUES (?, ?, NULL, ?, NULL)').run(ID, project, title)
        db.prepare("INSERT INTO session_message VALUES ('msg', ?, 'user', 0, ?, 1, 1)").run(ID, JSON.stringify({ text }))
        await remote.tick()
        const reader = new TranscriptReader({ claudeConfigDir: () => '', codexHome: () => '', pinnedFile: (conversation, key) => remote.fileFor(conversation, key), opencodeStore: () => '' })
        return (reader.read('s1', 'opencode', ID)?.turns ?? []).flatMap((turn) => turn.parts.map((part) => ('text' in part ? part.text : part.kind)))
    } finally {
        db.close()
        rmSync(box.root, { recursive: true, force: true })
    }
}

test('a conversation without emoji is read', async () => {
    expect(await readThere('Fix the parser', 'hello')).toEqual(['hello'])
})

test('a text with characters that need an escape', async () => {
    const read = await readThere('Fix the parser', 'ready \u{1F680}'.slice(0, -1))
    expect(read, 'the conversation came').toHaveLength(1)
    expect(read[0]).toMatch(/^ready /)
})

test('a long title with an emoji', async () => {
    expect(await readThere('\u{1F680} Fix the parser of the very long config file', 'hello')).toEqual(['hello'])
})
