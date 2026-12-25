import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { ChecklistStore, CHECKLISTS_KEY } from '../../src/main/ChecklistStore'
import { ControlApiError, ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { TerminalMirror } from '../../src/main/TerminalMirror'
import type { Checklist } from '../../src/shared/types'

/**
 * T925 — an answer whose session did not get it says so (`wake.resend`: nothing was typed), and the same answer sent
 * again goes once. One that arrived, is on its way, or may have arrived is refused.
 * An answer is saved together with «on its way», and no Enter goes into a question that came up while it was typed.
 */
const WORKER = 's-worker'
const OTHER = 's-other'

function setup(assignee: string | null = `session:${WORKER}`, asker: string | undefined = WORKER, title = 'Pick') {
    const data: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'W', path: '/tmp/w', sessions: [{ id: WORKER, name: 'Worker' }, { id: OTHER, name: 'Other' }] }] }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value) }
    const quiet = new Proxy({}, { get: () => () => false })
    const api = new ControlApiService({
        store, terminals: Object.assign(new EventEmitter(), { events: new EventEmitter() }), mirror: quiet, broadcast: () => {}, hookStatus: () => null,
        relations: quiet, sessionFolders: { list: () => [] }, inbox: quiet, checklists: new ChecklistStore(store), remoteHosts: () => []
    } as unknown as ControlApiDeps)
    const typed: string[] = []
    const lane: { result: () => Promise<boolean> } = { result: async () => true }
    api['typeAndSubmit'] = async (sessionId, input) => {
        const submitted = await lane.result()
        typed.push(`${sessionId} ${input.text}`)
        return submitted
    }
    api.createChecklist({ title: 'Trip', items: [{ text: title, ...(assignee ? { assignee } : {}) }], client: 't925' })
    api.updateChecklistItem('Trip', 1, { ask: { text: 'Colour?' } }, asker)
    const answer = (text = 'blue', askId?: string, anyway?: true) => {
        api.answerChecklistItem('Trip', 1, text, 'app', { askId, anyway })
        return api.startWakeAfterAnswer('Trip', 1, 'app').done
    }
    const refused = (text = 'blue', askId?: string, anyway?: true) => {
        try {
            api.answerChecklistItem('Trip', 1, text, 'app', { askId, anyway })
        } catch (error) {
            return (error as ControlApiError).code
        }
        return 'accepted'
    }
    const item = () => (data[CHECKLISTS_KEY] as Checklist[])[0].items[0]
    const refuse = (code: string, details?: Record<string, unknown>) => {
        lane.result = async () => { throw new ControlApiError(409, code, 'no', details) }
    }
    return { api, typed, lane, answer, refused, item, refuse, data }
}

for (const [name, code, details] of [
    ['another question on screen', 'awaiting_input', undefined],
    ['text in its input box', 'input_busy', undefined],
    ['a host that does not answer', 'remote_disconnected', { written: false }]
] as const) {
    test(`T925 ${name}: not delivered, and the same answer sent again goes once`, async () => {
        const it = setup()
        it.refuse(code, details)
        expect(await it.answer()).toMatchObject({ status: 'failed', resend: true, note: expect.stringContaining(code) })
        expect(it.refused('red')).toBe('not_needs_you')
        expect(it.refused('blue', 'another-question')).toBe('ask_changed')
        expect(it.item().answer).toMatchObject({ text: 'blue', wake: { status: 'failed', resend: true } })

        it.lane.result = async () => true
        const again = it.answer('blue', it.item().ask!.id)
        expect(it.refused(), 'a second press while it is on its way').toBe('not_needs_you')
        expect(await again).toMatchObject({ status: 'typed' })
        expect(it.refused(), 'it has arrived').toBe('not_needs_you')
        expect(it.typed).toEqual([`${WORKER} [Item #1 «Pick» answered] blue`])
        expect(it.item()).toMatchObject({ status: 'working', answer: { text: 'blue', wake: { status: 'typed' } } })
    })
}

