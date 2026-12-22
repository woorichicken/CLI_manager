import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import { join } from 'path'
import { BotService, botSessionsIn } from '../../src/main/BotService'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { CronService } from '../../src/main/CronService'
import { CronStore } from '../../src/main/CronStore'
import type { TerminalSession } from '../../src/shared/types'

function fixture() {
    const root = test.info().outputPath('fake-bots')
    let now = Date.UTC(2026, 11, 21, 12)
    const lead = (bot: string, id: string): TerminalSession => ({
        id, bot, name: bot, cwd: join(root, bot), type: 'regular', role: 'lead',
        aiControl: { client: 'observer', since: now - 1000 }
    })
    const session = lead('keeper', 'original')
    const workspaces = [session, lead('other', 'other-session')].map(s => ({ id: s.bot!, path: s.cwd, sessions: [s] }))
    const data: Record<string, unknown> = { workspaces }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = value } }
    const records = new CronStore(store)
    const writes: Array<[string, string]> = []
    const opened: string[] = []
    const closed: string[] = []
    const notifications: Array<[string, string]> = []
    const state = {
        exited: false, apiOn: true, flushes: 0, terminal: true, question: false, draft: '', boxDrawn: false,
        remoteRefusal: null as string | null, beforeWrite: () => {}, afterWrite: () => {}
    }
    class FakeBots extends BotService {
        override exists(name: string): boolean { return workspaces.some(w => w.id === name) }
    }
    const bots: BotService = new FakeBots({
        root: () => root,
        sessions: () => botSessionsIn(workspaces),
        itemCounts: () => ({ open: 0, needsYou: 0 }),
        exited: () => state.exited,
        close: id => { closed.push(id) },
        assign: () => { throw new Error('unexpected reassignment') },
        open: async input => {
            opened.push(input.bot)
            return { sessionId: 'new-session', terminalStarted: true, promptSent: true }
        },
        resumeCommand: async () => 'fake',
        send: async (id, text, client, caller, guard) => {
            const sent = await service.sendInput(id, { text, client, caller, submit: true, refuseDraft: true, botPreamble: true, stillWanted: guard.stillWanted })
            return sent.submitted !== false
        }
    })
    const box = () => state.draft || state.boxDrawn ? { typed: state.draft } : null
    const service = new ControlApiService({
        store, bots: () => bots, hookStatus: () => null, remoteInputRefusal: () => state.remoteRefusal,
        terminals: {
            events: new EventEmitter(), hasTerminal: () => state.terminal,
            writeInput: (id: string, text: string) => {
                writes.push([id, text])
                state.afterWrite()
            }
        },
        mirror: {
            attach: () => {}, hasExited: () => state.exited,
            flush: async () => { if (++state.flushes === 3) state.beforeWrite() },
            inputBox: box, codexInput: box, bracketedPaste: () => true, lastOutputAt: () => 0, lastScreenChangeAt: () => 0, showsIdleInputBox: () => true,
            showsBusy: () => false, showsAwaitingInput: () => state.question, isPartial: () => false
        }
    } as unknown as ControlApiDeps)
    const crons = new CronService({
        store: records, now: () => now, apiOn: () => state.apiOn,
        notify: (title, body) => { notifications.push([title, body]) },
        openSession: async () => {
            opened.push('new')
            return { sessionId: 'new-session', terminalStarted: true, promptSent: true }
        },
        loops: () => ({ projects: [], sessions: [] }),
        typeIntoLoop: async () => 'submitted',
        hasTerminal: () => true,
        loopRefusal: async () => null,
        ensureMainWindow: async () => {},
        focusSession: () => false,
        bots: {
            exists: (name: string) => bots.exists(name),
            wake: (name: string, prompt: string) => bots.wake(name, prompt, 'autocron', { client: 'autocron' })
        }
    })
    const made = crons.create({ name: 'job', mode: 'bot', bot: session.bot, schedule: '* * * * *', prompt: 'continue' }, 'observer')
    if (!made.ok) throw new Error(made.message)
    const { id, updatedAt, prompt } = made.cron
    const last = records.addRun({ cronId: id, plannedAt: now, at: now, trigger: 'scheduled', missedCount: 0, status: 'started', sessionId: session.id })
    const observed = {
        updatedAt, bot: session.bot!, lastRunId: last.id, sessionId: session.id,
        controlledBy: session.aiControl!.client, connectedAt: new Date(session.aiControl!.since).toISOString()
    }
    const server = new ControlApiServer({ service, crons, store, appVersion: 'test', homeDir: root })
    const context = (params: Record<string, string>, body: Record<string, unknown>) => {
        const request = { params, body, query: new URLSearchParams(), client: 'tester', signal: new AbortController().signal, forwarded: false }
        return request
    }
    const health = () => server['routes'].find(r => r.method === 'GET' && r.pattern.test('/v1/health'))!.handler(context({}, {}))
    const route = server['routes'].find(r => r.method === 'POST' && r.pattern.test(`/v1/crons/${id}/run`))!
    const run = async (body: Record<string, unknown> = { expect: observed }, cron = id) => route.handler(context({ cron }, body))
    const effects = () => ({ writes, opened, closed, notifications, runs: records.runs().filter(r => r.id !== last.id) })
    return {
        crons, records, observed, id, last, prompt, session, state, health, run, effects, service,
        rebind: () => { workspaces[0].sessions = [lead('keeper', 'replacement')] },
        move: () => { workspaces[0].path = join(root, 'stray') },
        disappear: () => { workspaces[0].sessions = [] },
        advance: () => { now += 60_000 }
    }
}

