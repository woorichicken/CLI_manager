import { test, expect } from '@playwright/test'
import { ClosedMemos } from '../../src/main/ClosedMemos'
import { EndedSessions } from '../../src/main/EndedSessions'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { HostMemos } from '../../src/main/HostMemos'
import { followPage, lostEmptyPage, mergeMemos, sameMemo } from '../../src/shared/hostMemo'
import type { TerminalSession, Workspace } from '../../src/shared/types'

/** T973 — the memo of a session on another Mac is that Mac's (report c4dcf724, decision 0029): the rules, without Electron. */

const REMOTE = { host: 'mini', via: 'daemon', hostOwned: true }
type Answer = { status: number; error?: Record<string, unknown> } | 'off'

/** A Mac showing `mini`'s sessions, and the memo the Mini has (null: an app without the route). */
function viewer(session: Partial<TerminalSession>, host: { memo: string[] | null; answers?: Answer[] }) {
    let workspaces = [{ id: 'w', sessions: [{ id: 's1', name: 'x', remote: REMOTE, ...session }] }] as unknown as Workspace[]
    const told: boolean[] = []
    const sent: Array<{ pages: string[]; base: string[] }> = []
    const mini = new HostMemos({
        workspaces: () => [{ id: 'm', sessions: [{ id: 's1', memo: host.memo?.[0], memoPages: host.memo?.slice(1) }] }] as unknown as Workspace[],
        save: ([w]) => { host.memo = [w.sessions[0].memo ?? '', ...(w.sessions[0].memoPages ?? [])] },
        changed: () => undefined, send: async () => { throw new Error('no') }, sending: () => undefined
    })
    const memos = new HostMemos({
        workspaces: () => structuredClone(workspaces),
        save: (next) => { workspaces = structuredClone(next) },
        changed: (_w, _s, written) => { told.push(written) },
        sending: () => undefined,
        send: async (_target, id, memo) => {
            sent.push(memo)
            const planned = host.answers?.shift()
            if (planned === 'off') throw new Error('ssh failed')
            const reply = (status: number, error?: unknown) => ({ status, body: Buffer.from(JSON.stringify(error ? { error } : { ok: true })) })
            if (planned) return reply(planned.status, planned.error)
            if (!host.memo) return reply(404, { code: 'no_route' })
            const answer = mini.writeFromAfar(id, memo.pages, memo.base)
            return typeof answer === 'object' ? reply(409, { code: 'memo_changed', pages: answer.conflict }) : reply(200)
        }
    })
    const now = (): TerminalSession => workspaces[0].sessions[0]
    const pages = (): string[] => [now().memo ?? '', ...(now().memoPages ?? [])]
    const look = async (): Promise<void> => { memos.take('mini', new Map([['s1', host.memo ?? undefined]])); await memos.settled('s1') }
    return { memos, host, now, pages, look, sent, told }
}

test('T973 merging keeps what each side wrote', () => {
    expect(mergeMemos(['a'], ['a'], ['b'])).toEqual(['b'])
    expect(mergeMemos(['a'], ['c'], ['a'])).toEqual(['c'])
    expect(mergeMemos(['a', 'b'], ['a1', 'b'], ['a', 'b2']), 'different pages').toEqual(['a1', 'b2'])
    expect(mergeMemos(['a'], ['mine'], ['theirs']), 'the same page').toEqual(['theirs', 'mine'])
    expect(mergeMemos(['a'], ['a and more'], ['a and']), 'one holds the other').toEqual(['a and more'])
    expect(mergeMemos(['abc'], ['abc'], ['ab']), 'their deletion stands').toEqual(['ab'])
    expect(mergeMemos(['a'], ['a', 'new'], ['a2'])).toEqual(['a2', 'new'])
    expect(mergeMemos([''], ['old one here'], ['old one there'])).toEqual(['old one there', 'old one here'])
    expect(sameMemo(['a', '', ''], ['a'])).toBe(true)
    // review: a short text inside the other's, a deletion there, pages added or taken out on one side
    expect(mergeMemos([''], ['ok'], ['look at this'])).toEqual(['look at this', 'ok'])
    expect(mergeMemos(['Kim, Lee'], ['Kim'], ['Kim, Lee, Park'])).toEqual(['Kim, Lee, Park', 'Kim'])
    expect(mergeMemos(['at 3'], ['at 5'], ['at 3', 'todo'])).toEqual(['at 5', 'todo'])
    expect(mergeMemos(['a', 'b', 'c'], ['a', 'c'], ['a2', 'b', 'c'])).toEqual(['a2', 'c'])
    expect(mergeMemos(['a', 'b'], ['a'], ['a', 'b edited']), 'taken out here, edited there: the words stay').toEqual(['a', 'b edited'])
    expect(mergeMemos(['a'], ['a', 'x'], ['a', 'y'])).toEqual(['a', 'y', 'x'])
    expect(mergeMemos(['a'], [''], ['b'])).toEqual(['b'])
    expect(followPage(['mine', 'two'], 0, ['theirs', 'mine', 'two'])).toBe(1)
    expect(followPage(['a', 'b'], 1, ['a'])).toBe(0)
    expect(lostEmptyPage(['a', ''], 1, ['a2'])).toBe(true)
    expect(lostEmptyPage(['a', ''], 1, ['a', 'theirs'])).toBe(true)
    expect(lostEmptyPage(['a', ''], 1, ['a2', ''])).toBe(false)
    expect(lostEmptyPage([''], 0, ['theirs']), 'a memo never written shows theirs').toBe(false)
})

