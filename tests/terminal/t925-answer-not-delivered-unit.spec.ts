import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { ChecklistStore, CHECKLISTS_KEY } from '../../src/main/ChecklistStore'
import { ControlApiError, ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import type { Checklist } from '../../src/shared/types'

/**
 * T925 — an answer whose session did not get it says so (`wake.resend`: nothing was typed), and the same answer sent
 * again goes once. One that arrived, is on its way, or may have arrived is refused.
 */
const WORKER = 's-worker'
const OTHER = 's-other'

function setup(assignee: string | null = `session:${WORKER}`, asker: string | undefined = WORKER) {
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
    api.createChecklist({ title: 'Trip', items: [{ text: 'Pick', ...(assignee ? { assignee } : {}) }], client: 't925' })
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
