import { expect, test } from '@playwright/test'
import fs from 'node:fs'
import { join } from 'node:path'
import { ConversationService, type ConversationServiceDeps } from '../../src/main/ConversationService'
import { TranscriptReader, MAX_FIRST_READ_BYTES, type TranscriptReaderDeps } from '../../src/main/TranscriptReader'
import { inputHash, markApiTurns } from '../../src/main/ApiInputLog'
import { HostApiInputs } from '../../src/main/HostApiInputs'
import { PhoneWorkTurns } from '../../src/main/phone/phoneWork'
import { lastWordsNow, requestLastWords } from '../../src/renderer/src/hooks/useLastWords'
import { skipWaits } from './fixtures/skip-waits'
import { workTurnInfo } from '../../src/main/workTurn'
import { lastWordsOf } from '../../src/renderer/src/utils/lastWords'
import { keepsTurn } from '../../src/renderer/src/utils/work'
import type { ConversationTurn } from '../../src/shared/conversation'

const now = Date.parse('2026-12-28T00:00:00Z')
const line = (data: object) => JSON.stringify(data) + '\n'
const filler = (bytes: number) => line({ type: 'progress', text: 'x'.repeat(bytes) })
const claude = (role: string, text: string, uuid: string, parentUuid: string | null) =>
    line({ type: role, uuid, parentUuid, timestamp: new Date(now).toISOString(), message: { role, content: text } })
const event = (type: string, message: string, offset = 0, more = {}) =>
    line({ timestamp: new Date(now + offset).toISOString(), type: 'event_msg', payload: { type, message, ...more } })
const pair = (answer: string) => event('user_message', 'Review') + event('agent_message', answer) + event('task_complete', '', 100)
const tool = line({ type: 'response_item', payload: { type: 'function_call', name: 'read', arguments: '{}', call_id: 'a' } })
const notice = { kind: 'api', client: 'notice' } as const

function fixture(file: string, agent = 'codex', options: Partial<TranscriptReaderDeps> = {}, host?: HostApiInputs) {
    const deps = { claudeConfigDir: () => '', codexHome: () => '', pinnedFile: () => file, ...options }
    const reader = new TranscriptReader(deps)
    const session = { cliToolName: agent, cliSessionId: 'thread01', remoteHost: undefined as string | undefined }
    const state = { changes: 0, behind: false, mark: (turns: ConversationTurn[]) => turns }
    const service = new ConversationService({
        reader, idleKeepMs: 5, session: () => session, hasTerminal: () => true,
        mirror: { flush: async () => undefined, hasExited: () => false, codexInput: () => null, inputBox: () => null, showsAwaitingInput: () => false, screen: () => [], lastOutputAt: () => 0 },
        hostApiInputsKnown: (id: string) => host ? host.known(id) : true,
        retryHostApiInputs: (id: string) => host?.retryFailed(id),
        catchingUpWith: () => state.behind ? 'peer' : undefined,
        markApiTurnsForSnapshot: async (id: string, turns: ConversationTurn[]) => host
            ? markApiTurns(turns, await host.entriesBeforeShowing(id, turns))
            : state.mark(turns),
        onChange: () => state.changes++
    } as unknown as ConversationServiceDeps)
    const work = (limit = 3) => service.getConversation('s', limit, { work: true })
    async function compare() {
        const full = new TranscriptReader(deps).read('s', agent as 'codex' | 'claude', session.cliSessionId)!
        const marked = state.mark(full.turns)
        const expected = workTurnInfo(marked, state.behind, full.truncated)
        for (const limit of [3, 40]) {
            const result = await work(limit)
            expect(lastWordsOf(result)).toBe(lastWordsOf({ turns: marked.slice(-limit) }))
            expect(result.work).toEqual(expected)
            for (const questions of [false, true]) {
                expect(keepsTurn(result.work, questions, now + 100, now + 200)).toBe(keepsTurn(expected, questions, now + 100, now + 200))
            }
        }
    }
    return { state, service, session, work, compare, reader }
}

function countReads() {
    const original = fs.readSync
    let bytes = 0
    fs.readSync = ((...args: Parameters<typeof original>) => {
        const n = original(...args)
        bytes += n
        return n
    }) as typeof original
    return { bytes: () => bytes, restore: () => { fs.readSync = original } }
}