type Fixture = ReturnType<typeof fixture>
const noEffects = { writes: [], opened: [], closed: [], notifications: [], runs: [] }
const changed = { status: 409, code: 'cron_changed' }
const missing = { status: 404, code: 'cron_not_found' }
const changes: Record<string, (h: Fixture) => void> = {
    retarget: h => { h.crons.update(h.id, { bot: 'other' }) },
    rebind: h => h.rebind(),
    pause: h => { h.crons.update(h.id, { enabled: false }) },
    'prompt edit in the same millisecond': h => { h.crons.update(h.id, { prompt: 'different' }) },
    'last run failed': h => { h.records.updateRun(h.last.id, { status: 'failed' }) },
    'last run rebound': h => { h.records.updateRun(h.last.id, { sessionId: 'another' }) },
    'job removed': h => { h.crons.remove(h.id) },
    'session gone': h => h.disappear(),
    'session outside home': h => h.move(),
    'role changed': h => { h.session.role = 'work' },
    'mark cleared': h => { delete h.session.bot },
    exited: h => { h.state.exited = true },
    'terminal gone': h => { h.state.terminal = false },
    'API off': h => { h.state.apiOn = false },
    released: h => { delete h.session.aiControl },
    'controller replaced': h => { h.session.aiControl!.client = 'somebody-else' },
    'same controller reconnected': h => { h.session.aiControl!.since++ }
}

for (const [name, change] of Object.entries(changes)) {
    test(`T756 after observation: ${name} rejects without a run, opening or input`, async () => {
        const h = fixture()
        change(h)
        const result = await h.run().catch(error => error)
        expect(h.effects()).toEqual(noEffects)
        expect(result).toMatchObject(name === 'job removed' ? missing : changed)
        expect(result).not.toHaveProperty('details.typed', true)
        expect(h.state.flushes).toBe(0)
        if (name === 'released') expect(h.session.aiControl).toBeUndefined()
    })

    test(`T756 just before typing: ${name} rejects without a run, opening or input`, async () => {
        const h = fixture()
        h.state.beforeWrite = () => change(h)
        const result = await h.run().catch(error => error)
        expect(result).toMatchObject(changed)
        expect(result).not.toHaveProperty('details.typed', true)
        expect(h.state.flushes).toBe(3)
        expect(h.effects()).toEqual(noEffects)
        if (name === 'released') expect(h.session.aiControl).toBeUndefined()
    })
}

