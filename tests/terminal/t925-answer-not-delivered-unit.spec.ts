import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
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