test('T2052 a small Work tail serves both sizes beyond Chat expiry and stops at close', async ({}, info) => {
    const file = info.outputPath('record')
    fs.writeFileSync(file, filler(3_000_000) + pair('Before') + pair('After'))
    const { work, service } = fixture(file)
    const reads = countReads()
    try {
        const [mac, phone] = await Promise.all([work(), work(40)])
        expect(lastWordsOf(mac)).toBe('After')
        expect(phone.work).toEqual(mac.work)
        expect(reads.bytes()).toBeGreaterThan(0)
        expect(reads.bytes()).toBeLessThan(512 * 1024)
        const first = reads.bytes()
        await new Promise(resolve => setTimeout(resolve, 30))
        await work(40)
        expect(reads.bytes()).toBe(first)
        service.forget('s')
        await work()
        expect(reads.bytes()).toBeGreaterThan(first)
        expect((await service.getConversation('s')).truncated).toBe(false)
        expect(reads.bytes()).toBeGreaterThan(3_000_000)
    } finally {
        reads.restore()
        service.forget('s')
    }
})

test('T2052 Codex answer before a long tool tail, a split question, silent notice and the original limit', async ({}, info) => {
    const file = info.outputPath('rollout')
    const toolsAfterAnswer = pair('This is the answer.') + filler(1_320_000) + tool
    fs.writeFileSync(file, toolsAfterAnswer)
    const { reader } = fixture(file, 'codex', { firstReadBytes: 1024 * 1024 })
    expect(lastWordsOf(reader.read('s', 'codex', 'thread01'))).toBe('')
    expect(lastWordsOf(await fixture(file).work())).toBe('This is the answer.')
    for (const record of [
        toolsAfterAnswer,
        event('user_message', 'Check') + event('agent_message', 'Which one?') + filler(500_000) + event('agent_message', 'Waiting.'),
        pair('Continue?') + filler(1_200_000) + event('task_started', '') + event('user_message', 'Notice') + event('agent_message', ' ') + event('task_complete', '', 200, { last_agent_message: null }),
        event('user_message', 'Check') + filler(MAX_FIRST_READ_BYTES + 5) + event('agent_message', 'Finished.'),
        pair('Human') + filler(500_000) + event('user_message', 'Notice') + event('agent_message', 'Done.', 86400000) + event('task_complete', '', 86400001)
    ]) {
        fs.writeFileSync(file, record)
        const { state, compare } = fixture(file)
        state.mark = turns => turns.map(t => t.parts.some(p => p.kind === 'text' && p.text === 'Notice') ? { ...t, via: notice } : t)
        await compare()
    }
})

test('T2052 Claude rewind and compaction do not turn discarded answers into questions', async ({}, info) => {
    const file = info.outputPath('conversation')
    const root = claude('user', 'Start', 'a', null) + claude('assistant', 'Ready', 'b', 'a')
    const fork = claude('user', 'Ignore', 'c', 'b') + claude('assistant', 'Discard?', 'd', 'c')
    const compact = line({ type: 'system', subtype: 'compact_boundary', uuid: 'e', parentUuid: null, logicalParentUuid: 'b' }) +
        line({ type: 'user', isCompactSummary: true, uuid: 'f', parentUuid: 'e', message: { role: 'user', content: 'Summary' } })
    for (const branch of [fork, compact]) {
        fs.writeFileSync(file, root + filler(700_000) + branch + claude('user', 'Next', 'g', branch === fork ? 'b' : 'f') + claude('assistant', 'Kept.', 'h', 'g'))
        await fixture(file, 'claude').compare()
    }
})

