import { writeFileSync } from 'node:fs'
import { expect, test } from '@playwright/test'
import { HostApiInputs } from '../../src/main/HostApiInputs'
import { MAX_FIRST_READ_BYTES, TranscriptReader } from '../../src/main/TranscriptReader'
import { turn, workReader } from './fixtures/work-snapshot'

const via = { kind: 'api', from: 'Lead' } as const
const automatic = turn('user', 'Check', { via })
const answer = turn('assistant', 'Done.')

test('T1913 Work reads once and uses provenance across the whole record before paging', async () => {
    const person = turn('user', '[작업 123 → 대화 456] copied text')
    const reader = workReader([
        turn('user', 'Start', { ts: '2026-12-25T01:02:03Z' }), answer,
        person, answer, automatic, answer, turn('user', 'Review'), answer
    ], { mark: (rows) => rows.map((row, i) => i === 6 ? { ...row, via } : row) })
    const snapshot = await reader.work()
    expect(reader.reads()).toBe(1)
    expect(snapshot.turns).toHaveLength(3)
    expect(snapshot.work).toEqual({ lastHumanAt: Date.parse(person.ts!), unknown: false, asks: false, via })
    expect(await reader.chat()).not.toHaveProperty('work')
})

test('T1913 only actual input counts as a human message and the trigger belongs to the last answer', async () => {
    const notice = turn('user', '', { parts: [{ kind: 'notice', text: 'runtime' }] })
    const cron = { kind: 'api', client: 'autocron' } as const
    const snapshot = await workReader([automatic, answer, turn('user', 'Next', { via: cron }), answer, notice]).work()
    expect(snapshot.work).toEqual({ unknown: false, asks: false, via: cron })
    const human = turn('user', '/tmp/demo.txt 파일을 살펴보세요')
    const latest = await workReader([automatic, answer, human, answer]).work()
    expect(latest.work).toEqual({ lastHumanAt: Date.parse(human.ts!), unknown: false, asks: false })
})

test('T1913 a silent notice keeps the previous question, an answered notice owns its reply', async () => {
    const notice = turn('user', 'Announcement', { via: { kind: 'api', client: 'notice' } })
    const silent = turn('assistant', '', { done: { at: '2026-12-28T00:03:00Z', noReply: true } })
    const rows = [automatic, turn('assistant', 'OK?'), notice]
    expect((await workReader([...rows, silent]).work()).work).toEqual({ unknown: false, asks: true, via })
    expect((await workReader([...rows, answer]).work()).work).toEqual({ unknown: false, asks: false, via: notice.via })
})

test('T1913 unavailable records, missing times, incomplete copies and old hosts stay unknown', async () => {
    const rows = [automatic, answer]
    for (const reader of [
        workReader(null), workReader([]), workReader([answer]), workReader([turn('user', 'Hello', { ts: null }), answer]),
        workReader(rows, { truncated: true }), workReader(rows, { remote: true }),
        workReader(rows, { remote: true, known: true, behind: true })
    ]) {
        expect((await reader.work()).work?.unknown).toBe(true)
    }
    expect((await workReader(rows, { remote: true, known: true }).work()).work?.unknown).toBe(false)
})

test('T1913 an empty host answer is distinct from missing or stale attribution', async () => {
    let host = 'host'
    const inputs = new HostApiInputs({ hostOf: () => host, read: async () => host === 'old' ? null : [], onChange: () => undefined })
    try {
        const rows = [automatic, answer]
        const first = inputs.entriesBeforeShowing('s', rows)
        expect(inputs.known('s')).toBe(false)
        await first
        expect(inputs.known('s')).toBe(true)
        host = 'old'
        expect(inputs.known('s')).toBe(false)
        await inputs.entriesBeforeShowing('s', rows)
        expect(inputs.known('s')).toBe(false)
    } finally {
        inputs.forget('s')
    }
})