test('T925 an answer that may have arrived goes again only when the person says so in the app', async () => {
    const unsure: Array<(it: ReturnType<typeof setup>) => void> = [
        (it) => { it.lane.result = async () => false },
        (it) => it.refuse('input_busy', { written: true }),
        (it) => it.refuse('not_found'),
        (it) => { it.lane.result = async () => { throw new Error('unexpected') } }
    ]
    for (const fail of unsure) {
        const it = setup()
        fail(it)
        const wake = await it.answer()
        expect(wake).toMatchObject({ status: 'failed' })
        expect(wake).not.toHaveProperty('resend')
        expect(it.refused(), 'a caller that names itself app is still a caller').toBe('not_needs_you')
        expect(it.refused('red', undefined, true)).toBe('not_needs_you')

        const before = it.typed.length
        it.lane.result = async () => true
        const again = it.answer('blue', undefined, true)
        expect(it.refused('blue', undefined, true), 'a second press while it is on its way').toBe('not_needs_you')
        expect(await again).toMatchObject({ status: 'typed' })
        expect(it.typed.slice(before)).toEqual([`${WORKER} [Item #1 «Pick» answered] blue`])
        expect(it.refused('blue', undefined, true), 'it has arrived').toBe('not_needs_you')
    }
})

test('T925 a closed session: the answer goes again once the item has another one, and a finished item takes none', async () => {
    const it = setup(`session:${WORKER}`)
    const sessions = (it.data.workspaces as Array<{ sessions: unknown[] }>)[0].sessions
    sessions.shift()
    expect(await it.answer()).toMatchObject({ status: 'failed', resend: true, note: 'The assignee session is closed.' })
    it.api.updateChecklistItem('Trip', 1, { done: true })
    expect(it.refused()).toBe('not_needs_you')
    it.api.updateChecklistItem('Trip', 1, { status: 'working', assignee: `session:${OTHER}` })
    expect(await it.answer()).toMatchObject({ status: 'typed', sessionId: OTHER })
    expect(it.typed).toEqual([`${OTHER} [Item #1 «Pick» answered] blue`])
})

test('T925 an item given to nobody answers the session that asked; with no asker either it says so', async () => {
    const asked = setup(null)
    expect(await asked.answer()).toMatchObject({ status: 'typed', sessionId: WORKER })
    expect(asked.typed).toEqual([`${WORKER} [Item #1 «Pick» answered] blue`])

    const nobody = setup(null, '')
    expect(await nobody.answer()).toMatchObject({ status: 'failed', resend: true, note: expect.stringContaining('Nobody to send it to') })
    expect(nobody.typed).toEqual([])
    nobody.api.updateChecklistItem('Trip', 1, { assignee: `session:${OTHER}` })
    expect(await nobody.answer()).toMatchObject({ status: 'typed', sessionId: OTHER })
    expect(nobody.typed).toHaveLength(1)
})

test('T925 the list says which answer may go again', async () => {
    const it = setup()
    it.refuse('awaiting_input')
    await it.answer()
    expect(it.api.getChecklist('Trip').items[0].answer?.wake).toMatchObject({ status: 'failed', resend: true })
})

test('T925 an answer still on its way when the app quit is not confirmed after the next start, and nothing sends it by itself', async () => {
    const it = setup()
    it.lane.result = () => new Promise(() => {})
    void it.answer()
    const at = it.item().answer!.wake!.at
    expect(it.item().answer!.wake).toEqual({ status: 'pending', at })

    const store = { get: (key: string) => it.data[key], set: (key: string, value: unknown) => void (it.data[key] = value) }
    new ChecklistStore(store).settleInterruptedAnswers()
    expect(it.item()).toMatchObject({ status: 'working', answer: { text: 'blue' } })
    expect(it.item().answer!.wake).toEqual({ status: 'failed', note: 'CLI Manager quit while sending it.', at })
    expect(it.typed).toEqual([])
    expect(it.refused()).toBe('not_needs_you')

    const settled = JSON.stringify(it.data[CHECKLISTS_KEY])
    new ChecklistStore(store).settleInterruptedAnswers()
    expect(JSON.stringify(it.data[CHECKLISTS_KEY])).toBe(settled)
})