test('T756 a new run of the same job on the same session invalidates the observation', async () => {
    const h = fixture()
    const { id, ...same } = h.last
    const latest = h.records.addRun(same)
    expect(latest.id).not.toBe(id)
    await expect(h.run()).rejects.toMatchObject(changed)
    expect(h.effects()).toEqual({ ...noEffects, runs: [latest] })
})

test('T756 the last run changes while waiting to type', async () => {
    const h = fixture()
    const { id, ...same } = h.last
    h.state.beforeWrite = () => { h.records.addRun(same) }
    await expect(h.run()).rejects.toMatchObject(changed)
    const latest = h.records.lastRun(h.id)
    expect(latest?.id).not.toBe(id)
    expect(h.effects()).toEqual({ ...noEffects, runs: [latest] })
})

test('T756 health advertises conditional runs alongside the original fields', async () => {
    const h = fixture()
    expect(await h.health()).toMatchObject({
        ok: true, app: 'CLI Manager', version: 'test', features: expect.arrayContaining(['cron-run-expect'])
    })
    expect(h.effects()).toEqual(noEffects)
})

for (const ref of ['name', 'prefix', 'unknown id']) {
    test(`T756 expect returns not found for ${ref}`, async () => {
        const h = fixture()
        const cron = ref === 'name' ? 'job' : ref === 'prefix' ? h.id.slice(0, 8) : 'missing-id'
        await expect(h.run({ expect: h.observed }, cron)).rejects.toMatchObject(missing)
        expect(h.effects()).toEqual(noEffects)
    })
}

test('T756 malformed expect never falls back to run now', async () => {
    const h = fixture()
    for (const value of [null, false, [], {}, 'stale', { ...h.observed, updatedAt: '1' }, { ...h.observed, connectedAt: 'today' },
        ...Object.keys(h.observed).map(key => ({ ...h.observed, [key]: undefined }))]) {
        await expect(h.run({ expect: value })).rejects.toMatchObject({ status: 400, code: 'bad_request' })
    }
    expect(h.effects()).toEqual(noEffects)
})

test('T756 matching the version alone cannot start a disabled, retargeted, tidy or new job', async () => {
    for (const change of [{ enabled: false }, { bot: 'other' }, { task: 'tidy' }, { mode: 'new', agent: 'fake', cwd: '/fake' }]) {
        const h = fixture()
        const edited = h.crons.update(h.id, change)
        if (!edited.ok) throw new Error(edited.message)
        await expect(h.run({ expect: { ...h.observed, updatedAt: edited.cron.updatedAt } })).rejects.toMatchObject(changed)
        expect(h.effects()).toEqual(noEffects)
    }
})

test('T756 a session lost in the bot queue is never replaced', async () => {
    const h = fixture()
    const pending = h.run()
    h.disappear()
    await expect(pending).rejects.toMatchObject(changed)
    expect(h.effects()).toEqual(noEffects)
})

test('T756 a session lost in the typing queue reports the same conflict', async () => {
    const h = fixture()
    const enqueue = h.service['inTypingLane'].bind(h.service)
    h.service['inTypingLane'] = (id, work) => enqueue(id, () => {
        h.disappear()
        return work()
    })
    await expect(h.run()).rejects.toMatchObject(changed)
    expect(h.effects()).toEqual(noEffects)
})

function expectTypedFailure(h: Fixture, writes: string[]) {
    const note = 'The prompt was left in the input box and was not submitted. Clear it and check the job and session again.'
    expect(h.effects()).toEqual({
        ...noEffects, writes: writes.map(text => [h.session.id, text]),
        notifications: [['Autocron failed: job', note]],
        runs: [expect.objectContaining({ cronId: h.id, sessionId: h.session.id, trigger: 'manual', status: 'failed', note })]
    })
    expect(h.records.lastRun(h.id)?.id).not.toBe(h.last.id)
}

const typedConflict = { ...changed, details: { typed: true } }

for (const name of ['retarget', 'rebind', 'pause', 'API off']) {
    test(`T756 after typing: ${name} stops Enter and records the original session`, async () => {
        const h = fixture()
        h.state.afterWrite = () => changes[name](h)
        await expect(h.run()).rejects.toMatchObject(typedConflict)
        expectTypedFailure(h, [h.prompt])
    })
}

