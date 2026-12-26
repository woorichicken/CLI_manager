import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import type { ConversationTurn } from '../../src/shared/conversation'
import type { PhoneSession } from '../../src/shared/phone'
import { SessionScreenStatusPoller } from '../../src/main/SessionScreenStatus'
import { UnseenDone } from '../../src/main/UnseenDone'
import { inputHash, markApiTurns, type ApiInputEntry } from '../../src/main/ApiInputLog'
import { ConversationService, type TurnEnd } from '../../src/main/ConversationService'
import { TranscriptReader } from '../../src/main/TranscriptReader'
import { FinishedSessions, finishedAnswer } from '../../src/main/FinishedSessions'
import { PhonePush } from '../../src/main/phone/PhonePush'
import { dropletFor, nextSeen } from '../../src/renderer/src/phone/droplets'

const iso = (ms: number) => new Date(ms).toISOString()
const quiet = (ms: number) => ({ at: iso(ms), noReply: true as const })

const noticeDone = (ms: number) => ({ ...quiet(ms), client: 'notice' })

function screens() {
    let now = 100_000
    let busy = false
    let reads = 0
    let end: TurnEnd | undefined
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
        step(at: number, working: boolean, done?: TurnEnd, failure?: string) {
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

test('T1607 only a recent confirmed silent notice clears the working dot without marking done', () => {
    const s = screens()
    s.step(100_000, false)
    s.step(101_000, true)
    s.step(106_000, true)
    expect(s.reads()).toBe(0)
    const idle = [{ sessionId: 's', state: 'idle', noReply: true }]
    expect(s.step(108_000, false, noticeDone(107_900))).toEqual(idle)
    expect(s.step(110_000, false)).toEqual([])
    expect(s.snapshot()).toEqual(idle)
    expect(s.reads()).toBe(1)
    s.step(111_000, true)
    expect(s.step(119_000, false, noticeDone(107_900))).toEqual([{ sessionId: 's', state: 'done', unseenSince: 119_000 }])
    s.step(120_000, true)
    expect(s.step(129_000, false, { at: iso(128_900) })[0].state).toBe('done')
    s.step(130_000, true)
    expect(s.step(135_000, false, noticeDone(134_000), 'Offline')[0].state).toBe('error')
    expect(s.reads()).toBe(3)
    s.step(140_000, true)
    expect(s.step(150_000, false, { ...quiet(149_000), client: 'clim' })[0].state).toBe('done')
})

test('T1607 a planner start rounded to seconds or a finish between screen samples still belongs to this turn', () => {
    const s = screens()
    s.step(100_600, false)
    s.step(101_400, true)
    expect(s.step(112_000, false, { ...noticeDone(100_000), started: true })[0].noReply).toBe(true)
    s.step(112_900, true)
    expect(s.step(113_500, false, noticeDone(112_750))[0].noReply).toBe(true)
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
        const entries: ApiInputEntry[] = []
        const service = new ConversationService({
            reader, session: () => ({ cliToolName: 'codex', cliSessionId: 'id' }),
            mirror: {
                screen: () => [], flush: async () => true, lastOutputAt: () => 0, hasExited: () => false,
                showsAwaitingInput: () => false, inputBox: () => null, codexInput: () => null
            },
            hasTerminal: () => true, writeInput: () => false, type: async () => false, onChange: () => {},
            markApiTurns: (_, turns, agent) => markApiTurns(turns, entries, undefined, agent)
        })
        const read = () => reader.read('s', 'codex', 'id')
        read()
        const end = row({ type: 'task_complete', turn_id: 'one', last_agent_message: null, duration_ms: 3500 })
        fs.appendFileSync(file, end.slice(0, -2))
        expect(service.lastTurnDone('s')).toBeUndefined()
        fs.appendFileSync(file, end.slice(-2))
        expect(service.lastTurnDone('s')).toMatchObject(quiet(100_000))
        expect(service.lastTurnDone('s')?.client).toBeUndefined()
        entries.push({ h: inputHash('Status?'), at: 100_000, client: 'notice' })
        expect(service.lastTurnDone('s')).toMatchObject(noticeDone(100_000))
        expect(read()?.changed).toBe(true)
        fs.appendFileSync(file, row({ type: 'task_started', turn_id: 'two' }) + row({ type: 'user_message', message: 'Status?' }))
        expect(service.lastTurnDone('s')).toBeUndefined()
        fs.appendFileSync(file, row({ type: 'function_call', name: 'read', arguments: '{}' }, 'response_item') +
            row({ type: 'message', role: 'assistant', phase: 'final_answer', content: [{ type: 'output_text', text: '' }] }, 'response_item') +
            row({ type: 'task_complete', turn_id: 'two', last_agent_message: null, duration_ms: 3500 }))
        expect(service.lastTurnDone('s')).toMatchObject(quiet(100_000))
        expect(service.lastTurnDone('s')?.client).toBeUndefined()
        entries.push({ h: inputHash('Status?'), at: 100_000, client: 'clim' })
        expect(service.lastTurnDone('s')?.client).toBe('clim')
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

test('T1607 a silent notice stays quiet, a silent human request gets a green dot and both phone alerts', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'climanager-t1607-push-'))
    const log = path.join(dir, 'push.log')
    const titles = () => fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line).payload.title) : []
    const env = { CLIMANGER_TEST_USERDATA: dir, CLIMANAGER_PHONE_PUSH_LOG: log }
    const previous = Object.keys(env).map(key => [key, process.env[key]] as const)
    Object.assign(process.env, env)
    try {
        let now = 100_000
        const push = new PhonePush({
            keysFile: path.join(dir, 'keys.json'), subscriptionsFile: path.join(dir, 'push.json'),
            session: () => ({ name: 'Agent', agent: true }), now: () => now, macInUse: () => false
        })
        const keys = { p256dh: Buffer.alloc(65).toString('base64url'), auth: Buffer.alloc(16).toString('base64url') }
        expect(push.subscribe({ endpoint: 'https://push.example/t1607', keys }, 'device:test')).toBe(true)
        const row: PhoneSession = { id: 's', name: 'Agent', workspaceId: 'w', workspaceName: 'W', agent: 'codex', state: 'working' }
        const working = nextSeen(new Map(), [row], now)
        const s = screens()
        push.onStatus(s.step(now, true))
        now += 90_000
        const notice = s.step(now, false, noticeDone(now))
        push.onStatus(notice)
        expect(titles()).toEqual([])
        expect(dropletFor(working, [{ ...row, ...notice[0] }], null, now)).toBeNull()
        push.onStatus(s.step(now, true))
        now += 90_000
        const human = s.step(now, false, quiet(now))
        push.onStatus(human)
        expect.soft(human).toEqual([{ sessionId: 's', state: 'done', unseenSince: now }])
        expect.soft(titles()).toEqual(['Agent finished'])
        expect(dropletFor(working, [{ ...row, ...human[0] }], null, now)?.kind).toBe('finished')
    } finally {
        for (const [key, value] of previous) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
        }
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

const prompt: ConversationTurn = { role: 'user', ts: iso(105_000), via: { kind: 'api', from: 'Lead', client: 'clim' }, parts: [{ kind: 'text', text: 'Status?' }] }
const silent: ConversationTurn = { role: 'assistant', ts: iso(110_000), parts: [], done: quiet(111_000) }
const notice: ConversationTurn = { ...prompt, ts: iso(120_000), via: { kind: 'api', client: 'notice' }, done: quiet(129_000) }

async function tellLead(turns: ConversationTurn[]) {
    const lines: string[] = []
    const teller = new FinishedSessions({
        store: { get: () => undefined, set: () => {} }, enabled: () => true, now: () => 140_000,
        session: (name) => ({ name, agent: true, local: true }), related: (from) => from === 'lead',
        settle: async () => true, activity: () => ({ state: 'resting', changedAt: 129_000 }),
        lastWords: async (_, since) => {
            const answer = finishedAnswer(turns, since)
            return answer === null ? { text: '', noReply: true } : { text: answer?.text ?? '' }
        },
        attempt: async (_, line) => { lines.push(line); return { status: 'sent' } }, onTyped: () => {}
    })
    try {
        teller.noteInput('worker', 'lead', 100_000)
        await teller.tick()
        await teller.tick()
        expect(teller.list()).toEqual([])
        return lines
    } finally {
        teller.stop()
    }
}

test('T1607 assigned work ending without words tells the lead once', async () => {
    const expected = [expect.stringContaining('Finished with no reply.')]
    expect(await tellLead([prompt, silent])).toEqual(expected)
    expect(await tellLead([{ ...prompt, done: silent.done }])).toEqual(expected)
    expect(await tellLead([prompt, silent, notice])).toEqual(expected)
})

test('T1607 a silent notice sends no line and preserves an outstanding answer', async () => {
    const answer: ConversationTurn = { role: 'assistant', ts: iso(110_000), parts: [{ kind: 'text', text: 'Completed' }] }
    expect(await tellLead([notice])).toEqual([])
    expect(await tellLead([{ ...notice, done: undefined }, { ...silent, done: notice.done }])).toEqual([])
    expect(await tellLead([prompt, answer, notice, notice])).toEqual([expect.stringContaining('Completed')])
    expect(finishedAnswer([answer, notice], 115_000)).toBeNull()
    expect(finishedAnswer([prompt, silent, notice], 115_000)).toBeNull()
})
