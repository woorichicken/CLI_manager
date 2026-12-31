import { test, expect } from '@playwright/test'
import type { NoticeMacs, NoticeTarget } from '../../src/shared/types'
import type { NoticeAttempt } from '../../src/main/ConversationService'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { NoticeDelivery } from '../../src/main/NoticeDelivery'
import { NoticeShare, type NoticeShareMac } from '../../src/main/NoticeShare'
import { NoticeStore, reachedSessions, viewNotice, type NoticeSessionInfo } from '../../src/main/NoticeStore'

/**
 * T884 — decision 0034 slice 2: a notice goes from the Mac it is made on to each other Mac directly, and every session
 * is typed into by one Mac, once. Several Macs in one process: real stores, deliveries, senders and API checks; a call
 * goes through JSON, and «typed» is what reached a session, whoever typed it.
 */

interface Mac {
    name: string
    store: NoticeStore
    share: NoticeShare
    delivery: NoticeDelivery
    service: ControlApiService
    sessions: NoticeSessionInfo[]
    /** Names of the Macs it lists; one written twice is listed under two entries. */
    lists: string[]
    off: boolean
    /** Another id than its name's: its list of Macs was lost. */
    id?: string
    /** «no-shared-work»: before 0034. «no-notices»: knows shared items, has no route for notices. */
    app: 'current' | 'no-shared-work' | 'no-notices'
}

class Net {
    readonly macs = new Map<string, Mac>()
    /** Session id → lines typed into it. */
    readonly typed = new Map<string, string[]>()
    readonly calls: string[] = []
    /** Each Mac's config file: what a restart and another app version find. */
    readonly disks = new Map<string, Record<string, unknown>>()
    /** Awaited before a call arrives, to change something while it is under way. */
    onCall: ((to: string, path: string) => void | Promise<void>) | null = null
    readonly apiOff = new Set<string>()
    /** Sessions at work: nothing is typed into them yet. */
    readonly working = new Set<string>()
    loseAnswers = false
    /** The status a refusal answers with; unset, it throws as a fault of the test. */
    refuse = 0
    now = new Date(2026, 11, 23, 10, 0).getTime()

    add(name: string, sessions: string[] = []): Mac {
        const data = (this.disks.get(name) ?? this.disks.set(name, {}).get(name))!
        const disk = { get: (key: string) => (data[key] === undefined ? undefined : structuredClone(data[key])), set: (key: string, value: unknown) => void (data[key] = JSON.parse(JSON.stringify(value))) }
        // as main does it: every change makes the sender look again
        const store: NoticeStore = new NoticeStore(disk, () => void mac.share?.tick())
        const mac: Mac = { name, store, sessions: sessions.map((id) => ({ id, name: id, workspaceName: `${name} work`, agent: true })), lists: [], off: false, app: 'current' } as unknown as Mac
        mac.share = new NoticeShare({
            store, now: () => this.now, me: () => ({ id: mac.id ?? `id-${name}`, name }),
            macs: () => [...new Set(mac.lists)].map((other): NoticeShareMac => {
                const to = this.macs.get(other)!
                return { id: `id-${other}`, name: other, targets: mac.lists.filter((entry) => entry === other), host: { hostId: other, target: other, name: other }, reachable: !to.off && !this.apiOff.has(other), current: to.off && !this.met.has(`${name}>${other}`) ? null : to.app !== 'no-shared-work', apiOff: this.apiOff.has(other) }
            }),
            apiOn: () => !this.apiOff.has(name), typing: (id, targets) => mac.delivery?.typing(id, targets) === true,
            call: async (host, path, body) => this.call(host.target, path, body)
        })
        mac.delivery = new NoticeDelivery({
            store, sessions: () => mac.sessions, macs: () => mac.share.macs(), now: () => new Date(this.now),
            attempt: async (id, text): Promise<NoticeAttempt> => {
                if (this.working.has(id)) return { status: 'waiting', reason: 'working' }
                this.typed.set(id, [...(this.typed.get(id) ?? []), text])
                return { status: 'sent' }
            }
        })
        const quiet = new Proxy({}, { get: () => () => undefined })
        mac.service = new ControlApiService({
            store: { get: (key: string) => (key === 'workspaces' ? [{ id: 'w', name: 'w', sessions: mac.sessions.map(({ id }) => ({ id, name: id, cwd: '/w' })) }] : undefined), set: () => undefined }, terminals: { events: quiet, on: () => undefined }, mirror: quiet, relations: quiet, inbox: quiet, checklists: quiet, broadcast: () => undefined, hookStatus: () => null,
            sessionFolders: { list: () => [{ id: 'f1', name: 'Team' }], resolve: () => ({ id: 'f1' }) }, notices: store, noticeSessions: () => mac.sessions, noticeMacs: () => mac.share.macs(),
            askOwner: async (macId: string, request: { method: string; path: string; body?: Record<string, unknown> }) => {
                const owner = [...this.macs.values()].find((entry) => `id-${entry.name}` === macId)!
                if (owner.off || !mac.lists.includes(owner.name)) return { ok: false, why: 'unreachable', message: `${owner.name} can't be reached — nothing was changed.` }
                const id = decodeURIComponent(request.path.split('/')[3])
                return { ok: true, body: await owner.service.changeNotice(id, request.method === 'DELETE' ? 'remove' : request.path.endsWith('/release') ? 'release' : 'update', request.body) }
            }
        } as unknown as ControlApiDeps)
        this.macs.set(name, mac)
        return mac
    }

