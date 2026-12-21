import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { SessionRelations, SESSION_RELATIONS_KEY, BOT_SESSION_RELATIONS_KEY, localBotKey, type RelationStore } from '../../src/main/SessionRelations'
import { BotService, type BotServiceDeps, type BotSessionInfo } from '../../src/main/BotService'
import { createBotHome } from '../../src/main/botHomes'
import { RemoteBots } from '../../src/main/RemoteBots'
import type { HostSessionsHost } from '../../src/main/HostSessions'
import { remoteBotKey } from '../../src/shared/remoteBots'
import type { SessionRelation } from '../../src/shared/types'

/**
 * T710 — a bot's relations follow the bot (decision 0027, 2026-12-20). A bot's session id changes every time the bot is
 * opened again (a resume, a new conversation). Sessions a person put under it used to float up as roots when it closed
 * (`forget` hands children to the closing session's parent, and a bot's session has none) and never came back.
 *
 * Now `forget` keeps the bot session's tree children for the bot — `bot:<name>` here, `<hostId>/<name>` for a bot on
 * another Mac — and `noteBotSession` puts them back under its next session. A pair the person removed is not brought
 * back, a loop is not made, a child that closed meanwhile is dropped. No Electron: the store is a plain object (T462).
 * Fails on the code before this change: `noteBotSession` does not exist, and the children float up.
 */

class MemoryStore implements RelationStore {
    readonly data: Record<string, unknown> = {}
    get(key: string): unknown {
        return this.data[key]
    }
    set(key: string, value: unknown): void {
        this.data[key] = JSON.parse(JSON.stringify(value))
    }
}

const seeded = (relations: SessionRelation[]): { store: MemoryStore; relations: SessionRelations } => {
    const store = new MemoryStore()
    store.data[SESSION_RELATIONS_KEY] = relations
    return { store, relations: new SessionRelations(store) }
}
const stored = (store: MemoryStore): SessionRelation[] => (store.data[SESSION_RELATIONS_KEY] as SessionRelation[] | undefined) ?? []
const pairs = (store: MemoryStore): string[] => stored(store).map((r) => `${r.from}>${r.to}`).sort()
const ids = (...list: string[]): Set<string> => new Set(list)
const JUNE = localBotKey('june')

