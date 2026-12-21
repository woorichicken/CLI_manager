import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { ApiInputLog } from '../../src/main/ApiInputLog'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'

/**
 * T539 — what a waiting row on the phone's list costs the Mac (PR #388 independent review b9615943, fb-1217-chat W4).
 *
 * Each row with a question reads `conversation?limit=1` again whenever the list arrives (every 3 s). Measured here on
 * a large Claude transcript: the first read parses it; the reads after it, nothing new written, are what every
 * 3 s costs. The numbers go to the log (and T539_OUT); the assertions only keep the steady read well under the poll.
 * T539_TURNS sets the size (default 4000 turns, about 10 MB).
 */

const CONVERSATION = '00000000-0000-4000-8000-0000000c1539'
const CWD = '/t539/project'
const TURNS = Number(process.env.T539_TURNS ?? 4000)
const STEADY_READS = 30
const POLL_MS = 3000

async function waitingClaude(): Promise<TerminalMirror> {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => ({ cols: 100, rows: 30 }), hasTerminal: () => true } as never)
    events.emit('created', 's1', 100, 30)
    const screen = fs.readFileSync(path.join(__dirname, 'fixtures', 'prompts', 'claude-2.1.322-askuserquestion.txt'), 'utf8').replace(/\s+$/, '').split('\n')
    events.emit('output', 's1', screen.join('\r\n'))
    await mirror.flush('s1')
    return mirror
}

function transcript(home: string): number {
    const folder = path.join(home, 'projects', CWD.replace(/[^A-Za-z0-9]/g, '-'))
    fs.mkdirSync(folder, { recursive: true })
    const file = path.join(folder, `${CONVERSATION}.jsonl`)
    const out = fs.openSync(file, 'w')
    let last: string | null = null
    const answer = 'The change is in place and the checks pass. '.repeat(50)
    for (let i = 0; i < TURNS / 2; i++) {
        const userId = `u-${i}`
        const user = { type: 'user', uuid: userId, parentUuid: last, timestamp: new Date(Date.UTC(2026, 11, 17, 0, 0, i)).toISOString(), message: { role: 'user', content: `question ${i}` } }
        const assistant = {
            type: 'assistant',
            uuid: `a-${i}`,
            parentUuid: userId,
            timestamp: new Date(Date.UTC(2026, 11, 17, 0, 0, i)).toISOString(),
            message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: answer }], stop_reason: 'end_turn', usage: { input_tokens: 1, output_tokens: 1 } }
        }
        last = `a-${i}`
        fs.writeSync(out, `${JSON.stringify(user)}\n${JSON.stringify(assistant)}\n`)
    }
    fs.closeSync(out)
    return fs.statSync(file).size
}

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)]

test('T539 a waiting row\'s read every 3 s: steady cost on a large transcript', async () => {
    test.setTimeout(60_000)
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t539-'))
    const bytes = transcript(home)
    const apiInputs = new ApiInputLog(null)
    for (let i = 0; i < 200; i++) apiInputs.note('s1', `question ${i * 10}`, {}, Date.UTC(2026, 11, 17, 0, 0, i * 10))
    const deps: ConversationServiceDeps = {
        session: () => ({ cwd: CWD, cliSessionId: CONVERSATION, cliToolName: 'claude' }),
        reader: new TranscriptReader({ claudeConfigDir: () => home, codexHome: () => path.join(home, 'codex') }),
        mirror: await waitingClaude(),
        hasTerminal: () => true,
        writeInput: () => undefined,
        type: async () => true,
        onChange: () => undefined,
        markApiTurns: (sessionId, turns) => apiInputs.mark(sessionId, turns)
    }
    const service = new ConversationService(deps)
    let started = performance.now()
    const first = await service.getConversation('s1', 1)
    const firstMs = performance.now() - started
    expect(first.prompt?.kind).toBe('question')
    expect(first.turns).toHaveLength(1)
    const steady: number[] = []
    let response = 0
    for (let i = 0; i < STEADY_READS; i++) {
        started = performance.now()
        const snapshot = await service.getConversation('s1', 1)
        steady.push(performance.now() - started)
        response = Buffer.byteLength(JSON.stringify(snapshot))
    }
    const result = {
        transcriptMB: +(bytes / 1024 / 1024).toFixed(1),
        turns: first.totalTurns,
        firstMs: +firstMs.toFixed(1),
        steadyMedianMs: +median(steady).toFixed(2),
        steadyMaxMs: +Math.max(...steady).toFixed(2),
        responseBytes: response,
        cpuShareOneRowPct: +((median(steady) / POLL_MS) * 100).toFixed(3)
    }
    console.log(`T539 ${JSON.stringify(result)}`)
    if (process.env.T539_OUT) fs.writeFileSync(process.env.T539_OUT, `${JSON.stringify(result, null, 2)}\n`)
    expect(result.steadyMedianMs).toBeLessThan(POLL_MS / 10)
    fs.rmSync(home, { recursive: true, force: true })
})