test('T2052 append, in-place rewrite, delayed copy, same session switching conversations and marks', async ({}, info) => {
    const file = info.outputPath('copy')
    const other = info.outputPath('other')
    const { session, service, work, state } = fixture(file, 'codex', { pinnedFile: id => id === 'thread01' ? file : other })
    session.remoteHost = 'peer'
    state.behind = true
    expect((await work()).unavailable).toBe('not-found')
    fs.writeFileSync(file, pair('One'))
    state.behind = false
    expect(lastWordsOf(await work())).toBe('One')
    fs.appendFileSync(file, pair('Two'))
    expect(lastWordsOf(await work())).toBe('Two')
    fs.writeFileSync(file, pair('One') + pair('Six'))
    fs.utimesSync(file, new Date(), new Date(Date.now() + 2000))
    expect(lastWordsOf(await work())).toBe('Six')
    session.cliSessionId = ''
    expect((await work()).unavailable).toBe('not-found')
    session.cliSessionId = 'thread02'
    expect((await work()).unavailable).toBe('not-found')
    fs.writeFileSync(other, pair('New'))
    expect(lastWordsOf(await work())).toBe('New')
    state.mark = turns => turns.map(t => t.role === 'user' ? { ...t, via: notice } : t)
    service.marksChanged('s')
    expect((await work()).work?.via).toEqual(notice)
    session.cliSessionId = 'thread01'
    expect(lastWordsOf(await work())).toBe('Six')
})

test('T2052 rollout continuation honors a fork cut and a new segment without touching Chat', async ({}, info) => {
    const home = info.outputPath('home')
    const dir = join(home, 'sessions', '2026', '12', '28')
    fs.mkdirSync(dir, { recursive: true })
    const base = line({ type: 'session_meta', payload: { id: 'thread01' } }) + pair('First')
    fs.writeFileSync(join(dir, 'rollout-01-thread01.jsonl'), base + pair('Discard'))
    const { compare, work, reader } = fixture('', 'codex', { pinnedFile: undefined, codexHome: () => home })
    expect(lastWordsOf(await work())).toBe('Discard')
    const cut = { thread_id: 'thread01', end_ordinal_exclusive: base.trimEnd().split('\n').length, end_byte_offset: Buffer.byteLength(base) }
    fs.writeFileSync(join(dir, 'rollout-02-thread01_1.jsonl'), line({ type: 'session_meta', payload: { id: 'thread01', history_base: cut } }) + filler(500_000) + tool)
    await compare()
    expect(reader.read('s', 'codex', 'thread01')?.changed).toBe(true)
})

test('T2052 Work shares a watched Chat and announces a newly consumed change once', async ({}, info) => {
    const file = info.outputPath('watched')
    fs.writeFileSync(file, pair('Before'))
    const { service, state, work, reader } = fixture(file)
    service.subscribe('s')
    try {
        await service.getConversation('s')
        const changes = state.changes
        fs.appendFileSync(file, pair('After'))
        expect(lastWordsOf(await work())).toBe('After')
        expect(reader.read('s', 'codex', 'thread01')?.changed).toBe(false)
        expect(lastWordsOf(await work(40))).toBe('After')
        expect(state.changes).toBe(changes + 1)
    } finally {
        service.unsubscribe('s')
        service.forget('s')
    }
})

test('T2052 a short tail cannot give a repeated human prompt the earlier notice mark', async ({}, info) => {
    const file = info.outputPath('repeated')
    fs.writeFileSync(file, pair('Announcement') + filler(1_200_000) + pair('Please choose?'))
    const { state, compare, work } = fixture(file)
    state.mark = turns => markApiTurns(turns, [{ at: now, client: 'notice', h: inputHash('Review') }])
    await compare()
    expect((await work()).work).toEqual({ unknown: false, asks: true, lastHumanAt: now })
})