    readonly met = new Set<string>()

    private async call(to: string, path: string, body: unknown): Promise<{ status: number; body: Buffer }> {
        const mac = this.macs.get(to)!
        if (mac.off) throw new Error(`ssh: connect to host ${to}`)
        this.calls.push(`${to} ${path}`)
        await this.onCall?.(to, path)
        const answer = (status: number, value: unknown): { status: number; body: Buffer } => ({ status, body: Buffer.from(JSON.stringify(value)) })
        if (mac.app !== 'current') return answer(404, { error: { code: 'no_route', message: 'No route' } })
        const [, , , id] = path.split('/')
        const got = JSON.parse(JSON.stringify(body))
        let result: unknown
        try {
            result = id ? mac.service.receiveNotice(id, got) : mac.service.keepNoticeCopies(got)
        } catch (error) {
            if (!this.refuse) throw error
            return answer(this.refuse, { error: { code: 'too_many', message: (error as Error).message } })
        }
        if (this.loseAnswers && id) throw new Error('the answer was lost')
        return answer(200, result)
    }

    list(from: string, ...to: string[]): void {
        this.macs.get(from)!.lists.push(...to)
        for (const other of to) this.met.add(`${from}>${other}`)
    }

    /** The app of a Mac quits and starts again on the same file. */
    restart(name: string): Mac {
        const { sessions, lists, off, app } = this.macs.get(name)!
        const next = Object.assign(this.add(name), { sessions, lists, off, app })
        next.store.prune(new Set(sessions.map((session) => session.id)), new Date(this.now))
        return next
    }

    /** `on` shows a session of its own on `viewer`, as the terminal daemon lets it (0024 slice 3b). */
    show(id: string, on: string, viewer: string): void {
        this.macs.get(viewer)!.sessions.push({ id, name: id, workspaceName: on, agent: true, runsOn: on })
    }

    async round(times = 1): Promise<void> {
        for (let i = 0; i < times; i += 1) {
            this.now += 10_000
            for (const mac of this.macs.values()) {
                if (mac.off) continue
                await mac.share.tick()
                await mac.delivery.tick()
            }
        }
    }

    counts(): Record<string, number> {
        return Object.fromEntries([...this.typed].map(([id, lines]) => [id, lines.length]).sort())
    }
}

let clock: Net
const viewOf = (mac: Mac, id: string): ReturnType<typeof viewNotice> =>
    viewNotice(mac.store.get(id)!, mac.sessions, { folder: () => undefined, session: () => undefined }, new Date(clock.now), mac.share.macs())
const post = (mac: Mac, to: Record<string, unknown> = { all: true }, more: { macs?: unknown; untilReleased?: boolean } = {}): string =>
    mac.service.createNotice({ text: 'Use the work account', to, untilReleased: true, ...more }, 'app').notice.id