test('T973 on: the host\'s memo is shown, an edit goes there, and both edits survive a crossing', async () => {
    const v = viewer({}, { memo: ['from the Mini', 'two'] })
    await v.look()
    expect(v.pages()).toEqual(['from the Mini', 'two'])
    expect(v.now().hostMemo).toEqual({ base: ['from the Mini', 'two'] })
    expect(v.told).toEqual([true])
    await v.look()
    expect(v.told, 'nothing new, nothing told').toHaveLength(1)

    expect(v.memos.write('s1', ['from the MacBook', 'two'], { seen: ['from the Mini', 'two'] })).toBe(true)
    await v.memos.settled('s1')
    expect(v.host.memo).toEqual(['from the MacBook', 'two'])
    expect(v.now().hostMemo).toEqual({ base: ['from the MacBook', 'two'] })

    v.host.memo = ['from the MacBook', 'Mini wrote']
    v.memos.write('s1', ['MacBook again', 'two'], { seen: ['from the MacBook', 'two'] })
    await v.memos.settled('s1')
    expect(v.host.memo).toEqual(['MacBook again', 'Mini wrote'])
    expect(v.pages()).toEqual(v.host.memo)

    // the host's words came in while the pad had typing of its own: its save names what it saw
    v.host.memo = ['MacBook again', 'Mini later']
    await v.look()
    v.memos.write('s1', ['typed meanwhile', 'Mini wrote'], { seen: ['MacBook again', 'Mini wrote'] })
    await v.memos.settled('s1')
    expect(v.host.memo).toEqual(['typed meanwhile', 'Mini later'])
})

test('T973 merging never loses a page either side wrote, whatever the edits (2,000 made-up crossings)', () => {
    let seed = 7
    const dice = (n: number): number => (seed = (seed * 1103515245 + 12345) % 2147483648) % n
    let fresh = 0
    const change = (pages: string[], who: string): { pages: string[]; wrote: string[] } => {
        const next = [...pages]
        const wrote: string[] = []
        for (let i = dice(3); i >= 0; i--) {
            const text = `${who}${fresh++};`
            const at = dice(next.length)
            const kind = dice(3)
            if (kind === 0) next.splice(at, 1, text)
            else if (kind === 1) next.splice(dice(next.length + 1), 0, text)
            else if (next.length > 1) next.splice(at, 1)
        }
        for (const page of next) if (!pages.includes(page)) wrote.push(page)
        return { pages: next, wrote }
    }
    for (let round = 0; round < 2000; round++) {
        const base = Array.from({ length: 1 + dice(4) }, (_, i) => `base${i};`)
        const mine = change(base, 'm')
        const theirs = change(base, 't')
        const merged = mergeMemos(base, mine.pages, theirs.pages)
        const told = JSON.stringify({ base, mine: mine.pages, theirs: theirs.pages, merged })
        for (const page of [...mine.wrote, ...theirs.wrote]) expect(merged.filter((p) => p === page), told).toHaveLength(1)
        for (const page of base) if (mine.pages.includes(page) && theirs.pages.includes(page)) expect(merged, told).toContain(page)
    }
})

