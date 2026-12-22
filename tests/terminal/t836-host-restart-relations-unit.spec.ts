import { test, expect } from '@playwright/test'
import { SessionRelations, SESSION_RELATIONS_KEY } from '../../src/main/SessionRelations'
import { HostSessions } from '../../src/main/HostSessions'
import { ForeignSessions } from '../../src/main/ForeignSessions'
import type { PtyDaemonTerminalInfo } from '../../src/main/ptyDaemon/protocol'
import type { SessionRelation, TerminalSession, Workspace } from '../../src/shared/types'

/**
 * T836 — fb-1222: another Mac's terminal host restarted, its sessions left this Mac's list and came back under the
 * same ids, and what they hung under did not come back until this app restarted (june 2026-12-22 16:00 → 16:33).
 * The app's own close path (`forget`) runs on every drop here, as ControlApiService.closeSession does.
 */

type Mode = 'host' | 'foreign'

/** `waits: false` leaves the drop to `forget` alone, as 1.58.0 did. */
function world(mode: Mode, local: string[], relations: SessionRelation[], waits = true) {
    const data: Record<string, unknown> = {
        workspaces: [{ id: 'w', name: 'w', path: '/', sessions: local.map((id) => ({ id, name: id, cwd: '/', type: 'regular' })) }],
        [SESSION_RELATIONS_KEY]: relations,
        sessionsFromOtherMacs: { enabled: true, dismissed: [] }
    }
    const store = { get: (key: string) => data[key], set: (key: string, value: unknown) => { data[key] = JSON.parse(JSON.stringify(value)) } }
    const pairs = new SessionRelations(store)
    const sessions = (): TerminalSession[] => (data.workspaces as Workspace[])[0].sessions
    const setSessions = (next: TerminalSession[]): void => { data.workspaces = [{ ...(data.workspaces as Workspace[])[0], sessions: next }] }
    const present = (): Set<string> => new Set(sessions().map((s) => s.id))
    let live: PtyDaemonTerminalInfo[] | null = []
    const shared = {
        store,
        close: (id: string) => {
            setSessions(sessions().filter((s) => s.id !== id))
            pairs.forget(id, { present: present() })
        },
        relateOpener: (opener: string, id: string) => { pairs.recordOpenedElsewhere(opener, id, data.workspaces as Workspace[], 9999) },
        ...(waits ? { setRelationsAside: (id: string) => pairs.setAside(id, present()), bringRelationsBack: () => pairs.bringBack(present()) } : {})
    }
    const show = (id: string, extra: Partial<TerminalSession>): void => setSessions([...sessions(), { id, name: id, cwd: '/', type: 'regular', ...extra }])
    const make = () => mode === 'host'
        ? new HostSessions({ ...shared, hosts: () => [{ target: 'mini', hostId: 'h', name: 'Mini' }], list: async () => live, open: async (i) => show(i.id, { remote: { host: 'mini', via: 'daemon', hostOwned: true } }) })
        : new ForeignSessions({ ...shared, list: async () => live, open: async (i) => show(i.id, { fromOtherMac: { from: 'Mini' } } as unknown as Partial<TerminalSession>) })
    let looker = make()
    const pty = (id: string, openedBy?: string): PtyDaemonTerminalInfo => ({
        id, pid: 1, cols: 80, rows: 24, exited: null, gen: 'g',
        ...(mode === 'host' ? { hostOwn: true } : {}),
        meta: { name: id, ...(mode === 'foreign' ? { from: 'Mini' } : {}), ...(openedBy ? { openedBy: { id: openedBy, name: openedBy } } : {}) }
    } as PtyDaemonTerminalInfo)
    return {
        pairs, pty, present,
        look: async (next: PtyDaemonTerminalInfo[] | null) => { live = next; await looker.tick() },
        restartApp: () => { looker = make(); pairs.prune(present()) },
        shown: () => pairs.list().map((r) => `${r.from}>${r.to}@${r.at}`).sort(),
        all: () => (data[SESSION_RELATIONS_KEY] as SessionRelation[])
    }
}

const opened = (from: string, to: string, at: number, extra: Partial<SessionRelation> = {}): SessionRelation => ({ from, to, kind: 'opened', at, ...extra })

