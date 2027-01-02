import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { ControlApiError, ControlApiService, type ControlApiDeps, type SendInputInput } from '../../src/main/ControlApiService'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { CronService } from '../../src/main/CronService'
import { CronStore } from '../../src/main/CronStore'

/**
 * T1020 — input that arrives while the app opens a session's agent again after a restart. It used to be typed into the
 * shell, where it ran as a command and kept the resume from being typed. Every way in now waits for the agent to read
 * input, and is refused with nothing typed when it does not come back.
 */
const ID = 's-agent'
const LINE = 'touch /tmp/never'
const WINDOW_MS = 1_500
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

function restarted(session: Record<string, unknown> = { cliSessionId: 'c', cliToolName: 'claude', cliCommand: 'claude' }, reopenMs = 20_000) {
    const pending = new Set([ID])
    const events = new EventEmitter()
    events.on('restoreInputFinished', (id: string) => pending.delete(id))
    const at = { terminal: true, agent: false, box: false, question: false, output: 0, still: 0 }
    const writes: string[] = []
    const data: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'W', path: '/tmp/w', sessions: [{ id: ID, name: 'Agent', ...session }] }] }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
    const service = new ControlApiService({
        store, broadcast: () => {}, hookStatus: () => null, remoteHosts: () => [],
        relations: { list: () => [] }, sessionFolders: { list: () => [] }, inbox: {}, checklists: new ChecklistStore(store),
        reopenPending: (id: string) => pending.has(id), reopenMs,
        terminals: {
            events, hasTerminal: () => at.terminal, attachedPty: () => 1, hasChildProcess: async () => at.agent,
            foregroundProgram: async () => (at.agent ? '42' : null),
            foregroundBotProcess: async () => (at.agent ? '42:1' : { shellSince: Date.now() }),
            writeInput: (_id: string, text: string) => void writes.push(text), noticeInterruptedSince: () => false
        },
        mirror: {
            attach() {}, flush: async () => {}, hasExited: () => false, has: () => true, isPartial: () => false, bracketedPaste: () => false, showsBusy: () => false,
            showsIdleInputBox: () => at.box, showsAwaitingInput: () => at.question, asksQuestion: () => at.question, showsComposer: () => at.box,
            lastOutputAt: () => at.output, lastScreenChangeAt: () => at.still, screenStatus: () => ({ busy: false, question: null }), screen: () => [],
            inputBox: () => (at.box ? { typed: writes.at(-1) === '\r' ? '' : writes.join('') } : null)
        }
    } as unknown as ControlApiDeps)
    return {
        service, at, writes, events, pending, data,
        shell: () => events.emit('created', ID, 80, 24),
        typed: () => {
            events.emit('startCommandTyped', ID)
            events.emit('restoreInputFinished', ID)
        },
        up: () => {
            at.agent = at.box = true
            at.output = Date.now() + 5
            at.still = Date.now() - 5_000
        }
    }
}
type Restarted = ReturnType<typeof restarted>
const refusal = (work: Promise<unknown>) => work.then((value) => ({ value }), (error: ControlApiError) => ({ code: error.code, written: error.details?.written }))

const answer = async (it: Restarted): Promise<unknown> => {
    it.service.createChecklist({ title: 'Trip', items: [{ text: 'Pick', assignee: `session:${ID}` }], client: 't' })
    it.service.updateChecklistItem('Trip', 1, { ask: { text: 'Colour?' } }, ID)
    it.service.answerChecklistItem('Trip', 1, LINE, 'app')
    const wake = await it.service.startWakeAfterAnswer('Trip', 1, 'app').done
    if (wake?.status === 'typed') return true
    throw new ControlApiError(409, wake!.note!.split(':')[0], '', { written: !wake!.resend })
}
const direct = (input: Partial<SendInputInput>) => (it: Restarted): Promise<unknown> => it.service['typeAndSubmit'](ID, { text: LINE, submit: true, ...input })
const WAYS: Array<[string, (it: Restarted) => Promise<unknown>]> = [
    ['clim send (POST /input)', (it) => it.service.sendInput(ID, { text: LINE })],
    ['POST /input, forced', (it) => it.service.sendInput(ID, { text: LINE, force: true })],
    ['keys', (it) => it.service.sendInput(ID, { keys: ['enter'] })],
    ['bot wake and Autocron', direct({ requireForeground: 'not-shell' })],
    ['webhook', direct({ requireForeground: true })],
    ['answer to a checklist question', answer],
    ['notice or finished line', (it) => it.service.typeForChat(ID, LINE, undefined, 'claude', { appLine: true })],
    ['Chat', (it) => it.service.typeForChat(ID, LINE, undefined, 'claude')]
]

for (const [name, send] of WAYS) {
    test(`T1020 ${name}: nothing before the agent reads input, then once`, async () => {
        const it = restarted()
        it.at.terminal = false
        const sent = refusal(send(it))
        await wait(250)
        it.at.terminal = true
        it.shell()
        await wait(400)
        expect(it.writes, 'the shell is up').toEqual([])
        it.typed()
        await wait(300)
        it.at.agent = true
        it.at.output = Date.now() + 5
        await wait(400)
        expect(it.writes, 'the agent runs, with no input box yet').toEqual([])
        it.up()
        expect(await sent).toHaveProperty('value')
        const text = it.writes.filter((data) => data !== '\r')
        expect(text.length).toBe(name === 'keys' ? 0 : 1)
        expect(it.writes.at(-1)).toBe('\r')
        expect(it.writes.filter((data) => data === '\r')).toHaveLength(1)
    })

    test(`T1020 ${name}: refused with nothing typed when the agent does not come back`, async () => {
        const it = restarted(undefined, WINDOW_MS)
        it.shell()
        it.typed()
        const result = await refusal(send(it))
        expect(result).toMatchObject({ written: false })
        expect(['no_foreground', 'agent_starting']).toContain((result as { code: string }).code)
        expect(it.writes).toEqual([])
    })
}

