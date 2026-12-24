import { test, expect } from '@playwright/test'
import { SessionRelations, SESSION_RELATIONS_KEY, BOT_SESSION_RELATIONS_KEY, AWAY_SESSION_RELATIONS_KEY, localBotKey } from '../../src/main/SessionRelations'
import { HostSessions } from '../../src/main/HostSessions'
import { splitTreeRelations } from '../../src/renderer/src/utils/relatedSessions'
import type { PtyDaemonTerminalInfo } from '../../src/main/ptyDaemon/protocol'
import type { SessionRelation, TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T1131 — a session of another Mac hung under a bot of this Mac. While the bot's session was closed (its children
 * kept for it) the other Mac's terminal host restarted, and when the bot was opened again the child stayed a root
 * forever — the hand-made pair was gone with no notice (fb, 2026-12-24). Two orders reproduced it: the bot sleeps
 * before the restart (A), and the bot is opened again while the child is still missing (B). The kept-for-the-bot
 * pairs (`parked`) and the away-waiting pairs (`awaySessionRelations`, decision 0020 2026-12-22) did not know each
 * other: `forget`/`releaseBot` read a missing child as closed, and `noteBotSession` dropped a child that was away.
 *
 * On the code before this change 15 of the 25 fail — everything but the control, the three 14-day guards, the two
 * closed-here guards, the pair removed before anything, the loop guard, the hand-added-parent guard and the
 * vanish-prune guard: the child never comes back under the bot, or what is kept for it is dropped. Real
 * `SessionRelations` + `HostSessions` (T836's harness), no Electron.
 */
const KEY = localBotKey('june')
const XKEY = 'h-mini/cli'

interface World {
    pairs: SessionRelations
    present(): Set<string>
    close(id: string): void
    openBot(id: string, key?: string): void
    note(id: string, key: string, at?: number): void
    look(...ids: string[]): Promise<void>
    restart(): void
    vanish(id: string): void
    show(id: string): void
    unend(id: string): void
    shown(): string[]
    all(): SessionRelation[]
    away(): { sessions: Record<string, { since: number; bot?: true; key?: string }>; pairs: SessionRelation[] }
    parked(key: string): string[]
    treeParentOf(id: string): string | undefined
}

function world(local: string[] = [], relations: SessionRelation[] = []): World {
    const data: Record<string, unknown> = {
        workspaces: [{ id: 'w', name: 'w', path: '/', sessions: local.map((id) => ({ id, name: id, cwd: '/', type: 'regular' })) }],
        [SESSION_RELATIONS_KEY]: relations
    }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = JSON.parse(JSON.stringify(value)) } }
    const holder = { pairs: new SessionRelations(store) }
    const sessions = (): TerminalSession[] => (data.workspaces as Workspace[])[0].sessions
    const setSessions = (next: TerminalSession[]): void => { data.workspaces = [{ ...(data.workspaces as Workspace[])[0], sessions: next }] }
    const present = (): Set<string> => new Set(sessions().map((s) => s.id))
    const close = (id: string): void => {
        holder.pairs.forget(id, { present: present() })
        setSessions(sessions().filter((s) => s.id !== id))
    }
    let live: PtyDaemonTerminalInfo[] = []
    const looker = new HostSessions({
        store, close,
        hosts: () => [{ target: 'mini', hostId: 'h', name: 'Mini' }],
        list: async () => live,
        open: async (i) => setSessions([...sessions(), { id: i.id, name: i.id, cwd: '/', type: 'regular', remote: { host: 'mini', via: 'daemon', hostOwned: true } } as TerminalSession]),
        setRelationsAside: (id) => holder.pairs.setAside(id, present()),
        bringRelationsBack: () => holder.pairs.bringBack(present())
    })
    const pty = (id: string): PtyDaemonTerminalInfo => ({ id, pid: 1, cols: 80, rows: 24, exited: null, gen: 'g', hostOwn: true, meta: { name: id } } as PtyDaemonTerminalInfo)
    const w: World = {
        get pairs() { return holder.pairs },
        present, close,
        openBot: (id, key = KEY) => {
            if (!sessions().some((s) => s.id === id)) setSessions([...sessions(), { id, name: 'june', cwd: '/', type: 'regular', bot: 'june' } as TerminalSession])
            holder.pairs.noteBotSession(id, key, present())
        },
        note: (id, key, at) => holder.pairs.noteBotSession(id, key, present(), at),
        look: async (...ids) => { live = ids.map(pty); await looker.tick() },
        restart: () => { holder.pairs = new SessionRelations(store); holder.pairs.prune(present()) },
        vanish: (id) => setSessions(sessions().filter((s) => s.id !== id)),
        show: (id) => setSessions([...sessions(), { id, name: id, cwd: '/', type: 'regular' } as TerminalSession]),
        unend: (id) => setSessions([...sessions(), { id, name: id, cwd: '/', type: 'regular', remote: { host: 'mini', via: 'daemon', hostOwned: true } } as TerminalSession]),
        shown: () => holder.pairs.list().map((r) => `${r.from}>${r.to}@${r.at}`).sort(),
        all: () => (data[SESSION_RELATIONS_KEY] as SessionRelation[]) ?? [],
        away: () => (data[AWAY_SESSION_RELATIONS_KEY] as ReturnType<World['away']>) ?? { sessions: {}, pairs: [] },
        parked: (key) => holder.pairs.parkedFor(key).map((p) => p.to),
        treeParentOf: (id) => splitTreeRelations(holder.pairs.list(), () => true).tree.find((r) => r.to === id)?.from
    }
    return w
}

