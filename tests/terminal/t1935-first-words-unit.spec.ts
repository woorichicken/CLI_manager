import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { ConversationService } from '../../src/main/ConversationService'
import { AgentStarts, type AgentStartDeps } from '../../src/main/firstPrompt'
import { NoticeDelivery } from '../../src/main/NoticeDelivery'
import { NoticeStore, noticeLine, viewNotice } from '../../src/main/NoticeStore'
import { TranscriptReader } from '../../src/main/TranscriptReader'

const prompt = 'Check the build.'
const open = { path: '/', command: 'codex', client: 'test' }
const deferred = { ...open, deferNotices: true }

function setup() {
    const events = new EventEmitter()
    const workspace = { id: 'w', name: 'Work', path: '/', sessions: [] as { id: string }[] }
    const data: Record<string, unknown> = { workspaces: [workspace] }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = value } }
    const notices = new NoticeStore(store)
    const notice = notices.create({ text: 'Use the queue.', until: null, target: { all: true }, client: 'app' })!
    const line = noticeLine(notice)
    const writes: string[] = []
    const state = { draft: '', interrupted: false, busy: false, question: false, group: '42', pty: {}, hold: false, handed: false, recorded: false }
    const attachedPty = () => state.pty
    const writeInput = (_id: string, text: string) => {
        writes.push(text)
        if (text !== '\r') state.draft += text
        else if (state.hold) state.busy = true
        else state.draft = ''
        return true
    }
    const mirror = new Proxy({
        flush: async () => true, screen: () => [], lastOutputAt: () => 0, outputCount: () => 1,
        screenStatus: () => ({ busy: state.busy, question: null }), showsBusy: () => state.busy,
        asksQuestion: () => state.question, showsAwaitingInput: () => state.question,
        codexInput: () => ({ typed: state.draft, suggestion: '' }), inputBox: () => null
    } as Record<string, unknown>, { get: (target, key: string) => target[key] ?? (() => false) })
    const terminals = {
        events, hasTerminal: () => true, hasChildProcess: () => true, attachedPty, writeInput,
        foregroundProgram: async () => state.group, foregroundBotProcess: async () => state.group, foregroundReader: async () => 'program',
        inputMark: () => String(writes.length), noticeInterruptedSince: () => state.interrupted, personTypedSince: () => state.interrupted
    }
    const deps = {
        store, terminals, mirror, broadcast() {}, hookStatus: () => null, relations: { recordOpened() {} },
        conversationSnapshot: async () => ({
            conversationId: 'c', agent: 'codex', turns: state.recorded
                ? [{ role: 'user', ts: new Date().toISOString(), parts: [{ kind: 'text', text: line }] }, { role: 'assistant' }] : []
        }),
        starts: { awaitsFirstPrompt: () => state.handed, agentHasPrompt: () => state.handed, outcome: async () => ({ kind: 'declined' }), ready: async () => false }
    } as unknown as ControlApiDeps
    const api = new ControlApiService(deps)
    const sessions = () => (data.workspaces as typeof workspace[])[0].sessions
    const id = () => sessions()[0].id
    const deliver = (service = api) => {
        const chat = new ConversationService({
            session: () => ({ cliToolName: 'codex', cwd: '/' }), mirror, hasTerminal: () => true, writeInput, attachedPty,
            reader: new TranscriptReader({ claudeConfigDir: () => '/nonexistent', codexHome: () => '/nonexistent' }),
            agentProcess: terminals.foregroundProgram, agentAgeSeconds: async () => null, type: service.typeForChat.bind(service), onChange() {}
        } as unknown as ConstructorParameters<typeof ConversationService>[0])
        return new NoticeDelivery({
            store: notices, quietMs: 0, sessions: () => sessions().map(({ id }) => ({ id, name: 'Agent', workspaceName: 'Work', agent: true })),
            attempt: (id, text, quiet) => chat.deliverNotice(id, text, quiet)
        })
    }
    const delivery = deliver()
    return { api, state, id, line, writes, sessions, deps, notices, notice, delivery, restart: () => deliver(new ControlApiService(deps)), row: () => notices.get(notice.id)!.sessions[id()] }
}

for (const refused of [false, true]) {
    test('T1935 notices wait until the opening prompt is ' + (refused ? 'refused' : 'submitted'), async () => {
        const { api, state, delivery, writes, line } = setup()
        const opening = api.openSession({ ...open, prompt })
        await expect.poll(() => api.inputUnderway().length).toBe(1)
        const early = await delivery.tick()
        state.question = refused
        const result = await opening
        state.question = false
        expect(result.promptSent).toBe(!refused)
        expect(early).toBe(0)
        expect(await delivery.tick()).toBe(1)
        expect(writes).toEqual(refused ? [line, '\r'] : [prompt, '\r', line, '\r'])
    })
}

test('T1935 a handed prompt still waiting for the agent takes precedence', async () => {
    const { api, state, delivery } = setup()
    await api.openSession(open)
    state.handed = true
    expect(await delivery.tick()).toBe(0)
    state.handed = false
    expect(await delivery.tick()).toBe(1)
})

