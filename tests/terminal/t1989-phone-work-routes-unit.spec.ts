import { test, expect } from '@playwright/test'
import { EventEmitter } from 'events'
import fs from 'fs'
import type http from 'http'
import Module from 'module'
import os from 'os'
import path from 'path'
import { SessionScreenStatusPoller } from '../../src/main/SessionScreenStatus'
import { UnseenDone } from '../../src/main/UnseenDone'
import { YourTurnStore } from '../../src/main/YourTurnStore'
import type { PhoneApiDeps } from '../../src/main/phone/phoneApi'
import type { ChatPreferences, ConversationSnapshot, WorkTurnInfo } from '../../src/shared/conversation'
import { PHONE_API, type PhoneSession, type PhoneSessionsResponse } from '../../src/shared/phone'
import type { PhoneWork } from '../../src/shared/phoneWork'
import type { InboxRow } from '../../src/shared/sharedInbox'
import type { YourTurnMarks } from '../../src/shared/yourTurn'

function withoutElectron<T>(load: () => T): T {
    const loader = Module as unknown as { _load: (request: string, ...rest: unknown[]) => unknown }
    const real = loader._load
    loader._load = function (request, ...rest) {
        return request === 'electron' ? { ipcMain: { handle: () => undefined, on: () => undefined }, BrowserWindow: { getAllWindows: () => [] }, powerMonitor: { getSystemIdleTime: () => 0 } } : real.call(this, request, ...rest)
    }
    try {
        return load()
    } finally {
        loader._load = real
    }
}
const { PhoneWorkTurns, WORDS_WAIT_MS, WORDS_RETRY_MS } = withoutElectron(() => require('../../src/main/phone/phoneWork') as typeof import('../../src/main/phone/phoneWork'))
const { setupPhone } = withoutElectron(() => require('../../src/main/phone/phoneSetup') as typeof import('../../src/main/phone/phoneSetup'))
const { handlePhoneApi } = withoutElectron(() => require('../../src/main/phone/phoneApi') as typeof import('../../src/main/phone/phoneApi'))
const { maskSecretLines } = require('../../src/main/maskSecrets') as typeof import('../../src/main/maskSecrets')

const NOW = Date.now()
const HOUR = 3_600_000
/** made here: a key written out would stop the scan of the repository */
const KEY = ['sk', 'proj', 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4'].join('-')
const maskLines = (lines: string[]): string[] => maskSecretLines(lines, { joinLines: false } as never).lines

const session = (id: string, state: PhoneSession['state'], more: Partial<PhoneSession> = {}): PhoneSession => ({ id, name: id, workspaceId: 'w', workspaceName: 'Shop', agent: 'claude', state, ...more })
const HUMAN: WorkTurnInfo = { unknown: false, asks: false, lastHumanAt: NOW - HOUR }
const AUTOMATED: WorkTurnInfo = { unknown: false, asks: false, via: { kind: 'api', from: 'Planner' } as WorkTurnInfo['via'] }

function setup({ sessions, marks, requests = [] }: { sessions: PhoneSession[]; marks: YourTurnMarks; requests?: InboxRow[] }) {
    const clock = { now: NOW }
    const said = new Map<string, Partial<ConversationSnapshot> & { text?: string }>()
    const output = new Map<string, number>()
    let visibility: Pick<ChatPreferences, 'hideRules' | 'messageVisibility'> = {}
    const reads: string[] = []
    const lookups: string[] = []
    let running = 0
    let mostAtOnce = 0
    let gate: Promise<void> | null = null
    let isBroken = false
    const turns = new PhoneWorkTurns({
        marks: () => marks, requests: () => requests, now: () => clock.now, maskLines, lastOutputAt: (id) => output.get(id) ?? 1,
        target: (id) => { lookups.push(id); return `target-${id}` }, chatVisibility: () => visibility,
        read: async (id) => {
            reads.push(id)
            mostAtOnce = Math.max(mostAtOnce, ++running)
            await gate
            running--
            if (isBroken) throw new Error('unreadable')
            const { text = `${id} is ready.`, ...rest } = said.get(id) ?? {}
            return { turns: [{ role: 'assistant', ts: null, parts: [{ kind: 'text', text }] }], work: HUMAN, draftTarget: `target-${id}`, ...rest } as unknown as ConversationSnapshot
        }
    })
    const list: PhoneSessionsResponse = { sessions, sessionFolders: [] }
    const listed = new Set(sessions.filter((one) => !one.thread).map((one) => one.id))
    const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5))
    return {
        hide: (next: typeof visibility) => { visibility = next }, clock, said, output, reads, lookups, list, turns, settle, most: () => mostAtOnce, hold: (until: Promise<void>) => { gate = until }, fail: (next: boolean) => { isBroken = next },
        read: () => turns.read(list, listed),
        readTwice: async () => {
            turns.read(list, listed)
            await settle()
            return turns.read(list, listed)
        }
    }
}