test('T1913 earlier eligible completions survive later automation outside the human window, using each completion time', async () => {
    const person = turn('user', 'Hello')
    const done = (at: string, text = 'Done.') => turn('assistant', text, { done: { at } })
    const previousHumanTurnAt = '2026-12-28T23:59:59Z'
    const previousAskAt = '2026-12-29T00:00:11Z'
    const result = await workReader([
        person, done('2026-12-28T00:05:00Z', 'Ready?'), automatic, done(previousHumanTurnAt),
        automatic, done('2026-12-29T00:00:01Z', '승인해 주세요.'),
        automatic, turn('assistant', '답을 주세요.', { end_ts: previousAskAt }),
        automatic, done('2026-12-29T00:01:00Z'), automatic, done('2026-12-29T00:02:00Z', 'Continue?')
    ]).work()
    expect(result.work).toEqual({
        lastHumanAt: Date.parse(person.ts!), previousHumanTurnAt: Date.parse(previousHumanTurnAt),
        previousAskAt: Date.parse(previousAskAt), asks: true, unknown: false, via
    })
})

test('T1913 a human reply clears both earlier candidates and the latest response is never a previous turn', async () => {
    const first = turn('assistant', 'Proceed?', { done: { at: '2026-12-28T00:02:00Z' } })
    const reply = turn('user', 'Sure', { ts: '2026-12-28T00:03:00Z' })
    const current = turn('assistant', 'Which?', { done: { at: '2026-12-28T00:04:00Z' } })
    const result = await workReader([turn('user', 'Hello'), first, reply, current]).work()
    expect(result.work).toEqual({ lastHumanAt: Date.parse(reply.ts!), unknown: false, asks: true })
})

test('T1913 an earlier API question needs no human and a silent notice does not replace it', async () => {
    const at = '2026-12-28T00:10:00Z'
    const result = await workReader([
        automatic, turn('assistant', 'Go?', { done: { at } }),
        turn('user', 'Notice', { via: { kind: 'api', client: 'notice' }, done: { at: '2026-12-28T00:11:00Z', noReply: true } }),
        automatic, turn('assistant', 'Done', { done: { at: '2026-12-28T00:12:00Z' } })
    ]).work()
    expect(result.work).toEqual({ previousAskAt: Date.parse(at), unknown: false, asks: false, via })
})

test('T1913 a transcript over 16 MiB can still prove whether anyone spoke in the last day', async ({}, testInfo) => {
    const file = testInfo.outputPath('long.jsonl')
    const event = (timestamp: string, type: string, message: string) => JSON.stringify({ type: 'event_msg', timestamp, payload: { type, message } })
    writeFileSync(file, [
        event('2026-12-24T00:00:00Z', 'agent_message', 'x'.repeat(MAX_FIRST_READ_BYTES)),
        event('2026-12-26T23:59:59Z', 'user_message', 'Check'),
        event('2026-12-27T00:00:00Z', 'agent_message', 'Ready?'),
        event('2026-12-27T23:59:00Z', 'user_message', 'Check'),
        event('2026-12-28T00:00:00Z', 'agent_message', 'Done.')
    ].join('\n') + '\n')
    const reader = new TranscriptReader({ claudeConfigDir: () => '', codexHome: () => '', pinnedFile: () => file })
    const read = reader.read('s', 'codex', 'thread')!
    expect(read.truncated).toBe(true)
    expect(read.turns).toHaveLength(4)
    const marked = read.turns.map(row => row.role === 'user' ? { ...row, via } : row)
    const automaticOnly = await workReader(marked, { truncated: read.truncated }).work()
    expect(automaticOnly.work).toEqual({ unknown: false, asks: false, via })
    const recent = await workReader(read.turns.slice(-2), { truncated: true }).work()
    expect(recent.work).toEqual({ unknown: false, asks: false, lastHumanAt: Date.parse('2026-12-27T23:59:00Z') })
    expect((await workReader(marked.slice(-2), { truncated: true }).work()).work?.unknown).toBe(true)
    expect((await workReader(marked, { truncated: true, remote: true, known: true, behind: true }).work()).work?.unknown).toBe(true)
    expect((await workReader(marked, { truncated: true, remote: true }).work()).work?.unknown).toBe(true)
})

test('T1913 previous questions expire exactly one day after their completion', async () => {
    const old = turn('assistant', 'Ready?', { done: { at: '2026-12-27T00:00:00Z' } })
    const current = turn('assistant', 'Done.', { done: { at: '2026-12-28T00:00:00Z' } })
    expect((await workReader([automatic, old, automatic, current]).work()).work).not.toHaveProperty('previousAskAt')
    const at = '2026-12-27T00:00:00.001Z'
    const recent = turn('assistant', 'Ready?', { end_ts: at })
    const snapshot = await workReader([automatic, recent, automatic, answer, automatic, current]).work()
    expect(snapshot.work?.previousAskAt).toBe(Date.parse(at))
})