test('T973 typing on through a crossing leaves one page of it, not one per save', async () => {
    const v = viewer({}, { memo: ['p'] })
    await v.look()
    v.host.memo = ['plan by host']
    v.memos.write('s1', ['plan: buy mi'], { seen: ['p'] })
    await v.memos.settled('s1')
    // the pad was typing and never took the merged pages
    v.memos.write('s1', ['plan: buy milk'], { seen: ['plan: buy mi'] })
    await v.memos.settled('s1')
    expect(v.host.memo).toEqual(['plan by host', 'plan: buy milk'])
    expect(v.pages()).toEqual(v.host.memo)
})

test('T973 a save whose answer was lost is not taken for the other Mac\'s words; one too long stays here and is not sent again', async () => {
    const v = viewer({}, { memo: ['a'] })
    await v.look()
    v.host.answers = ['off']
    v.memos.write('s1', ['first try'], { seen: ['a'] })
    await v.memos.settled('s1')
    v.host.memo = ['first try']
    v.memos.write('s1', ['another thing'], { seen: ['first try'] })
    await v.memos.settled('s1')
    expect(v.host.memo).toEqual(['another thing'])

    v.host.answers = [{ status: 413, error: { code: 'too_large' } }]
    v.memos.write('s1', ['very long'], { seen: ['another thing'] })
    await v.memos.settled('s1')
    const sends = v.sent.length
    await v.look()
    expect(v.sent).toHaveLength(sends)
    expect(v.pages()).toEqual(['very long'])
    v.memos.write('s1', ['shorter'], { seen: ['very long'] })
    await v.memos.settled('s1')
    expect(v.host.memo).toEqual(['shorter'])
})

test('T973 words an older build wrote here in between are sent, not replaced', async () => {
    const v = viewer({ memo: 'by 1.60', hostMemo: { base: ['x'] } }, { memo: ['x'] })
    await v.look()
    expect(v.host.memo).toEqual(['by 1.60'])
    expect(v.pages()).toEqual(['by 1.60'])
})

test('T973 off: the last memo stays, an edit waits and goes when the host answers', async () => {
    const v = viewer({}, { memo: ['seen'], answers: [] })
    await v.look()
    v.host.answers = ['off', 'off']
    v.memos.write('s1', ['written while off'], { seen: ['seen'] })
    await v.memos.settled('s1')
    expect(v.pages()).toEqual(['written while off'])
    expect(v.now().hostMemo).toEqual({ base: ['seen'], unsent: true })
    v.memos.write('s1', ['written while off, twice'], { seen: ['written while off'] })
    await v.memos.settled('s1')
    v.host.memo = ['the Mini wrote too']
    await v.look()
    expect(v.host.memo).toEqual(['the Mini wrote too', 'written while off, twice'])
    expect(v.pages()).toEqual(v.host.memo)
    expect(v.now().hostMemo).toEqual({ base: v.host.memo })
})

test('T973 too old: the memo here stays this Mac\'s own; after its update both memos are kept', async () => {
    const v = viewer({ memo: 'mine' }, { memo: null })
    await v.look()
    expect(v.now().hostMemo).toEqual({ old: true })
    v.memos.write('s1', ['mine, edited'])
    expect(v.sent).toHaveLength(0)
    expect(v.pages()).toEqual(['mine, edited'])
    v.host.memo = ['the Mini\'s']
    await v.look()
    expect(v.host.memo).toEqual(['the Mini\'s', 'mine, edited'])

    const never = viewer({}, { memo: null })
    never.memos.write('s1', ['first words'])
    await never.memos.settled('s1')
    expect(never.now().hostMemo, 'found out by the save').toEqual({ old: true })
    expect(never.pages()).toEqual(['first words'])
})

test('T973 a session opened from here that the other Mac does not list keeps its memo here; ssh sessions are never sent', async () => {
    const v = viewer({ remote: { host: 'mini', via: 'daemon' } as TerminalSession['remote'] }, { memo: [''], answers: [{ status: 404, error: { code: 'not_found' } }] })
    v.memos.write('s1', ['note'])
    await v.memos.settled('s1')
    expect(v.now().hostMemo).toBeUndefined()
    expect(v.pages()).toEqual(['note'])
    const ssh = viewer({ remote: { host: 'mini' } as TerminalSession['remote'] }, { memo: ['x'] })
    ssh.memos.write('s1', ['note'])
    await ssh.look()
    expect(ssh.sent).toHaveLength(0)
    expect(ssh.pages()).toEqual(['note'])
})