test('T1989 the same split as the Mac: a turn the person asked for stays, an automated one is Finished', async () => {
    const work = setup({
        sessions: [session('mine', 'done'), session('auto', 'idle'), session('failed', 'error', { error: 'API Error: 500' }), session('busy', 'working'), session('checked', 'idle'), session('shell', 'done', { agent: null }), session('thread', 'done', { thread: true })],
        marks: { mine: { at: NOW - 5 }, auto: { at: NOW - 6 }, busy: { at: NOW - 7, working: true }, checked: { at: NOW - 8, checked: true }, shell: { at: NOW - 9 }, thread: { at: NOW - 1 } }
    })
    work.said.set('auto', { text: 'Swept.', work: AUTOMATED })
    expect(work.read()).toMatchObject({ checking: 2, finished: [] })
    await work.settle()
    const { turns, finished, checking } = work.read()
    expect(checking).toBe(0)
    expect(turns.map((turn) => [turn.sessionId, turn.kind, turn.text])).toEqual([['mine', 'finished', 'mine is ready.'], ['shell', 'finished', ''], ['failed', 'error', 'API Error: 500']])
    expect(turns[0]).toMatchObject({ target: 'target-mine', at: NOW - 5 })
    expect(finished).toEqual([{ key: 'finished:auto', sessionId: 'auto', at: NOW - 6, text: 'Swept.', source: 'Planner' }])
})

test('T1989 four conversations are read at once, each once, and one read again only after it said more', async () => {
    const ids = Array.from({ length: 11 }, (_, i) => `s${i}`)
    const work = setup({ sessions: ids.map((id) => session(id, 'done')), marks: Object.fromEntries(ids.map((id, i) => [id, { at: NOW - i - 1 }])) })
    let open: () => void = () => undefined
    work.hold(new Promise((resolve) => { open = resolve }))
    expect(work.read().checking).toBe(11)
    work.read()
    await work.settle()
    expect(work.reads).toHaveLength(4)
    open()
    await work.settle()
    expect([...work.reads].sort()).toEqual([...ids].sort())
    expect(work.most()).toBe(4)
    expect(work.read()).toMatchObject({ checking: 0 })
    work.output.set('s3', 99)
    work.said.set('s3', { text: 'More.' })
    expect((await work.readTwice()).turns.find((turn) => turn.sessionId === 's3')?.text).toBe('More.')
    expect(work.reads).toHaveLength(12)
})

test('T1989 a conversation that cannot be read holds its row back ten seconds, no longer, and is asked again', async () => {
    const work = setup({ sessions: [session('late', 'done')], marks: { late: { at: NOW } } })
    work.said.set('late', { catchingUpWith: 'Studio' })
    expect((await work.readTwice()).checking).toBe(1)
    expect(work.reads).toHaveLength(1)
    work.clock.now += WORDS_WAIT_MS
    expect(work.read()).toMatchObject({ checking: 0, turns: [{ sessionId: 'late', text: '' }] })
    work.said.set('late', { text: 'Here now.' })
    await work.settle()
    work.clock.now += WORDS_RETRY_MS
    expect((await work.readTwice()).turns).toMatchObject([{ text: 'Here now.' }])
})

test('T1989 a session with no conversation to read shows its turn at once, without words', async () => {
    const work = setup({ sessions: [session('bare', 'done')], marks: { bare: { at: NOW } } })
    work.said.set('bare', { unavailable: 'not-found' } as never)
    expect(await work.readTwice()).toMatchObject({ checking: 0, turns: [{ sessionId: 'bare', text: '' }] })
})

