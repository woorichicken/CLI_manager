import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { BotService, botHomeWorkspaceFinder, botItemCounter, botSessionsIn, realPlace, type BotServiceDeps, type BotSessionInfo } from '../../src/main/BotService'
import { STAGING_MARK } from '../../src/main/botHomes'
import { ChecklistStore } from '../../src/main/ChecklistStore'
import { NoticeStore, type NoticeSessionInfo } from '../../src/main/NoticeStore'
import { NoticeDelivery } from '../../src/main/NoticeDelivery'
import type { NoticeAttempt } from '../../src/main/ConversationService'
import type { Checklist, ChecklistItem } from '../../src/shared/types'

/**
 * T619 — store reads (perf-1218): a bot list reads the settings, the workspaces and the checklists once whatever the
 * number of bots, and gives what the per-bot reads gave; a notice's seen sessions are one read and one write; a
 * delivery pass that types nothing reads the sessions and the notices once — a new session is still reached on
 * the pass that first sees it, and a line is typed once.
 */

const tempDirs: string[] = []
function tempDir(): string {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t619-')))
    tempDirs.push(dir)
    return dir
}
test.afterAll(() => {
    for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function countingStore(initial: Record<string, unknown>) {
    const data: Record<string, unknown> = JSON.parse(JSON.stringify(initial))
    const reads: Record<string, number> = {}
    let writes = 0
    return {
        data,
        reads,
        total: () => Object.values(reads).reduce((a, b) => a + b, 0),
        writes: () => writes,
        reset: () => {
            for (const key of Object.keys(reads)) delete reads[key]
            writes = 0
        },
        get: (key: string) => {
            reads[key] = (reads[key] ?? 0) + 1
            return data[key] === undefined ? undefined : JSON.parse(JSON.stringify(data[key]))
        },
        set: (key: string, value: unknown) => {
            writes += 1
            data[key] = JSON.parse(JSON.stringify(value))
        }
    }
}

type Store = ReturnType<typeof countingStore>

function addBot(root: string, name: string): void {
    fs.mkdirSync(path.join(root, name))
    fs.writeFileSync(path.join(root, name, 'SOUL.md'), 'synthetic')
    fs.writeFileSync(path.join(root, name, 'MEMORY.md'), '- 2026-12-18 synthetic\n')
}

interface Fixture {
    linkedRoot: string
    store: Store
}

/** Bots ops0..ops(n-1) under a root reached through a link, with the cases a list has to tell apart. */
function fixture(bots: number): Fixture {
    const base = tempDir()
    const realRoot = path.join(base, 'bots-real')
    fs.mkdirSync(realRoot)
    const linkedRoot = path.join(base, 'bots')
    fs.symlinkSync(realRoot, linkedRoot)
    for (let i = 0; i < bots; i++) addBot(realRoot, `ops${i}`)
    const outside = path.join(base, 'outside-bot')
    fs.mkdirSync(outside)
    fs.writeFileSync(path.join(outside, 'SOUL.md'), 'synthetic')
    fs.symlinkSync(outside, path.join(realRoot, 'linked'))
    fs.mkdirSync(path.join(realRoot, 'halfway'))
    fs.writeFileSync(path.join(realRoot, 'halfway', STAGING_MARK), 'synthetic mark')
    fs.writeFileSync(path.join(realRoot, 'halfway', 'notes.txt'), 'a person’s file')

    const other = (i: number) => {
        const dir = path.join(base, `ws-${i}`)
        fs.mkdirSync(dir)
        return { id: `w${i}`, name: `w${i}`, path: dir, sessions: [{ id: `s${i}`, name: `s${i}` }] }
    }
    const workspaces: unknown[] = Array.from({ length: 40 }, (_, i) => other(i))
    workspaces.unshift(
        { id: 'home0', name: 'ops0', path: path.join(linkedRoot, 'ops0'), sessions: [{ id: 'own0', name: 'ops0', bot: 'ops0' }, { id: 'own0b', name: 'ops0 again', bot: 'ops0' }] },
        { id: 'home0real', name: 'ops0 real', path: path.join(realRoot, 'ops0'), sessions: [] },
        { id: 'tree', name: 'tree', path: path.join(base, 'ws-0'), parentWorkspaceId: 'w0', sessions: [{ id: 'treeBot', name: 'tree', bot: 'ops1' }] },
        { id: 'play', name: 'play', path: path.join(realRoot, 'ops2'), isPlayground: true, sessions: [{ id: 'playBot', name: 'play', bot: 'ops2' }] },
        { id: 'stray', name: 'stray', path: path.join(base, 'ws-1'), sessions: [{ id: 'strayBot', name: 'stray', bot: 'ops3' }] }
    )
    const item = (i: number, part: Partial<ChecklistItem>): ChecklistItem => ({ id: `i${i}`, text: `item ${i}`, ...part }) as ChecklistItem
    const items: ChecklistItem[] = []
    for (let i = 0; i < 120; i++) {
        const name = `ops${i % Math.max(bots - 1, 1)}`
        const status = (['planned', 'working', 'needs_you', 'done', 'canceled', 'waiting'] as const)[i % 6]
        items.push(item(i, {
            assignee: { kind: 'bot', name },
            status,
            ...(status === 'needs_you' ? { ask: { text: 'which?' } } : {}),
            ...(status === 'done' ? { doneAt: 1 } : {})
        } as Partial<ChecklistItem>))
    }
    items.push(item(500, { assignee: { kind: 'session', id: 'own0' }, status: 'working' } as Partial<ChecklistItem>))
    items.push(item(501, {}))
    const checklists: Checklist[] = [{ id: 'list', title: 'list', items, createdAt: 1, updatedAt: 1, client: 'app' } as unknown as Checklist]
    const store = countingStore({ settings: { botsFolder: linkedRoot }, workspaces, checklists, padding: 'x'.repeat(4096) })
    return { linkedRoot, store }
}

/**
 * index.ts's bot deps over this store: with the per-list reads (`listing`), or — `withListing` false — the per-bot
 * deps index.ts had at 071c31d6, written out as they were.
 */
function botDeps(store: Store, withListing: boolean, assigned: Array<[string, string | null]>): BotServiceDeps {
    type W = Parameters<typeof botSessionsIn<BotSessionInfo>>[0]
    const workspaces = () => (store.get('workspaces') as W | undefined) ?? []
    const checklists = new ChecklistStore(store)
    const fail = () => {
        throw new Error('not in a list')
    }
    const perBot: Pick<BotServiceDeps, 'sessions' | 'itemCounts' | 'homeWorkspacePaths'> = withListing
        ? {
            sessions: () => botSessionsIn(workspaces()),
            itemCounts: (name) => botItemCounter(() => checklists.items({ assignee: { kind: 'bot', name }, open: true }))(name),
            homeWorkspacePaths: (home) => botHomeWorkspaceFinder(workspaces())(home)
        }
        : {
            sessions: () => workspaces().flatMap((w) =>
                (w.sessions ?? []).map((s) => (w.parentWorkspaceId || w.isPlayground ? s : { ...s, workspacePath: w.path }))),
            itemCounts: (name) => {
                const open = checklists.items({ assignee: { kind: 'bot', name }, open: true })
                return { open: open.length, needsYou: open.filter(({ item }) => item.status === 'needs_you').length }
            },
            homeWorkspacePaths: (home) => {
                const place = realPlace(home)
                return workspaces().filter((w) => !w.parentWorkspaceId && !w.isPlayground && realPlace(w.path) === place).map((w) => w.path)
            }
        }
    return {
        root: () => (store.get('settings') as { botsFolder: string }).botsFolder,
        ...perBot,
        ...(withListing
            ? {
                listing: () => {
                    const all = workspaces()
                    return { sessions: botSessionsIn(all), itemCounts: botItemCounter(() => checklists.items({ open: true })), homeWorkspacePaths: botHomeWorkspaceFinder(all) }
                }
            }
            : {}),
        send: fail,
        open: fail,
        resumeCommand: fail,
        assign: (sessionId, bot) => void assigned.push([sessionId, bot]),
        exited: () => false,
        close: fail
    }
}

test.describe('T619 a bot list reads the store once per key', () => {
    test('no bots: no checklist read', () => {
        const { store } = fixture(0)
        const assignedOld: Array<[string, string | null]> = []
        const old = new BotService(botDeps(store, false, assignedOld))
        const shared = new BotService(botDeps(store, true, []))
        store.reset()
        const before = old.list()
        const oldReads = { ...store.reads }
        store.reset()
        const after = shared.list()
        expect(after).toStrictEqual(before)
        expect(after.bots).toEqual([])
        expect(store.reads).toEqual({ settings: 1, workspaces: 1 })
        expect(oldReads.checklists).toBeUndefined()
    })

    for (const bots of [1, 10, 20]) {
        test(`${bots} bot${bots === 1 ? '' : 's'}: the same list, three reads`, async () => {
            const { store, linkedRoot } = fixture(bots)
            const assignedOld: Array<[string, string | null]> = []
            const assignedNew: Array<[string, string | null]> = []
            const old = new BotService(botDeps(store, false, assignedOld))
            const shared = new BotService(botDeps(store, true, assignedNew))

            store.reset()
            const before = old.list()
            const oldReads = store.total()
            store.reset()
            const after = shared.list()
            const newReads = { ...store.reads }

            expect(after).toStrictEqual(before)
            expect(after.root).toBe(linkedRoot)
            expect(after.bots.map((b) => b.name)).toEqual(Array.from({ length: bots }, (_, i) => `ops${i}`).sort())
            expect(after.incomplete.map((h) => h.name)).toEqual(['halfway'])
            const ops0 = after.bots.find((b) => b.name === 'ops0')!
            expect(ops0.sessionId).toBe('own0')
            expect(ops0.homeWorkspacePaths).toEqual([path.join(linkedRoot, 'ops0'), path.join(fs.realpathSync(linkedRoot), 'ops0')])
            if (bots > 3) {
                expect(after.bots.find((b) => b.name === 'ops1')!.sessionId).toBeNull()
                expect(after.bots.find((b) => b.name === 'ops2')!.sessionId).toBeNull()
                expect(after.bots.find((b) => b.name === 'ops3')!.sessionId).toBeNull()
                expect(after.bots.find((b) => b.name === `ops${bots - 1}`)!.openItems).toBe(0)
            }

            expect(after.bots.some((b) => b.needsYou > 0)).toBe(true)
            expect(newReads).toEqual({ settings: 1, workspaces: 1, checklists: 1 })
            if (bots === 10) expect(oldReads).toBeGreaterThan(20)

            await new Promise((resolve) => setTimeout(resolve, 20))
            const strays = [['strayBot', null], ['treeBot', null], ['playBot', null]]
            expect(assignedNew.sort()).toEqual(assignedOld.sort())
            expect(assignedNew.sort()).toEqual(strays.sort())
        })
    }

    test('one bot read alone reads now: a home made after a list shows at once', () => {
        const { store, linkedRoot } = fixture(2)
        const service = new BotService(botDeps(store, true, []))
        expect(service.list().bots.map((b) => b.name)).toEqual(['ops0', 'ops1'])
        addBot(fs.realpathSync(linkedRoot), 'late')
        const workspaces = store.data.workspaces as Array<{ sessions: unknown[]; path: string }>
        workspaces.push({ id: 'lateHome', name: 'late', path: path.join(linkedRoot, 'late'), sessions: [{ id: 'lateOwn', name: 'late', bot: 'late' }] } as never)
        const view = service.view('late')
        expect(view.sessionId).toBe('lateOwn')
        expect(view.homeWorkspacePaths).toEqual([path.join(linkedRoot, 'late')])
    })
})

function sessions(n: number, prefix = 's'): NoticeSessionInfo[] {
    return Array.from({ length: n }, (_, i) => ({ id: `${prefix}${i}`, name: `${prefix}${i}`, workspaceName: 'w', agent: true }))
}

/** The notices are kept in memory (0034 slice 2): read from the config file when the store starts, never on a pass. */
test.describe('T619 notices are not read from the config file on a pass', () => {
    test('40 new sessions: no read, one write, one change; again nothing written', () => {
        const store = countingStore({})
        let changes = 0
        const notices = new NoticeStore(store, () => void (changes += 1))
        const notice = notices.create({ text: 'use the work account', target: { all: true }, until: null, client: 'app' })!
        store.reset()
        changes = 0
        const ids = sessions(40).map((s) => s.id)
        notices.noteSeen(notice.id, ids, 500)
        expect(store.reads.notices ?? 0).toBe(0)
        expect(store.writes()).toBe(1)
        expect(changes).toBe(1)
        store.reset()
        notices.noteSeen(notice.id, ids, 900)
        expect(store.reads.notices ?? 0).toBe(0)
        expect(store.writes()).toBe(0)
        expect(changes).toBe(1)
        expect(Object.values(notices.get(notice.id)!.sessions).every((r) => r.seenAt === 500)).toBe(true)
    })

    test('20 seen and 20 new: the seen keep their time, the new get theirs', () => {
        const notices = new NoticeStore(countingStore({}))
        const notice = notices.create({ text: 'x', target: { all: true }, until: null, client: 'app' })!
        notices.noteSeen(notice.id, sessions(20, 'old').map((s) => s.id), 100)
        notices.noteSent(notice.id, 'old0', 150)
        notices.noteSeen(notice.id, [...sessions(20, 'old'), ...sessions(20, 'new')].map((s) => s.id), 200)
        const records = notices.get(notice.id)!.sessions
        expect(records.old0).toEqual({ seenAt: 100, sentAt: 150 })
        expect(records.old1).toEqual({ seenAt: 100 })
        expect(records.new19).toEqual({ seenAt: 200 })
        expect(Object.keys(records)).toHaveLength(40)
    })

    test('a waiting reason that did not change is no read and no write', () => {
        const store = countingStore({})
        const notices = new NoticeStore(store)
        const notice = notices.create({ text: 'x', target: { all: true }, until: null, client: 'app' })!
        notices.noteWaiting(notice.id, 's1', 'working', 100)
        store.reset()
        notices.noteWaiting(notice.id, 's1', 'working', 200)
        expect(store.reads.notices ?? 0).toBe(0)
        expect(store.writes()).toBe(0)
        notices.noteWaiting(notice.id, 's1', 'awaiting_input', 300)
        expect(notices.get(notice.id)!.sessions.s1.pending).toEqual({ reason: 'awaiting_input', since: 300 })
        notices.release(notice.id, { to: ['s1'] }, 400)
        notices.noteReleaseWaiting(notice.id, 's1', 'working', 500)
        store.reset()
        notices.noteReleaseWaiting(notice.id, 's1', 'working', 600)
        expect(store.writes()).toBe(0)
        expect(notices.get(notice.id)!.sessions.s1.release).toEqual({ pending: { reason: 'working', since: 500 } })
    })

    test('a pass with nothing to type: the notices are not read, the sessions once, no typing, no write; a session opened later is typed on the next pass', async () => {
        const store = countingStore({})
        const notices = new NoticeStore(store)
        const notice = notices.create({ text: 'use the work account', target: { all: true }, until: null, client: 'app' })!
        const open = sessions(40)
        for (const s of open) notices.noteSent(notice.id, s.id, 10)
        let sessionReads = 0
        const typed: string[] = []
        const delivery = new NoticeDelivery({
            store: notices,
            sessions: () => {
                sessionReads += 1
                return open.slice()
            },
            attempt: async (sessionId): Promise<NoticeAttempt> => {
                typed.push(sessionId)
                return { status: 'sent' }
            }
        })
        store.reset()
        expect(await delivery.tick()).toBe(0)
        expect({ notices: store.reads.notices ?? 0, sessions: sessionReads, writes: store.writes(), typed: typed.length }).toEqual({ notices: 0, sessions: 1, writes: 0, typed: 0 })

        open.push({ id: 'late', name: 'late', workspaceName: 'w', agent: true })
        expect(await delivery.tick()).toBe(1)
        expect(typed).toEqual(['late'])
        expect(notices.get(notice.id)!.sessions.late.sentAt).toBeGreaterThan(0)
        expect(await delivery.tick()).toBe(0)
        expect(typed).toEqual(['late'])
    })

    test('on its timer: a pass with nothing to type does not read the notices; a typed release line stops the timer', async () => {
        const store = countingStore({})
        const notices = new NoticeStore(store)
        const notice = notices.create({ text: 'x', target: { all: true }, until: null, client: 'app' })!
        const open = sessions(5)
        for (const s of open) notices.noteSent(notice.id, s.id, 10)
        let passes = 0
        let typed = 0
        const delivery = new NoticeDelivery({
            store: notices,
            sessions: () => {
                passes += 1
                return open
            },
            attempt: async (): Promise<NoticeAttempt> => {
                typed += 1
                return { status: 'sent' }
            },
            tickMs: 15
        })
        store.reset()
        delivery.poke()
        await expect.poll(() => passes).toBeGreaterThan(2)
        delivery.stop()
        expect(store.reads.notices ?? 0).toBe(0)
        expect(typed).toBe(0)

        const released = new NoticeDelivery({
            store: notices,
            sessions: () => {
                passes += 1
                return open
            },
            attempt: async (): Promise<NoticeAttempt> => {
                typed += 1
                return { status: 'sent' }
            },
            tickMs: 15
        })
        notices.release(notice.id, { to: ['s1'] })
        passes = 0
        released.poke()
        await expect.poll(() => typed).toBe(1)
        await new Promise((resolve) => setTimeout(resolve, 60))
        released.stop()
        expect(typed).toBe(1)
        expect(passes).toBe(1)
        expect(notices.get(notice.id)!.sessions.s1.release?.sentAt).toBeGreaterThan(0)
    })
})