test('T1935 a handover the agent never acknowledges cannot silence notices forever', async () => {
    const { api, deps, delivery, id } = setup()
    await api.openSession(open)
    const starts = new AgentStarts({ shellName: async () => 'zsh', files: { write: () => '/test/first-prompt' } } as unknown as AgentStartDeps)
    deps.starts = starts
    starts.offer(id(), 'claude', prompt, () => true)
    await starts.take(id())
    expect(await delivery.tick()).toBe(0)
    const now = Date.now
    try {
        Date.now = () => now() + 10 * 60_000
        expect(await delivery.tick()).toBe(1)
        expect(starts.awaitsFirstPrompt(id())).toBe(true)
    } finally {
        Date.now = now
    }
})

for (const end of ['sent', 'failed', 'released', 'restart', 'timeout', 'no prompt'] as const) {
    test('T1936 notice delivery resumes after ' + end, async () => {
        const { api, id, delivery, restart, writes, line, state } = setup()
        const result = await api.openSession(end === 'no prompt' ? open : deferred)
        expect(result.promptSent).toBe(false)
        const now = Date.now
        try {
            if (end !== 'no prompt') expect(await delivery.tick()).toBe(0)
            if (end === 'sent') await api.sendInput(id(), { text: prompt, client: open.client })
            if (end === 'failed') {
                state.question = true
                await expect(api.sendInput(id(), { text: prompt, client: open.client })).rejects.toMatchObject({ code: 'awaiting_input' })
                state.question = false
            }
            if (end === 'released') api.endControlGeneration(id())
            if (end === 'timeout') Date.now = () => now() + 10 * 60_000
            expect(await (end === 'restart' ? restart() : delivery).tick()).toBe(1)
            expect(writes).toEqual(end === 'sent' ? [prompt, '\r', line, '\r'] : [line, '\r'])
        } finally {
            Date.now = now
        }
    })
}

test('T1937 a swallowed Enter allows one later Enter on the untouched notice alone', async () => {
    await Promise.all(['same', 'edit', 'key', 'question', 'changed terminal', 'another program', 'fold', 'restart', 'released', 'changed', 'space', 'generation', 'new conversation'].map(async change => {
        const { api, state, delivery, restart, writes, line, row, notices, notice, id, sessions } = setup()
        await api.openSession(open)
        Object.assign(sessions()[0], { cliSessionId: 'c', cliToolName: 'codex' })
        state.hold = true
        expect(await delivery.tick()).toBe(1)
        expect(writes).toEqual([line, '\r'])
        expect(row().leftAt).toBeDefined()
        expect(await delivery.tick()).toBe(0)
        state.hold = state.busy = false
        if (change === 'released') notices.release(notice.id, { to: [] })
        if (change === 'changed') notices.update(notice.id, { text: 'Changed' })
        if (change === 'space') state.draft += ' '
        if (change === 'generation') api.endControlGeneration(id())
        if (change === 'new conversation') Object.assign(sessions()[0], { cliSessionId: 'd' })
        if (change === 'edit') state.draft += 'x'
        if (change === 'key') state.interrupted = true
        if (change === 'question') state.question = true
        if (change === 'changed terminal') state.pty = {}
        if (change === 'another program') state.group = '43'
        if (change === 'fold') state.draft = '[Pasted Content ' + line.length + ' chars]'
        const next = change === 'restart' ? restart() : delivery
        await next.tick()
        await next.tick()
        expect(writes, change).toEqual(change === 'same' ? [line, '\r', '\r'] : [line, '\r'])
        expect(!!row().sentAt, change).toBe(change === 'same')
    }))
})

test('T1937 a recorded notice with a stale composer needs no more Enter', async () => {
    const { api, state, delivery, sessions, writes, line, row } = setup()
    await api.openSession(open)
    Object.assign(sessions()[0], { cliSessionId: 'c', cliToolName: 'codex' })
    state.hold = state.recorded = true
    await delivery.tick()
    state.hold = state.busy = false
    await delivery.tick()
    expect(row().sentAt).toBeDefined()
    expect(writes).toEqual([line, '\r'])
})

for (const event of ['covered after Enter', 'error after Enter', 'error before Enter'] as const) {
    test('T1937 late notice submission: ' + event, async () => {
        const { api, state, delivery, writes, line, row, notices, notice, id, deps } = setup()
        await api.openSession(open)
        const status = () => viewNotice(notices.get(notice.id)!, [{ id: id(), name: 'Agent', workspaceName: 'Work', agent: true }],
            { folder: () => undefined, session: () => undefined }).sessions[0].state
        state.hold = true
        await delivery.tick()
        expect(writes).toEqual([line, '\r'])
        expect(status()).toBe('left')
        const leftAt = row().leftAt
        notices.noteRead([notice.id], id())
        const readAt = row().readAt
        state.hold = state.busy = false
        const before = event === 'error before Enter'
        const input = deps.mirror.codexInput
        deps.mirror.codexInput = session => writes.length === 3 ? null : input(session)
        deps.mirror.flush = async () => {
            if (before || (event === 'error after Enter' && writes.length === 3)) throw new Error('Screen unavailable')
            return true
        }
        await delivery.tick()
        expect(writes).toEqual(before ? [line, '\r'] : [line, '\r', '\r'])
        expect(status()).toBe(before ? 'left' : 'unknown')
        expect(row()).toMatchObject({ leftAt, readAt })
        expect(row().sentAt).toBeUndefined()
        await delivery.tick()
        expect(writes).toHaveLength(before ? 2 : 3)
    })
}
