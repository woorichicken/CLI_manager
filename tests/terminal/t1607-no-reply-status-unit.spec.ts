import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ConversationTurn } from '../../src/shared/conversation'
import type { PhoneSession } from '../../src/shared/phone'
import { SessionScreenStatusPoller } from '../../src/main/SessionScreenStatus'
import { UnseenDone } from '../../src/main/UnseenDone'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { FinishedSessions, finishedAnswer } from '../../src/main/FinishedSessions'
import { PhonePush } from '../../src/main/phone/PhonePush'
import { dropletFor, nextSeen } from '../../src/renderer/src/phone/droplets'

const iso = (ms: number) => new Date(ms).toISOString()
const quiet = (ms: number) => ({ at: iso(ms), noReply: true as const })

function screens() {
    let now = 100_000
    let busy = false
    let reads = 0
    let end: ConversationTurn['done']
    let error: string | null = null
    const poller = new SessionScreenStatusPoller({
        mirror: { ids: () => ['s'], hasExited: () => false, lastOutputAt: () => now, screenStatus: () => ({ busy, question: null }) },
        hookStatus: () => null,
        lastTurnError: () => error,
        lastTurnDone: () => { reads++; return end },
        unseenDone: new UnseenDone(() => false),
        now: () => now,
        publish: () => {}
    })
    return {
        step(at: number, working: boolean, done?: ConversationTurn['done'], failure?: string) {
            now = at
            busy = working
            end = done
            error = failure ?? null
            return poller.tick()
        },
        reads: () => reads,
        snapshot: () => poller.snapshot().changes
    }
}

test('T1607 only a recent confirmed silent finish clears the working dot without marking done', () => {
    const s = screens()
    s.step(100_000, false)
    s.step(101_000, true)
    s.step(106_000, true)
    expect(s.reads()).toBe(0)
    const idle = [{ sessionId: 's', state: 'idle', noReply: true }]
    expect(s.step(108_000, false, quiet(107_900))).toEqual(idle)
    expect(s.step(110_000, false)).toEqual([])
    expect(s.snapshot()).toEqual(idle)
    expect(s.reads()).toBe(1)
    s.step(111_000, true)
    expect(s.step(119_000, false, quiet(107_900))).toEqual([{ sessionId: 's', state: 'done', unseenSince: 119_000 }])
    s.step(120_000, true)
    expect(s.step(129_000, false, { at: iso(128_900) })[0].state).toBe('done')
    s.step(130_000, true)
    expect(s.step(135_000, false, quiet(134_000), 'Offline')[0].state).toBe('error')
    expect(s.reads()).toBe(3)
})

test('T1607 a planner start rounded to seconds or a finish between screen samples still belongs to this turn', () => {
    const s = screens()
    s.step(100_600, false)
    s.step(101_400, true)
    expect(s.step(112_000, false, { ...quiet(100_000), started: true })[0].noReply).toBe(true)
    s.step(112_900, true)
    expect(s.step(113_500, false, quiet(112_750))[0].noReply).toBe(true)
})

test('T1607 the status read sees the latest complete task without consuming a Chat update', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1607-'))
    try {
        const file = path.join(dir, 'tail.jsonl')
        const reader = new TranscriptReader({ claudeConfigDir: () => dir, codexHome: () => dir, pinnedFile: () => file })
        const row = (payload: object, type = 'event_msg') => JSON.stringify({ type, timestamp: iso(100_000), payload }) + '\n'
        fs.writeFileSync(file, row({ type: 'other', text: 'x'.repeat(300_000) }) + row({ type: 'task_started', turn_id: 'one' }) +
            row({ type: 'user_message', message: 'Status?' }) +
            row({ type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: '' }] }, 'response_item'))
        const read = () => reader.read('s', 'codex', 'id')
        read()
        const end = row({ type: 'task_complete', turn_id: 'one', last_agent_message: null, duration_ms: 3500 })
        fs.appendFileSync(file, end.slice(0, -2))
        expect(reader.lastTurnDone('s', 'codex', 'id')).toBeUndefined()
        fs.appendFileSync(file, end.slice(-2))
        expect(reader.lastTurnDone('s', 'codex', 'id')).toMatchObject(quiet(100_000))
        expect(read()?.changed).toBe(true)
        fs.appendFileSync(file, row({ type: 'user_message', message: 'Next' }))
        expect(reader.lastTurnDone('s', 'codex', 'id')).toBeUndefined()
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('T1607 a silent finish triggers neither kind of phone alert, the next reply can still alert', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1607-push-'))
    try {
        let now = 100_000
        let alerts = 0
        const push = new PhonePush({
            keysFile: path.join(dir, 'keys.json'), subscriptionsFile: path.join(dir, 'push.json'),
            session: () => ({ name: 'Agent', agent: true }), now: () => now, macInUse: () => { alerts++; return true }
        })
        const keys = { p256dh: Buffer.alloc(65).toString('base64url'), auth: Buffer.alloc(16).toString('base64url') }
        expect(push.subscribe({ endpoint: 'https://push.example/t1607', keys }, 'device:test')).toBe(true)
        const row: PhoneSession = { id: 's', name: 'Agent', workspaceId: 'w', workspaceName: 'W', agent: 'codex', state: 'working' }
        const working = nextSeen(new Map(), [row], now)
        push.onStatus([{ sessionId: 's', state: 'working' }])
        now += 90_000
        push.onStatus([{ sessionId: 's', state: 'idle', noReply: true }])
        expect(alerts).toBe(0)
        expect(dropletFor(working, [{ ...row, state: 'idle', noReply: true }], null, now)).toBeNull()
        push.onStatus([{ sessionId: 's', state: 'working' }])
        now += 90_000
        push.onStatus([{ sessionId: 's', state: 'idle' }])
        expect(alerts).toBe(1)
        expect(dropletFor(working, [{ ...row, state: 'idle' }], null, now)?.kind).toBe('finished')
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('T1607 a silent request is retired without a line, a notice does not swallow work already answered', async () => {
    const prompt: ConversationTurn = { role: 'user', ts: iso(120_000), parts: [{ kind: 'text', text: 'Status?' }], done: quiet(129_000) }
    const answer: ConversationTurn = { role: 'assistant', ts: iso(110_000), parts: [{ kind: 'text', text: 'Completed' }] }
    const notice: ConversationTurn = { ...prompt, via: { kind: 'api', client: 'notice' } }
    expect(finishedAnswer([answer, prompt], 100_000)).toBeNull()
    expect(finishedAnswer([answer, notice], 115_000)).toBeNull()
    expect(finishedAnswer([answer, notice, notice], 100_000)?.text).toBe('Completed')
    const teller = new FinishedSessions({
        store: { get: () => undefined, set: () => {} }, enabled: () => true, now: () => 140_000,
        session: (name) => ({ name, agent: true, local: true }), related: (from) => from === 'lead',
        settle: async () => true, activity: () => ({ state: 'resting', changedAt: 129_000 }),
        lastWords: async () => ({ text: '', noReply: true }),
        attempt: async () => ({ status: 'sent' }), onTyped: () => {}
    })
    try {
        teller.noteInput('worker', 'lead', 100_000)
        expect(await teller.tick()).toBe(0)
        expect(teller.list()).toEqual([])
    } finally {
        teller.stop()
    }
})