test('T1989 an ended turn on this Mac costs no look at the store, read or asked for again', async () => {
    const ids = Array.from({ length: 20 }, (_, i) => `s${i}`)
    const work = setup({ sessions: ids.map((id) => session(id, 'done')), marks: Object.fromEntries(ids.map((id) => [id, { at: NOW }])) })
    await work.readTwice()
    await work.settle()
    expect(work.reads).toHaveLength(20)
    expect(work.read().turns).toHaveLength(20)
    expect(work.lookups).toEqual([])
    expect(work.reads).toHaveLength(20)
})

test("T1989 a turn on another Mac is never replied to from here, whatever its copy holds, and is read again as the copy grows", async () => {
    const asked = { id: 'r', sessionId: 'far-asks', at: NOW, text: 'Sign in' } as unknown as InboxRow
    const work = setup({ sessions: [session('far', 'done', { host: 'mini' }), session('far-asks', 'idle', { host: 'mini' }), session('far-broke', 'error', { host: 'mini', error: 'Overloaded' }), session('here', 'error')], marks: { far: { at: NOW } }, requests: [asked] })
    work.said.set('far', { text: 'The answer before.' })
    const replyable = (): string[] => work.read().turns.filter((turn) => turn.target !== undefined).map((turn) => turn.sessionId)
    expect((await work.readTwice()).turns).toContainEqual({ kind: 'finished', key: 'finished:far', sessionId: 'far', at: NOW, text: 'The answer before.' })
    expect(replyable()).toEqual(['here'])
    work.said.set('far', { text: 'All of it.' })
    work.clock.now += WORDS_RETRY_MS
    expect((await work.readTwice()).turns).toContainEqual(expect.objectContaining({ sessionId: 'far', text: 'All of it.' }))
    expect(replyable()).toEqual(['here'])
})

test("T1989 an answer the Chat hides has no words here, also when the rule comes later; an older one does not stand in for it", async () => {
    const say = (role: string, text: string) => ({ role, ts: null, parts: [{ kind: 'text', text }] })
    const work = setup({ sessions: [session('a', 'done')], marks: { a: { at: NOW } } })
    work.said.set('a', { turns: [say('user', 'Hello'), say('assistant', 'Hi.'), say('user', 'Nightly report: go'), say('assistant', 'Secret totals.')] as never })
    expect((await work.readTwice()).turns).toMatchObject([{ text: 'Secret totals.' }])
    work.hide({ hideRules: [{ id: 'n', name: 'Nightly', text: 'Nightly report', enabled: true, match: 'startsWith', action: 'hide' }] })
    expect((await work.readTwice()).turns).toMatchObject([{ text: '', target: 'target-a' }])
})

test('T1989 with the hide rules just changed, words read under the old ones do not go out: not in that answer, nor when the next read fails or comes late', async () => {
    const say = (role: string, text: string) => ({ role, ts: null, parts: [{ kind: 'text', text }] })
    const rule = (text: string) => ({ hideRules: [{ id: text, name: text, text, enabled: true, match: 'startsWith' as const, action: 'hide' as const }] })
    const work = setup({ sessions: [session('a', 'done')], marks: { a: { at: NOW } } })
    work.said.set('a', { turns: [say('user', 'Nightly report: go'), say('assistant', 'Secret totals.')] as never })
    await work.readTwice()
    let release = (): void => undefined
    work.hold(new Promise((resolve) => { release = resolve }))
    work.output.set('a', 2)
    work.read()
    work.hide(rule('Nightly'))
    const row = [{ sessionId: 'a', text: '' }]
    expect(work.read().turns).toMatchObject(row)
    expect(work.read().turns[0].target).toBeUndefined()
    release()
    work.fail(true)
    await work.settle()
    expect(work.read().turns).toMatchObject(row)
    work.clock.now += WORDS_RETRY_MS
    expect((await work.readTwice()).turns).toMatchObject(row)
    work.fail(false)
    work.hide({})
    expect(work.read().turns).toMatchObject(row)
    await work.settle()
    expect((await work.readTwice()).turns).toMatchObject([{ text: 'Secret totals.', target: 'target-a' }])
})

