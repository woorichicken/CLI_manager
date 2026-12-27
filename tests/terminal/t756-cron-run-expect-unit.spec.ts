import { test, expect } from '@playwright/test'
import Module from 'module'
import { join } from 'path'
import { BotService, botSessionsIn } from '../../src/main/BotService'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { CronService } from '../../src/main/CronService'
import { CronStore } from '../../src/main/CronStore'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import type { AgentProcess } from '../../src/main/CodexSessionLocator'
import type { TerminalSession } from '../../src/shared/types'
import { skipWaits } from './fixtures/skip-waits'

skipWaits()

type TerminalInput = (event: unknown, id: string, data: string, restoring?: boolean) => void
type Loader = (request: string, parent: unknown, isMain: boolean) => unknown
let terminalInput: TerminalInput = () => {}
const moduleWithLoad = Module as unknown as { _load: Loader }
const realLoad = moduleWithLoad._load
let readProcesses: () => Promise<AgentProcess[] | null> = async () => null
moduleWithLoad._load = function (request, parent, isMain) {
    if (request === 'node-pty') return {}
    if (request === 'electron') {
        const on = (channel: string, listener: TerminalInput) => { if (channel === 'terminal-input') terminalInput = listener }
        return { ipcMain: { handle: () => {}, on }, BrowserWindow: { getAllWindows: () => [] } }
    }
    const loaded = realLoad.call(this, request, parent, isMain)
    return request === './CodexSessionLocator' ? { ...(loaded as object), readAgentProcesses: () => readProcesses() } : loaded
}
// its own copy: another spec in this worker may have loaded one bound to another electron stub, or may load one after
const MANAGER = require.resolve('../../src/main/TerminalManager')
delete require.cache[MANAGER]
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { TerminalManager } = require('../../src/main/TerminalManager') as typeof import('../../src/main/TerminalManager')
delete require.cache[MANAGER]
moduleWithLoad._load = realLoad

const SHELL_PID = 100
const AGENT_PID = 200
const processes = (front: string, pid = AGENT_PID): AgentProcess[] => [
    { pid: SHELL_PID, ppid: 1, pgid: SHELL_PID, tpgid: pid, startedAt: 1, command: 'zsh', argv: '-zsh' },
    ...(pid === SHELL_PID ? [] : [{ pid, ppid: SHELL_PID, pgid: pid, tpgid: pid, startedAt: 2, command: front, argv: front }])
]

