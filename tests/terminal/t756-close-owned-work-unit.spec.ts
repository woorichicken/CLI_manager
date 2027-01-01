import { expect, test } from '@playwright/test'
import { EventEmitter } from 'events'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { FinishedSessions, type FinishedActivity, type FinishedSessionsDeps } from '../../src/main/FinishedSessions'
import { DEFAULT_CONTROL_API, type TerminalSession, type Workspace } from '../../src/shared/types'

function fixture(home: string) {
    const data: Record<string, unknown> = {
        workspaces: [{ id: 'ws', name: 'test', path: home, sessions: [{ id: 'lead' }, { id: 'other', name: 'Helper' }] }]
    }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = value } }
    const sessions = () => (data.workspaces as Workspace[])[0].sessions
    const killed: string[] = []
    const live = { turns: 0, absent: '', exited: '', hostLost: '', behind: '', refused: '', busy: false, question: false, guardOnly: false, hookQuestion: false, otherInput: false, typed: '', agentLeft: false, remoteFront: null as string | null, delegated: false, delegatedEnded: false, chatDraft: false }
    let onFlush = () => {}
    let onLook = () => {}
    const start = (events = new EventEmitter()) => new ControlApiService({
        store,
        terminals: {
            events,
            hasTerminal: (id: string) => id !== live.absent, awaitsNewShell: (id: string) => id === live.hostLost,
            hasChildProcess: async () => (onLook(), !live.agentLeft), foregroundProgram: async () => live.agentLeft ? null : '42', personTypedSince: () => false,
            showsLiveScreen: (id: string) => id !== live.behind,
            writeInput: () => true,
            killTerminal: (id: string) => killed.push(id),
            forgetSession: () => undefined
        },
        mirror: {
            attach() {}, detach() {}, flush: () => onFlush(), size: () => null, screen: () => ['test'], inputBox: () => live.typed ? { typed: live.typed } : null, bracketedPaste: () => false,
            hasExited: (id: string) => id === live.exited,
            lastOutputAt: () => 0,
            lastScreenChangeAt: () => 0,
            showsBusy: () => live.busy,
            showsIdleInputBox: () => false,
            showsAwaitingInput: (_id: string, purpose?: string) => live.question || (live.guardOnly && purpose !== 'status'),
            asksQuestion: () => live.question,
            isPartial: () => false
        },
        hookStatus: () => live.hookQuestion ? { awaitingInput: true } : null,
        hasOtherApiInput: () => live.otherInput,
        delegatedTo: () => live.delegated ? ['other'] : [],
        delegatedToEnded: async () => live.delegatedEnded ? ['other'] : [],
        hasChatDraft: () => live.chatDraft,
        remoteForegroundReader: async () => live.remoteFront,
        checklists: new ChecklistStore(store),
        conversationSnapshot: async (id: string, limit: number, before?: number) => {
            const end = before ?? live.turns
            const turns = Array.from({ length: live.turns }, (_, i) => ({ role: 'assistant', ts: null, parts: [{ kind: 'text', text: String(i) }] }))
            return { sessionId: id, agent: 'claude', working: false, turns: turns.slice(Math.max(0, end - limit), end), totalTurns: live.turns,
                truncated: false, conversationId: 'thread' }
        },
        remoteInputRefusal: (id: string) => id === live.refused ? 'The connection to the host dropped.' : null,
        relations: { recordOpened() {}, forget() {} },
        broadcast() {}
    } as unknown as ControlApiDeps)
    return { start, store, sessions, killed, live, setFlush: (fn: () => void) => { onFlush = fn }, setLook: (fn: () => void) => { onLook = fn } }
}

