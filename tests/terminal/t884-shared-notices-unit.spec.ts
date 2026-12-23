import { test, expect } from '@playwright/test'
import type { NoticeMacs, NoticeTarget } from '../../src/shared/types'
import type { NoticeAttempt } from '../../src/main/ConversationService'
import { ControlApiService, type ControlApiDeps } from '../../src/main/ControlApiService'
import { NoticeDelivery } from '../../src/main/NoticeDelivery'
import { NoticeShare, type NoticeShareMac } from '../../src/main/NoticeShare'
import { NoticeStore, viewNotice, type NoticeSessionInfo } from '../../src/main/NoticeStore'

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
    /** «no-shared-work»: before 0034. «no-notices»: knows shared items, has no route for notices. */
    app: 'current' | 'no-shared-work' | 'no-notices'
}

class Net {
    readonly macs = new Map<string, Mac>()
    /** Session id → lines typed into it. */
    readonly typed = new Map<string, string[]>()
    readonly calls: string[] = []
    loseAnswers = false
    now = new Date(2026, 11, 23, 10, 0).getTime()

    add(name: string, sessions: string[] = []): Mac {
        const data: Record<string, unknown> = {}
        const disk = { get: (key: string) => (data[key] === undefined ? undefined : structuredClone(data[key])), set: (key: string, value: unknown) => void (data[key] = JSON.parse(JSON.stringify(value))) }
        const store = new NoticeStore(disk)
        const mac = { name, store, sessions: sessions.map((id) => ({ id, name: id, workspaceName: `${name} work`, agent: true })), lists: [], off: false, app: 'current' } as unknown as Mac
        mac.share = new NoticeShare({
            store, now: () => this.now, me: () => ({ id: `id-${name}`, name }),
            macs: () => [...new Set(mac.lists)].map((other): NoticeShareMac => {
                const to = this.macs.get(other)!
                return { id: `id-${other}`, name: other, targets: mac.lists.filter((entry) => entry === other), host: { hostId: other, target: other, name: other }, reachable: !to.off, current: to.off && !this.met.has(`${name}>${other}`) ? null : to.app !== 'no-shared-work' }
            }),
            call: async (host, path, body) => this.call(host.target, path, body)
        })
        mac.delivery = new NoticeDelivery({
            store, sessions: () => mac.sessions, macs: () => mac.share.macs(), now: () => new Date(this.now),
            attempt: async (id, text): Promise<NoticeAttempt> => {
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
        const answer = (status: number, value: unknown): { status: number; body: Buffer } => ({ status, body: Buffer.from(JSON.stringify(value)) })
        if (mac.app !== 'current') return answer(404, { error: { code: 'no_route', message: 'No route' } })
        const [, , , id] = path.split('/')
        const result = mac.service.receiveNotice(id, JSON.parse(JSON.stringify(body)))
        if (this.loseAnswers) throw new Error('the answer was lost')
        return answer(200, result)
    }

    list(from: string, ...to: string[]): void {
        this.macs.get(from)!.lists.push(...to)
        for (const other of to) this.met.add(`${from}>${other}`)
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

const post = (mac: Mac, to: Record<string, unknown> = { all: true }, more: { macs?: unknown; untilReleased?: boolean } = {}): string =>
    mac.service.createNotice({ text: 'Use the work account', to, untilReleased: true, ...more }, 'app').notice.id

test.describe('T884 a notice on every Mac', () => {
    let net: Net
    let june: Mac
    let book: Mac
    let mini: Mac

    test.beforeEach(() => {
        net = new Net()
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
        expect(net.calls).toEqual([`book /v1/notices/${id}/from-mac`])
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
        expect(june.store.removals()).toEqual([])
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

    test('a session one Mac opened on another is typed into by the opener alone', async () => {
        // the MacBook opened it on june: a session of its own there, «from other Macs» here
        june.sessions.push({ id: 'guest', name: 'guest', workspaceName: 'x', agent: true, openedFrom: 'book' })
        book.sessions.push({ id: 'guest', name: 'guest', workspaceName: 'x', agent: true })
        post(june)
        post(mini)
        await net.round(3)
        expect(net.typed.get('guest')).toHaveLength(2)
        net.typed.clear()
        // the opener's app is too old to be sent one: june types it
        book.app = 'no-shared-work'
        post(june, { sessions: ['guest'] }, { macs: 'all' })
        await net.round(3)
        expect(net.typed.get('guest')).toHaveLength(1)
    })

    test('what arrives is checked, and only the Mac a notice came from can change it', () => {
        const good = { origin: { id: 'id-june', name: 'june' }, recipients: ['book'], text: 'hello', target: { all: true }, until: null, createdAt: 5, updatedAt: 5, reached: [] }
        for (const bad of [{ ...good, text: '' }, { ...good, text: 'x'.repeat(2001) }, { ...good, until: 'soon' }, { ...good, target: {} }, { ...good, target: { folders: ['Team'] } }, { ...good, target: { roles: ['boss'] } }, { ...good, origin: { id: '../x', name: 'x' } }, { ...good, origin: undefined }, { ...good, updatedAt: 'now' }, { ...good, reached: 'b1' }]) {
            expect(() => book.service.receiveNotice('n1', bad as never), JSON.stringify(bad).slice(0, 80)).toThrow()
        }
        expect(() => book.service.receiveNotice('a/b', good)).toThrow()
        expect(book.store.list()).toEqual([])
        book.service.receiveNotice('n1', good)
        expect(() => book.service.receiveNotice('n1', { ...good, origin: { id: 'id-mini', name: 'mini' }, updatedAt: 9 })).toThrow(/another Mac/)
        book.service.receiveNotice('n1', { origin: { id: 'id-mini', name: 'mini' }, removed: true })
        expect(book.store.get('n1')!.text).toBe('hello')
        // an older version arriving late changes nothing
        book.service.receiveNotice('n1', { ...good, text: 'newer', updatedAt: 9 })
        book.service.receiveNotice('n1', good)
        expect(book.store.get('n1')!.text).toBe('newer')
        // a notice made here is nobody else's to change
        const own = post(book)
        expect(() => book.service.receiveNotice(own, { ...good, updatedAt: 9e12 })).toThrow(/another Mac/)
    })

    test('a notice from before this change behaves as it did', async () => {
        june.store.create({ text: 'old', target: { all: true }, until: null, client: 'app' })
        await net.round(2)
        expect(net.calls).toEqual([])
        expect(net.counts()).toEqual({ b1: 1, b2: 1, j1: 1, m1: 1 })
    })
})