test.describe('T710 a bot\'s relations follow the bot (unit)', () => {
    test('closing the bot\'s session keeps its children for the bot, not bridged; its next session gets them back as they were', () => {
        const { store, relations } = seeded([
            { from: 'lead', to: 'bot1', kind: 'opened', at: 50 },
            { from: 'bot1', to: 'c1', kind: 'manual', at: 100 },
            { from: 'bot1', to: 'c2', kind: 'opened', at: 110, source: 'api' },
            { from: 'c1', to: 'g1', kind: 'opened', at: 120 }
        ])
        relations.noteBotSession('bot1', JUNE, ids('lead', 'bot1', 'c1', 'c2', 'g1'), 1)
        relations.forget('bot1', { present: ids('lead', 'bot1', 'c1', 'c2', 'g1') })
        // not under the bot session's parent (the old bridge would have put them under «lead»)
        expect(pairs(store)).toEqual(['c1>g1'])
        expect(relations.parkedFor(JUNE)).toEqual([
            { to: 'c1', kind: 'manual', at: 100 },
            { to: 'c2', kind: 'opened', at: 110, source: 'api' }
        ])
        expect(relations.botKeyOf('bot1')).toBeUndefined()

        // a restart in between: the kept pairs are in the store
        const again = new SessionRelations(store)
        expect(again.noteBotSession('bot2', JUNE, ids('lead', 'bot2', 'c1', 'c2', 'g1'), 2)).toBe(2)
        expect(stored(store).filter((r) => r.from === 'bot2')).toEqual([
            { to: 'c1', kind: 'manual', at: 100, from: 'bot2' },
            { to: 'c2', kind: 'opened', at: 110, source: 'api', from: 'bot2' }
        ])
        expect(again.parkedFor(JUNE)).toEqual([])
        expect(again.botKeyOf('bot2')).toBe(JUNE)
        // noting it again changes nothing and writes nothing
        const before = JSON.stringify(store.data)
        expect(again.noteBotSession('bot2', JUNE, ids('lead', 'bot2', 'c1', 'c2', 'g1'), 3)).toBe(0)
        expect(JSON.stringify(store.data)).toBe(before)
    })

    test('a pair the person removed is not brought back; a child that closed is dropped; no loop is made', () => {
        const { store, relations } = seeded([
            { from: 'bot1', to: 'keep', kind: 'manual', at: 10 },
            { from: 'bot1', to: 'removed', kind: 'manual', at: 20 },
            { from: 'bot1', to: 'gone', kind: 'manual', at: 30 },
            { from: 'bot1', to: 'later', kind: 'manual', at: 40 },
            { from: 'bot1', to: 'above', kind: 'manual', at: 50 }
        ])
        const all = ids('bot1', 'keep', 'removed', 'gone', 'later', 'above')
        relations.noteBotSession('bot1', JUNE, all)
        relations.forget('bot1', { present: all })
        expect(relations.parkedFor(JUNE).map((p) => p.to)).toEqual(['keep', 'removed', 'gone', 'later', 'above'])

        // «gone» closes while the bot sleeps: it leaves the kept pairs
        relations.forget('gone', { present: ids('keep', 'removed', 'gone', 'later', 'above') })
        expect(relations.parkedFor(JUNE).map((p) => p.to)).toEqual(['keep', 'removed', 'later', 'above'])

        // the next session: removed by hand with «removed», opened under «above» (through «mid»), «later» already closed
        store.data[SESSION_RELATIONS_KEY] = [
            { from: 'bot2', to: 'removed', kind: 'manual', at: 60, dismissed: true },
            { from: 'above', to: 'mid', kind: 'manual', at: 70 },
            { from: 'mid', to: 'bot2', kind: 'opened', at: 80 }
        ]
        expect(relations.noteBotSession('bot2', JUNE, ids('bot2', 'keep', 'removed', 'above', 'mid'))).toBe(1)
        expect(stored(store)).toEqual([
            { from: 'bot2', to: 'removed', kind: 'manual', at: 60, dismissed: true },
            { from: 'above', to: 'mid', kind: 'manual', at: 70 },
            { from: 'mid', to: 'bot2', kind: 'opened', at: 80 },
            { from: 'bot2', to: 'keep', kind: 'manual', at: 10 }
        ])
        expect(relations.parkedFor(JUNE)).toEqual([])
    })

    test('the next session already here (read before the old one closed): the children move to it at once', () => {
        const { store, relations } = seeded([{ from: 'old', to: 'child', kind: 'manual', at: 10 }])
        const key = remoteBotKey('h-june', 'event')
        relations.noteBotSession('old', key, ids('old', 'child'), 1)
        relations.noteBotSession('new', key, ids('old', 'new', 'child'), 2)
        relations.forget('old', { present: ids('old', 'new', 'child') })
        expect(stored(store)).toEqual([{ from: 'new', to: 'child', kind: 'manual', at: 10 }])
        expect(relations.parkedFor(key)).toEqual([])
    })

    test('a reply thread\'s anchor goes as a bridge\'s does; a hand-over keeps nothing; a cleared mark bridges as before', () => {
        const a = seeded([{ from: 'bot1', to: 't', kind: 'opened', at: 10, anchor: { turnTs: 'x', turnIndex: 2 } }])
        a.relations.noteBotSession('bot1', JUNE, ids('bot1', 't'))
        a.relations.forget('bot1')
        expect(a.relations.parkedFor(JUNE)).toEqual([{ to: 't', kind: 'opened', at: 10, fromReplyThread: true }])

        const b = seeded([{ from: 'bot1', to: 'c', kind: 'manual', at: 10 }])
        b.relations.noteBotSession('bot1', JUNE, ids('bot1', 'c'))
        b.relations.inherit('bot1', 'heir')
        b.relations.forget('bot1', { bridge: false })
        expect(b.relations.parkedFor(JUNE)).toEqual([])
        expect(b.relations.botKeyOf('bot1')).toBeUndefined()

        const c = seeded([{ from: 'p', to: 'bot1', kind: 'opened', at: 5 }, { from: 'bot1', to: 'c', kind: 'manual', at: 10 }])
        c.relations.noteBotSession('bot1', JUNE, ids('p', 'bot1', 'c'))
        c.relations.unnoteBotSession('bot1')
        c.relations.forget('bot1')
        expect(stored(c.store)).toEqual([{ from: 'p', to: 'c', kind: 'manual', at: 10 }])
        expect(c.relations.parkedFor(JUNE)).toEqual([])
    })

    test('startup prune drops kept pairs and marks of sessions that no longer exist', () => {
        const { store, relations } = seeded([{ from: 'bot1', to: 'a', kind: 'manual', at: 1 }, { from: 'bot1', to: 'b', kind: 'manual', at: 2 }])
        relations.noteBotSession('bot1', JUNE, ids('bot1', 'a', 'b'))
        relations.noteBotSession('other', localBotKey('scout'), ids('other'))
        relations.forget('bot1', { present: ids('bot1', 'a', 'b') })
        relations.prune(ids('a'))
        expect(store.data[BOT_SESSION_RELATIONS_KEY]).toEqual({ sessions: {}, parked: { [JUNE]: [{ to: 'a', kind: 'manual', at: 1 }] } })
    })

    test('a session that has no relations still has its mark dropped when it closes, and nothing is written to the relations', () => {
        const { store, relations } = seeded([{ from: 'x', to: 'y', kind: 'opened', at: 1 }])
        relations.noteBotSession('bot1', JUNE, ids('bot1', 'x', 'y'))
        const before = store.data[SESSION_RELATIONS_KEY]
        relations.forget('bot1')
        expect(store.data[SESSION_RELATIONS_KEY]).toBe(before)
        expect(relations.botKeyOf('bot1')).toBeUndefined()
        expect(relations.parkedFor(JUNE)).toEqual([])
    })
})