test('T756 close-owned-work checks live state after GET and only closes once', async () => {
    const home = mkdtempSync(join(tmpdir(), 'climanger-t756-'))
    const previousHome = process.env.CLIMANAGER_HOME
    const { start, store, sessions, killed, live, setFlush } = fixture(home)
    const service = start()
    const server = new ControlApiServer({ service, store, appVersion: 't756', homeDir: home })
    try {
        process.env.CLIMANAGER_HOME = home
        const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
        expect(state.running, state.error).toBe(true)
        const request = (id: string, caller: string, method = 'POST') =>
            fetch(`${state.url}/v1/sessions/${id}${method === 'POST' ? '/close-owned-work' : ''}`, {
                method,
                headers: { Authorization: `Bearer ${state.token}`, ...(caller ? { 'X-Caller-Session': caller } : {}) }
            })
        const open = async () => (await service.openSession({ workspaceId: 'ws', client: 'test', caller: 'lead', role: 'work' })).session.id
        const id = await open()
        const targetIndex = sessions().findIndex(s => s.id === id)
        const target = sessions()[targetIndex]
        expect(await (await request(id, 'lead', 'GET')).json()).toMatchObject({
            openedBy: 'lead', role: 'work', aiControlled: true, state: 'idle', awaitingInput: false, memoPages: ['']
        })
        const refused = async (caller = 'lead', session = id) => {
            const response = await request(session, caller)
            expect(response.status).toBe(409)
            const { error } = await response.json()
            expect(error.code).toBe('unsafe_close')
            expect(killed).toEqual([])
            expect(sessions().some(s => s.id === id)).toBe(true)
            return error
        }
        await test.step('T1932 refusal identifies the failed guard without exposing session contents', async () => {
            expect(await refused('other')).toMatchObject({ reason: 'not_opener', message: expect.stringMatching(/opener/i) })
            live.otherInput = true
            expect(await refused()).toMatchObject({ reason: 'other_input', message: expect.stringMatching(/input/i) })
            live.otherInput = false
            live.guardOnly = true
            expect(await refused()).toMatchObject({ reason: 'awaiting_input' })
            live.guardOnly = false
            sessions()[targetIndex] = { ...target, memo: 'private memo text' }
            const memo = await refused()
            expect(memo.reason).toBe('memo')
            expect(JSON.stringify(memo)).not.toContain('private memo text')
            sessions()[targetIndex] = target
        })
        for (const caller of ['', id, 'other', 'missing']) await refused(caller)
        await refused('lead', 'missing')
        for (const patch of [
            { absent: 'lead' }, { exited: 'lead' }, { absent: id }, { exited: id }, { behind: id }, { refused: id },
            { busy: true }, { question: true }, { hookQuestion: true }, { guardOnly: true }, { otherInput: true }
        ]) {
            const saved = { ...live }
            Object.assign(live, patch)
            await refused()
            Object.assign(live, saved)
        }
        const lead = sessions().shift()!
        await refused()
        sessions().unshift(lead)
        const changes: Partial<TerminalSession>[] = [
            { role: 'talk' }, { role: undefined }, { bot: 'helper' }, { aiControl: undefined },
            { memo: 'new note' }, { memoPages: ['', 'keep this page'] }
        ]
        for (const patch of changes) {
            sessions()[targetIndex] = { ...target, ...patch }
            await refused()
        }
        sessions()[targetIndex] = {
            ...target,
            aiControl: undefined,
            hostAiControl: { client: 'host-ai', since: Date.now() },
            remote: { host: 'example.invalid', via: 'daemon', hostOwned: true }
        }
        expect(await (await request(id, 'lead', 'GET')).json()).toMatchObject({
            openedBy: 'lead', role: 'work', aiControlled: true, controlledBy: 'host-ai', state: 'idle'
        })
        await refused()
        sessions()[targetIndex] = target

        const watch = () => request(id + '/output?controlledOnly=1', 'lead', 'GET')
        expect((await watch()).status).toBe(200)
        setFlush(() => { sessions()[targetIndex] = { ...target, aiControl: undefined } })
        expect((await watch()).status).toBe(409)
        setFlush(() => {})
        expect((await watch()).status).toBe(409)
        expect(sessions()[targetIndex].aiControl).toBeUndefined()
        sessions()[targetIndex] = target

        live.question = true
        await expect(service.sendInput(id, { caller: 'other', text: 'blocked' })).rejects.toMatchObject({ code: 'awaiting_input' })
        live.question = false
        await service.sendInput(id, { caller: 'lead', keys: ['enter'] })
        const closed = await request(id, 'lead')
        expect(closed.status).toBe(200)
        expect(await closed.json()).toEqual({ ok: true })
        expect(sessions().map(s => s.id)).toEqual(['lead', 'other'])
        expect((await request(id, 'lead')).status).toBe(409)
        expect(killed).toEqual([id])

        const legacy = await open()
        sessions().find(s => s.id === legacy)!.memo = 'legacy'
        const deleted = await request(legacy, '', 'DELETE')
        expect(await deleted.json()).toEqual({ ok: true, handedOver: 0 })
        expect(killed).toEqual([id, legacy])

        const interventions = [
            (work: string) => service.sendInput(work, { caller: 'other', client: 'test', keys: ['enter'] }),
            (work: string) => service.sendInput(work, { client: 'test', text: 'no caller' }),
            (work: string) => service.sendInput(work, { caller: 'other', text: 'draft', submit: false }),
            (work: string) => service.typeForChat(work, 'chat'),
            (work: string) => { service.releaseSession(work); return service.readOutput(work, { caller: 'lead' }) }
        ]
        for (const intervene of interventions) {
            const work = await open()
            expect((await request(work, 'lead', 'GET')).status).toBe(200)
            await intervene(work)
            await service.sendInput(work, { caller: 'lead', keys: ['enter'] })
            expect(service.getSession(work)).toMatchObject({ state: 'idle', openedBy: 'lead', aiControlled: true })
            expect((await request(work, 'lead')).status).toBe(409)
            expect(killed).not.toContain(work)
            expect((await request(work, '', 'DELETE')).status).toBe(200)
        }

        const read = await open()
        const output = () => request(read + '/output?controlledOnly=1', 'lead', 'GET')
        setFlush(() => {
            setFlush(() => {})
            service.releaseSession(read)
            void service.readOutput(read, { client: 'another reader' })
        })
        const overtaken = await output()
        expect(overtaken.status).toBe(409)
        expect(await overtaken.json()).toMatchObject({ error: { code: 'disconnected' } })
        expect(await (await output()).json()).toMatchObject({ session: { controlledBy: 'another reader' }, lines: ['test'] })

        const pending = await open()
        const typing = service.sendInput(pending, { caller: 'lead', text: 'still typing' })
        expect(() => service.closeOwnedWork(pending, 'lead')).toThrow(/Only idle work/)
        await typing
        expect((await request(pending, 'lead')).status).toBe(200)
    } finally {
        await server.stop()
        if (previousHome === undefined) delete process.env.CLIMANAGER_HOME
        else process.env.CLIMANAGER_HOME = previousHome
        rmSync(home, { recursive: true, force: true })
    }
})