test('T925 the answer and «on its way» are one save: an app that quits right after it does not show an answer as arrived', async () => {
    const quitAfterAnswering = (it: ReturnType<typeof setup>, anyway?: true) => {
        const saves: string[] = []
        const store = it.api['deps'].store as unknown as { set: (key: string, value: unknown) => void }
        const { set } = store
        store.set = (key, value) => {
            set(key, value)
            if (key === CHECKLISTS_KEY) saves.push(JSON.stringify(value))
        }
        it.api.answerChecklistItem('Trip', 1, 'blue', 'app', { anyway })
        store.set = set
        expect(saves).toHaveLength(1)
        it.data[CHECKLISTS_KEY] = JSON.parse(saves[0])
        new ChecklistStore({ get: (key: string) => it.data[key], set } as never).settleInterruptedAnswers()
    }
    const it = setup()
    const unconfirmed = { status: 'failed', note: 'CLI Manager quit while sending it.' }
    quitAfterAnswering(it)
    expect(it.item()).toMatchObject({ status: 'working', answer: { text: 'blue', wake: unconfirmed } })
    quitAfterAnswering(it, true)
    expect(it.item().answer!.wake, 'sent anyway, and quit again').toMatchObject(unconfirmed)
    expect(it.typed).toEqual([])
    expect(await it.answer('blue', undefined, true)).toMatchObject({ status: 'typed' })
    expect(it.typed).toHaveLength(1)

    const nobody = setup(null, '')
    quitAfterAnswering(nobody)
    expect(nobody.item().answer!.wake).toMatchObject({ status: 'failed', resend: true, note: expect.stringContaining('Nobody to send it to') })
})

const RULE = '─'.repeat(98)
const inputBox = (words = '') => ['⏺ Ready', '', RULE, `❯ ${words}`, RULE, '  ⏵⏵ accept edits on']
const MENU = ['⏺ Bash(rm -rf build)', '', RULE, ' Bash command', '   rm -rf build', ' Do you want to proceed?', ' ❯ 1. Yes', '   2. No', '', ' Esc to cancel · Tab to amend']