/** bot1 open here, `kid` shown on the other Mac, the pair made by hand. */
async function start(local: string[] = []): Promise<World> {
    const w = world(local)
    w.openBot('bot1')
    await w.look('kid')
    w.pairs.add('bot1', 'kid', 100)
    expect(w.shown()).toEqual(['bot1>kid@100'])
    return w
}

const DAY = 24 * 60 * 60 * 1000
function plusDays(days: number, body: () => void | Promise<void>): () => Promise<void> {
    return async () => {
        const now = Date.now
        try {
            Date.now = () => now() + days * DAY
            await body()
        } finally {
            Date.now = now
        }
    }
}

test.describe('T1131 a bot keeps its children while another Mac restarts', () => {
    test('control: the bot sleeps and wakes with nothing happening on the other Mac', async () => {
        const w = await start()
        w.close('bot1')
        w.openBot('bot2')
        expect(w.shown()).toEqual(['bot2>kid@100'])
    })

    test('A: the bot sleeps, the other Mac restarts, the bot wakes: the child is under it again', async () => {
        const w = await start()
        w.close('bot1')
        await w.look()
        await w.look('kid')
        w.openBot('bot2')
        expect(w.shown()).toEqual(['bot2>kid@100'])
        expect(w.away()).toEqual({ sessions: {}, pairs: [] })
        expect(w.parked(KEY)).toEqual([])
    })

    test('B: the other Mac is restarting while the bot is opened again: the child comes back under it', async () => {
        const w = await start()
        await w.look()
        w.close('bot1')
        w.openBot('bot2')
        await w.look('kid')
        expect(w.shown()).toEqual(['bot2>kid@100'])
        expect(w.away()).toEqual({ sessions: {}, pairs: [] })
        expect(w.parked(KEY)).toEqual([])
    })

    test('A with this app restarting while the child is away', async () => {
        const w = await start()
        w.close('bot1')
        await w.look()
        w.restart()
        expect(w.parked(KEY)).toEqual(['kid'])
        await w.look('kid')
        w.openBot('bot2')
        expect(w.shown()).toEqual(['bot2>kid@100'])
    })

    test('B, then the bot closes and opens a third time while the child is still away: under bot3 only', async () => {
        const w = await start()
        await w.look()
        w.close('bot1')
        w.openBot('bot2')
        expect(w.shown()).toEqual([])
        w.close('bot2')
        w.openBot('bot3')
        const waiting = w.away().pairs.map((r) => `${r.from}>${r.to}`)
        expect(waiting).toEqual(['bot3>kid'])
        await w.look('kid')
        expect(w.shown()).toEqual(['bot3>kid@100'])
        expect(w.away()).toEqual({ sessions: {}, pairs: [] })
        expect(w.parked(KEY)).toEqual([])
    })

    for (const order of ['bot first', 'child first'] as const) {
        test(`bot and child both on the other Mac, both leave (${order}), the bot returns with a new id first: the child comes back under it`, async () => {
            const w = world()
            await w.look('xb', 'kid')
            w.note('xb', XKEY, 50)
            w.pairs.add('xb', 'kid', 100)
            if (order === 'bot first') {
                await w.look('kid')
                await w.look()
            } else {
                await w.look('xb')
                await w.look()
            }
            await w.look('xb2')
            w.note('xb2', XKEY, 60)
            await w.look('xb2', 'kid')
            expect(w.shown()).toEqual(['xb2>kid@100'])
        })
    }

    test('two sessions of one bot, the child away: the old one closing puts the child under the other', async () => {
        const w = await start()
        w.openBot('bot2')
        await w.look()
        w.close('bot1')
        await w.look('kid')
        expect(w.shown()).toEqual(['bot2>kid@100'])
    })

    test('two sessions of one bot, the child away: the old one set aside puts the child under the other', async () => {
        const w = await start()
        w.openBot('bot2')
        await w.look()
        w.pairs.setAside('bot1', w.present())
        w.vanish('bot1')
        await w.look('kid')
        expect(w.shown()).toEqual(['bot2>kid@100'])
    })

    test('a session of the other Mac that is itself a bot\'s, kept under a sleeping bot here, restarts: back under the bot here', async () => {
        const w = world()
        w.openBot('bot1')
        await w.look('rk')
        w.note('rk', XKEY, 50)
        w.pairs.add('bot1', 'rk', 100)
        w.close('bot1')
        expect(w.parked(KEY)).toEqual(['rk'])
        await w.look()
        expect(w.parked(KEY)).toEqual(['rk'])
        expect(w.away().sessions.rk).toMatchObject({ bot: true, key: XKEY })
        await w.look('rk')
        w.openBot('bot2')
        expect(w.shown()).toEqual(['bot2>rk@100'])
    })

    test('ending with Undo: the child set aside and gone from the list, the bot wakes, Undo puts it back under it', async () => {
        const w = await start()
        w.close('bot1')
        w.pairs.setAside('kid', w.present())
        w.vanish('kid')
        w.openBot('bot2')
        expect(w.shown()).toEqual([])
        w.unend('kid')
        w.pairs.bringBack(w.present())
        expect(w.shown()).toEqual(['bot2>kid@100'])
    })

    test('ending without Undo: back, bringBack, then really closed — nothing is left', async () => {
        const w = await start()
        w.close('bot1')
        w.pairs.setAside('kid', w.present())
        w.vanish('kid')
        w.openBot('bot2')
        w.unend('kid')
        w.pairs.bringBack(w.present())
        expect(w.shown()).toEqual(['bot2>kid@100'])
        w.close('kid')
        expect(w.shown()).toEqual([])
        expect(w.away()).toEqual({ sessions: {}, pairs: [] })
        expect(w.parked(KEY)).toEqual([])
    })
})