test.describe('T710 the bot services say which session is a bot\'s', () => {
    const tempDirs: string[] = []
    test.afterAll(() => {
        for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
    })

    function botHarness(terminalStarted: boolean): { bots: BotService; started: string[]; sessions: BotSessionInfo[]; root: string } {
        const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t710-')))
        tempDirs.push(root)
        const made = createBotHome(root, { name: 'june', soul: 'A test bot.' })
        expect(made.ok).toBe(true)
        const sessions: BotSessionInfo[] = []
        const started: string[] = []
        const deps: BotServiceDeps = {
            root: () => root,
            sessions: () => sessions.map((s) => ({ ...s, workspacePath: path.join(root, 'june') })),
            itemCounts: () => ({ open: 0, needsYou: 0 }),
            send: async () => true,
            open: async (input) => {
                const id = `s-${sessions.length + 1}`
                sessions.push({ id, bot: input.bot })
                return { sessionId: id, terminalStarted, promptSent: false }
            },
            resumeCommand: async (agent, id, command) => `${command ?? agent} --resume ${id}`,
            assign: () => {},
            exited: () => false,
            close: (sessionId) => {
                sessions.splice(sessions.findIndex((s) => s.id === sessionId), 1)
            },
            sessionStarted: (bot, sessionId) => started.push(`${bot}:${sessionId}`)
        }
        return { bots: new BotService(deps), started, sessions, root }
    }

    test('BotService: a session whose terminal started is announced; one that did not start is not (its pairs stay kept)', async () => {
        const ok = botHarness(true)
        const result = await ok.bots.open('june', { client: 'test' })
        expect(ok.started).toEqual([`june:${result.sessionId}`])
        expect(ok.bots.ownSessions()).toEqual([{ bot: 'june', sessionId: result.sessionId }])
        // a live session is not announced again
        await ok.bots.open('june', { client: 'test' })
        expect(ok.started).toHaveLength(1)

        const broken = botHarness(false)
        await expect(broken.bots.open('june', { client: 'test' })).rejects.toMatchObject({ code: 'not_started' })
        expect(broken.started).toEqual([])
    })

    test('RemoteBots: a read and a press tell which session is the bot\'s there; a press that is not shown here does not', async () => {
        const june: HostSessionsHost = { target: 'macmini-june', hostId: 'h-june', name: 'Mac mini june' }
        const json = (status: number, body: unknown): { status: number; body: Buffer } => ({ status, body: Buffer.from(JSON.stringify(body)) })
        const noted: string[] = []
        let shown = true
        const remote = new RemoteBots({
            hosts: () => [june],
            call: async (_host, request) => (request.method === 'GET'
                ? json(200, { bots: [{ name: 'event', sessionId: 's-1' }, { name: 'idle', sessionId: null }] })
                : json(200, { sessionId: 's-2', status: 'resumed' })),
            show: async () => shown,
            apiOn: () => true,
            noteBotSession: (host, name, sessionId) => noted.push(`${host.hostId}/${name}:${sessionId}`)
        })
        await remote.list()
        expect(noted).toEqual(['h-june/event:s-1'])
        await remote.open('h-june', 'event')
        expect(noted).toEqual(['h-june/event:s-1', 'h-june/event:s-2'])
        shown = false
        await remote.open('h-june', 'event', 50)
        expect(noted).toHaveLength(2)
    })

    test('a remote bot whose next session is read before the old one closes, and one closed after a restart', () => {
        const key = remoteBotKey('h-june', 'event')
        // read first: the new id is noted while the old one is still shown here
        const first = seeded([{ from: 's-1', to: 'c', kind: 'manual', at: 1 }])
        first.relations.noteBotSession('s-1', key, ids('s-1', 'c'), 1)
        first.relations.noteBotSession('s-2', key, ids('s-1', 's-2', 'c'), 2)
        first.relations.forget('s-1', { present: ids('s-1', 's-2', 'c') })
        expect(pairs(first.store)).toEqual(['s-2>c'])

        // a restart: the remote list is not read yet, but the mark was kept in the store
        const second = seeded([{ from: 's-1', to: 'c', kind: 'manual', at: 1 }])
        second.relations.noteBotSession('s-1', key, ids('s-1', 'c'), 1)
        const restarted = new SessionRelations(second.store)
        restarted.forget('s-1', { present: ids('s-1', 'c') })
        expect(pairs(second.store)).toEqual([])
        expect(restarted.parkedFor(key)).toEqual([{ to: 'c', kind: 'manual', at: 1 }])
        // shown again here under the same id (a press after closing it here, HostSessions.reveal)
        expect(restarted.noteBotSession('s-1', key, ids('s-1', 'c'))).toBe(1)
        expect(pairs(second.store)).toEqual(['s-1>c'])
    })
})