function api(role: 'drive' | 'watch', work: PhoneWork, more: Partial<PhoneApiDeps> = {}) {
    const finished: unknown[] = []
    const call = async (method: string, route: string, { body, site = 'same-origin' }: { body?: unknown; site?: string } = {}) => {
        const req = Object.assign(new EventEmitter(), { method, headers: { 'sec-fetch-site': site, 'content-type': 'application/json' }, destroy: () => undefined }) as unknown as http.IncomingMessage
        let answer = ''
        const res = { statusCode: 200, writeHead(status: number) { this.statusCode = status; return this }, setHeader: () => undefined, end: (value: unknown) => { answer = String(value) } }
        const handled = handlePhoneApi(req, res as unknown as http.ServerResponse, new URL(route, 'http://localhost'), {
            access: { role }, stillAllowed: () => true, listSessions: () => ({ sessions: [], sessionFolders: [] }), work: () => work, maskLine: (text: string) => maskLines([text])[0], maskLines,
            finishTurns: (turns: unknown) => { finished.push(turns); return { status: 'done' } }, ...more
        } as unknown as PhoneApiDeps)
        req.emit('data', Buffer.from(JSON.stringify(body ?? {})))
        req.emit('end')
        await handled
        return { status: res.statusCode, body: JSON.parse(answer) }
    }
    return { call, finished }
}

const EMPTY: PhoneWork = { turns: [], finished: [], checking: 0, otherBots: [] }

test('T1989 the turns come only when the page asks for them, and never to another site', async () => {
    let reads = 0
    const { call } = api('watch', EMPTY, { work: () => { reads++; return EMPTY } })
    expect((await call('GET', PHONE_API.sessions)).body).toMatchObject({ worksHere: true })
    expect(reads).toBe(0)
    expect((await call('GET', `${PHONE_API.sessions}?work=1`, { site: 'cross-site' })).status).toBe(403)
    expect(reads).toBe(0)
    expect((await call('GET', `${PHONE_API.sessions}?work=1`)).body.work).toEqual({ ...EMPTY, run: expect.any(String) })
    expect((await api('drive', EMPTY, { work: undefined }).call('GET', `${PHONE_API.sessions}?work=1`)).body).toEqual({ sessions: [], sessionFolders: [] })
})

test('T1989 a view-only phone reads the turns but checks none off; what is sent must be turns', async () => {
    const watch = api('watch', EMPTY)
    const turns = [{ id: 'a', at: 100 }]
    expect((await watch.call('POST', PHONE_API.workDone, { body: { turns } })).status).toBe(403)
    expect(watch.finished).toEqual([])
    const drive = api('drive', EMPTY)
    expect((await drive.call('POST', PHONE_API.workDone, { body: { turns: [{ id: 'a' }, 'b'] } })).status).toBe(400)
    expect((await drive.call('POST', PHONE_API.workDone, { body: { turns } })).status).toBe(200)
    expect(drive.finished).toEqual([turns])
    const gone = api('drive', EMPTY, { stillAllowed: () => false })
    expect((await gone.call('POST', PHONE_API.workDone, { body: { turns } })).status).toBe(401)
    expect(gone.finished).toEqual([])
})

test('T1989 what a Done came to is the answer: not saved, gone on since', async () => {
    const refuse = (reason: string) => api('drive', EMPTY, { finishTurns: () => ({ status: 'refused', reason, message: `Because ${reason}` }) as never }).call('POST', PHONE_API.workDone, { body: { turns: [{ id: 'a', at: 100 }] } })
    expect(await refuse('not_saved')).toEqual({ status: 500, body: { error: 'not_saved', message: 'Because not_saved' } })
    expect(await refuse('turn_changed')).toEqual({ status: 409, body: { error: 'turn_changed', message: 'Because turn_changed' } })
})

test('T1989 every word that goes out is masked, the sender of a Finished turn too', async () => {
    const at = { key: 'k', sessionId: 'a', at: 1 }
    const work: PhoneWork = {
        turns: [{ ...at, kind: 'request', requestId: 'r', text: KEY }, { ...at, kind: 'finished', text: KEY }, { ...at, kind: 'error', text: KEY }],
        finished: [{ ...at, text: KEY, source: `Deploy ${KEY}` }], checking: 0, otherBots: []
    }
    for (const role of ['drive', 'watch'] as const) {
        const { body } = await api(role, work).call('GET', `${PHONE_API.sessions}?work=1`)
        expect(JSON.stringify(body)).not.toContain(KEY.slice(0, 12))
    }
})