test('T1020 a startup question the app answers itself is waited out; one that stays refuses the text', async () => {
    const it = restarted()
    it.shell()
    it.typed()
    it.at.agent = it.at.question = true
    it.at.output = it.at.still = Date.now() + 5
    const sent = refusal(it.service.sendInput(ID, { text: LINE }))
    await wait(800)
    expect(it.writes).toEqual([])
    it.at.question = false
    it.up()
    expect(await sent).toHaveProperty('value')

    const stays = restarted()
    stays.shell()
    stays.typed()
    stays.at.agent = stays.at.question = true
    stays.at.output = Date.now() + 5
    expect(await refusal(stays.service.sendInput(ID, { text: LINE }))).toMatchObject({ code: 'awaiting_input' })
    expect(stays.writes).toEqual([])
})

test('T1020 a plain shell, a dev server, a person who typed first and an agent the daemon kept are not waited for', async () => {
    const plain = restarted({})
    plain.pending.clear()
    plain.shell()
    const server = restarted({ initialCommand: 'npm run dev' })
    server.shell()
    const person = restarted()
    person.shell()
    person.events.emit('restoreInputFinished', ID)
    const kept = restarted()
    kept.shell()
    kept.up()
    kept.events.emit('restoreInputFinished', ID)
    for (const it of [plain, server, person, kept]) {
        const from = Date.now()
        await it.service.sendInput(ID, { text: LINE, submit: false })
        expect(Date.now() - from).toBeLessThan(1_000)
        expect(it.writes).toEqual([LINE])
    }
})

test('T1020 an agent still drawing nothing after the wait is refused again, and never typed into', async () => {
    const it = restarted(undefined, WINDOW_MS)
    it.shell()
    it.typed()
    it.at.agent = true
    it.at.output = Date.now() + 5
    for (let i = 0; i < 2; i++) expect(await refusal(it.service.sendInput(ID, { text: LINE }))).toMatchObject({ code: 'agent_starting', written: false })
    expect(it.writes).toEqual([])
    it.up()
    expect(await refusal(it.service.sendInput(ID, { text: LINE }))).toHaveProperty('value')
})

test("T1020 an agent started by its own command, and a bot's own program, are waited for too", async () => {
    for (const session of [{ initialCommand: 'claude --model haiku' }, { initialCommand: './bot.sh', bot: 'keeper' }]) {
        const it = restarted(session)
        it.shell()
        const sent = refusal(it.service.sendInput(ID, { text: LINE }))
        await wait(400)
        expect(it.writes).toEqual([])
        it.typed()
        it.up()
        if ('bot' in session) it.at.box = false
        expect(await sent).toHaveProperty('value')
        expect(it.writes[0]).toBe(LINE)
    }
})

test('T1020 a closed session or a release ends the wait with nothing typed', async () => {
    const closed = restarted()
    closed.shell()
    const first = refusal(closed.service.sendInput(ID, { text: LINE }))
    await wait(300)
    ;(closed.data.workspaces as Array<{ sessions: unknown[] }>)[0].sessions = []
    expect(await first).toHaveProperty('code')
    expect(closed.writes).toEqual([])

    const released = restarted()
    released.shell()
    const second = refusal(released.service.sendInput(ID, { text: LINE }))
    await wait(300)
    released.service.endControlGeneration(ID)
    expect(await second).toMatchObject({ code: 'disconnected', written: false })
    expect(released.writes).toEqual([])
})

test('T1020 a missed Autocron run whose bot does not come back is failed with why, and its prompt stays in the job', async () => {
    const it = restarted(undefined, WINDOW_MS)
    it.shell()
    it.typed()
    const data: Record<string, unknown> = {}
    const store = new CronStore({ get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) } as never)
    const started = new Date(2026, 11, 24, 6, 0).getTime()
    const made = store.create({ name: 'Check', schedule: '0 8 * * *', mode: 'bot', bot: 'keeper', prompt: LINE, missed: { policy: 'once', withinMinutes: 360 } }, 'app', started)
    if (!made.ok) throw new Error(made.message)
    const told: string[] = []
    const cron = new CronService({
        store, now: () => new Date(2026, 11, 24, 9, 0).getTime(), apiOn: () => true, notify: (title: string) => void told.push(title), loops: () => ({ projects: [], sessions: [] }),
        bots: { exists: () => true, wake: async () => ({ status: 'typed', sessionId: ID, promptSent: Boolean(await it.service['typeAndSubmit'](ID, { text: LINE, submit: true, requireForeground: 'not-shell' })) }) }
    } as never)
    await cron.tick()
    expect(store.lastRun(made.job.id)).toMatchObject({ trigger: 'caught-up', status: 'failed', note: expect.stringMatching(/othing was typed/) })
    expect(told).toEqual(['Autocron failed: Check'])
    expect(it.writes).toEqual([])
    expect(store.get(made.job.id)?.prompt).toBe(LINE)
    it.up()
    expect(await cron.runNow(made.job.id)).toMatchObject({ status: 'started' })
    expect(it.writes).toEqual([LINE, '\r'])
})