for (const mode of ['host', 'foreign'] as const) {
    test.describe(`T836 relations of another Mac's sessions over its restart (${mode})`, () => {
        test('a pair read from the opener comes back, with the time it had', async () => {
            const w = world(mode, ['boss'], [])
            await w.look([w.pty('lead', 'boss'), w.pty('work', 'lead')])
            const before = w.shown()
            expect(before).toEqual(['boss>lead@9999', 'lead>work@9999'])
            await w.look([])
            expect(w.shown()).toEqual([])
            await w.look([w.pty('lead', 'boss'), w.pty('work', 'lead')])
            expect(w.shown()).toEqual(before)
        })

        test('pairs made by hand or by the API come back too; one the person removed stays removed', async () => {
            const w = world(mode, ['boss', 'other'], [])
            await w.look([w.pty('lead'), w.pty('work', 'boss')])
            w.pairs.add('boss', 'lead', 100)
            w.pairs.addFromApi('lead', 'other', 200)
            w.pairs.remove('boss', 'work')
            await w.look([])
            await w.look([w.pty('lead'), w.pty('work', 'boss')])
            expect(w.shown()).toEqual(['boss>lead@100', 'lead>other@200'])
            expect(w.all().find((r) => r.to === 'work')?.dismissed).toBe(true)
        })

        test('while the middle one is away its children hang one up; back, they hang under it again', async () => {
            const w = world(mode, ['boss', 'kid'], [])
            await w.look([w.pty('lead')])
            w.pairs.add('boss', 'lead', 100)
            w.pairs.add('lead', 'kid', 200)
            await w.look([])
            expect(w.shown()).toEqual(['boss>kid@200'])
            await w.look([w.pty('lead')])
            expect(w.shown()).toEqual(['boss>lead@100', 'lead>kid@200'])
        })

        test('they come back one at a time, and over a restart of this app', async () => {
            const w = world(mode, ['boss'], [])
            await w.look([w.pty('lead'), w.pty('work')])
            w.pairs.add('boss', 'lead', 100)
            w.pairs.add('lead', 'work', 200)
            await w.look([w.pty('work')])
            expect(w.shown()).toEqual(['boss>work@200'])
            await w.look([])
            w.restartApp()
            await w.look([w.pty('work')])
            expect(w.shown(), 'the lead is still away').toEqual(['boss>work@200'])
            await w.look([w.pty('work'), w.pty('lead')])
            expect(w.shown()).toEqual(['boss>lead@100', 'lead>work@200'])
        })

        test('a pair the person made meanwhile wins, and no loop is closed', async () => {
            const w = world(mode, ['boss', 'kid'], [])
            await w.look([w.pty('lead')])
            w.pairs.add('lead', 'kid', 200)
            await w.look([])
            w.pairs.add('kid', 'boss', 300)
            await w.look([w.pty('lead')])
            expect(w.shown()).toEqual(['kid>boss@300', 'lead>kid@200'])
        })

        test('a host that does not answer changes nothing', async () => {
            const w = world(mode, ['boss'], [])
            await w.look([w.pty('lead', 'boss')])
            const before = w.shown()
            await w.look(null)
            expect(w.shown()).toEqual(before)
        })
    })
}

/**
 * The person's case (2026-12-22): six MacBook sessions put by hand under the Mini's bot `cli` ended under the bot's own
 * parent, and the children of three bots with nothing above became roots, each time the bot left the list.
 */
test.describe('T836 a bot of another Mac leaves the list and comes back under the same id', () => {
    const KIDS = ['k1', 'k2', 'k3', 'k4', 'k5', 'k6']
    const KEY = 'h-mini/cli'

    /** Five times away and back; `noted`: this Mac has read that the session is the bot's (RemoteBots). */
    async function fiveTimes(options: { boss: boolean; noted: boolean; waits: boolean }): Promise<{ away: string[][]; back: string[][]; first: string[] }> {
        const w = world('host', [...(options.boss ? ['hq'] : []), ...KIDS], [], options.waits)
        const note = (): void => { if (options.noted) w.pairs.noteBotSession('bot', KEY, w.present(), 50) }
        await w.look([w.pty('bot')])
        note()
        if (options.boss) w.pairs.add('hq', 'bot', 10)
        KIDS.forEach((id, i) => w.pairs.add('bot', id, 100 + i))
        const first = w.shown()
        const away: string[][] = []
        const back: string[][] = []
        for (let i = 0; i < 5; i++) {
            await w.look([])
            away.push(w.shown())
            await w.look([w.pty('bot')])
            note()
            await w.look([w.pty('bot')])
            back.push(w.shown())
        }
        return { away, back, first }
    }

    for (const boss of [true, false]) for (const noted of [true, false]) {
        test(`${boss ? 'with a session above it' : 'with nothing above it'}, ${noted ? 'known as a bot' : 'not yet known as a bot'}: its children are under it again, five times over`, async () => {
            const { back, first } = await fiveTimes({ boss, noted, waits: true })
            expect(first).toHaveLength(boss ? 7 : 6)
            for (const shown of back) expect(shown).toEqual(first)
        })
    }

    test('known as a bot, its children never hang under what is above it, not even while it is away', async () => {
        const { away } = await fiveTimes({ boss: true, noted: true, waits: true })
        for (const shown of away) expect(shown).toEqual([])
    })

    test('what 1.58.0 did: the bot\'s own place above was lost, and unknown as a bot its children stayed one up', async () => {
        const known = await fiveTimes({ boss: true, noted: true, waits: false })
        expect(known.back[0]).toEqual(known.first.filter((p) => !p.startsWith('hq>')))
        const unknown = await fiveTimes({ boss: true, noted: false, waits: false })
        expect(unknown.back[4]).toEqual(KIDS.map((id, i) => `hq>${id}@${100 + i}`))
        const rootless = await fiveTimes({ boss: false, noted: false, waits: false })
        expect(rootless.back[4]).toEqual([])
    })
})