test.describe('T2052 remote Work attribution', () => {
    skipWaits()
    const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
    const sent = [{ at: now, client: 'autocron', h: inputHash('Review') }]

    for (const delay of [2500, 4000]) {
        test(`T2052 a growing tool tail does not restart a ${delay}ms sender lookup`, async ({}, info) => {
            const run = async (tail: boolean) => {
                const file = info.outputPath(tail ? 'tail' : 'full')
                fs.writeFileSync(file, pair('Ready.') + filler(300_000))
                let calls = 0
                const host = new HostApiInputs({
                    hostOf: () => 'peer',
                    read: async () => { calls++; await sleep(delay); return sent },
                    onChange: () => service.marksChanged('s')
                })
                const { service, session, work, reader } = fixture(file, 'codex', {}, host)
                session.remoteHost = 'peer'
                const unknown = []
                try {
                    for (let n = 0; n < 9; n++) {
                        fs.appendFileSync(file, line({ type: 'progress', n }))
                        if (tail) unknown.push((await work()).work?.unknown)
                        else {
                            const turns = reader.read('s', 'codex', session.cliSessionId)!.turns
                            await host.entriesBeforeShowing('s', turns)
                            unknown.push(!host.known('s'))
                        }
                        await sleep(5000)
                    }
                    return { calls, unknown }
                } finally {
                    host.forget('s')
                    service.forget('s')
                }
            }
            const full = await run(false)
            expect(full).toEqual({ calls: 4, unknown: [true, ...Array(8).fill(false)] })
            expect(await run(true)).toEqual(full)
        })
    }

    function screens(service: ConversationService, ids: string[], screen: 'mac' | 'phone' | 'both') {
        const scope = globalThis as unknown as { window?: unknown }
        const previous = scope.window
        const calls = { mac: 0, phone: 0 }
        const releases: (() => void)[] = []
        const sessions = ids.map(id => ({ id, name: id, host: 'peer', agent: 'codex', state: 'done', workspaceId: 'w', workspaceName: 'Shop' } as const))
        const start = Date.now()
        let at = now + 100
        let phoneUnknown: boolean | undefined
        const phone = new PhoneWorkTurns({
            now: () => now + 300_000 + Date.now() - start,
            marks: () => Object.fromEntries(ids.map(id => [id, { at }])), requests: () => [], lastOutputAt: () => at,
            target: () => undefined, chatVisibility: () => ({}), maskLines: lines => lines,
            read: async (id, limit) => {
                calls.phone++
                const result = await service.getConversation(id, limit, { work: true })
                phoneUnknown = result.work?.unknown
                return result
            }
        })
        const list = () => phone.read({ sessions, sessionFolders: [] }, new Set(ids),
            id => ({ conversationId: 'thread01', version: service.workCopyVersion(id, 'thread01') }))
        scope.window = { api: { getConversation: (id: string) => {
            calls.mac++
            return service.getConversation(id, 3, { work: true })
        } } }
        return {
            calls,
            open(time: number) {
                at = time
                releases.splice(0).forEach(release => release())
                if (screen !== 'phone') {
                    for (const id of ids) releases.push(requestLastWords({ id, host: 'peer', turn: String(at), version: screen + at }))
                }
                if (screen !== 'mac') list()
            },
            async poll(times: number) {
                for (let i = 0; i < times; i++) {
                    await sleep(5000)
                    if (screen !== 'mac') list()
                }
            },
            check(text: string, human: boolean) {
                if (screen !== 'phone') {
                    const last = lastWordsNow(ids[0])
                    expect.soft(last.words).toBe(text)
                    expect.soft(last.work?.unknown).toBe(false)
                    expect.soft(keepsTurn(last.work, false, at, at + 35_000)).toBe(human)
                }
                if (screen !== 'mac') {
                    const view = list()
                    expect.soft(phoneUnknown).toBe(false)
                    expect.soft((human ? view.turns : view.finished).map(row => row.text)).toEqual([text])
                }
            },
            list,
            close() {
                releases.forEach(release => release())
                if (previous === undefined) delete scope.window
                else scope.window = previous
                for (const id of ids) service.forget(id)
            }
        }
    }

    for (const screen of ['mac', 'phone', 'both'] as const) {
        test(`T2052 sender refresh after a 2.5s lookup on turns two and three (${screen})`, async ({}, info) => {
            const file = info.outputPath('later')
            fs.writeFileSync(file, pair('First'))
            const entries = [...sent, { at: now + 100_000, client: 'autocron', h: inputHash('Scheduled') }]
            const host = new HostApiInputs({
                hostOf: () => 'peer', read: async () => { await sleep(2500); return entries },
                onChange: () => service.marksChanged('s')
            })
            const { service, session, work } = fixture(file, 'codex', {}, host)
            session.remoteHost = 'peer'
            const view = screens(service, ['s'], screen)
            try {
                await work()
                await sleep(35_000)
                expect(host.known('s')).toBe(true)
                for (const [prompt, answer, offset] of [['Scheduled', 'Second', 100_000], ['Typed', 'Third', 200_000]] as const) {
                    fs.appendFileSync(file, event('user_message', prompt, offset) + event('agent_message', answer, offset) + event('task_complete', '', offset + 100))
                    view.open(now + offset + 100)
                    await view.poll(7)
                    view.check(answer, prompt === 'Typed')
                }
            } finally {
                view.close()
                host.forget('s')
            }
        })
    }

    test('T2052 neither screen polls 96 remote copies without a sender lookup for a minute', async ({}, info) => {
        const file = info.outputPath('elsewhere')
        fs.writeFileSync(file, pair('Complete'))
        const host = new HostApiInputs({ hostOf: () => undefined, read: async () => null, onChange: () => undefined })
        const { service, session } = fixture(file, 'codex', {}, host)
        session.remoteHost = 'elsewhere'
        const ids = Array.from({ length: 96 }, (_, i) => 'elsewhere-' + i)
        const view = screens(service, ids, 'both')
        try {
            view.open(now + 100)
            await view.poll(8)
            expect(view.list().turns).toHaveLength(ids.length)
            expect(ids.every(id => lastWordsNow(id).words === 'Complete' && lastWordsNow(id).work?.unknown)).toBe(true)
            const before = { ...view.calls }
            await view.poll(12)
            await sleep(100)
            expect({ mac: view.calls.mac - before.mac, phone: view.calls.phone - before.phone }).toEqual({ mac: 0, phone: 0 })
        } finally {
            view.close()
        }
    })

    for (const screen of ['mac', 'phone'] as const) {
        test(`T2052 ${screen} recovers a sender without rereading the unchanged copy`, async ({}, info) => {
            const file = info.outputPath('copy')
            fs.writeFileSync(file, pair('Ready.'))
            let online = false
            let calls = 0
            const host = new HostApiInputs({
                hostOf: () => 'peer',
                read: async () => { calls++; return online ? sent : null },
                onChange: () => service.marksChanged('s')
            })
            const { service, session } = fixture(file, 'codex', {}, host)
            session.remoteHost = 'peer'
            const view = screens(service, ['s'], screen)
            const reads = countReads()
            try {
                view.open(now + 100)
                await sleep(19000)
                expect(calls).toBe(4)
                const initial = reads.bytes()
                expect(initial).toBeGreaterThan(0)
                if (screen === 'phone') expect(view.list().turns[0].text).toBe('Ready.')
                else expect(lastWordsNow('s').work?.unknown).toBe(true)
                online = true
                await view.poll(10)
                expect(calls).toBeGreaterThan(4)
                if (screen === 'phone') expect(view.list()).toMatchObject({ turns: [], finished: [{ text: 'Ready.', source: 'Autocron' }] })
                else expect(keepsTurn(lastWordsNow('s').work, false, now + 100, now + 69000)).toBe(false)
                expect(reads.bytes()).toBe(initial)
            } finally {
                reads.restore()
                view.close()
                host.forget('s')
            }
        })
    }
})

test('T2052 an attributed prompt or a pending answer goes straight from the first slice to the full record', async ({}, info) => {
    const file = info.outputPath('copy')
    for (const answered of [true, false]) {
        const record = filler(5_000_000) + pair('Ready.') + event('user_message', 'Next') +
            (answered ? event('agent_message', 'Finished.') : '')
        fs.writeFileSync(file, record)
        const { state, work, service } = fixture(file)
        let marks = 0
        state.mark = turns => {
            marks++
            return markApiTurns(turns, [{ at: now, client: 'autocron', h: inputHash('Next') }])
        }
        const reads = countReads()
        try {
            expect((await work()).work?.via?.client).toBe('autocron')
            expect(marks).toBe(answered ? 2 : 1)
            expect(reads.bytes()).toBeGreaterThanOrEqual(Buffer.byteLength(record))
            expect(reads.bytes()).toBeLessThan(Buffer.byteLength(record) + 512 * 1024)
        } finally {
            reads.restore()
            service.forget('s')
        }
    }
})
