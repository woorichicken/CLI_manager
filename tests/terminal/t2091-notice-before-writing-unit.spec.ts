import { expect, test } from '@playwright/test'
import { EventEmitter } from 'node:events'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { FinishedSessions } from '../../src/main/FinishedSessions'
import { NoticeDelivery } from '../../src/main/NoticeDelivery'
import { NoticeStore, type NoticeSessionInfo } from '../../src/main/NoticeStore'

function store(initial: Record<string, unknown> = {}) {
    const state = new Map(Object.entries(initial))
    return { get: (key: string) => state.get(key), set: (key: string, value: unknown) => void state.set(key, value) }
}

test('a completion selected before switching off is dropped without a delivery record', async () => {
    let enabled = true
    const recorded: string[] = []
    const teller = new FinishedSessions({
        store: store(), enabled: () => enabled,
        session: id => ({ name: id, local: true, agent: true }),
        activity: () => ({ state: 'resting', changedAt: 10_000 }),
        related: (parent, child) => parent === 'lead' && child === 'work',
        settle: async () => {}, lastWords: async () => ({ text: 'Finished the assignment.' }),
        attempt: async (_id, _text, _quiet, allowed) => {
            enabled = false
            teller.poke()
            return allowed?.() === false ? { status: 'gone' } : { status: 'sent' }
        },
        onTyped: (_id, text) => recorded.push(text),
        tickMs: 3_600_000, now: () => 30_000
    })
    try {
        teller.noteInput('work', 'lead', 10_000)
        expect(await teller.tick()).toBe(0)
        expect(recorded).toEqual([])
        enabled = true
        expect(await teller.tick()).toBe(0)
    } finally {
        teller.stop()
    }
})

test('a session leaving a notice target stays eligible if it later returns', async () => {
    const notices = new NoticeStore(store())
    const session: NoticeSessionInfo = { id: 'work', name: 'Work', workspaceName: 'Workspace', folderId: 'target', agent: true }
    const recorded: string[] = []
    let move = true
    const notice = notices.create({ text: 'Use the work account.', target: { folderIds: ['target'] }, until: null, client: 'app' })!
    const delivery = new NoticeDelivery({
        store: notices, sessions: () => [{ ...session }],
        attempt: async (_id, _text, _quiet, allowed) => {
            if (move) session.folderId = 'elsewhere'
            return allowed?.() === false ? { status: 'gone' } : { status: 'sent' }
        },
        onTyped: id => recorded.push(id), tickMs: 3_600_000
    })
    try {
        expect(await delivery.tick()).toBe(0)
        const receipt = notices.get(notice.id)?.sessions.work
        expect(receipt?.sentAt).toBeUndefined()
        expect(receipt?.leftAt).toBeUndefined()
        expect(recorded).toEqual([])
        move = false
        session.folderId = 'target'
        expect(await delivery.tick()).toBe(1)
        expect(recorded).toEqual(['work'])
        expect(await delivery.tick()).toBe(0)
    } finally {
        delivery.stop()
    }
})

test('a notice edited here before its first word is typed once, with the new words', async () => {
    const notices = new NoticeStore(store())
    const session: NoticeSessionInfo = { id: 'work', name: 'Work', workspaceName: 'Workspace', agent: true }
    const typed: string[] = []
    let edited = false
    const notice = notices.create({ text: 'Use the old account.', target: { sessionIds: ['work'] }, until: null, client: 'app' })!
    const delivery = new NoticeDelivery({
        store: notices, sessions: () => [{ ...session }],
        attempt: async (_id, text, _quiet, allowed) => {
            if (!edited) notices.update(notice.id, { text: 'Use the new account.' })
            edited = true
            if (allowed?.() === false) return { status: 'gone' }
            typed.push(text)
            return { status: 'sent' }
        },
        tickMs: 3_600_000
    })
    try {
        for (let i = 0; i < 3; i++) await delivery.tick()
        expect(typed).toEqual([expect.stringContaining('Use the new account.')])
    } finally {
        delivery.stop()
    }
})

function chat() {
    const writes: string[] = []
    let line = ''
    let enabled = true
    const terminals = {
        events: new EventEmitter(), hasTerminal: () => true,
        writeInput: (_id: string, value: string) => {
            writes.push(value)
            if (value === '\r') line = ''
            else {
                line += value
                enabled = false
            }
        }
    }
    const fallback = new Proxy({}, { get: () => () => false })
    const mirror = Object.assign(Object.create(fallback), {
        flush: async () => undefined, hasExited: () => false, asksQuestion: () => false,
        bracketedPaste: () => false, inputBox: () => null, codexInput: () => null,
        opencodeInput: () => ({ typed: line, typedRows: 1 })
    })
    const api = new ControlApiService({
        store: store({ workspaces: [{ id: 'w', name: 'Workspace', path: '/work', sessions: [
            { id: 'work', name: 'Work', cwd: '/work', initialCommand: 'opencode' }
        ] }] }),
        terminals, mirror, broadcast: () => {}, hookStatus: () => null, relations: fallback,
        sessionFolders: { list: () => [] }, inbox: fallback, checklists: fallback
    } as unknown as ControlApiDeps)
    return {
        writes, disable: () => { enabled = false },
        deliver: () => api.typeForChat('work', 'notice', undefined, 'opencode', { allowedBeforeWrite: () => enabled })
    }
}

test('the terminal checks before its first write', async () => {
    const world = chat()
    world.disable()
    await expect(world.deliver()).rejects.toMatchObject({ code: 'superseded' })
    expect(world.writes).toEqual([])
})

test('after text has been written, losing eligibility does not withhold Enter', async () => {
    const world = chat()
    expect(await world.deliver()).toBe(true)
    expect(world.writes).toEqual(['notice', '\r'])
})