function fixture() {
    const root = test.info().outputPath('fake-bots')
    let now = Date.UTC(2026, 11, 21, 12)
    const lead = (bot: string, id: string): TerminalSession => ({
        id, bot, name: bot, initialCommand: 'claude', cwd: join(root, bot), type: 'regular', role: 'lead',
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
        exited: false, apiOn: true, flushes: 0, terminal: true, question: false, draft: '', boxDrawn: false, clipped: false,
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
            const sent = await service.sendInput(id, { text, client, caller, submit: true, refuseDraft: true, botPreamble: true, ...guard })
            return sent.submitted !== false
        }
    })
    const box = () => state.draft || state.boxDrawn ? { typed: state.clipped ? '' : state.draft, clipped: state.clipped } : null
    class FakeTerminals extends TerminalManager {
        override hasTerminal(): boolean { return state.terminal }
    }
    const terminals = new FakeTerminals()
    const sendToApp = terminalInput
    let byPerson = false
    const passedOn: string[] = []
    for (const id of ['original', 'replacement', 'other-session']) {
        const write = (text: string) => {
            if (byPerson) return void passedOn.push(text)
            writes.push([id, text])
            state.afterWrite()
        }
        terminals['terminals'].set(id, { write, pid: SHELL_PID } as never)
    }
    const front = { rows: processes('claude') as AgentProcess[] | null, looks: 0, atLook: (_look: number) => {} }
    readProcesses = async () => {
        const rows = front.rows
        front.atLook(++front.looks)
        return rows
    }
    const asPerson = (send: () => void) => {
        byPerson = true
        send()
        byPerson = false
    }
    const service = new ControlApiService({
        store, broadcast: () => {}, bots: () => bots, hookStatus: () => null, remoteInputRefusal: () => state.remoteRefusal,
        terminals,
        mirror: {
            attach: () => {}, hasExited: () => state.exited,
            flush: async () => { if (++state.flushes === 3) state.beforeWrite() },
            inputBox: box, codexInput: box, bracketedPaste: () => true, lastOutputAt: () => 0, lastScreenChangeAt: () => 0, showsIdleInputBox: () => true,
            screenStatus: (id: string) => ({ busy: !box() && writes.some(([target, key]) => target === id && key === '\r'), question: state.question ? 'Continue?' : null }),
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
        attachedPty: () => 'pty',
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
        crons, records, observed, id, last, prompt, session, state, health, run, effects, service, terminals, passedOn, front,
        webhook: (text = prompt) => bots.wake(observed.bot, text, 'webhook', { client: 'webhook' }),
        goesRemote: () => { terminals['remotePtys'].set(session.id, 'another-mac') },
        types: (data = 'x', restoring?: boolean, sessionId = session.id) => asPerson(() => sendToApp({}, sessionId, data, restoring)),
        typesFromPhone: () => asPerson(() => { terminals.writeInput(session.id, 'x') }),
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

for (const [step, accepted] of [['body', 0], ['Enter', 1], ['retry', 2]] as const) {
    test(`T756 a refused ${step} write stops conditional delivery and records failure`, async () => {
        const h = fixture()
        const attempts: string[] = []
        const write = h.terminals.writeInput.bind(h.terminals)
        h.terminals.writeInput = (id, text, source) => {
            attempts.push(text)
            return attempts.length !== accepted + 1 && write(id, text, source)
        }
        if (accepted === 2) changeAfter(h, accepted, () => {})
        const result = await h.run().catch(error => error)
        const keys = [h.prompt, '\r', '\r']
        expect(attempts).toEqual(keys.slice(0, accepted + 1))
        if (accepted > 0) {
            expect(result).toMatchObject(typedConflict)
            expectTypedFailure(h, keys.slice(0, accepted))
        } else {
            const note = 'The terminal refused the prompt. No Enter was sent.'
            expect(result).toMatchObject({ ...changed, message: note })
            expect(result).not.toHaveProperty('details.typed', true)
            expect(h.effects().writes).toEqual([])
            expect(h.effects().runs).toEqual([expect.objectContaining({ status: 'failed', note })])
            expect(h.effects().notifications).toEqual([['Autocron failed: job', note]])
        }
    })
}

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

test('T756 multiline conditional prompts need bracketed paste at the write', async () => {
    for (const newline of ['\n', '\r', '\r\n']) {
        const h = fixture()
        const updated = h.crons.update(h.id, { prompt: ['one', 'two'].join(newline) })
        if (!updated.ok) throw new Error(updated.message)
        h.front.atLook = () => { h.service['deps'].mirror.bracketedPaste = () => false }
        await expect(h.run({ expect: { ...h.observed, updatedAt: updated.cron.updatedAt } })).rejects.toMatchObject(changed)
        expect(h.effects()).toEqual(noEffects)
    }
})

test('T756 without bracketed paste a single line still works and ordinary multiline wakes keep CR', async () => {
    const h = fixture()
    h.service['deps'].mirror.bracketedPaste = () => false
    expect(await h.run()).toMatchObject({ run: { status: 'started' } })
    const prompt = 'one\ntwo'
    h.crons.update(h.id, { prompt })
    expect(await h.run({})).toMatchObject({ run: { status: 'started' } })
    await h.crons.tick()
    h.advance()
    await h.crons.tick()
    expect(h.effects().runs).toContainEqual(expect.objectContaining({ trigger: 'scheduled', status: 'started' }))
    expect(await h.webhook(prompt)).toMatchObject({ status: 'typed', promptSent: true })
    const expected = [h.prompt, ...Array(3).fill('one\rtwo')].flatMap(text => [text, '\r'])
    expect(h.effects().writes.map(([, text]) => text)).toEqual(expected)
})

const claudePrompt = 'line one\nline two\nline three'
const codexPrompt = 'write alpha\n'.repeat(180).trim()
const codexFold = (text: string) => `[Pasted Content ${[...text].length} chars]`
const inBox: Record<string, { prompt?: string; box: string; agent?: string; lostEnter?: boolean }> = {
    'plain text of the same length': { box: 'stopping' },
    'a Codex fold one character longer': { agent: 'codex', prompt: codexPrompt, box: codexFold(`${codexPrompt}!`) },
    'the same Codex fold': { agent: 'codex', prompt: codexPrompt, box: codexFold(codexPrompt) },
    'the same Claude fold': { agent: 'claude', prompt: claudePrompt, box: '[Pasted text #9 +2 lines]' },
    'a Claude fold of one line': { agent: 'claude', box: '[Pasted text #42]' },
    'a Claude fold after a lost Enter': { agent: 'claude', box: '[Pasted text #17]', lostEnter: true }
}

async function runShowing({ prompt = 'continue', box, agent, lostEnter }: (typeof inBox)[string], edit: (h: Fixture) => void) {
    const h = fixture()
    if (agent) h.session.cliToolName = agent
    h.state.boxDrawn = true
    const updated = h.crons.update(h.id, { prompt })
    if (!updated.ok) throw new Error(updated.message)
    const editAfter = lostEnter ? 2 : 1
    h.state.afterWrite = () => {
        const count = h.effects().writes.length
        if (count < editAfter) h.state.draft = prompt
        else if (count === editAfter) {
            h.state.draft = box
            edit(h)
        } else h.state.draft = ''
    }
    const result = await h.run({ expect: { ...h.observed, updatedAt: updated.cron.updatedAt } }).catch(error => error)
    return { h, result, enters: h.effects().writes.filter(([, text]) => text === '\r').length }
}

for (const [name, shown] of Object.entries(inBox)) {
    test(`T756 a person's replacement shown as ${name} is kept and never submitted`, async () => {
        const { h, result, enters } = await runShowing(shown, h => h.types())
        expect(result).toMatchObject(typedConflict)
        expect(enters).toBe(shown.lostEnter ? 1 : 0)
        expect(h.state.draft).toBe(shown.box)
        expect(h.effects().runs).toEqual([expect.objectContaining({ status: 'failed' })])
    })

    test(`T756 without a person's input, a box showing ${name} is submitted`, async () => {
        const { result, enters } = await runShowing(shown, () => {})
        expect(result).toMatchObject({ run: { status: 'started' } })
        expect(enters).toBe(shown.lostEnter ? 2 : 1)
    })
}

test('T756 a prompt drawn 3.7 seconds late gets its Enter at once', async () => {
    const h = fixture()
    h.state.boxDrawn = true
    let late: NodeJS.Timeout | undefined
    h.state.afterWrite = () => {
        late = setTimeout(() => { h.state.draft = h.prompt }, 3_700)
        h.state.afterWrite = () => clearTimeout(late)
    }
    expect(await h.run()).toMatchObject({ run: { status: 'started' } })
    expect(h.effects().writes).toEqual([[h.session.id, h.prompt], [h.session.id, '\r']])
})

test('T756 a prompt taller than the screen gets its Enter', async () => {
    const h = fixture()
    h.session.cliToolName = 'claude'
    h.state.boxDrawn = true
    h.state.afterWrite = () => { h.state.clipped = h.effects().writes.length === 1 }
    expect(await h.run()).toMatchObject({ run: { status: 'started' } })
    expect(h.effects().writes).toEqual([[h.session.id, h.prompt], [h.session.id, '\r']])
})

const notAPerson: Record<string, (h: Fixture) => void> = {
    'a restored command': h => h.types('claude --resume 1\n', true),
    'input to another session': h => h.types('x', false, 'other-session'),
    'losing and gaining focus': h => {
        h.types('\x1b[O')
        h.types('\x1b[I')
    }
}

for (const [name, send] of Object.entries(notAPerson)) {
    test(`T756 ${name} after typing does not stop Enter`, async () => {
        const { result, enters } = await runShowing({ box: 'continue' }, send)
        expect(result).toMatchObject({ run: { status: 'started' } })
        expect(enters).toBe(1)
    })
}

const fromAPerson = {
    'a paste': '\x1b[200~mine\x1b[201~',
    'a deletion': '\x7f',
    'a key with a focus report': '\x1b[Ix',
    'Shift+F3': '\x1b[1;2R',
    'Ctrl+F3': '\x1b[1;5R',
    'Ctrl+Alt+F3': '\x1b[1;7R',
    'a click': '\x1b[<0;2;3M',
    'a button release': '\x1b[<0;2;3m',
    'a drag': '\x1b[<32;2;3M',
    'the wheel up': '\x1b[<64;2;3M',
    'the wheel down': '\x1b[<65;2;3M',
    'a pointer move with a letter': '\x1b[<35;10;4Mx',
    'two pointer moves in one piece': '\x1b[<35;10;4M\x1b[<35;11;4M'
}

const POINTER_MOVES = [35, 39, 43, 47, 51, 55, 59, 63].map(code => `\x1b[<${code};10;4M`)

for (const move of POINTER_MOVES) {
    test(`T756 the pointer passing over after typing (${move.slice(1)}) does not stop Enter`, async () => {
        const { h, result, enters } = await runShowing({ box: 'continue' }, h => h.types(move))
        expect(result).toMatchObject({ run: { status: 'started' } })
        expect(enters).toBe(1)
        expect(h.passedOn).toEqual([move])
    })
}

test('T756 the pointer passing over after a lost Enter does not stop the retry', async () => {
    const { h, result, enters } = await runShowing({ box: 'continue', lostEnter: true }, h => POINTER_MOVES.forEach(move => h.types(move)))
    expect(result).toMatchObject({ run: { status: 'started' } })
    expect(enters).toBe(2)
    expect(h.passedOn).toEqual(POINTER_MOVES)
})

for (const order of [[POINTER_MOVES[0], 'x'], ['x', POINTER_MOVES[0]]]) {
    test(`T756 a key ${order[0] === 'x' ? 'before' : 'after'} a pointer move stops Enter`, async () => {
        const { h, result, enters } = await runShowing({ box: 'continue' }, h => order.forEach(data => h.types(data)))
        expect(result).toMatchObject(typedConflict)
        expect(enters).toBe(0)
        expect(h.passedOn).toEqual(order)
    })
}

for (const [name, data] of Object.entries(fromAPerson)) {
    for (const lostEnter of [false, true]) {
        test(`T756 ${name} after ${lostEnter ? 'a lost Enter stops the retry' : 'typing stops Enter'}`, async () => {
            const { result, enters } = await runShowing({ box: 'continue', lostEnter }, h => h.types(data))
            expect(result).toMatchObject(typedConflict)
            expect(enters).toBe(lostEnter ? 1 : 0)
        })
    }
}

test('T756 input from the phone after typing stops Enter', async () => {
    const { result, enters } = await runShowing({ box: 'mine' }, h => h.typesFromPhone())
    expect(result).toMatchObject(typedConflict)
    expect(enters).toBe(0)
})

for (const lane of ['bot', 'typing']) {
    test(`T756 typing and erasing while waiting in the ${lane} queue stops the run`, async () => {
        const h = fixture()
        const edit = () => {
            h.types('x')
            h.types('\x7f')
        }
        if (lane === 'typing') {
            const enqueue = h.service['inTypingLane'].bind(h.service)
            h.service['inTypingLane'] = (id, work) => enqueue(id, () => {
                edit()
                return work()
            })
        }
        const pending = h.run()
        if (lane === 'bot') edit()
        await expect(pending).rejects.toMatchObject(changed)
        expect(h.passedOn).toEqual(['x', '\x7f'])
        expect(h.effects()).toEqual(noEffects)
    })
}

test('T756 input before the prompt was typed does not stop Enter', async () => {
    const h = fixture()
    h.types()
    expect(await h.run()).toMatchObject({ run: { status: 'started' } })
})

for (const [nth, name] of [[1, 'first'], [2, 'second']] as const) {
    test(`T756 a key typed during the ${name} redraw and drawn 90ms late stops the run before anything is typed`, async () => {
        const h = fixture()
        h.session.cliToolName = 'claude'
        h.terminals.foregroundProgram = async () => 'claude'
        const mirror = new TerminalMirror(h.terminals)
        h.service['deps'].mirror = mirror
        const rule = '─'.repeat(78)
        const draw = (typed: string) => {
            h.terminals.events.emit('output', h.session.id, `\x1b[H\x1b[J${rule}\r\n❯ ${typed}\r\n${rule}\r\n  ? for shortcuts`)
        }
        h.terminals.events.emit('created', h.session.id, 80, 24)
        draw('')
        const flush = mirror.flush.bind(mirror)
        await flush(h.session.id)
        expect(mirror.inputBox(h.session.id)?.typed).toBe('')
        let flushes = 0
        let drawn = Promise.resolve()
        mirror.flush = async id => {
            const redrawn = flush(id)
            if (++flushes === nth) {
                queueMicrotask(() => {
                    h.types('x')
                    drawn = new Promise(resolve => setTimeout(resolve, 90)).then(() => draw('x'))
                })
            }
            return redrawn
        }
        try {
            const result = await h.run().catch(error => error)
            await drawn
            await flush(h.session.id)
            expect(h.effects()).toEqual(noEffects)
            expect(result).toMatchObject(changed)
            expect(result).not.toHaveProperty('details.typed', true)
            expect(h.passedOn).toEqual(['x'])
            expect(mirror.inputBox(h.session.id)?.typed).toBe('x')
        } finally {
            mirror.disposeAll()
        }
    })
}

test('T756 a person typing does not stop a run without expect', async () => {
    const h = fixture()
    h.state.afterWrite = () => h.types()
    expect(await h.run({}, 'job')).toMatchObject({ run: { status: 'started' } })
    expect(h.effects().writes).toEqual([[h.session.id, h.prompt], [h.session.id, '\r']])
})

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

const aliasCommand = 'cldy --model opus --effort high'
for (const [command, front, accepted] of [
    [aliasCommand, 'claude', true],
    [aliasCommand, 'codex', false],
    ['/opt/bin/other-bot', 'claude', false],
    ['/opt/bin/other-bot', 'codex', false],
    ['/opt/bin/other-bot', 'other-bot', true],
    ['sh -c claude', 'claude', false],
    ['npx -y @openai/codex@latest', 'codex', false],
    ['env FOO=1 claude', 'claude', true],
    ['node /opt/codex.js', 'codex', true]
] as const) {
    test(`T756 foreground policy: ${command} with ${front} in front`, async () => {
        const h = fixture()
        h.session.initialCommand = command
        h.front.rows = processes(front)
        let loaded = false
        h.service['deps'].aliasesReady = async () => { await Promise.resolve(); loaded = true }
        h.service['deps'].resolveAlias = name => loaded && name === 'cldy' ? 'claude --dangerously-skip-permissions' : undefined
        if (accepted) {
            expect(await h.run()).toMatchObject({ run: { status: 'started' } })
        } else {
            await expect(h.run()).rejects.toMatchObject(changed)
            expect(h.effects()).toEqual(noEffects)
        }
        loaded = false
        expect(await h.webhook()).toMatchObject({ status: 'typed', promptSent: true })
        expect(loaded).toBe(false)
    })
}

test('T756 foreground policy: alias loading fails closed only for conditional runs', async () => {
    const h = fixture()
    h.session.initialCommand = aliasCommand
    h.service['deps'].aliasesReady = async () => { throw new Error('alias read failed') }
    await expect(h.run()).rejects.toMatchObject(changed)
    expect(h.effects()).toEqual(noEffects)
    expect(await h.webhook()).toMatchObject({ status: 'typed', promptSent: true })
})

test('T756 foreground policy: a person types while aliases load', async () => {
    const h = fixture()
    h.session.initialCommand = aliasCommand
    h.service['deps'].aliasesReady = async () => { h.types() }
    h.service['deps'].resolveAlias = name => name === 'cldy' ? 'claude' : undefined
    await expect(h.run()).rejects.toMatchObject(changed)
    expect(h.passedOn).toEqual(['x'])
    expect(h.effects()).toEqual(noEffects)
})

const notTheObservedProgram: Record<string, (h: Fixture) => void> = {
    'only the shell left': h => { h.front.rows = processes('zsh', SHELL_PID) },
    'another program': h => { h.front.rows = processes('vim', AGENT_PID + 1) },
    'the same agent in another process': h => { h.front.rows = processes('claude', AGENT_PID + 1) },
    'a session on another machine': h => h.goesRemote(),
    'an unreadable process list': h => { h.front.rows = null }
}
const places = { 'before the text': 0, 'before the first Enter': 1, 'before the retry': 2 }

function changeAfter(h: Fixture, written: number, change: () => void) {
    h.state.boxDrawn = true
    if (written === 0) change()
    h.state.afterWrite = () => {
        const count = h.effects().writes.length
        h.state.draft = count <= 2 && written === 2 ? h.prompt : ''
        if (count === written) change()
    }
}

for (const [place, written] of Object.entries(places)) {
    for (const [name, change] of Object.entries(notTheObservedProgram)) {
        if (written === 0 && name === 'the same agent in another process') continue
        test(`T756 ${name} ${place} refuses the run`, async () => {
            const h = fixture()
            changeAfter(h, written, () => change(h))
            const result = await h.run().catch(error => error)
            expect(result).toMatchObject(written === 0 ? changed : typedConflict)
            if (written === 0) {
                expect(result).not.toHaveProperty('details.typed', true)
                expect(h.effects()).toEqual(noEffects)
            } else expectTypedFailure(h, [h.prompt, '\r'].slice(0, written))
        })
    }

    // the process list is shared by the fixtures of one test, so each case is a test of its own
    for (const [name, change] of Object.entries(notTheObservedProgram)) {
        const stopped = name === 'only the shell left'
        for (const trigger of ['scheduled', 'manual']) {
            test(`T756 without expect, ${name} ${place} ${stopped ? 'stops' : 'does not change'} a ${trigger} run`, async () => {
                const h = fixture()
                changeAfter(h, written, () => change(h))
                if (trigger === 'manual') await h.run({}, 'job')
                else {
                    await h.crons.tick()
                    h.advance()
                    await h.crons.tick()
                }
                const all = [h.prompt, ...(written === 2 ? ['\r', '\r'] : ['\r'])]
                expect(h.effects().writes).toEqual((stopped ? all.slice(0, written) : all).map(text => [h.session.id, text]))
                expect(h.effects().runs).toEqual([expect.objectContaining(stopped
                    ? { status: 'failed', trigger, note: expect.stringContaining('only a shell is in front') }
                    : { status: 'started', trigger })])
            })
        }
    }
}

test('T756 the agent restarted while the first look is read is not the one Enter goes to', async () => {
    const h = fixture()
    h.front.atLook = look => { if (look === 1) h.front.rows = processes('claude', AGENT_PID + 1) }
    await expect(h.run()).rejects.toMatchObject(typedConflict)
    expectTypedFailure(h, [h.prompt])
})

const duringTheLook: Record<string, (h: Fixture) => void> = {
    'a person types': h => h.types(),
    'the session is released': h => h.service.releaseSession(h.session.id)
}
const MICROTASKS_TO_THE_WRITE = 12

for (const [name, event] of Object.entries(duringTheLook)) {
    for (const [place, look] of [['text', 1], ['first Enter', 2]] as const) {
        test(`T756 when ${name} as the check before the ${place} ends, nothing is written after it`, async () => {
            for (let wait = 0; wait <= MICROTASKS_TO_THE_WRITE; wait++) {
                const h = fixture()
                let writtenAtEvent = -1
                h.front.atLook = async current => {
                    if (current !== look) return
                    for (let i = 0; i < wait; i++) await Promise.resolve()
                    writtenAtEvent = h.effects().writes.length
                    event(h)
                }
                const result = await h.run().catch(error => error)
                expect(writtenAtEvent).toBeGreaterThanOrEqual(look - 1)
                expect(h.effects().writes).toHaveLength(writtenAtEvent)
                if (writtenAtEvent < look) expect(result).toMatchObject(look === 1 ? changed : typedConflict)
                if (wait === 0) expect(writtenAtEvent).toBe(look - 1)
                if (wait === MICROTASKS_TO_THE_WRITE) expect(writtenAtEvent).toBe(look)
            }
        })
    }
}

const ordinary: Record<string, (h: Fixture) => Promise<unknown>> = {
    manual: async h => (await h.run({}) as { run: unknown }).run,
    scheduled: async h => {
        await h.crons.tick()
        h.advance()
        await h.crons.tick()
        return h.effects().runs[0]
    },
    webhook: h => h.webhook()
}

for (const [way, start] of Object.entries(ordinary)) {
    for (const [part, taken] of [['text', 0], ['Enter', 1]] as const) {
        test(`T756 an ordinary ${way} prompt whose ${part} the terminal refused once is not a success, and is not tried again`, async () => {
            const h = fixture()
            const take = h.terminals.writeInput.bind(h.terminals)
            let asked = 0
            h.terminals.writeInput = (...input: Parameters<typeof take>) => asked++ === taken ? false : take(...input)
            const answer = await start(h).catch(error => error)
            if (way === 'webhook') expect(answer).toMatchObject({ status: 409, code: 'not_started', details: { written: taken > 0 } })
            else expect(answer).toMatchObject({ trigger: way, status: 'failed', note: `The terminal for this session is not running.${taken ? ' Part of it was already typed; read the screen before sending again.' : ''}` })
            expect(asked).toBe(taken + 1)
            expect(h.effects().writes).toHaveLength(taken)
            expect(h.effects().runs.filter(run => run.status === 'started')).toEqual([])
        })
    }
}

test('T756 ordinary bot input to a host already away says nothing was typed', async () => {
    const h = fixture()
    h.state.remoteRefusal = 'The connection to the host dropped.'
    expect(await h.webhook().catch(error => error)).toMatchObject({
        status: 409, code: 'remote_disconnected', message: 'The connection to the host dropped.', details: { written: false }
    })
    expect(await h.run({})).toMatchObject({ run: { status: 'failed', note: 'The connection to the host dropped.' } })
    expect(h.effects().writes).toEqual([])
})