test.describe('T884 a notice on every Mac', () => {
    let net: Net
    let june: Mac
    let book: Mac
    let mini: Mac

    test.beforeEach(() => {
        net = clock = new Net()
        june = net.add('june', ['j1'])
        book = net.add('book', ['b1', 'b2'])
        mini = net.add('mini', ['m1'])
        for (const [from, ...to] of [['june', 'book', 'mini'], ['book', 'june', 'mini'], ['mini', 'june', 'book']]) net.list(from, ...to)
        // everyone's own sessions show on the others too
        for (const [id, on] of [['j1', 'june'], ['b1', 'book'], ['b2', 'book'], ['m1', 'mini']]) for (const viewer of net.macs.keys()) if (viewer !== on) net.show(id, on, viewer)
    })

    test('every session once, whichever Macs show it; the list names each Mac\'s sessions', async () => {
        const id = post(june)
        await net.round(3)
        expect(net.counts()).toEqual({ b1: 1, b2: 1, j1: 1, m1: 1 })
        await june.share.tick(true)
        const view = viewNotice(june.store.get(id)!, june.sessions, { folder: () => undefined, session: () => undefined }, new Date(net.now), june.share.macs())
        expect(view.sessions.map((row) => [row.sessionId, row.mac, row.state]).sort()).toEqual([['b1', 'book', 'sent'], ['b2', 'book', 'sent'], ['j1', undefined, 'sent'], ['m1', 'mini', 'sent']])
        expect(view.macs).toEqual([{ name: 'book', state: 'sent' }, { name: 'mini', state: 'sent' }])
        expect(book.store.get(id)).toMatchObject({ origin: { id: 'id-june', name: 'june' }, text: 'Use the work account' })
    })

    test('one Mac under two entries is one Mac; nobody passes a notice on', async () => {
        june.lists = ['book', 'book']
        const id = post(june)
        await net.round(3)
        expect(net.calls.filter((call) => call.includes(id))).toEqual([`book /v1/notice-copies/${id}`])
        expect(net.calls.filter((call) => call.startsWith('book'))).toHaveLength(3) // once told what to keep, by each Mac that lists it
        expect(mini.store.list()).toEqual([])
        expect(net.counts()).toEqual({ b1: 1, b2: 1, j1: 1 })
    })

    test('a Mac that is off gets it when it answers — not once the notice has ended', async () => {
        book.off = true
        const id = post(june)
        await net.round(3)
        expect(net.counts()).toEqual({ j1: 1, m1: 1 })
        expect(viewNotice(june.store.get(id)!, june.sessions, { folder: () => undefined, session: () => undefined }, new Date(net.now), june.share.macs()).macs).toContainEqual({ name: 'book', state: 'waiting' })
        book.off = false
        await net.round(2)
        expect(net.counts()).toEqual({ b1: 1, b2: 1, j1: 1, m1: 1 })

        book.off = true
        const short = post(june, { all: true })
        june.service.releaseNotice(short, {})
        book.off = false
        await net.round(2)
        expect(book.store.get(short)).toBeNull()
    })

    test('a lost answer: sent again, taken once', async () => {
        net.loseAnswers = true
        const id = post(june, { all: true }, { macs: ['book'] })
        await net.round(3)
        expect(net.counts()).toEqual({ b1: 1, b2: 1, j1: 1 })
        // removed before any answer came back: the other Mac is still told
        june.store.remove(id)
        net.loseAnswers = false
        await net.round()
        expect(book.store.get(id)).toBeNull()
    })

    test('an older app: this Mac types there as before; after its update it is told who was reached, and types to the others only', async () => {
        for (const app of ['no-shared-work', 'no-notices'] as const) {
            net.typed.clear()
            book.app = app
            const id = post(june)
            await net.round(3)
            expect(net.counts(), app).toEqual({ b1: 1, b2: 1, j1: 1, m1: 1 })
            expect(june.store.get(id)!.delivered?.['id-book']).toBeUndefined()
            book.app = 'current'
            book.sessions.push({ id: `late-${app}`, name: 'late', workspaceName: 'x', agent: true })
            net.now += 11 * 60_000
            await net.round(3)
            expect(net.counts(), app).toMatchObject({ b1: 1, b2: 1, j1: 1, m1: 1, [`late-${app}`]: 1 })
            june.service.removeNotice(id)
            await net.round()
        }
    })

    test('release: the chosen sessions are told once, each by its own Mac; the others not', async () => {
        const id = post(june)
        await net.round(3)
        await june.service.changeNotice(id, 'release', { sessions: ['b1', 'j1'], text: 'Back to normal' })
        await net.round(3)
        expect(net.counts()).toEqual({ b1: 2, b2: 1, j1: 2, m1: 1 })
        expect(net.typed.get('b1')![1]).toContain('[Notice released] Back to normal')
        for (const mac of [book, mini]) expect(mac.store.get(id)!.releasedAt).toBeTruthy()
    })

    test('one that reached more sessions than a Mac takes is still released there, with the open and the latest named', async () => {
        const id = post(june)
        await net.round(3)
        for (let i = 0; i <= 1_000; i += 1) {
            june.store.noteSent(id, `gone-${i}`)
            june.store.forget(`gone-${i}`)
        }
        await june.service.changeNotice(id, 'release', { sessions: ['b1'], text: 'Back to normal' })
        await net.round(2)
        expect(book.store.get(id)!.releasedAt).toBeTruthy()
        expect(net.counts()).toMatchObject({ b1: 2, b2: 1 })
        const sent = reachedSessions(june.store.get(id)!)
        expect(sent).toHaveLength(1_000)
        // a session open on another Mac has a record here too: the four open ones, then the last to close
        expect(sent.slice(0, 4).sort()).toEqual(['b1', 'b2', 'j1', 'm1'])
        expect(sent[4]).toBe('gone-1000')
        // a session opened there after the release is told nothing
        book.sessions.push({ id: 'late', name: 'late', workspaceName: 'x', agent: true })
        await net.round(2)
        expect(net.counts().late).toBeUndefined()
    })

    test('from another Mac: released and removed by asking the Mac it was made on; refused while that is off', async () => {
        const id = post(june)
        await net.round(2)
        june.off = true
        await expect(book.service.changeNotice(id, 'release', {})).rejects.toThrow(/june can't be reached — nothing was changed/)
        expect(book.store.get(id)!.releasedAt).toBeUndefined()
        // …and ended on this Mac alone, also when a newer version comes
        const other = post(mini)
        await net.round(2)
        mini.off = true
        await book.service.changeNotice(other, 'release', { here: true })
        book.sessions.push({ id: 'b3', name: 'b3', workspaceName: 'x', agent: true })
        mini.off = june.off = false
        mini.service.updateNotice(other, { text: 'newer' })
        await net.round(3)
        expect(book.store.get(other)).toMatchObject({ text: 'newer', stoppedHere: expect.any(Number) })
        expect((net.typed.get('b3') ?? []).filter((line) => line.includes('newer'))).toEqual([])
        await expect(june.service.changeNotice(id, 'release', { here: true }), 'made here: released for all').resolves.toBeTruthy()
        expect(june.store.get(id)!.releasedAt).toBeTruthy()
    })

    test('from another Mac: a release tells the chosen session, a removal removes it everywhere', async () => {
        const id = post(june)
        await net.round(2)
        await book.service.changeNotice(id, 'release', { sessions: ['m1'] })
        await net.round(2)
        for (const mac of [june, book, mini]) expect(mac.store.get(id)!.releasedAt, mac.name).toBeTruthy()
        expect(net.counts()).toMatchObject({ b1: 1, m1: 2 })
        await mini.service.changeNotice(id, 'remove')
        await net.round(2)
        for (const mac of [june, book, mini]) expect(mac.store.get(id), mac.name).toBeNull()
    })

    test('an edit reaches the others and is not typed again; a read there shows here', async () => {
        const id = post(june)
        await net.round(2)
        june.service.updateNotice(id, { text: 'Use the personal account' })
        await net.round(2)
        expect(book.store.get(id)!.text).toBe('Use the personal account')
        expect(net.counts()).toEqual({ b1: 1, b2: 1, j1: 1, m1: 1 })
        book.service.listNotices({ session: 'b1' })
        await june.share.tick(true)
        expect(june.store.get(id)!.delivered!['id-book'].rows.find((row) => row.sessionId === 'b1')).toMatchObject({ state: 'read' })
    })

    const cases: Array<{ name: string; to: NoticeTarget | Record<string, unknown>; macs?: NoticeMacs; reached: string[]; kept: NoticeMacs }> = [
        { name: 'this Mac', to: { all: true }, macs: 'this', reached: ['j1'], kept: 'this' },
        { name: 'one other, by name', to: { all: true }, macs: ['Book'], reached: ['b1', 'b2', 'j1'], kept: ['id-book'] },
        { name: 'a session of another Mac', to: { sessions: ['b2'] }, reached: ['b2'], kept: ['id-book'] },
        { name: 'a session of this Mac', to: { sessions: ['j1'] }, reached: ['j1'], kept: 'this' }
    ]
    for (const { name, to, macs, reached, kept } of cases) {
        test(`which Macs: ${name}`, async () => {
            const id = post(june, to as Record<string, unknown>, macs === undefined ? {} : { macs })
            expect(june.store.get(id)!.macs).toEqual(kept)
            await net.round(3)
            expect(Object.keys(net.counts())).toEqual(reached)
        })
    }

    test('which Macs: a session folder is this Mac\'s; a Mac not listed is refused', () => {
        expect(june.store.get(post(june, { folders: ['Team'] }))!.macs).toBe('this')
        expect(() => post(june, { folders: ['Team'] }, { macs: 'all' })).toThrow(/this Mac only/)
        for (const macs of [['nobody'], [], 'some', 3]) expect(() => post(june, { all: true }, { macs }), JSON.stringify(macs)).toThrow(/macs must be/)
    })

    test('a session one Mac opened on another is typed into by the Mac it runs on, however the apps change', async () => {
        // the MacBook opened it on june: june lists it too, and types
        june.sessions.push({ id: 'guest', name: 'guest', workspaceName: 'x', agent: true })
        net.show('guest', 'june', 'book')
        for (const maker of [june, book, mini]) {
            net.typed.clear()
            const id = post(maker)
            await net.round(3)
            expect(net.typed.get('guest'), maker.name).toHaveLength(1)
            maker.service.removeNotice(id)
        }
        // the opener on an older app, then updated; and off the list
        net.typed.clear()
        book.app = 'no-shared-work'
        post(mini)
        await net.round(2)
        book.app = 'current'
        net.now += 11 * 60_000
        await net.round(2)
        june.lists = ['mini']
        await net.round(2)
        expect(net.typed.get('guest')).toHaveLength(1)
        // june does not list it («Sessions from other Macs» off): nobody types, and the opener's list says why
        june.sessions = june.sessions.filter((session) => session.id !== 'guest')
        const own = post(book)
        await net.round(2)
        expect(viewOf(book, own).sessions.find((row) => row.sessionId === 'guest')).toMatchObject({ state: 'pending', reason: 'not_shown_there', mac: 'june' })
    })

    test('what arrives is checked, and only the Mac a notice came from can change it', () => {
        const origin = { id: 'id-june', name: 'june', former: [] }
        const notice = { text: 'hello', target: { all: true }, until: null, createdAt: 5, updatedAt: 5, reached: [] }
        const good = { origin, notice }
        const bads: unknown[] = [
            {}, { notice }, { origin: { id: '../x', name: 'x' }, notice }, { origin: { ...origin, former: 'x' }, notice },
            ...[{ text: '' }, { text: 'x'.repeat(2001) }, { until: 'soon' }, { target: {} }, { target: { folders: ['Team'] } }, { target: { roles: ['boss'] } }, { updatedAt: 'now' }, { reached: 'b1' }, { reached: ['../b1'] }].map((part) => ({ origin, notice: { ...notice, ...part } }))
        ]
        for (const bad of bads) expect(() => book.service.receiveNotice('n1', bad as never), JSON.stringify(bad).slice(0, 80)).toThrow()
        for (const bad of [{}, { origin }, { origin, keep: 'all' }, { keep: [] }]) expect(() => book.service.keepNoticeCopies(bad as never)).toThrow()
        expect(() => book.service.receiveNotice('a/b', good)).toThrow()
        expect(book.store.list()).toEqual([])
        book.service.receiveNotice('n1', good)
        expect(() => book.service.receiveNotice('n1', { origin: { id: 'id-mini', name: 'mini' }, notice: { ...notice, updatedAt: 9 } })).toThrow(/another Mac/)
        book.service.keepNoticeCopies({ origin: { id: 'id-mini', name: 'mini' }, keep: [] })
        expect(book.store.get('n1')!.text).toBe('hello')
        // an older version arriving late changes nothing
        book.service.receiveNotice('n1', { origin, notice: { ...notice, text: 'newer', updatedAt: 9 } })
        book.service.receiveNotice('n1', good)
        expect(book.store.get('n1')!.text).toBe('newer')
        // a notice made here is nobody else's to change
        const own = post(book)
        expect(() => book.service.receiveNotice(own, { origin, notice: { ...notice, updatedAt: 9e12 } })).toThrow(/another Mac/)
    })

    test('ended or removed while a Mac was off for weeks, and june restarted since: nothing is left active there', async () => {
        const [released, removed, both] = [post(june), post(june), post(june)]
        await net.round(3)
        const before = net.counts()
        book.off = true
        await june.service.changeNotice(released, 'release', { sessions: ['b1'] })
        june.service.removeNotice(removed)
        await net.round(2)
        net.now += 30 * 86_400_000
        june = net.restart('june')
        await net.round(2)
        book.off = false
        book.sessions.push({ id: 'b-new', name: 'b-new', workspaceName: 'x', agent: true })
        await net.round(3)
        expect(book.store.list().map((notice) => notice.id)).toEqual([both])
        expect(net.counts()).toEqual({ ...before, 'b-new': 1 })
    })

    test('removed or released while others are on their way: not sent any more', async () => {
        book.off = true
        const [first, second, third] = [post(june), post(june), post(june)]
        await net.round(2)
        book.off = false
        // the newest goes first
        net.onCall = (to, path) => {
            if (to !== 'book' || !path.endsWith(third)) return
            net.onCall = null
            june.service.removeNotice(second)
            june.service.releaseNotice(first, {})
        }
        await net.round(3)
        expect(book.store.list().map((notice) => notice.id)).toEqual([third])
        expect(net.typed.get('b1')).toHaveLength(1)
    })

    test('a new notice goes out in one call a Mac, however many changes its sending makes', async () => {
        await net.round()
        net.calls.length = 0
        const id = post(june, { all: true }, { macs: ['book'] })
        await net.round(3)
        expect(net.calls).toEqual([`book /v1/notice-copies/${id}`])
    })

    test('edited while the first text is on its way: the edit goes too', async () => {
        await net.round()
        net.onCall = (to, path) => {
            if (to !== 'book' || path.split('/').length < 4) return
            net.onCall = null
            june.service.updateNotice(june.store.list()[0].id, { text: 'second thoughts' })
        }
        const id = post(june)
        await net.round(3)
        expect(book.store.get(id)!.text).toBe('second thoughts')
        expect(net.counts()).toEqual({ b1: 1, b2: 1, j1: 1, m1: 1 })
    })

    test('released just after an older app was updated, before the notice went there: the session is still told', async () => {
        book.app = 'no-shared-work'
        const id = post(june)
        await net.round(2)
        book.app = 'current'
        net.now += 11 * 60_000
        june.service.releaseNotice(id, { sessions: ['b1'] })
        await net.round(3)
        expect(net.typed.get('b1')).toHaveLength(2)
        expect(net.typed.get('b2')).toHaveLength(1)
    })

    test('changing who it is for changes which Macs it goes to; a chosen Mac stays', async () => {
        const id = post(june, { sessions: ['j1'] })
        await net.round(2)
        june.service.updateNotice(id, { to: { sessions: ['j1', 'b1'] } })
        await net.round(3)
        expect(net.counts()).toEqual({ b1: 1, j1: 1 })
        june.service.updateNotice(id, { to: { all: true } })
        await net.round(3)
        expect(net.counts()).toEqual({ b1: 1, b2: 1, j1: 1, m1: 1 })
        // narrowed, the copy there goes; widened again, nobody gets it twice
        june.service.updateNotice(id, { macs: 'this' })
        await net.round(2)
        expect(book.store.get(id)).toBeNull()
        june.service.updateNotice(id, { macs: 'all' })
        await net.round(3)
        expect(book.store.get(id)).toBeTruthy()
        expect(net.counts()).toEqual({ b1: 1, b2: 1, j1: 1, m1: 1 })
        const chosen = post(june, { all: true }, { macs: ['book'] })
        june.service.updateNotice(chosen, { to: { roles: ['lead'] } })
        expect(june.store.get(chosen)!.macs).toEqual(['id-book'])
    })

    test('narrowed to this Mac: a session there that has it stays listed, and the end is told to it once', async () => {
        const id = post(june)
        await net.round(3)
        june.service.updateNotice(id, { to: { sessions: ['j1'] } })
        await net.round(2)
        expect(june.store.get(id)!.macs).toBe('this')
        expect(book.store.get(id)).toBeNull()
        expect(viewOf(june, id).sessions.map((row) => [row.sessionId, row.state]).sort()).toEqual([['b1', 'sent'], ['b2', 'sent'], ['j1', 'sent'], ['m1', 'sent']])
        // opened there meanwhile: the notice is not for it any more
        book.sessions.push({ id: 'b3', name: 'b3', workspaceName: 'x', agent: true })
        june.service.releaseNotice(id, { sessions: ['b1'], text: 'Back to normal' })
        await net.round(3)
        expect(net.counts()).toEqual({ b1: 2, b2: 1, j1: 1, m1: 1 })
        expect(net.typed.get('b1')![1]).toContain('[Notice released] Back to normal')
        await june.share.tick(true)
        expect(viewOf(june, id).sessions.find((row) => row.sessionId === 'b1')!.release).toMatchObject({ state: 'sent' })
        expect(mini.store.get(id)).toBeNull()
        june = net.restart('june')
        book = net.restart('book')
        await net.round(3)
        expect(net.counts()).toEqual({ b1: 2, b2: 1, j1: 1, m1: 1 })
    })

    test('narrowed before a session of another Mac that got it is known here: it is listed, and its end is told to it once', async () => {
        const id = post(june)
        await net.round(3)
        book.sessions.push({ id: 'b3', name: 'b3', workspaceName: 'book work', agent: true })
        net.show('b3', 'book', 'june')
        await net.round()
        expect(net.counts().b3).toBe(1)
        june.service.updateNotice(id, { to: { sessions: ['j1'] } })
        await net.round(2)
        expect(viewOf(june, id).sessions.find((row) => row.sessionId === 'b3')).toMatchObject({ state: 'sent' })
        expect(book.store.get(id)).toBeNull()
        june.service.releaseNotice(id, { sessions: ['b3'] })
        await net.round(3)
        expect(net.counts()).toEqual({ b1: 1, b2: 1, b3: 2, j1: 1, m1: 1 })
    })

    test('narrowed while that Mac is off, and this one restarted: read when it answers, then dropped there', async () => {
        const id = post(june)
        await net.round(3)
        book.off = true
        june.service.updateNotice(id, { to: { sessions: ['j1'] } })
        await net.round(2)
        june = net.restart('june')
        await net.round(2)
        book.off = false
        await net.round(2)
        expect(book.store.get(id)).toBeNull()
        expect(viewOf(june, id).sessions.map((row) => row.sessionId).sort()).toEqual(['b1', 'b2', 'j1', 'm1'])
        net.calls.length = 0
        await net.round(3)
        expect(net.calls, 'nothing more to say').toEqual([])
    })

    test('narrowed and released to a session at work there, its row here closed meanwhile: it is told once it rests', async () => {
        const id = post(june)
        await net.round(3)
        june.service.updateNotice(id, { to: { sessions: ['j1'] } })
        await net.round(2)
        net.working.add('b1')
        june.service.releaseNotice(id, { sessions: ['b1'] })
        await net.round(2)
        june.sessions = june.sessions.filter((session) => session.id !== 'b1')
        june.store.forget('b1')
        await net.round(3)
        expect(net.counts().b1).toBe(1)
        net.working.delete('b1')
        await net.round(3)
        expect(net.counts()).toEqual({ b1: 2, b2: 1, j1: 1, m1: 1 })
    })

    test('narrowed and released with nobody to tell: nothing goes to the other Macs', async () => {
        const id = post(june)
        await net.round(3)
        june.service.updateNotice(id, { macs: 'this' })
        await net.round(2)
        june.service.releaseNotice(id, {})
        await net.round(2)
        expect(book.store.get(id)).toBeNull()
        expect(net.counts()).toEqual({ b1: 1, b2: 1, j1: 1, m1: 1 })
    })

    for (const closed of [10, 1_100]) {
        test(`typed there for an older app, and ${closed} sessions closed since: the open one is not told again`, async () => {
            book.app = 'no-shared-work'
            const id = post(june)
            await net.round(2)
            expect(net.counts().b1).toBe(1)
            const close = (from: number, count: number): void => {
                for (let i = from; i < from + count; i += 1) {
                    june.store.noteSent(id, `gone-${i}`)
                    june.store.forget(`gone-${i}`)
                }
            }
            close(0, closed)
            book.app = 'current'
            net.now += 11 * 60_000
            await net.round(3)
            close(closed, 5)
            june.service.updateNotice(id, { text: 'Use the personal account' })
            await net.round(3)
            expect(book.store.get(id)!.text).toBe('Use the personal account')
            expect(net.counts()).toMatchObject({ b1: 1, b2: 1 })
            expect(book.store.get(id)!.reached!.length).toBeLessThanOrEqual(1_000)
        })
    }

    for (const before of ['current', 'no-notices'] as const) {
        test(`a Mac that refuses a notice is not asked without end (its app was ${before})`, async () => {
            book.app = before
            post(june)
            await net.round(2)
            book.app = 'current'
            net.now += 11 * 60_000
            await net.round(2)
            const full = book.service.receiveNotice.bind(book.service)
            let refusals = 0
            book.service.receiveNotice = (id, body) => {
                refusals += 1
                // an endless loop would never end the test: let it through at last
                if (refusals >= 40) return full(id, body)
                throw new Error('this Mac keeps 100 notices already')
            }
            net.refuse = 409
            const id = post(june)
            await net.round()
            // once more after each change to the notices here (what was sent, seen and typed), and that ends
            expect(refusals).toBeLessThan(10)
            const first = refusals
            await net.round(2)
            expect(refusals - first).toBeGreaterThan(0)
            expect(refusals - first).toBeLessThan(10)
            book.service.receiveNotice = full
            await net.round(2)
            expect(book.store.get(id)).toBeTruthy()
            expect(net.typed.get('b1')).toHaveLength(2)
        })
    }

    test('a Mac whose app goes back to one without notices is not asked over and over', async () => {
        post(june)
        await net.round(2)
        book.app = 'no-notices'
        net.calls.length = 0
        net.onCall = () => {
            if (net.calls.length >= 40) book.app = 'current'
        }
        post(june)
        await net.round(3)
        expect(net.calls.filter((call) => call.startsWith('book')).length).toBeLessThan(10)
        expect(net.typed.get('b1')).toHaveLength(2)
    })

    test('an older app on the same file reads no copy, and sees which sessions were reached', async () => {
        const id = post(june)
        await net.round(9)
        expect(JSON.stringify(net.disks.get('book')!.notices ?? [])).not.toContain(id)
        const own = (net.disks.get('june')!.notices as Array<{ id: string; sessions: Record<string, { sentAt?: number }> }>).find((notice) => notice.id === id)!
        for (const session of ['j1', 'b1', 'b2', 'm1']) expect(own.sessions[session]?.sentAt, session).toBeTruthy()
    })

    test('typed there for an older app, that view lost, then the app updated: not again', async () => {
        book.app = 'no-shared-work'
        const id = post(june)
        await net.round(2)
        june.sessions = june.sessions.filter((session) => session.id !== 'b1')
        june.store.forget('b1')
        june = net.restart('june')
        book.app = 'current'
        await net.round(3)
        expect(net.counts()).toEqual({ b1: 1, b2: 1, j1: 1, m1: 1 })
        expect(book.store.get(id)).toBeTruthy()
    })

    test('released long ago, dropped there, the list opened here: the release is not told again', async () => {
        const id = post(june)
        await net.round(2)
        await june.service.changeNotice(id, 'release', { sessions: ['b1'] })
        await net.round(2)
        net.now += 8 * 86_400_000
        book = net.restart('book')
        await june.share.tick(true)
        await net.round(2)
        expect(net.typed.get('b1')).toHaveLength(2)
    })

    test('a Control API that is off: nothing goes there, and the list says so', async () => {
        net.apiOff.add('book')
        const id = post(june)
        await net.round(2)
        expect(viewOf(june, id).macs).toContainEqual({ name: 'book', state: 'api_off_there' })
        net.apiOff.add('june')
        net.now += 5_000
        expect(viewOf(june, id).macs).toContainEqual({ name: 'mini', state: 'sent' })
        expect(viewOf(june, id).macs).toContainEqual({ name: 'book', state: 'api_off_here' })
        net.apiOff.clear()
        await net.round(3)
        expect(net.counts()).toEqual({ b1: 1, b2: 1, j1: 1, m1: 1 })
    })

    test('a release for a session nobody knows is refused; the start of an id elsewhere is enough', async () => {
        book.sessions.push({ id: 'b-long-enough-id', name: 'x', workspaceName: 'x', agent: true })
        const id = post(june)
        await net.round(2)
        await june.share.tick(true)
        for (const ref of ['nobody-at-all', 'b1x']) await expect(june.service.changeNotice(id, 'release', { sessions: [ref] })).rejects.toThrow(/No session/)
        await june.service.changeNotice(id, 'release', { sessions: ['b-long-e'] })
        await net.round(2)
        expect(net.typed.get('b-long-enough-id')).toHaveLength(2)
    })

    test('june got a new id: its copies elsewhere are still its own', async () => {
        const id = post(june)
        await net.round(2)
        june.id = 'id-june-2'
        june.service.updateNotice(id, { text: 'newer' })
        await net.round(3)
        expect(book.store.get(id)).toMatchObject({ text: 'newer', origin: { id: 'id-june-2' } })
        june.service.removeNotice(id)
        await net.round(2)
        expect(book.store.list()).toEqual([])
        expect(net.counts()).toEqual({ b1: 1, b2: 1, j1: 1, m1: 1 })
    })

    test('T2063 a list, whole or one session\'s, reads the names once, however many notices there are', () => {
        for (let i = 0; i < 20; i++) post(june)
        const { store } = (june.service as unknown as { deps: { store: { get(key: string): unknown } } }).deps
        const read = store.get
        let reads = 0
        store.get = (key) => { reads += key === 'workspaces' ? 1 : 0; return read(key) }
        expect(june.service.listNotices().notices).toHaveLength(20)
        expect(reads).toBe(1)
        for (const { id } of june.store.list()) june.store.noteSent(id, 'j1')
        reads = 0
        expect(june.service.listNotices({ session: 'j1' }).notices).toHaveLength(20)
        expect(reads).toBe(1)
    })

    test('the file is read once, however often the delivery looks', async () => {
        const disk = net.disks.get('june')!
        post(june)
        await net.round(2)
        let reads = 0
        net.disks.set('june', new Proxy(disk, { get: (target, key) => { reads += key === 'notices' || key === 'noticeCopies' ? 1 : 0; return Reflect.get(target, key) } }))
        june = net.restart('june')
        await net.round(5)
        // each key: one look whether it is there, one to read it
        expect(reads).toBeLessThanOrEqual(4)
    })

    test('a notice from before this change behaves as it did', async () => {
        june.store.create({ text: 'old', target: { all: true }, until: null, client: 'app' })
        await net.round(2)
        expect(net.calls.filter((call) => call.split('/').length > 3)).toEqual([])
        expect(net.counts()).toEqual({ b1: 1, b2: 1, j1: 1, m1: 1 })
    })
})
