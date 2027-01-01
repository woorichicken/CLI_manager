import { EventEmitter } from 'node:events'
import { expect, test } from '@playwright/test'
import { ClosedMemos } from '../../src/main/ClosedMemos'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { memoPagesIn, starredPagesIn } from '../../src/shared/hostMemo'
import type { TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T1879 (unit) — «Open again» on a starred message brings the memo its conversation was closed with (report 7b971615), on
 * the real ClosedMemos and ControlApiService over one store. Nobody's words are lost: the closed memo goes only when the
 * new session is there and holds them.
 */

const TALK = { conversationId: 'c-1' }

function app(options: { terminalStarts?: boolean; beforeStored?: (closed: ClosedMemos) => void; whileOpening?: (closed: ClosedMemos) => void } = {}) {
    const data: Record<string, unknown> = { workspaces: [{ id: 'ws', path: '/work', name: 'Work', sessions: [] }] }
    const store = {
        get: (key: string) => structuredClone(data[key]),
        set: (key: string, value: unknown) => { data[key] = structuredClone(value) }
    }
    let clock = 0
    const closed = new ClosedMemos({ store, now: () => ++clock })
    const starred: unknown[] = []
    const quiet = new Proxy({}, { get: () => () => false })
    const api = new ControlApiService({
        store, closedMemos: closed, memoStarred: (_id: string, stars: unknown) => { starred.push(stars) },
        terminals: { events: new EventEmitter(), hasTerminal: () => false, awaitsNewShell: () => false },
        aliasesReady: async () => options.beforeStored?.(closed),
        hookStatus: () => null, mirror: quiet, relations: quiet, broadcast() {}
    } as unknown as ControlApiDeps)
    api['waitForPty'] = async () => {
        options.whileOpening?.(closed)
        return options.terminalStarts !== false
    }
    const close = (session: Partial<TerminalSession>): void => closed.keep({ id: 's-old', name: 'Coupons', ...session } as TerminalSession, 'Work')
    const openAgain = (place = TALK) => closed.openWith(place, (readMemo) => api.openSession({ workspaceId: 'ws', command: 'claude', readMemo, name: 'Coupons', client: 'app', aiMark: false, byPerson: true }))
    const sessions = (): TerminalSession[] => (data.workspaces as Workspace[])[0].sessions
    return { closed, close, openAgain, sessions, starred, data }
}

const cards = (closed: ClosedMemos): Array<[string, string[]]> => closed.list().map((memo) => [memo.sessionId, memo.pages])

test('T1879 the new session has every page and star of the memo, and the closed one is gone', async () => {
    const { closed, close, openAgain, sessions, starred } = app()
    close({ cliSessionId: 'c-1', memo: 'check prices', memoPages: ['', 'ask about refunds'], memoStars: { pages: ['check prices', '', 'ask about refunds'], at: [2] } })
    close({ id: 's-other', cliSessionId: 'c-2', memo: 'another talk' })

    await openAgain()
    const [session] = sessions()
    expect(memoPagesIn(session)).toEqual(['check prices', 'ask about refunds'])
    expect(starredPagesIn(session)).toEqual([1])
    expect(starred).toEqual([{ pages: ['check prices', 'ask about refunds'], at: [1] }])
    expect(cards(closed)).toEqual([['s-other', ['another talk']]])
})

test('T1879 only the same conversation on the same machine, and the one closed last', async () => {
    const { closed, close, openAgain, sessions } = app()
    close({ id: 's-1', cliSessionId: 'c-1', memo: 'older' })
    close({ id: 's-2', cliSessionId: 'c-1', memo: 'newer' })
    close({ id: 's-far', remote: { host: 'studio', conversation: { agent: 'claude', id: 'c-1' } } as TerminalSession['remote'], memo: 'on the other machine' })
    close({ id: 's-shell', memo: 'a shell, no conversation' })

    await openAgain()
    expect(memoPagesIn(sessions()[0])).toEqual(['newer'])
    expect(cards(closed)).toEqual([['s-shell', ['a shell, no conversation']], ['s-far', ['on the other machine']], ['s-1', ['older']]])

    await openAgain({ conversationId: 'c-9' })
    expect(memoPagesIn(sessions()[1]).join('')).toBe('')
    expect(closed.list()).toHaveLength(3)
})

test('T1879 a session that does not open leaves the closed memo where it is', async () => {
    const stuck = app({ terminalStarts: false })
    stuck.close({ cliSessionId: 'c-1', memo: 'keep me' })
    await stuck.openAgain()
    expect(cards(stuck.closed)).toEqual([['s-old', ['keep me']]])

    await expect(stuck.closed.openWith(TALK, async () => { throw new Error('the folder is gone') })).rejects.toThrow('the folder is gone')
    expect(cards(stuck.closed)).toEqual([['s-old', ['keep me']]])
})

test('T1879 words that reach the closed memo while it opens, or after, are kept', async () => {
    const late = ['keep me', 'typed at the last moment']
    const during = app({ whileOpening: (closed) => closed.lateSave('s-old', late) })
    during.close({ cliSessionId: 'c-1', memo: 'keep me' })
    await during.openAgain()
    expect(cards(during.closed)).toEqual([['s-old', late]])

    for (const restarted of [false, true]) {
        const after = app()
        after.close({ cliSessionId: 'c-1', memo: 'keep me' })
        const closed = restarted ? new ClosedMemos({ store: { get: (key) => after.data[key], set: (key, value) => { after.data[key] = value } } }) : after.closed
        await closed.openWith(TALK, async (readMemo) => ({ terminalStarted: readMemo() !== undefined }))
        expect(cards(closed)).toEqual([])
        expect(closed.lateSave('s-old', late)).toBe(true)
        expect(cards(closed), restarted ? 'closed in an earlier run' : 'closed in this run').toEqual([['s-old', late]])
    }
})

test('T1879 the memo as it stands when the session is stored, of the session closed last even if another was edited since', async () => {
    const edited = app({ beforeStored: (closed) => closed.lateSave('s-2', ['newer, and more']) })
    edited.close({ id: 's-1', cliSessionId: 'c-1', memo: 'older' })
    edited.close({ id: 's-2', cliSessionId: 'c-1', memo: 'newer' })
    edited.closed.lateSave('s-1', ['older, edited in the Memos tab'])
    expect(edited.closed.list()[0].sessionId).toBe('s-1')
    await edited.openAgain()
    expect(memoPagesIn(edited.sessions()[0])).toEqual(['newer, and more'])
    expect(cards(edited.closed)).toEqual([['s-1', ['older, edited in the Memos tab']]])

    const deleted = app({ beforeStored: (closed) => closed.remove('s-old') })
    deleted.close({ cliSessionId: 'c-1', memo: 'not wanted any more' })
    await deleted.openAgain()
    expect(memoPagesIn(deleted.sessions()[0]).join('')).toBe('')
})

test('T1879 a memo closed by an app that did not note the conversation stays as it is', async () => {
    const { closed, openAgain, sessions, data } = app()
    data.closedMemos = [
        { sessionId: 's-old', name: 'x', folder: 'Work', pages: ['from before'], closedAt: 1 },
        { sessionId: 's-bad', name: 'x', folder: 'Work', pages: ['odd'], closedAt: 1, conversation: { conversationId: 7 } }
    ]
    await openAgain()
    expect(memoPagesIn(sessions()[0]).join('')).toBe('')
    expect(cards(closed)).toEqual([['s-old', ['from before']], ['s-bad', ['odd']]])
})