/** The typing lane itself over a real screen: what is typed shows in Claude's input box, Enter empties it. */
async function withScreen(it: ReturnType<typeof setup>) {
    const events = new EventEmitter()
    const mirror = new TerminalMirror({ events, getSize: () => null, hasTerminal: () => true } as never)
    events.emit('created', WORKER, 100, 30)
    const paint = (lines: string[]) => void events.emit('output', WORKER, `\x1b[2J\x1b[H${lines.join('\r\n')}`)
    paint(inputBox())
    await mirror.flush(WORKER)
    const writes: string[] = []
    const menuAfter = { text: false }
    Object.assign(it.api['deps'], {
        mirror, noteApiInput: () => {}, pendingAgent: () => 'claude',
        terminals: {
            events, hasTerminal: () => true, hasChildProcess: () => true, attachedPty: () => null,
            writeInput: (_id: string, data: string) => {
                writes.push(data)
                paint(data === '\r' ? inputBox() : menuAfter.text ? MENU : inputBox(data.replace(/\x1b\[20[01]~/g, '')))
            }
        }
    })
    delete (it.api as unknown as Record<string, unknown>).typeAndSubmit
    return { mirror, paint, writes, menuAfter }
}

test('T925 a question that comes up after the words are typed gets no Enter, and the answer is not confirmed', async () => {
    const it = setup()
    const screen = await withScreen(it)
    screen.menuAfter.text = true
    const wake = await it.answer()
    expect(screen.writes).toHaveLength(1)
    expect(screen.writes[0]).toContain('[Item #1 «Pick» answered] blue')
    expect(wake).toMatchObject({ status: 'failed', note: expect.stringContaining('awaiting_input') })
    expect(wake).not.toHaveProperty('resend')
    expect(it.refused()).toBe('not_needs_you')
})

test('T925 a question that comes up just before the words are typed: nothing goes in, and it may be sent again', async () => {
    const it = setup()
    const { mirror, paint, writes } = await withScreen(it)
    const { showsAwaitingInput } = mirror
    let looks = 0
    mirror.showsAwaitingInput = (id, purpose) => {
        const asks = showsAwaitingInput.call(mirror, id, purpose)
        if (++looks === 1) paint(MENU)
        return asks
    }
    expect(await it.answer()).toMatchObject({ status: 'failed', resend: true, note: expect.stringContaining('awaiting_input') })
    expect(writes).toEqual([])
})

test('T925 an item whose own words read like a question is typed and sent', async () => {
    const it = setup(undefined, undefined, 'Do you want to run the build?')
    const { writes } = await withScreen(it)
    expect(await it.answer()).toMatchObject({ status: 'typed' })
    expect(writes).toHaveLength(2)
    expect(writes[1]).toBe('\r')
})

const workerOf = (it: ReturnType<typeof setup>): Record<string, unknown> => (it.data.workspaces as Array<{ sessions: Array<Record<string, unknown>> }>)[0].sessions[0]

for (const [name, front] of [['another program than the shell is in front there', 'program'], ['its Mac cannot tell what is in front', null]] as const) {
    test(`T925 an agent on another Mac whose conversation is not found gets its answer: ${name}`, async () => {
        const it = setup()
        const { mirror, paint, writes } = await withScreen(it)
        // an empty composer shows its dim placeholder, and the cursor is on the `›` row
        const codex = (typed: string, above = '• Ready.'): string[] =>
            [above, '', `› ${typed || '\x1b[2mAsk Codex to do anything\x1b[22m'}`, '', '  gpt-5.5-codex medium · ~/work\x1b[3;3H']
        Object.assign(it.api['deps'], { pendingAgent: () => undefined, remoteForegroundReader: async () => front })
        it.api['deps'].terminals.writeInput = ((_id: string, data: string) => {
            writes.push(data)
            paint(data === '\r' ? codex('', '• Working (1s • esc to interrupt)') : codex(data.replace(/\x1b\[20[01]~/g, '')))
        }) as never
        workerOf(it).remote = { host: 'mini', via: 'daemon', command: 'codex' }
        paint(codex(''))
        await mirror.flush(WORKER)
        expect(await it.answer()).toMatchObject({ status: 'typed' })
        expect(writes).toEqual([expect.stringContaining('[Item #1 «Pick» answered] blue'), '\r'])
    })
}

test('T925 an answer typed on another Mac gets its Enter also while the screen is being drawn again', async () => {
    const it = setup()
    const { mirror, paint, writes } = await withScreen(it)
    it.api['deps'].remoteForegroundReader = async () => (writes.length ? 'shell' : 'program')
    it.api['deps'].terminals.writeInput = ((_id: string, data: string) => {
        writes.push(data)
        paint(data === '\r' ? inputBox() : ['⏺ Ready', ''])
    }) as never
    workerOf(it).remote = { host: 'mini', via: 'daemon', conversation: { agent: 'claude', id: 'c-1' } }
    paint(inputBox())
    await mirror.flush(WORKER)
    expect(await it.answer()).toMatchObject({ status: 'typed' })
    expect(writes.at(-1)).toBe('\r')
    expect(writes).toHaveLength(2)
})

for (const where of ['this Mac', 'another Mac']) {
    test(`T925 a session on ${where} whose agent ended: nothing goes to its shell, and the answer goes once the agent is back`, async () => {
        const it = setup()
        const { mirror, paint, writes } = await withScreen(it)
        let reader: 'shell' | 'program' = 'shell'
        if (where === 'this Mac') Object.assign(it.api['deps'].terminals, { foregroundReader: async () => reader, foregroundBotProcess: async () => (reader === 'shell' ? { shellSince: 0 } : '42:1') })
        else {
            it.api['deps'].remoteForegroundReader = async () => reader
            workerOf(it).remote = { host: 'mini', conversation: { agent: 'claude', id: 'c-1' } }
        }
        for (const screen of [['me@mini ~ %'], [...inputBox(), 'me@mini ~ %']]) {
            paint(screen)
            await mirror.flush(WORKER)
            expect(await it.answer()).toMatchObject({ status: 'failed', resend: true, note: expect.stringContaining('only a shell is in front') })
            expect(writes).toEqual([])
        }
        reader = 'program'
        paint(inputBox())
        await mirror.flush(WORKER)
        expect(await it.answer()).toMatchObject({ status: 'typed' })
        expect(writes).toHaveLength(2)
    })
}

test('T925 a bot session: the same rule goes with its wake', async () => {
    const it = setup('bot:ops')
    const { writes, menuAfter } = await withScreen(it)
    menuAfter.text = true
    it.api['botService'] = () => ({
        wake: async (_bot: string, text: string, _why: string, origin: { client: string }, guard: object) => {
            await it.api.sendInput(WORKER, { text, submit: true, client: origin.client, refuseDraft: true, ...guard })
            return { status: 'typed', sessionId: WORKER, promptSent: true }
        }
    }) as never
    const wake = await it.answer()
    expect(wake).toMatchObject({ status: 'failed', note: expect.stringContaining('awaiting_input') })
    expect(wake).not.toHaveProperty('resend')
    expect(writes).toHaveLength(1)
})

const PROMPTS = path.join(__dirname, 'fixtures', 'prompts')
const menuScreen = (name: string) => readFileSync(path.join(PROMPTS, `${name}.txt`), 'utf8').trimEnd().split('\n')
const BELOW = ['Do you want to proceed?', ' ❯ 1. Yes', '   2. No', ' Esc to cancel · Tab to amend']
const CODEX_MENU = ['  Would you like to run the following command?', '', '› 1. Yes, proceed (y)', '  2. No (esc)', '', '  Press enter to confirm or esc to cancel']
const codexBox = (words = '\x1b[2mAsk Codex to do anything\x1b[0m') => ['• Ready', '', `› ${words}`, '', '  ? for shortcuts']
/** Codex leaves its cursor in the input row; one left on the last row makes the rows between read as typed. */
const cursorInBox = (rows: string[]) => [...rows.slice(0, -1), `${rows.at(-1)}\x1b[3;3H`]
const busyBox = (words = '') => ['✻ Working… (3s · ↓ 12 tokens)', '', ...inputBox(words).slice(2)]
const LONG = 'hidden '.repeat(450)
/** The end of a long answer: its first words are above what the box, or Codex's screen, shows. */
const tail = (words: string) => ['  ' + words.slice(-120, -60), '  ' + words.slice(-60)]
const clippedBox = (words: string) => ['─── ↑ 27 more ' + '─'.repeat(70), ...tail(words), RULE]

for (const [name, agent, answer, after, enters] of [
    ['Claude: a menu under the box', 'claude', 'blue', (words) => [...inputBox(words), '', ...BELOW], 0],
    ['Claude: a menu under the box while it works', 'claude', 'blue', (words) => [...busyBox(words), '', ...BELOW], 0],
    ['Claude: a menu under the box asks the answer’s own words', 'claude', 'Do you want to proceed?', (words) => [...inputBox(words), '', ...BELOW], 0],
    ['Claude: a menu under a long answer', 'claude', `${LONG}Do you want to run the build?`, (words) => [...clippedBox(words), ...BELOW], 0],
    ['Codex: a menu instead of the box', 'codex', 'blue', () => CODEX_MENU, 0],
    ['Codex: a menu under the box', 'codex', 'blue', (words) => [...codexBox(words), ...CODEX_MENU], 0],
    ['Claude: a long answer that ends like a question', 'claude', `${LONG}Do you want to run the build?`, clippedBox, 1],
    ['Codex: a long answer whose first rows left the screen', 'codex', `${LONG}Do you want to run the build?`, tail, 1],
    ['Claude: a short answer like a question', 'claude', 'Do you want to run the build?', inputBox, 1],
    ['Codex: a short answer like a question', 'codex', 'Would you like to run it? Yes, proceed', (words) => cursorInBox(codexBox(words)), 1]
] as Array<[string, string, string, (words: string) => string[], number]>) {
    test(`T925 before Enter — ${name}: ${enters ? 'typed and sent' : 'no Enter'}`, async () => {
        const it = setup()
        const { writes, paint, mirror } = await withScreen(it)
        const idle = agent === 'codex' ? cursorInBox(codexBox()) : inputBox()
        paint(idle)
        await mirror.flush(WORKER)
        const deps = it.api['deps'] as unknown as { pendingAgent: () => string; terminals: { writeInput: (id: string, data: string) => void } }
        deps.pendingAgent = () => agent
        deps.terminals.writeInput = (_id, data) => {
            writes.push(data)
            paint(data === '\r' ? idle : after(data))
        }
        const wake = await it.answer(answer)
        expect(writes.map((data) => (data === '\r' ? 'enter' : 'text'))).toEqual(enters ? ['text', 'enter'] : ['text'])
        expect(wake).toMatchObject(enters ? { status: 'typed' } : { status: 'failed', note: expect.stringContaining('awaiting_input') })
    })
}

for (const [name, agent, screen, title, answer] of [
    ['Claude’s question', 'claude', 'claude-2.1.312-askuserquestion', 'Pick', 'Enter to select · ↑/↓ to navigate · Esc to cancel'],
    ['Claude’s permission menu', 'claude', 'claude-2.1.312-permission', 'Pick', 'Do you want to proceed?\n\nEsc to cancel · Tab to amend'],
    ['Codex’s question', 'codex', 'codex-0.166-question-single', 'tab to add notes | enter to submit answer | esc to interrupt', '1']
] as const) {
    test(`T925 before Enter — an answer or a title that quotes the key hints of ${name}: no Enter into it`, async () => {
        const it = setup(undefined, undefined, title)
        const { writes, paint, mirror } = await withScreen(it)
        paint(agent === 'codex' ? cursorInBox(codexBox()) : inputBox())
        await mirror.flush(WORKER)
        const deps = it.api['deps'] as unknown as { pendingAgent: () => string; terminals: { writeInput: (id: string, data: string) => void } }
        deps.pendingAgent = () => agent
        deps.terminals.writeInput = (_id, data) => {
            writes.push(data)
            paint(menuScreen(screen))
        }
        expect(await it.answer(answer)).toMatchObject({ status: 'failed', note: expect.stringContaining('awaiting_input') })
        expect(writes).toHaveLength(1)
    })
}

test('T925 every recorded menu still asks when the text just typed quotes its key hints', async () => {
    const lost: string[] = []
    let asked = 0
    for (const file of readdirSync(PROMPTS).filter((name) => name.endsWith('.txt'))) {
        const events = new EventEmitter()
        const mirror = new TerminalMirror({ events, getSize: () => null, hasTerminal: () => true } as never)
        const rows = menuScreen(file.slice(0, -4))
        events.emit('created', WORKER, 200, Math.max(30, rows.length))
        events.emit('output', WORKER, rows.join('\r\n'))
        await mirror.flush(WORKER)
        if (!mirror.showsAwaitingInput(WORKER)) continue
        asked++
        const hints = rows.filter((row) => row.trim()).slice(-3).join('\n')
        if (!mirror.showsAwaitingInput(WORKER, 'guard', hints)) lost.push(file)
    }
    expect(asked).toBeGreaterThan(20)
    expect(lost).toEqual([])
})

test('T925 app start: a save that fails while settling interrupted answers is logged, and the next answer is still settled', () => {
    const it = setup()
    it.api.createChecklist({ title: 'Later', items: [{ text: 'Second', assignee: `session:${OTHER}` }], client: 't925' })
    it.api.updateChecklistItem('Later', 1, { ask: { text: 'When?' } }, OTHER)
    for (const title of ['Trip', 'Later']) it.api.answerChecklistItem(title, 1, 'blue', 'app')
    const store = it.api['deps'].store as { set: (key: string, value: unknown) => void }
    const save = store.set
    let saves = 0
    store.set = (key, value) => {
        if (++saves === 1) throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' })
        save(key, value)
    }
    const logged: unknown[][] = []
    const error = console.error
    console.error = (...args) => void logged.push(args)
    try {
        it.api['deps'].checklists.settleInterruptedAnswers()
    } finally {
        console.error = error
    }
    const states = (it.data[CHECKLISTS_KEY] as Checklist[]).map((list) => list.items[0].answer?.wake?.status)
    expect(states.sort()).toEqual(['failed', 'pending'])
    expect(logged).toHaveLength(1)
})