test('T973 on the Mac that has it: a pad open since before does not save over what came from afar', () => {
    let workspaces = [{ id: 'w', sessions: [{ id: 's1', memo: 'a', memoPages: ['b'] }] }] as unknown as Workspace[]
    const memos = new HostMemos({ workspaces: () => structuredClone(workspaces), save: (next) => { workspaces = next }, changed: () => undefined, send: async () => { throw new Error('no') }, sending: () => undefined })
    expect(memos.writeFromAfar('s1', ['a', 'afar'], ['stale'])).toEqual({ conflict: ['a', 'b'] })
    expect(memos.writeFromAfar('s1', ['a', 'afar'], ['a', 'b'])).toBe('saved')
    memos.write('s1', ['typed here', 'b'], { seen: ['a', 'b'] })
    expect(workspaces[0].sessions[0]).toMatchObject({ memo: 'typed here', memoPages: ['afar'] })
    expect(memos.writeFromAfar('gone', ['x'], [''])).toBe('gone')
})

test('T973 closed here and shown again: the host\'s newer memo wins, and what had not been sent still goes', () => {
    const data: Record<string, unknown> = {}
    const closed = new ClosedMemos({ store: { get: (k) => data[k], set: (k, v) => { data[k] = v } } })
    closed.keep({ id: 'a', name: 'a', memo: 'one', memoPages: ['', 'two'], hostMemo: { base: ['one', '', 'two'] } }, 'F')
    expect(closed.of('a')).toMatchObject({ pages: ['one', 'two'], base: ['one', 'two'] })
    closed.keep({ id: 'b', name: 'b', memo: 'edited', hostMemo: { base: ['seen'], unsent: true } }, 'F')
    expect(closed.of('b')).toMatchObject({ pages: ['edited'], base: ['seen'] })
    closed.keep({ id: 'c', name: 'c', memo: 'own', hostMemo: { old: true } }, 'F')
    expect(closed.of('c')).not.toHaveProperty('base')
})

test('T973 an edit whose answer was lost, then one too long, then the first words again: those stay', async () => {
    const v = viewer({}, { memo: ['a long plan'], answers: ['off', { status: 413 }] })
    await v.look()
    v.memos.write('s1', [''], { seen: ['a long plan'] })
    await v.memos.settled('s1')
    // it had arrived all the same
    v.host.memo = ['']
    v.memos.write('s1', ['x'.repeat(50)], { seen: [''] })
    await v.memos.settled('s1')
    v.memos.write('s1', ['a long plan'], { seen: ['x'.repeat(50)] })
    await v.memos.settled('s1')
    expect(v.pages()).toEqual(['a long plan'])
    expect(v.host.memo).toEqual(['a long plan'])
})

for (const refusal of [{ status: 500, error: { code: 'internal' } }, { status: 404, error: { code: 'not_found' } }]) {
    test(`T973 an edit whose answer was lost, then a ${refusal.status}, then the first words again: those stay`, async () => {
        const v = viewer({}, { memo: ['a long plan'], answers: ['off', refusal] })
        await v.look()
        v.memos.write('s1', [''], { seen: ['a long plan'] })
        await v.memos.settled('s1')
        // it had arrived all the same
        v.host.memo = ['']
        v.memos.write('s1', ['short'], { seen: [''] })
        await v.memos.settled('s1')
        v.memos.write('s1', ['a long plan'], { seen: ['short'] })
        await v.memos.settled('s1')
        expect(v.pages()).toEqual(['a long plan'])
        expect(v.host.memo).toEqual(['a long plan'])
    })
}

test('T973 an edit the other Mac did not take, undone, and the same made there: it stands', async () => {
    const gone = { status: 404, error: { code: 'not_found' } }
    const v = viewer({}, { memo: ['B'], answers: [gone, gone] })
    await v.look()
    v.memos.write('s1', [''], { seen: ['B'] })
    await v.memos.settled('s1')
    v.memos.write('s1', ['B'], { seen: [''] })
    await v.memos.settled('s1')
    v.host.memo = ['']
    await v.look()
    expect(v.pages()).toEqual([''])
    expect(v.host.memo).toEqual([''])
})