test('T1944 earlier pages stop before the requested turn', async ({}, info) => {
    const { start, live } = fixture(info.outputPath('home'))
    const service = start()
    live.turns = 403
    const page = await service.readTurns('lead', { before: 203, limit: 200 })
    expect(page).toMatchObject({ total: 403, start: 3 })
    expect(page.turns[0].parts[0]).toEqual({ kind: 'text', text: '3' })
    expect(page.turns.at(-1)?.parts[0]).toEqual({ kind: 'text', text: '202' })
    for (const before of [0, -1, 2.5, 404]) await expect(service.readTurns('lead', { before })).rejects.toMatchObject({ code: 'bad_request' })
})

test('T1945 closing a view reports a detach only when another Mac owns the work', async ({}, info) => {
    const { start, sessions } = fixture(info.outputPath('home'))
    const service = start()
    for (const patch of [{ fromOtherMac: { from: 'away' } }, { remote: { host: 'away', hostOwned: true } }, { remote: { host: 'away' } }]) {
        const { session } = await service.openSession({ workspaceId: 'ws', client: 'test' })
        Object.assign(sessions().find(s => s.id === session.id)!, patch)
        expect(service.closeSession(session.id)).toEqual(patch.fromOtherMac || patch.remote?.hostOwned
            ? { handedOver: 0, detached: true } : { handedOver: 0 })
    }
})