test('T1989 keys stay on the Mac, also one the line would have cut; a view-only phone gets no link that signs in', async () => {
    const link = 'https://shop.example.com/invite/spring-team'
    const plain = 'https://shop.example.com/report'
    const work = setup({
        sessions: [session('a', 'done'), session('b', 'idle'), session('c', 'idle')],
        marks: { a: { at: NOW } },
        requests: [
            { id: 'r1', sessionId: 'b', kind: 'login', text: `Sign in at ${link}`, url: link, at: NOW - 1 },
            { id: 'r2', sessionId: 'c', kind: 'review', text: 'Read it', url: plain, at: NOW - 2 }
        ] as InboxRow[]
    })
    work.said.set('a', { text: `${'x'.repeat(225)} ${KEY}` })
    const read = { ...(await work.readTwice()), otherBots: [] }
    const { body: drive } = await api('drive', read).call('GET', `${PHONE_API.sessions}?work=1`)
    const { body: watch } = await api('watch', read).call('GET', `${PHONE_API.sessions}?work=1`)
    for (const body of [drive, watch]) expect(JSON.stringify(body)).not.toContain(KEY.slice(0, 12))
    expect(drive.work.turns.map((turn: { url?: string }) => turn.url)).toEqual([undefined, link, plain])
    expect(JSON.stringify(watch)).not.toContain('/invite/')
    expect(watch.work.turns[1]).toMatchObject({ kind: 'request', linkHidden: true })
    expect(watch.work.turns[2]).toMatchObject({ url: plain })
})

test("T1989 the phone's list, its Work and a Done go by the same sessions, and the list and «Your turn» by one reading of the screens", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1989-'))
    try {
        const bot = (id: string, more = {}) => ({ id, name: id, cliToolName: 'claude', remote: { via: 'daemon', host: 'mini', hostOwned: true, hostId: 'h' }, ...more })
        const settings: Record<string, unknown> = { showBots: true, showWorktrees: true }
        const workspace = (id: string, sessions: object[], more = {}) => ({ id, name: id, path: `/${id}`, createdAt: 1, sessions, ...more })
        const data: Record<string, unknown> = {
            settings, folders: [], sessionFolders: [],
            workspaces: [workspace('w', [bot('shown'), bot('away', { putAway: true }), bot('quiet', { hidden: true }), { id: 'a', name: 'a', cliToolName: 'claude', tags: [KEY] }]), workspace('tree', [{ id: 'branch', name: 'branch', cliToolName: 'claude' }], { parentWorkspaceId: 'w' })]
        }
        const screens = new Map([['a', false], ['branch', false]])
        let reads = 0
        let now = 10_000
        const mirror = {
            ids: () => [...screens.keys()], hasExited: () => false, lastOutputAt: () => now,
            screenStatus: (id: string) => { reads++; return { busy: screens.get(id)!, question: null } }
        }
        const yourTurn = new YourTurnStore(path.join(dir, 'your-turn.json'))
        const poller = new SessionScreenStatusPoller({ mirror, hookStatus: () => null, unseenDone: new UnseenDone(() => false), publish: (message) => yourTurn.note(message.changes), now: () => now })
        const { server } = setupPhone({
            store: { get: (key: string) => data[key], set: () => undefined }, userDataDir: dir, staticDir: dir, mask: {}, broadcast: () => undefined, recentSessions: () => [], sidebarSessionOrder: () => null,
            sessionRelations: () => [], toldByApprovalAlerts: () => false, terminals: { hasTerminal: () => true }, mirror, eventLog: {},
            conversation: { onQueueChange: () => undefined, draftTargetOf: () => 'target', getConversation: async () => ({ turns: [], unavailable: 'not-found' }) },
            remoteBotOf: (one: { id: string; remote?: object }) => (one.remote ? { name: one.id } : undefined),
            screenStatus: { states: () => poller.snapshot().changes, follow: () => () => undefined }, yourTurn
        } as never)
        const deps = (server as unknown as { deps: PhoneApiDeps }).deps
        const tick = (busy: boolean) => {
            for (const id of screens.keys()) screens.set(id, busy)
            now += 1000
            poller.tick()
        }
        tick(true)
        tick(false)
        const read = reads
        const list = deps.listSessions()
        const stateOf = (id: string) => list.sessions.find((one) => one.id === id)?.state
        expect([stateOf('a'), stateOf('branch')]).toEqual(['done', 'done'])
        expect(Object.keys(yourTurn.list()).sort()).toEqual(['a', 'branch'])
        expect(reads).toBe(read)
        expect(JSON.stringify(list)).not.toContain(KEY.slice(0, 12))
        const work = deps.work!(list)
        expect(work.otherBots).toEqual(['shown'])
        const at = yourTurn.list().branch.at
        settings.showWorktrees = false
        expect(deps.finishTurns!([{ id: 'branch', at }, { id: 'a', at }])).toMatchObject({ status: 'refused', reason: 'not_listed' })
        expect(yourTurn.list()).toMatchObject({ a: { checked: true }, branch: { at } })
        expect(yourTurn.list().branch.checked).toBeUndefined()
    } finally {
        fs.rmSync(dir, { recursive: true, force: true })
    }
})