test.describe('T1131 over-fix guards', () => {
    test('the child never comes back, form A: past 14 days nothing is kept, and listed again it is not attached', async () => {
        const w = await start()
        w.close('bot1')
        await w.look()
        await plusDays(15, async () => {
            await w.look('kid')
        })()
        w.openBot('bot2')
        expect(w.shown()).toEqual([])
        expect(w.away()).toEqual({ sessions: {}, pairs: [] })
        expect(w.parked(KEY)).toEqual([])
        await w.look()
        await w.look('kid')
        expect(w.shown()).toEqual([])
    })

    test('the child never comes back, form B: past 14 days nothing is kept, and listed again it is not attached', async () => {
        const w = await start()
        await w.look()
        w.close('bot1')
        w.openBot('bot2')
        await plusDays(15, async () => {
            await w.look()
        })()
        expect(w.away()).toEqual({ sessions: {}, pairs: [] })
        expect(w.parked(KEY)).toEqual([])
        await w.look('kid')
        expect(w.shown()).toEqual([])
    })

    test('the child never comes back, this app restarting at start past 14 days: prune drops what is kept', async () => {
        const w = await start()
        w.close('bot1')
        await w.look()
        await plusDays(15, async () => {
            w.restart()
        })()
        expect(w.parked(KEY)).toEqual([])
        w.openBot('bot2')
        await w.look('kid')
        expect(w.shown()).toEqual([])
    })

    test('the child closed here while the bot sleeps: not attached to the next session', async () => {
        const w = await start()
        w.close('bot1')
        w.close('kid')
        expect(w.parked(KEY)).toEqual([])
        w.openBot('bot2')
        expect(w.shown()).toEqual([])
    })

    test('the child closed here after it went away and came back: not attached to the next session', async () => {
        const w = await start()
        w.close('bot1')
        await w.look()
        await w.look('kid')
        w.close('kid')
        expect(w.parked(KEY)).toEqual([])
        w.openBot('bot2')
        expect(w.shown()).toEqual([])
    })

    test('a pair the person removed while live stays removed over a restart of the other Mac, the mark still stored', async () => {
        const w = await start()
        w.pairs.remove('bot1', 'kid')
        expect(w.shown()).toEqual([])
        await w.look()
        await w.look('kid')
        expect(w.shown()).toEqual([])
        const mark = w.all().find((r) => r.from === 'bot1' && r.to === 'kid')
        expect(mark).toMatchObject({ dismissed: true })
    })

    test('a pair removed after coming back the B way stays removed over another restart, the mark still stored', async () => {
        const w = await start()
        await w.look()
        w.close('bot1')
        w.openBot('bot2')
        await w.look('kid')
        expect(w.shown()).toEqual(['bot2>kid@100'])
        w.pairs.remove('bot2', 'kid')
        await w.look()
        await w.look('kid')
        expect(w.shown()).toEqual([])
        const mark = w.all().find((r) => r.from === 'bot2' && r.to === 'kid')
        expect(mark).toMatchObject({ dismissed: true })
    })

    test('two bots: X>kid removed, X away, june takes the child back, X returns — X>kid still dismissed', async () => {
        const w = world()
        w.openBot('bot1')
        await w.look('X', 'kid')
        w.note('X', XKEY, 50)
        w.pairs.add('bot1', 'kid', 100)
        w.pairs.add('X', 'kid', 200)
        w.pairs.remove('X', 'kid')
        await w.look('kid')
        w.close('bot1')
        w.openBot('bot2')
        expect(w.shown()).toEqual(['bot2>kid@100'])
        await w.look('X', 'kid')
        expect(w.shown()).toEqual(['bot2>kid@100'])
        const mark = w.all().find((r) => r.from === 'X' && r.to === 'kid')
        expect(mark).toMatchObject({ dismissed: true })
    })

    test('two bots: child and X both away, X>kid live — june waking does not lose X>kid', async () => {
        const w = world()
        w.openBot('bot1')
        await w.look('X', 'kid')
        w.note('X', XKEY, 50)
        w.pairs.add('X', 'kid', 200)
        w.pairs.add('bot1', 'kid', 300)
        w.close('bot1')
        await w.look()
        w.openBot('bot2')
        expect(w.away().pairs.some((r) => r.from === 'X' && r.to === 'kid')).toBe(true)
        await w.look('X', 'kid')
        expect(w.shown()).toEqual(['X>kid@200', 'bot2>kid@300'])
    })

    test('the child away above the session the bot\'s new one hangs under: no loop pair, also after it comes back', async () => {
        const w = world(['top'])
        w.openBot('bot1')
        await w.look('kid')
        w.pairs.add('bot1', 'kid', 100)
        w.close('bot1')
        w.pairs.add('kid', 'top', 300)
        await w.look()
        w.show('bot2')
        w.pairs.add('top', 'bot2', 400)
        w.note('bot2', KEY)
        expect(w.away().pairs.filter((r) => r.from === 'bot2')).toEqual([])
        await w.look('kid')
        expect(w.shown()).toEqual(['kid>top@300', 'top>bot2@400'])
    })

    test('a newer hand-added parent the person gave the child while the bot slept still wins after the wake', async () => {
        const w = world(['other'])
        w.openBot('bot1')
        await w.look('kid')
        w.pairs.add('bot1', 'kid', 100)
        w.close('bot1')
        w.pairs.add('other', 'kid', 200)
        await w.look()
        await w.look('kid')
        w.openBot('bot2')
        expect(w.treeParentOf('kid')).toBe('other')
    })

    test('the pair cap: an away session with 501 pairs and a parked-only away child both survive', async () => {
        const locals = Array.from({ length: 501 }, (_, i) => `c${i}`)
        const seeded: SessionRelation[] = locals.map((id, i) => ({ from: 'hub', to: id, kind: 'opened', at: i }))
        const w = world(locals, seeded)
        w.openBot('bot1')
        await w.look('hub', 'kid')
        w.pairs.add('bot1', 'kid', 1000)
        w.close('bot1')
        w.pairs.setAside('kid', w.present())
        w.vanish('kid')
        w.pairs.setAside('hub', w.present())
        w.vanish('hub')
        expect(Object.keys(w.away().sessions).sort()).toEqual(['hub', 'kid'])
        expect(w.away().pairs).toHaveLength(501)
        expect(w.parked(KEY)).toEqual(['kid'])
    })

    test('a child that vanished without closing is still dropped by prune', async () => {
        const w = await start()
        w.close('bot1')
        w.vanish('kid')
        w.restart()
        expect(w.parked(KEY)).toEqual([])
    })
})