async function served(home: string) {
    const f = fixture(home)
    const service = f.start()
    const before = process.env.CLIMANAGER_HOME
    process.env.CLIMANAGER_HOME = home
    const server = new ControlApiServer({ service, store: f.store, appVersion: 't756', homeDir: home })
    const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
    const call = async (id: string, method: string, tail = '') => {
        const response = await fetch(`${state.url}/v1/sessions/${id}${tail}`, { method, headers: { Authorization: `Bearer ${state.token}`, 'X-Caller-Session': 'lead' } })
        const { error } = await response.json()
        return response.status === 200 ? 'closed' : `${error.code} ${error.reason ?? ''}`.trim()
    }
    return {
        ...f, service,
        open: async (patch: Partial<TerminalSession> = {}) => {
            const { id } = (await service.openSession({ workspaceId: 'ws', client: 'test', caller: 'lead', role: 'work' })).session
            Object.assign(f.sessions().find(s => s.id === id)!, { cliToolName: 'claude', ...patch })
            return id
        },
        close: (id: string) => call(id, 'POST', '/close-owned-work'),
        unlessDraft: (id: string) => call(id, 'DELETE', '?refuseDraft=1'),
        plain: (id: string) => call(id, 'DELETE'),
        stop: async () => {
            await server.stop()
            if (before === undefined) delete process.env.CLIMANAGER_HOME
            else process.env.CLIMANAGER_HOME = before
        }
    }
}

test('T2207 words left in the input box keep a work session, a frame above a bare shell does not', async ({}, info) => {
    const it = await served(info.outputPath('home'))
    try {
        const id = await it.open()
        it.live.typed = 'half a sentence'
        expect(await it.close(id)).toBe('unsafe_close draft')
        expect(it.killed).toEqual([])
        it.live.typed = ''
        expect(await it.close(id)).toBe('closed')

        const ended = await it.open()
        Object.assign(it.live, { typed: 'left on the screen', agentLeft: true })
        expect(await it.close(ended)).toBe('closed')

        const remote = await it.open({ remote: { host: 'example.invalid', via: 'daemon' } })
        for (const front of [null, 'agent']) {
            it.live.remoteFront = front
            it.live.agentLeft = false
            expect(await it.close(remote), String(front)).toBe('unsafe_close draft')
        }
        it.live.remoteFront = 'shell'
        expect(await it.close(remote)).toBe('closed')

        const byPerson = await it.open()
        it.live.agentLeft = false
        expect(await it.plain(byPerson)).toBe('closed')
    } finally { await it.stop() }
})

test('T2208 a checklist question with no answer yet keeps the session its answer goes to', async ({}, info) => {
    const it = await served(info.outputPath('home'))
    try {
        const asked = async (patch: Record<string, unknown> = {}) => {
            const id = await it.open()
            const list = it.service.createChecklist({ title: `for ${id}`, items: ['Pick'], client: 'test' }).checklist.id
            it.service.updateChecklistItem(list, 1, { status: 'needs_you', ask: { text: 'Red or blue?' }, assignee: `session:${id}`, ...patch }, id)
            return { id, list }
        }
        const assigned = await asked()
        const asker = await asked({ assignee: null })
        const elsewhere = await asked({ assignee: 'session:other' })
        expect(await it.close(assigned.id)).toBe('unsafe_close question_open')
        expect(await it.close(asker.id)).toBe('unsafe_close question_open')
        expect(await it.close(elsewhere.id)).toBe('closed')

        it.service.updateChecklistItem(assigned.list, 1, { status: 'canceled' })
        expect(await it.close(assigned.id)).toBe('closed')
        it.service.updateChecklistItem(asker.list, 1, { assignee: 'session:lead' })
        expect(await it.close(asker.id)).toBe('closed')

        const removed = await asked()
        it.service.removeChecklist(removed.list)
        expect(await it.close(removed.id)).toBe('closed')
        const done = await asked()
        it.service.updateChecklistItem(done.list, 1, { done: true })
        expect(await it.close(done.id)).toBe('closed')
        expect(await it.plain((await asked()).id)).toBe('closed')
    } finally { await it.stop() }
})

