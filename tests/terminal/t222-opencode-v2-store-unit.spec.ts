import { test, expect } from '@playwright/test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { DatabaseSync } from 'node:sqlite'
import { hasSession, image, readSession, sessionsIn, sessionsTitled, toolOutput } from '../../src/main/transcript/opencodeStore'
import { opencodeMeta, opencodeTurns } from '../../src/main/transcript/opencodeTranscript'

const SESSION = 'ses_v2sample'
const T = 1_796_100_000_000

// Synthetic rows matching OpenCode 2.4.3. Old/migrated steps inline content, new ones split it.
function store(split = true) {
    const dir = mkdtempSync(join(tmpdir(), 't222-'))
    const path = join(dir, 'opencode.db')
    const db = new DatabaseSync(path)
    db.exec(`
        CREATE TABLE session_v2 (id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT, time_updated INTEGER, revert TEXT);
        CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
        INSERT INTO session_v2 VALUES ('${SESSION}', NULL, 'Sample conversation', '/workspace', ${T}, NULL);
    `)
    if (split) db.exec('CREATE TABLE session_part (message_id TEXT, session_id TEXT, ordinal INTEGER, time_updated INTEGER, data TEXT)')
    function message(id: string, type: string, seq: number, data: object) {
        // Sequence order differs from both SQLite insertion order and time_created.
        db.prepare('INSERT INTO session_message VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, SESSION, type, seq, T - seq, T, JSON.stringify(data))
    }
    function part(id: string, ordinal: number, data: object) {
        db.prepare('INSERT INTO session_part VALUES (?, ?, ?, ?, ?)').run(id, SESSION, ordinal, T, JSON.stringify(data))
    }
    return { path, db, message, part, close: () => { db.close(); rmSync(dir, { recursive: true, force: true }) } }
}

function conversation(path: string) {
    const read = readSession(path, SESSION)
    expect(read.kind).toBe('session')
    if (read.kind !== 'session') throw new Error('OpenCode v2 conversation is missing')
    return { ...read, turns: opencodeTurns(read.messages, read.end), meta: opencodeMeta(read.messages, read.end) }
}

test('T222 reads v2 split and inline blocks in sequence, including tools, questions, and the model', () => {
    const s = store()
    try {
        s.message('msg_answer', 'assistant', 17, { finish: 'stop', content: [], model: { id: 'big-pickle', providerID: 'opencode' }, tokens: { input: 10, output: 5, cache: { read: 20, write: 0 } }, time: { created: T, completed: T + 1 } })
        s.message('msg_quiet', 'system', 1, { text: 'Do not display this' })
        s.message('msg_prompt', 'user', 4, { text: 'Choose a sample', files: [{ mime: 'image/png', uri: 'data:image/png;base64,AAAA' }] })
        s.message('msg_call', 'assistant', 9, { finish: 'tool-calls', content: [
            { type: 'tool', id: 'call1', name: 'question', state: { status: 'completed', input: { questions: [{ question: 'Red or blue?' }] }, content: [{ type: 'text', text: 'Blue' }] } }
        ] })
        s.part('msg_answer', 2, { type: 'text', text: 'Blue was chosen.' })
        s.part('msg_answer', 1, { type: 'reasoning', text: 'Use the given choice.' })
        s.message('msg_stop', 'assistant', 19, { error: { type: 'session.interrupted', message: 'Aborted' }, content: [] })
        s.message('msg_synthetic', 'synthetic', 21, { text: 'Continue if needed' })
        s.message('msg_idle', 'idle', 22, { outcome: 'succeeded' })
        s.message('msg_compact', 'compaction', 23, { status: 'completed', summary: 'Sample summary' })

        const read = conversation(s.path)
        expect(read.turns.map((turn) => turn.role)).toEqual(['user', 'assistant', 'user'])
        expect(read.turns[0].parts).toEqual([
            { kind: 'image', media_type: 'image/png', ref: 'opencode:msg_prompt:0' },
            { kind: 'text', text: 'Choose a sample' }
        ])
        expect(read.turns[1].parts).toMatchObject([
            { kind: 'tool', name: 'question', state: 'ok', output: 'Blue' },
            { kind: 'thinking', text: 'Use the given choice.' },
            { kind: 'text', text: 'Blue was chosen.', phase: 'final_answer' }
        ])
        expect(read.turns[2].parts).toEqual([{ kind: 'compact', text: 'Sample summary' }])
        expect(read.meta).toEqual({ model: 'big-pickle', effort: null, context: { used: 35, window: null } })
        expect(image(s.path, SESSION, 'opencode:msg_prompt:0')).toEqual({ mediaType: 'image/png', data: 'AAAA' })
        expect(toolOutput(s.path, SESSION, 'msg_call:0')).toBe('Blue')
        expect(toolOutput(s.path, 'ses_other', 'msg_call:0')).toBeNull()
        expect(readSession(s.path, SESSION, read.signature)).toEqual({ kind: 'unchanged', signature: read.signature })
        s.db.prepare('UPDATE session_part SET data = ?, time_updated = ? WHERE message_id = ? AND ordinal = 2')
            .run(JSON.stringify({ type: 'text', text: 'Updated answer' }), T + 10, 'msg_answer')
        expect(readSession(s.path, SESSION, read.signature).kind).toBe('session')
        expect(conversation(s.path).turns[1].parts.at(-1)).toMatchObject({ text: 'Updated answer' })
        s.db.prepare('UPDATE session_v2 SET revert = ? WHERE id = ?').run(JSON.stringify({ messageID: 'msg_call' }), SESSION)
        expect(conversation(s.path).turns.map((turn) => turn.role)).toEqual(['user'])
        expect(toolOutput(s.path, SESSION, 'msg_call:0')).toBeNull()
    } finally {
        s.close()
    }
})

test('T222 a mixed store prefers migrated v2 ids and still resolves v1-only sessions', () => {
    const s = store(false)
    try {
        s.db.exec(`
            CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, title TEXT, directory TEXT, time_updated INTEGER, revert TEXT);
            CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
            CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
            INSERT INTO session VALUES ('${SESSION}', NULL, 'Old title', '/old', 100, NULL), ('ses_v1only', NULL, 'Old title', '/old', 101, NULL);
            INSERT INTO session_v2 VALUES ('ses_child', '${SESSION}', 'Sample conversation', '/workspace', ${T + 1}, NULL);
        `)
        s.message('msg_prompt', 'user', 0, { text: 'Readable in a v2 store with inline blocks' })
        expect(conversation(s.path).turns[0].parts).toEqual([{ kind: 'text', text: 'Readable in a v2 store with inline blocks' }])
        expect(hasSession(s.path, SESSION)).toBe(true)
        expect(hasSession(s.path, 'ses_v1only')).toBe(true)
        expect(readSession(s.path, 'ses_v1only').kind).toBe('session')
        expect(sessionsTitled(s.path, 'OC | Old title')).toEqual(['ses_v1only'])
        expect(sessionsIn(s.path, ['/old', '/workspace'], [SESSION, 'ses_v1only', 'ses_child'])).toEqual([
            { id: SESSION, title: 'Sample conversation', updated: T },
            { id: 'ses_v1only', title: 'Old title', updated: 101 }
        ])
    } finally {
        s.close()
    }
})