test('T756 deletion after typing warns without restoring a deleted job or its history', async () => {
    const h = fixture()
    h.state.afterWrite = () => { h.crons.remove(h.id) }
    await expect(h.run()).rejects.toMatchObject(typedConflict)
    expect(h.records.get(h.id)).toBeUndefined()
    expect(h.records.runs()).toEqual([])
    expect(h.effects()).toEqual({
        ...noEffects, writes: [[h.session.id, h.prompt]],
        notifications: [['Autocron failed: job', expect.stringContaining('not submitted')]]
    })
})

test('T756 loss of control after the text stops Enter and records a failed run', async () => {
    const h = fixture()
    const control = h.session.aiControl
    h.state.afterWrite = () => { delete h.session.aiControl }
    await expect(h.run()).rejects.toMatchObject(typedConflict)
    expectTypedFailure(h, [h.prompt])
    expect(h.session.aiControl).toBeUndefined()
    h.session.aiControl = control
    await expect(h.run()).rejects.toMatchObject(changed)
    expectTypedFailure(h, [h.prompt])
})

test('T756 a refusal inside the first write leaves no trace', async () => {
    const h = fixture()
    h.state.beforeWrite = () => { h.state.remoteRefusal = 'disconnected' }
    const result = await h.run().catch(error => error)
    expect(result).toMatchObject({ status: 409, code: 'remote_disconnected' })
    expect(result).not.toHaveProperty('details.typed', true)
    expect(h.effects()).toEqual(noEffects)
})

test('T756 a refusal inside the Enter write after typing leaves a trace', async () => {
    const h = fixture()
    h.state.afterWrite = () => { h.state.remoteRefusal = 'disconnected' }
    await expect(h.run()).rejects.toMatchObject(typedConflict)
    expectTypedFailure(h, [h.prompt])
})

test('T756 a controller replacement before an Enter retry stops the retry and records one failure', async () => {
    const h = fixture()
    h.state.afterWrite = () => {
        h.state.draft = h.prompt
        h.state.afterWrite = () => { h.session.aiControl!.client = 'replacement' }
    }
    await expect(h.run()).rejects.toMatchObject(typedConflict)
    expectTypedFailure(h, [h.prompt, '\r'])
    expect(h.session.aiControl?.client).toBe('replacement')
})

const edits: Record<string, (prompt: string) => string> = {
    'words added at the end': prompt => `${prompt} with edits`,
    'words added in front': prompt => `do not ${prompt}`,
    'a letter removed': prompt => prompt.slice(0, -1),
    'the text replaced': () => 'my own words',
    'a paste added to the text': prompt => `${prompt} [Pasted text #1 +2 lines]`,
    'the text replaced by a paste': () => '[Pasted text #1 +2 lines]'
}

for (const [name, edit] of Object.entries(edits)) {
    test(`T756 a person's edit after typing (${name}) is kept and never submitted`, async () => {
        const h = fixture()
        const edited = edit(h.prompt)
        h.state.afterWrite = () => { h.state.draft = h.effects().writes.at(-1)?.[1] === '\r' ? '' : edited }
        await expect(h.run()).rejects.toMatchObject(typedConflict)
        expectTypedFailure(h, [h.prompt])
        expect(h.state.draft).toBe(edited)
    })
}

test('T756 text a person cleared after typing is not reported as started', async () => {
    const h = fixture()
    h.state.boxDrawn = true
    await expect(h.run()).rejects.toMatchObject(typedConflict)
    expectTypedFailure(h, [h.prompt])
})

test('T756 an edit after a lost Enter stops the retry', async () => {
    const h = fixture()
    const edited = `${h.prompt} with edits`
    h.state.afterWrite = () => {
        h.state.draft = h.prompt
        h.state.afterWrite = () => { h.state.draft = edited }
    }
    await expect(h.run()).rejects.toMatchObject(typedConflict)
    expectTypedFailure(h, [h.prompt, '\r'])
    expect(h.state.draft).toBe(edited)
})