test('T2209 a work session waiting for work it gave stays until the result is in', async ({}, info) => {
    const it = await served(info.outputPath('home'))
    try {
        const id = await it.open()
        it.live.delegated = true
        expect(await it.close(id)).toBe('unsafe_close delegated_work')
        it.live.delegated = false
        expect(await it.close(id)).toBe('closed')

        const ended = await it.open()
        Object.assign(it.live, { delegated: true, agentLeft: true })
        expect(await it.close(ended)).toBe('closed')
        it.live.agentLeft = false
        expect(await it.plain(await it.open())).toBe('closed')
        expect(await it.unlessDraft(await it.open())).toBe('closed')

        const waiting = await it.open()
        expect(() => it.service.closeOwnedWork(waiting, 'lead')).toThrow('"Helper" (other)')
        it.live.delegatedEnded = true
        it.setLook(() => { it.live.delegatedEnded = false })
        expect(await it.close(waiting), 'the other one started again while this one was looked at').toBe('unsafe_close delegated_work')
        it.setLook(() => {})
        it.live.delegatedEnded = true
        expect(await it.close(waiting), 'the agent of the other session ended').toBe('closed')
    } finally { await it.stop() }
})

test('T2209 a session it gave work to is waited for until its agent certainly ended without a word', async () => {
    const states: Record<string, FinishedActivity> = {}
    const gone = new Set<string>()
    const looked: string[] = []
    let now = 30_000
    let changedAt = 0
    let onLook = (): void => undefined
    const teller = new FinishedSessions({
        store: { get: () => undefined, set: () => undefined }, enabled: () => true, related: (parent: string, child: string) => parent === 'work' || child === 'three',
        session: (id: string) => ({ name: id, agent: true, local: true }), settle: async () => undefined,
        now: () => now, activity: (id: string) => ({ state: states[id], changedAt: id === 'one' ? changedAt : 0 })
    } as unknown as FinishedSessionsDeps)
    const ended = () => teller.delegatedToEnded('work', async (id) => { looked.push(id); onLook(); return gone.has(id) })
    try {
        for (const id of ['one', 'two']) teller.noteInput(id, 'work', 0)
        Object.assign(states, { one: 'busy', two: 'busy' })
        expect(await ended()).toEqual([])
        gone.add('one')
        expect(await ended()).toEqual(['one'])
        gone.add('two')
        expect(await ended()).toEqual(['one', 'two'])
        onLook = () => { changedAt = 1 }
        expect(await ended(), 'its agent was started again while the sessions were looked at').toEqual(['two'])
        onLook = () => undefined

        looked.length = 0
        now += changedAt - 1
        expect(await ended(), 'its screen moved less than 30 s ago').toEqual(['two'])
        expect(looked).toEqual(['two'])
        now += 1
        expect(await ended()).toEqual(['one', 'two'])

        looked.length = 0
        for (const state of ['resting', 'starting', 'asking', 'exited'] as const) {
            Object.assign(states, { one: state, two: state })
            expect(await ended(), state).toEqual([])
        }
        states.one = 'resting'
        teller.noteInput('three', 'one', now)
        expect(await ended(), 'at rest until work of its own is done').toEqual([])
        expect(looked).toEqual([])
    } finally { teller.stop() }
})

test('T2210 a draft in Chat keeps the session while its Chat can be opened', async ({}, info) => {
    const it = await served(info.outputPath('home'))
    try {
        const id = await it.open()
        it.live.chatDraft = true
        expect(await it.close(id)).toBe('unsafe_close chat_draft')
        expect(await it.unlessDraft(id)).toBe('input_busy')
        expect(it.killed).toEqual([])
        it.live.chatDraft = false
        expect(await it.close(id)).toBe('closed')

        it.live.chatDraft = true
        expect(await it.close(await it.open({ cliToolName: undefined }))).toBe('closed')
        expect(await it.unlessDraft(await it.open({ cliToolName: undefined }))).toBe('closed')
        const exited = await it.open()
        it.live.exited = exited
        expect(await it.unlessDraft(exited)).toBe('closed')
        it.live.exited = ''
        expect(await it.plain(await it.open())).toBe('closed')
    } finally { await it.stop() }
})

test('T2255 a draft in Chat keeps a session whose terminal host stopped: Enter brings that Chat back', async ({}, info) => {
    const it = await served(info.outputPath('home'))
    try {
        const id = await it.open()
        it.live.chatDraft = true
        it.live.exited = it.live.hostLost = id
        expect(await it.unlessDraft(id)).toBe('input_busy')
        expect(it.killed).toEqual([])
        it.live.chatDraft = false
        expect(await it.unlessDraft(id)).toBe('closed')
    } finally { await it.stop() }
})