test('T973 an edit the other Mac kept though it answered with an error, then the first words again: those stay', async () => {
    const v = viewer({}, { memo: ['a long plan'], answers: [{ status: 500, error: { code: 'internal' } }] })
    await v.look()
    v.memos.write('s1', [''], { seen: ['a long plan'] })
    await v.memos.settled('s1')
    v.host.memo = ['']
    v.memos.write('s1', ['a long plan'], { seen: [''] })
    await v.memos.settled('s1')
    expect(v.pages()).toEqual(['a long plan'])
    expect(v.host.memo).toEqual(['a long plan'])
})

test('T973 a memo longer than the host reads is not sent at all: the host would hang up without saying why', async () => {
    let workspaces = [{ id: 'w', sessions: [{ id: 's1', name: 'x', memo: 'a', hostMemo: { base: ['a'] }, remote: REMOTE }] }] as unknown as Workspace[]
    const sizes: number[] = []
    const service = new ControlApiService({
        store: { get: (key: string) => (key === 'workspaces' ? structuredClone(workspaces) : undefined), set: (_k: string, next: Workspace[]) => { workspaces = next } },
        terminals: { events: { on: () => undefined }, hasTerminal: () => false }, mirror: new Proxy({}, { get: () => () => false }), hookStatus: () => null, broadcast: () => undefined,
        remoteHosts: () => [{ id: 'h', name: 'Mini', target: 'mini', enabled: true, runsCliManager: true, createdAt: 1 }],
        remoteApi: async (_d: string, _n: string, request: { body: Buffer }) => { sizes.push(request.body.length); return { status: 200, headers: {}, body: Buffer.from('{}') } }
    } as unknown as ControlApiDeps)
    const long = '가'.repeat(400_000)
    expect(service.saveWindowMemo('s1', long, [], ['a'])).toBe(true)
    await expect.poll(() => workspaces[0].sessions[0].hostMemo).toEqual({ base: ['a'], unsent: true, tooLong: true })
    expect(sizes).toEqual([])
    expect(workspaces[0].sessions[0].memo).toBe(long)
    service.saveWindowMemo('s1', 'short', [], [long])
    await expect.poll(() => workspaces[0].sessions[0].hostMemo).toEqual({ base: ['short'] })
    expect(sizes).toHaveLength(1)
})

test.describe('T973 words typed as the session is ended, while its end waits (decision 0036)', () => {
    /** This Mac with the undo switched on, showing `s1` of the Mini. The Mini's memo is `host.memo`. */
    function waiting(memo: string[]) {
        const data: Record<string, unknown> = { workspaces: [{ id: 'w', name: 'W', sessions: [{ id: 's1', name: 'x', memo: memo[0], hostMemo: { base: memo }, remote: REMOTE }] }] }
        const store = { get: (key: string) => structuredClone(data[key]), set: (key: string, value: unknown) => { data[key] = structuredClone(value) } }
        const host = { memo }
        const listed = (): Workspace[] => data.workspaces as Workspace[]
        const memos = new HostMemos({
            workspaces: () => store.get('workspaces') as Workspace[], save: (next) => store.set('workspaces', next), changed: () => undefined, sending: () => undefined,
            send: async (_t, _id, sent) => {
                const crossed = !sameMemo(host.memo, sent.base) && !sameMemo(host.memo, sent.pages)
                if (!crossed) host.memo = sent.pages
                return { status: crossed ? 409 : 200, body: Buffer.from(JSON.stringify(crossed ? { error: { code: 'memo_changed', pages: host.memo } } : {})) }
            }
        })
        const closed = new ClosedMemos({ store })
        const ended = new EndedSessions({
            store, enabled: () => true, waitMs: 60_000, setRelationsAside: () => undefined, bringRelationsBack: () => undefined, changed: () => undefined,
            writeMemo: (session, pages, seen) => memos.writeInto(session, pages, seen),
            restored: ({ session }) => memos.sendWaiting(session.id),
            close: (id) => {
                closed.keep(listed()[0].sessions.find((s) => s.id === id), 'W')
                store.set('workspaces', [{ ...listed()[0], sessions: [] }])
            }
        })
        /** As openSession does when the Mini's session shows here again. */
        const showAgain = async (): Promise<void> => {
            const kept = closed.of('s1')!
            const session = { id: 's1', name: 'x', remote: REMOTE, memo: kept.pages[0], memoPages: kept.pages.slice(1), ...(kept.base ? { hostMemo: { base: kept.base, ...(sameMemo(kept.base, kept.pages) ? {} : { unsent: true }) } } : {}) }
            store.set('workspaces', [{ ...listed()[0], sessions: [session] }])
            memos.take('mini', new Map([['s1', host.memo]]))
            await memos.settled('s1')
        }
        return { host, memos, closed, ended, showAgain, here: () => listed()[0].sessions[0] }
    }

    test('Undo: they go to the other Mac at once', async () => {
        const w = waiting(['before'])
        w.ended.end('w', 's1')
        expect(w.ended.saveMemo('s1', 'typed last', [], ['before'])).toBe(true)
        w.ended.undo('s1')
        await w.memos.settled('s1')
        expect(w.host.memo).toEqual(['typed last'])
        expect(w.here()).toMatchObject({ memo: 'typed last', hostMemo: { base: ['typed last'] } })
    })

    test('no Undo: they are kept as not sent, and win over the older memo there when the session shows again', async () => {
        const w = waiting(['before'])
        w.ended.end('w', 's1')
        w.ended.saveMemo('s1', 'typed last', [], ['before'])
        w.ended.finish('s1')
        expect(w.closed.of('s1')).toMatchObject({ pages: ['typed last'], base: ['before'] })
        await w.showAgain()
        expect(w.host.memo).toEqual(['typed last'])
        expect(w.here().memo).toBe('typed last')
    })

    test('the other Mac\'s words the pad had not seen yet are kept beside them', async () => {
        const w = waiting(['the Mini wrote'])
        w.ended.end('w', 's1')
        w.ended.saveMemo('s1', 'typed last', [], ['before'])
        w.ended.undo('s1')
        await w.memos.settled('s1')
        expect(w.host.memo).toEqual(['the Mini wrote', 'typed last'])
    })
})