test('T756 a known agent whose box cannot be read after typing gets no Enter', async () => {
    const h = fixture()
    h.session.cliToolName = 'claude'
    h.state.boxDrawn = true
    h.state.afterWrite = () => { h.state.boxDrawn = false }
    await expect(h.run()).rejects.toMatchObject(typedConflict)
    expectTypedFailure(h, [h.prompt])
})

test('T756 a slow agent that draws the prompt late still gets one Enter', async () => {
    const h = fixture()
    h.state.boxDrawn = true
    h.state.afterWrite = () => {
        setTimeout(() => { h.state.draft = h.prompt }, 600)
        h.state.afterWrite = () => { h.state.draft = '' }
    }
    expect(await h.run()).toMatchObject({ run: { status: 'started' } })
    expect(h.effects().writes).toEqual([[h.session.id, h.prompt], [h.session.id, '\r']])
})

const multiline = 'first line\nsecond 줄입니다\nthird line'
const drawings: Record<string, { prompt: string; box: string; agent?: string }> = {
    'wrapped inside a word': { prompt: 'continue the 작업입니다', box: 'conti nue the 작업 입니다' },
    'folded by Claude': { prompt: multiline, box: '[Pasted text #3 +2 lines]' },
    'one long line folded by Claude': { prompt: 'word '.repeat(300).trim(), box: '[Pasted text #1]' },
    'folded by Codex': { prompt: multiline, box: `[Pasted Content ${[...multiline].length} chars]`, agent: 'codex' }
}

for (const [name, { prompt, box, agent }] of Object.entries(drawings)) {
    test(`T756 an untouched prompt ${name} is submitted once`, async () => {
        const h = fixture()
        if (agent) h.session.cliToolName = agent
        h.state.boxDrawn = true
        const edited = h.crons.update(h.id, { prompt })
        if (!edited.ok) throw new Error(edited.message)
        h.state.afterWrite = () => { h.state.draft = h.effects().writes.length === 1 ? box : '' }
        expect(await h.run({ expect: { ...h.observed, updatedAt: edited.cron.updatedAt } })).toMatchObject({ run: { status: 'started' } })
        expect(h.effects().writes.map(([, text]) => text).slice(1)).toEqual(['\r'])
    })
}

test('T756 input guards and the job lock survive refusals', async () => {
    const h = fixture()
    h.state.question = true
    await expect(h.run()).rejects.toMatchObject({ status: 409, code: 'awaiting_input' })
    h.state.question = false
    h.state.draft = 'someone typing'
    await expect(h.run()).rejects.toMatchObject({ status: 409, code: 'input_busy' })
    expect(h.effects()).toEqual(noEffects)
})

test('T756 matching observation submits once to the same lead', async () => {
    const h = fixture()
    const pending = h.run()
    await expect(h.run()).rejects.toMatchObject(changed)
    expect(await pending).toMatchObject({ run: { status: 'started', sessionId: h.session.id, trigger: 'manual' } })
    await expect(h.run()).rejects.toMatchObject(changed)
    expect(h.effects()).toEqual({
        ...noEffects, writes: [[h.session.id, h.prompt], [h.session.id, '\r']], runs: [expect.objectContaining({ status: 'started' })]
    })
})

test('T756 manual run without expect still wakes the current bot when paused', async () => {
    const h = fixture()
    h.crons.update(h.id, { bot: 'other', enabled: false })
    expect(await h.run({}, 'job')).toMatchObject({ run: { status: 'started', sessionId: 'other-session', trigger: 'manual' } })
    expect(h.effects().writes).toEqual([['other-session', h.prompt], ['other-session', '\r']])
})

test('T756 tick still opens a missing bot session on time', async () => {
    const h = fixture()
    h.disappear()
    h.advance()
    await h.crons.tick()
    expect(h.effects().opened).toEqual([h.observed.bot])
    expect(h.effects().runs).toEqual([expect.objectContaining({ trigger: 'scheduled', status: 'started', sessionId: 'new-session' })])
})
