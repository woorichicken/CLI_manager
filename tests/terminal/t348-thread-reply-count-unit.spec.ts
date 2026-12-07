import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader, claudeProjectSlug } from '../../src/main/TranscriptReader'
import { ConversationService } from '../../src/main/ConversationService'
import { withThreadBrief } from '../../src/main/threadBrief'

/**
 * T348 — a thread chip's «N replies» counts what the thread panel shows (fb-1205b 609a81ef), without Electron.
 *
 * The panel leaves out a prompt Stop ended before any answer (its «[Request interrupted by user]» markers with it):
 * from the record once another prompt follows (stoppedPromptTurns), and the last one while its words sit back in the
 * message box. The count read from the thread's transcript in main leaves out the same turns — the last prompt when
 * the record says it was stopped (a marker after it, nothing else). The QA record: brief + words · marker → 0 replies,
 * then the same words again · an answer → 2 replies (the old count: 2, then 4).
 */

const CHILD_ID = '00000000-0000-4000-8000-00000000f349'
/** the fork's time: the copied parent records are older, the thread's own are newer */
const FORKED_AT = Date.parse('2026-12-05T10:00:00.000Z')
const INTERRUPTED = '[Request interrupted by user]'
const IDLE = ['⏺ an answer', '', '─'.repeat(98), '❯ ', '─'.repeat(98)].join('\n')

type Row = { role: 'user' | 'assistant'; text: string; ts: string }

function writeTranscript(file: string, cwd: string, id: string, rows: Row[]): void {
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const lines: unknown[] = []
    let parent: string | null = null
    const add = (row: Row): void => {
        const uuid = `u-${lines.length}`
        lines.push({ type: row.role, uuid, parentUuid: parent, timestamp: row.ts, sessionId: id, cwd, message: { role: row.role, content: row.role === 'user' ? row.text : [{ type: 'text', text: row.text }] } })
        parent = uuid
    }
    // the parent's records a Whole fork copies, with their old times
    add({ role: 'user', text: 'first question', ts: '2026-12-05T09:00:00.000Z' })
    add({ role: 'assistant', text: 'first answer', ts: '2026-12-05T09:00:05.000Z' })
    for (const row of rows) add(row)
    fs.writeFileSync(file, lines.map((line) => JSON.stringify(line)).join('\n') + '\n')
}

async function countFor(rows: Row[], agent = 'claude'): Promise<number | undefined> {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t348-'))
    const cwd = path.join(home, 'project')
    fs.mkdirSync(cwd, { recursive: true })
    const claudeDir = path.join(home, 'claude')
    writeTranscript(path.join(claudeDir, 'projects', claudeProjectSlug(cwd), `${CHILD_ID}.jsonl`), cwd, CHILD_ID, rows)
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 100, rows: 30 }), hasTerminal: () => true } as never)
    events.emit('created', 'child', 100, 30)
    events.emit('output', 'child', IDLE.replace(/\n/g, '\r\n'))
    await mirror.flush('child')
    const service = new ConversationService({
        session: (id) => (id === 'child' ? { cwd, cliSessionId: CHILD_ID, cliToolName: agent, cliCommand: agent, name: 'T348 · thread' } : null),
        reader: new TranscriptReader({ claudeConfigDir: () => claudeDir, codexHome: () => path.join(home, 'codex') }),
        mirror,
        hasTerminal: () => true,
        writeInput: () => undefined,
        type: async () => true,
        onChange: () => undefined,
        threadForkedAt: (id) => (id === 'child' ? FORKED_AT : null),
        openFork: async (input) => ({ sessionId: 'child', name: input.name, messageSent: false })
    })
    try {
        return service.threadReplies('child', FORKED_AT)
    } finally {
        fs.rmSync(home, { recursive: true, force: true })
    }
}

const at = (seconds: number): string => new Date(FORKED_AT + seconds * 1000).toISOString()
const WORDS = '스레드 답장 테스트'

test.describe('T348 thread reply count = the turns the panel shows', () => {
    test('the QA record: stopped before an answer → 0; sent again and answered → 2 (not 2 and 4)', async () => {
        const stopped: Row[] = [
            { role: 'user', text: withThreadBrief(WORDS), ts: at(1) },
            { role: 'user', text: INTERRUPTED, ts: at(3) }
        ]
        expect(await countFor(stopped)).toBe(0)
        const answered: Row[] = [...stopped, { role: 'user', text: WORDS, ts: at(10) }, { role: 'assistant', text: `Echo: ${WORDS}`, ts: at(12) }]
        expect(await countFor(answered)).toBe(2)
    })

    test('turns the panel shows still count: answered prompts, a stop after an answer began, a prompt still waiting', async () => {
        // a plain exchange
        expect(await countFor([
            { role: 'user', text: 'one', ts: at(1) },
            { role: 'assistant', text: 'answer one', ts: at(2) }
        ])).toBe(2)
        // Stop after the answer began: the panel keeps the prompt, the partial answer and the «Stopped» note
        expect(await countFor([
            { role: 'user', text: 'one', ts: at(1) },
            { role: 'assistant', text: 'half an ans', ts: at(2) },
            { role: 'user', text: INTERRUPTED, ts: at(3) }
        ])).toBe(3)
        // the last prompt with no marker may still be working: the panel shows it, so does the count
        expect(await countFor([{ role: 'user', text: 'still working on it', ts: at(1) }])).toBe(1)
        // two stops in a row, then an answer: only the answered prompt and its answer
        expect(await countFor([
            { role: 'user', text: 'try 1', ts: at(1) },
            { role: 'user', text: INTERRUPTED, ts: at(2) },
            { role: 'user', text: 'try 2', ts: at(3) },
            { role: 'user', text: INTERRUPTED, ts: at(4) },
            { role: 'user', text: 'try 3', ts: at(5) },
            { role: 'assistant', text: 'done', ts: at(6) }
        ])).toBe(2)
    })

    test('only after the fork: the copied parent turns never count', async () => {
        expect(await countFor([])).toBe(0)
    })
})