function remoteWork() {
    const work = setup({ sessions: [session('far', 'done', { host: 'peer' })], marks: { far: { at: NOW } } })
    let copy = { conversationId: 'first', version: '1' }
    const read = () => work.turns.read(work.list, new Set(['far']), () => copy)
    const change = (version: string, conversationId = copy.conversationId) => { copy = { conversationId, version } }
    return { ...work, read, change }
}

for (const [kind, info] of [['automatic', AUTOMATED], ['human', HUMAN]] as const) {
    for (const behind of [false, true]) {
        test(`T2052 a remote ${kind} turn stays in place while the copy ${behind ? 'catches up' : 'updates'}`, async () => {
            const work = remoteWork()
            const row = (text: string) => {
                const result = work.read()
                expect(result.checking).toBe(0)
                expect(result.turns.map(turn => turn.text)).toEqual(kind === 'human' ? [text] : [])
                expect(result.finished.map(turn => turn.text)).toEqual(kind === 'automatic' ? [text] : [])
                expect(result.turns[0]?.target).toBeUndefined()
            }
            work.said.set('far', { text: 'All done.', work: info })
            work.read()
            await work.settle()
            work.clock.now += WORDS_RETRY_MS * 3
            work.output.set('far', 99)
            row('All done.')
            expect(work.reads).toHaveLength(1)
            work.said.set('far', { text: 'New copy.', work: info, catchingUpWith: behind ? 'peer' : undefined })
            work.change('2')
            row('All done.')
            await work.settle()
            if (behind) {
                work.clock.now += WORDS_WAIT_MS
                row('All done.')
                expect(work.reads).toHaveLength(2)
                work.said.set('far', { text: 'New copy.', work: info })
                work.change('3')
                row('All done.')
                await work.settle()
            }
            row('New copy.')
            expect(work.reads).toHaveLength(behind ? 3 : 2)
        })
    }
}

test('T2052 a growing copy can show a completed read while the next one waits', async () => {
    const work = remoteWork()
    const first = Promise.withResolvers<void>()
    work.hold(first.promise)
    work.said.set('far', { text: 'Ready.', work: AUTOMATED })
    work.read()
    work.change('2')
    work.read()
    const next = Promise.withResolvers<void>()
    work.hold(next.promise)
    first.resolve()
    await work.settle()
    expect(work.read()).toMatchObject({ turns: [], finished: [{ text: 'Ready.' }] })
    work.said.set('far', { text: 'Updated.', work: AUTOMATED })
    next.resolve()
    await work.settle()
    expect(work.read().finished[0].text).toBe('Updated.')
    expect(work.reads).toHaveLength(2)
})

test('T2052 switching conversations clears the old answer and rejects its pending update', async () => {
    const work = remoteWork()
    work.said.set('far', { text: 'Old.', work: AUTOMATED })
    work.read()
    await work.settle()
    expect(work.read().finished[0].text).toBe('Old.')
    work.clock.now += WORDS_WAIT_MS
    const first = Promise.withResolvers<void>()
    work.hold(first.promise)
    work.change('2')
    work.read()
    work.change('2', 'second')
    expect(work.read()).toMatchObject({ turns: [], finished: [], checking: 1 })
    const next = Promise.withResolvers<void>()
    work.hold(next.promise)
    first.resolve()
    await work.settle()
    expect(work.read()).toMatchObject({ turns: [], finished: [], checking: 1 })
    work.said.set('far', { text: 'New.', work: HUMAN })
    next.resolve()
    await work.settle()
    expect(work.read()).toMatchObject({ turns: [{ text: 'New.' }], finished: [] })
})