test('T973 the API still writes no memo for an AI: only another Mac\'s app may, and nothing passes one on for a caller', async () => {
    let workspaces = [{ id: 'w', sessions: [{ id: 's1', name: 'x', memo: 'the person\'s' }] }] as unknown as Workspace[]
    const calls: string[] = []
    const service = new ControlApiService({
        store: { get: (key: string) => (key === 'workspaces' ? structuredClone(workspaces) : undefined), set: (_k: string, next: Workspace[]) => { workspaces = next } },
        terminals: { events: { on: () => undefined }, hasTerminal: () => false }, mirror: new Proxy({}, { get: () => () => false }), hookStatus: () => null, broadcast: () => undefined,
        remoteHosts: () => [{ id: 'h', name: 'Mini', target: 'mini', enabled: true, runsCliManager: true, createdAt: 1 }],
        remoteApi: async (_d: string, _n: string, request: { path: string }) => { calls.push(request.path); return { status: 200, headers: {}, body: Buffer.from('{}') } }
    } as unknown as ControlApiDeps)
    const body = { pages: ['an AI\'s'], base: ['the person\'s'] }
    for (const [client, forwarded] of [['claude', false], ['host-sessions@Mac', false], ['claude@Mac', true]] as const) {
        expect(() => service.writeMemoFromAnotherMac('s1', body, client, forwarded), `${client} ${forwarded}`).toThrow(expect.objectContaining({ status: 403, code: 'memo_not_writable' }))
    }
    for (const path of ['/v1/sessions/s1/memo', '/v1/sessions/s1/%6demo?x=1', '/v1/sessions/s1/memo/']) {
        await expect(service.forwardToHost('Mini', { method: 'POST', path, client: 'host-sessions' })).rejects.toMatchObject({ code: 'memo_not_writable' })
    }
    expect(calls).toEqual([])
    expect(workspaces[0].sessions[0].memo).toBe('the person\'s')
    expect(service.writeMemoFromAnotherMac('s1', body, 'host-sessions@Mac', true)).toEqual({ ok: true })
    expect(() => service.writeMemoFromAnotherMac('s1', { pages: 'x', base: [''] }, 'host-sessions@Mac', true)).toThrow(expect.objectContaining({ code: 'bad_memo' }))
    expect(service.listHostMetadata()[0]).toMatchObject({ id: 's1', sharedMemo: ['an AI\'s'] })
})
