import { test, expect } from '@playwright/test'
import fs from 'fs'
import type http from 'http'
import Module from 'module'
import os from 'os'
import path from 'path'
import { EndedSessions } from '../../src/main/EndedSessions'
import type { PhoneApiDeps } from '../../src/main/phone/phoneApi'
import { StarredMessages, type StarredMessagesDeps } from '../../src/main/StarredMessages'
import { StarStore } from '../../src/main/StarStore'
import { conversationOf, wordsOf, type StarTurnRef } from '../../src/shared/stars'
import { withReply } from '../../src/shared/replyTo'
import type { ConversationTurn } from '../../src/shared/conversation'
import type { PhoneStarsResponse } from '../../src/shared/phoneStars'
import type { SessionRelation, TerminalSession, UserSettings, Workspace } from '../../src/shared/types'

/**
 * T1602 — a phone is given a starred message only on record that its session is, or was when it closed, a row of the phone's
 * list: stars made and moved, sessions hidden, ended with and without the time to undo it, and opened again, in different
 * orders, over the real phone setup, star file and waiting ends.
 * And its words are hidden whole before any of them is cut.
 */

type Handler = (req: http.IncomingMessage, res: http.ServerResponse, path: string, method: string, deps: PhoneApiDeps) => boolean | Promise<boolean>

/** phoneSetup registers its IPC with Electron as it is built. */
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
/* eslint-disable @typescript-eslint/no-require-imports */
const { setupPhone } = withoutElectron(() => require('../../src/main/phone/phoneSetup') as typeof import('../../src/main/phone/phoneSetup'))
const { handlePhoneStars } = withoutElectron(() => require('../../src/main/phone/phoneStars') as { handlePhoneStars: Handler })
const { phoneListed: listedNow } = withoutElectron(() => require('../../src/main/phone/phoneListed') as typeof import('../../src/main/phone/phoneListed'))
/* eslint-enable @typescript-eslint/no-require-imports */

const KEY = `sk-${'a1B2'.repeat(6)}`
let dir = ''
test.beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 't1602-')) })
test.afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

function mac(settings: Partial<UserSettings> = {}) {
    const workspace = (id: string, folder: string, more: Partial<Workspace> = {}): Workspace => ({ id, name: id, path: folder, sessions: [], createdAt: 1, ...more }) as Workspace
    const data = {
        settings: settings as UserSettings, folders: [], sessionFolders: [], endedSessions: [] as unknown,
        workspaces: [workspace('w-shop', '/w/shop'), workspace('w-play', '/w/play', { isPlayground: true })]
    }
    const relations: SessionRelation[] = []
    let order: string[] | null = null
    let masks = 0
    let refused = false
    const file = path.join(dir, 'starred-messages.json')
    const said = new Map<string, ConversationTurn[]>()
    const store = new StarStore(file)
    const placeOf = (id: string) => {
        const home = data.workspaces.find((entry) => entry.sessions.some((session) => session.id === id))!
        return { home, session: home.sessions.find((session) => session.id === id)! }
    }
    const kept = new StarredMessages({
        store, changed: () => undefined,
        conversation: (_id, ref) => ({ agent: 'claude', read: { turns: said.get(ref.conversationId)!, totalTurns: said.get(ref.conversationId)!.length, truncated: false } }),
        session: (id) => {
            const { home, session } = placeOf(id)
            return { name: session.name, workspaceName: home.name, workspaceId: home.id, cwd: home.path }
        }
    } as Partial<StarredMessagesDeps> as StarredMessagesDeps)
    const settingsFile = {
        get: (key: string) => structuredClone((data as Record<string, unknown>)[key]),
        set: (key: string, value: unknown) => {
            if (refused) throw new Error('ENOSPC')
            ;(data as Record<string, unknown>)[key] = structuredClone(value)
        }
    }
    const isListed = (id: string): boolean => listedNow({ workspaces: data.workspaces, settings: data.settings, folders: [] }, relations).some((entry) => entry.session.id === id)
    /** As the app closes a session (index.ts): on record while it is still stored, then gone. `waited`: where it was listed as End was pressed. */
    const close = (id: string, waited?: string | null): void => {
        const { home, session } = placeOf(id)
        kept.sessionClosing({ id, conversation: conversationOf(session) }, () => (waited !== undefined ? waited : isListed(id) ? home.id : null))
        home.sessions = home.sessions.filter((entry) => entry !== session)
    }
    const ends = () => new EndedSessions({
        store: settingsFile, enabled: () => true, isListed, close, waitMs: 3_600_000,
        setRelationsAside: () => undefined, bringRelationsBack: () => undefined, writeMemo: () => undefined, restored: () => undefined, changed: () => undefined
    })
    let ended = ends()
    const refTo = (conversationId: string, turnIndex: number): StarTurnRef => {
        const turn = said.get(conversationId)![turnIndex]
        return { conversationId, turnIndex, turnTs: turn.ts, role: turn.role, words: wordsOf(turn) }
    }
    const phone = setupPhone({
        store: { get: settingsFile.get, set: () => undefined }, userDataDir: dir, staticDir: dir, mask: { get homeDir() { return (masks++, undefined) } }, broadcast: () => undefined,
        recentSessions: () => [], sidebarSessionOrder: () => order, sessionRelations: () => relations, toldByApprovalAlerts: () => false, screenStatus: { states: () => [], follow: () => () => undefined },
        terminals: { hasTerminal: () => true }, mirror: { hasExited: () => false }, eventLog: {}, conversation: { onQueueChange: () => undefined },
        stars: { list: () => kept.list(), text: (id: string) => kept.text(id) }
    } as never)
    const get = async (route: string, role: 'drive' | 'watch' = 'drive'): Promise<{ status: number; body: unknown }> => {
        const answer = { body: '' }
        const res = { statusCode: 200, headersSent: false, writeHead(status: number) { this.statusCode = status }, setHeader: () => undefined, end: (body: unknown) => { answer.body = String(body) } }
        await handlePhoneStars({ headers: {}, method: 'GET' } as http.IncomingMessage, res as unknown as http.ServerResponse, `/api/phone/stars${route}`, 'GET',
            { ...(phone.server as unknown as { deps: PhoneApiDeps }).deps, access: { role }, stillAllowed: () => true } as PhoneApiDeps)
        return { status: res.statusCode, body: JSON.parse(answer.body) }
    }
    return {
        data, relations, file, kept,
        masks: () => masks,
        report: (ids: string[]) => { order = ids },
        open(id: string, conversation: string, workspaceId = 'w-shop', more: Partial<TerminalSession> = {}): void {
            const home = data.workspaces.find((entry) => entry.id === workspaceId)!
            home.sessions.push({ id, name: id, cwd: home.path, type: 'regular', cliSessionId: conversation, cliToolName: 'claude', ...more } as TerminalSession)
            kept.conversationOpened({ conversationId: conversation })
        },
        change: (id: string, more: Partial<TerminalSession>) => {
            const { session } = placeOf(id)
            Object.assign(session, more)
            if (more.cliSessionId) kept.conversationOpened(conversationOf(session))
        },
        /** Ended in the app: out of the list, kept beside it for as long as that can be undone. */
        wait: (id: string) => expect(ended.end(placeOf(id).home.id, id)).toBe(true),
        undo: (id: string) => expect(ended.undo(id)).toBe(true),
        finish: (id: string) => ended.finish(id),
        /** The app dies while an end waits, and is started again. */
        startAgain(): void {
            ended = ends()
            ended.recover()
        },
        whileRefused(work: () => void): void {
            refused = true
            try {
                expect(work).toThrow('ENOSPC')
            } finally {
                refused = false
            }
        },
        star(id: string, text = `said in ${id}`): void {
            const conversationId = placeOf(id).session.cliSessionId!
            said.set(conversationId, [{ role: 'assistant', ts: '2026-12-20T01:00:00.000Z', parts: [{ kind: 'text', text }] }])
            expect(kept.star(id, refTo(conversationId, 0))).toEqual({ ok: true })
        },
        /** The one star, moved to what is said next in its session's conversation. */
        moveOn(id: string, text: string, role: ConversationTurn['role'] = 'assistant'): void {
            const conversationId = placeOf(id).session.cliSessionId!
            const turns = said.get(conversationId)!
            turns.push({ role, ts: `2026-12-20T01:0${turns.length}:00.000Z`, parts: [{ kind: 'text', text }] })
            expect(kept.move(kept.list()[0].id, id, false, refTo(conversationId, turns.length - 1))).toMatchObject({ ok: true, canUndo: true })
        },
        close,
        said: (conversationId: string, text: string) => said.set(conversationId, [{ role: 'assistant', ts: '2026-12-20T01:00:00.000Z', parts: [{ kind: 'text', text }] }]),
        workspace,
        get,
        list: async (role?: 'drive' | 'watch') => (await get('', role)).body as PhoneStarsResponse
    }
}

/** A Mac without a star. */
function anew(): ReturnType<typeof mac> {
    fs.rmSync(path.join(dir, 'starred-messages.json'), { force: true })
    return mac()
}

/** What both the list and the words' own route say of the one star there is. */
async function given(it: ReturnType<typeof mac>): Promise<boolean> {
    const list = await it.list()
    const { status } = await it.get(`/${it.kept.list()[0].id}`)
    expect(status, 'the list and the words agree').toBe(list.stars.length === 1 ? 200 : 404)
    expect(list.stars.length + list.macOnly).toBe(1)
    return list.stars.length === 1
}

test('T1602 made, then closed: given, also after the app was started again', async () => {
    const it = mac()
    it.open('a', 'c1')
    it.star('a')
    expect(await given(it)).toBe(true)
    it.close('a')
    expect(await given(it)).toBe(true)
    expect(new StarStore(it.file).list()).toMatchObject([{ workspaceId: 'w-shop', listedWhenClosed: true }])
})

for (const [how, hide] of [
    ['a person hid it', (it) => it.change('a', { putAway: 'a' })],
    ['Autocron runs it in the background', (it) => it.change('a', { hidden: true })],
    ['it is a reply thread', (it) => it.relations.push({ from: 'lead', to: 'a', kind: 'opened', at: 1, anchor: { turnTs: null, turnIndex: 0 } } as unknown as SessionRelation)]
] as Array<[string, (it: ReturnType<typeof mac>) => void]>) {
    test(`T1602 not a row of the phone's list — ${how}: not given while it is open, nor once it is closed`, async () => {
        const it = mac()
        it.open('lead', 'c0')
        it.open('a', 'c1')
        it.star('a')
        hide(it)
        expect(await given(it), 'open').toBe(false)
        it.close('a')
        expect(await given(it), 'closed').toBe(false)
    })
}

test('T1602 its workspace hidden after it closed: not given, and given again when it is shown', async () => {
    const it = mac({ showPlayground: true })
    it.open('a', 'c1', 'w-play')
    it.star('a')
    it.close('a')
    expect(await given(it)).toBe(true)
    it.data.settings.showPlayground = false
    expect(await given(it)).toBe(false)
    it.data.settings.showPlayground = true
    expect(await given(it)).toBe(true)
})

test('T1602 its workspace hidden, then the session closed: not given, also when the workspace is shown again', async () => {
    const it = mac({ showPlayground: true })
    it.open('a', 'c1', 'w-play')
    it.star('a')
    it.data.settings.showPlayground = false
    // the sidebar's order from before: a window that is not drawn reports no other
    it.report(['a'])
    expect(await given(it), 'open').toBe(false)
    it.close('a')
    expect(await given(it), 'closed').toBe(false)
    it.data.settings.showPlayground = true
    expect(await given(it), 'shown again').toBe(false)
})

test('T1602 its workspace removed and added again is another one, and so is one on the same folder', async () => {
    const it = mac()
    it.open('a', 'c1')
    it.star('a')
    it.close('a')
    it.data.workspaces = it.data.workspaces.filter((entry) => entry.id !== 'w-shop')
    expect(await given(it), 'removed').toBe(false)
    it.data.workspaces.push(it.workspace('w-shop-2', '/w/shop'))
    expect(await given(it), 'added again').toBe(false)

    const other = anew()
    other.data.workspaces.push(other.workspace('w-twin', '/w/play'))
    other.open('b', 'c2', 'w-play')
    other.star('b')
    other.close('b')
    expect(await given(other), 'another workspace on its folder').toBe(false)
})

test('T1602 a star from before this was kept: with its session as ever, and only on the Mac once it is closed', async () => {
    const it = mac()
    it.open('a', 'c1')
    it.star('a')
    const old = JSON.parse(fs.readFileSync(it.file, 'utf8')) as { stars: Array<Record<string, unknown>> }
    delete old.stars[0].workspaceId
    fs.writeFileSync(it.file, JSON.stringify(old))
    const again = mac()
    expect(again.kept.list(), 'read as before').toHaveLength(1)
    again.open('a', 'c1')
    expect(await given(again)).toBe(true)
    again.close('a')
    expect(await given(again)).toBe(false)
})

test('T1602 opened again in a hidden session: not given while it is open there, nor once it is closed or goes on to another conversation', async () => {
    const it = mac()
    it.open('a', 'c1')
    it.star('a')
    it.close('a')
    it.open('b', 'c1', 'w-shop', { putAway: 'b' })
    expect(await given(it), 'in a hidden session').toBe(false)
    it.change('b', { cliSessionId: 'c2' })
    expect(await given(it), 'gone on from there').toBe(false)
    it.change('b', { cliSessionId: 'c1' })
    it.close('b')
    expect(await given(it), 'closed there').toBe(false)
    it.open('c', 'c1')
    expect(await given(it), 'in a listed one').toBe(true)
    it.close('c')
    expect(await given(it)).toBe(true)
})

test('T1602 its session went on to another conversation: not given, however that one is listed or closes', async () => {
    const it = mac()
    it.open('a', 'c1')
    it.star('a')
    it.change('a', { cliSessionId: 'c2' })
    expect(await given(it), 'listed').toBe(false)
    it.change('a', { putAway: 'a' })
    expect(await given(it), 'hidden').toBe(false)
    it.close('a')
    expect(await given(it), 'closed hidden').toBe(false)

    const other = anew()
    other.open('a', 'c1')
    other.star('a')
    other.change('a', { cliSessionId: 'c2' })
    other.close('a')
    expect(await given(other), 'closed as listed').toBe(false)

    const unknown = anew()
    unknown.open('a', 'c1')
    unknown.star('a')
    unknown.change('a', { cliSessionId: undefined })
    unknown.close('a')
    expect(await given(unknown), 'closed when nobody knew its conversation').toBe(false)
})

test('T1602 while its end can be undone it is in no list: not given, also when it had closed as listed before', async () => {
    const it = mac()
    it.open('a', 'c1')
    it.star('a')
    it.wait('a')
    expect(await given(it), 'waiting').toBe(false)
    it.undo('a')
    expect(await given(it), 'undone').toBe(true)
    it.change('a', { putAway: 'a' })
    it.wait('a')
    expect(await given(it), 'hidden, waiting').toBe(false)
    it.finish('a')
    expect(await given(it), 'hidden, closed').toBe(false)

    const again = anew()
    again.open('a', 'c1')
    again.star('a')
    again.close('a')
    const file = JSON.parse(fs.readFileSync(again.file, 'utf8')) as { stars: Array<Record<string, unknown>> }
    again.open('b', 'c1', 'w-shop', { putAway: 'b' })
    // the note of the first close, as a disk that refused to drop it would leave it
    fs.writeFileSync(again.file, JSON.stringify(file))
    const restarted = mac()
    restarted.data.workspaces = again.data.workspaces
    restarted.wait('b')
    expect(await given(restarted), 'held by the one that waits').toBe(false)
    restarted.finish('b')
    expect(await given(restarted), 'and once that is over').toBe(false)
})

test('T1602 its workspace shown or hidden while its end waits: what counts is the list as End was pressed', async () => {
    const hidden = mac({ showPlayground: false })
    hidden.open('a', 'c1', 'w-play')
    hidden.star('a')
    hidden.wait('a')
    hidden.data.settings.showPlayground = true
    expect(await given(hidden), 'not listed then, waiting').toBe(false)
    hidden.finish('a')
    expect(await given(hidden), 'not listed then, closed').toBe(false)

    const shown = anew()
    shown.data.settings.showPlayground = true
    shown.open('a', 'c1', 'w-play')
    shown.star('a')
    shown.wait('a')
    shown.data.settings.showPlayground = false
    shown.finish('a')
    expect(await given(shown), 'listed then, its workspace not drawn now').toBe(false)
    shown.data.settings.showPlayground = true
    expect(await given(shown), 'and drawn again').toBe(true)
})

test('T1602 the app dies while an end waits: it is closed at the next start by what was kept with it', async () => {
    const it = mac()
    it.open('a', 'c1')
    it.star('a')
    it.wait('a')
    it.startAgain()
    expect(await given(it)).toBe(true)

    const older = anew()
    older.open('a', 'c1')
    older.star('a')
    older.wait('a')
    // an app from before this was kept left it waiting
    delete (older.data.endedSessions as Array<Record<string, unknown>>)[0].wasListed
    older.startAgain()
    expect(older.data.workspaces.flatMap((home) => home.sessions)).toEqual([])
    expect(await given(older)).toBe(false)
})

test('T1602 an end that had to be tried again: the session was in the list meanwhile, so what was kept as End was pressed is gone', async () => {
    const it = mac()
    it.open('a', 'c1')
    it.star('a')
    it.wait('a')
    const set = it.data.endedSessions as Array<{ session: TerminalSession }>
    // listed again for its close, which the disk then does not take
    it.data.workspaces[0].sessions.push(structuredClone(set[0].session))
    it.whileRefused(() => it.finish('a'))
    it.change('a', { cliSessionId: 'c2' })
    it.change('a', { cliSessionId: 'c1', putAway: 'a' })
    expect(await given(it), 'hidden meanwhile').toBe(false)
    it.finish('a')
    expect(await given(it), 'closed').toBe(false)
})

test('T1602 the settings hold something else where the waiting ends are: as if none waits', async () => {
    const it = mac()
    it.open('a', 'c1')
    it.star('a')
    for (const stored of [{ a: 1 }, 'x', 7, null, [null, {}, { session: null }]]) {
        it.data.endedSessions = stored
        expect(await given(it), JSON.stringify(stored)).toBe(true)
    }
})

test('T1602 its workspace goes while its end waits: closed from another one, it is not on record as listed there', async () => {
    const it = mac({ showPlayground: true })
    it.open('a', 'c1', 'w-play')
    it.star('a')
    it.close('a')
    it.open('b', 'c1')
    it.wait('b')
    it.data.workspaces = it.data.workspaces.filter((home) => home.id !== 'w-shop')
    it.finish('b')
    expect(it.data.workspaces.flatMap((home) => home.sessions)).toEqual([])
    expect(await given(it)).toBe(false)
})

test('T1602 its star taken off, its session closed, its star put back: what was noted before does not come back', async () => {
    const it = mac()
    it.open('a', 'c1')
    it.star('a')
    it.close('a')
    expect(await given(it)).toBe(true)
    const { id } = it.kept.list()[0]
    it.kept.unstar(id)
    it.open('b', 'c1', 'w-shop', { putAway: 'b' })
    it.close('b')
    expect(it.kept.restore(id)).toEqual({ ok: true })
    expect(await given(it)).toBe(false)
})

test('T1602 a disk that does not take the note: what is given goes by it all the same', async () => {
    const it = mac()
    it.open('a', 'c1')
    it.star('a')
    it.close('a')
    fs.chmodSync(dir, 0o500)
    try {
        it.open('b', 'c1', 'w-shop', { putAway: 'b' })
        it.close('b')
        expect(await given(it)).toBe(false)
    } finally {
        fs.chmodSync(dir, 0o700)
    }
})

for (const [next, save] of [
    ['a close that notes nothing new', (it) => { it.open('d', 'c9'); it.close('d') }],
    ['the note of another star', (it) => it.kept.note(it.kept.list().find((star) => star.conversationId === 'c5')!.id, 'later')]
] as Array<[string, (it: ReturnType<typeof mac>) => void]>) {
    test(`T1602 what the disk did not take is written with the next save — ${next} — and holds after a restart`, async () => {
        const it = mac()
        it.open('other', 'c5')
        it.star('other')
        it.open('a', 'c1')
        it.star('a')
        it.close('a')
        fs.chmodSync(dir, 0o500)
        try {
            it.open('b', 'c1', 'w-shop', { putAway: 'b' })
            it.close('b')
        } finally {
            fs.chmodSync(dir, 0o700)
        }
        const onDisk = () => new StarStore(it.file).list().find((star) => star.conversationId === 'c1')!.listedWhenClosed
        expect(onDisk(), 'refused').toBe(true)
        save(it)
        expect(onDisk(), 'written').toBeUndefined()
        expect((await it.list()).macOnly).toBe(1)
    })
}

const cut = (text: string, size: number): string => text.match(new RegExp(`.{1,${size}}`, 'g'))!.join('\n')

test('T1602 a secret cut over lines is hidden, in the words, in what the list shows of them and in the file', async () => {
    for (const [name, size, end] of [['two lines', 16, '\n'], ['five lines', 6, '\n'], ['two lines, CRLF', 16, '\r\n'], ['five lines, CR', 6, '\r']] as const) {
        const fresh = anew()
        fresh.open('a', 'c1')
        fresh.star('a', `The key is\n${cut(KEY, size)}\nand the next step is this.`.replaceAll('\n', end))
        const [star] = (await fresh.list()).stars
        const text = ((await fresh.get(`/${star.id}`)).body as { text: string }).text
        for (const place of [star.preview, text, JSON.parse(fs.readFileSync(fresh.file, 'utf8')).stars[0].text as string]) {
            expect(place.replace(/\s/g, ''), name).not.toContain(KEY.slice(3, 9))
            expect(place, name).toMatch(/^The key is\n.* the next step is this\.$/)
        }
    }
})

test('T1602 the note, who said it and the names hide a secret cut over lines as the words do, also those kept by an older app', async () => {
    const it = mac()
    const broken = cut(KEY, 16).replace('\n', '\r\n')
    it.open('a', 'c1', 'w-shop', { name: `Orders\n${broken}` })
    it.star('a')
    const { id } = it.kept.list()[0]
    it.kept.note(id, `note\n${broken}`)
    expect(it.kept.list()[0]).toMatchObject({ note: 'note [REDACTED]', sessionName: 'Orders [REDACTED]' })
    it.kept.note(id, 'password: \n  hunter2-and-more')
    expect(it.kept.list()[0].note, 'one only once it is on one line').not.toContain('hunter2')
    it.close('a')
    const saved = JSON.parse(fs.readFileSync(it.file, 'utf8')) as { stars: Array<Record<string, unknown>> }
    Object.assign(saved.stars[0], { role: 'user', from: `Lead\n${broken}`, note: `note\n${broken}`, sessionName: `Orders\n${broken}`, workspaceName: `shop\n${broken}` })
    fs.writeFileSync(it.file, JSON.stringify(saved))
    for (const role of ['drive', 'watch'] as const)
        expect((await mac().list(role)).stars, role).toMatchObject([{ by: 'Lead [REDACTED]', note: 'note [REDACTED]', sessionName: 'Orders [REDACTED]', workspaceName: 'shop [REDACTED]' }])
})

test('T1602 the list shows the beginning of the hidden words, not of the ones kept before', async () => {
    const it = mac()
    it.open('a', 'c1')
    it.star('a')
    const saved = JSON.parse(fs.readFileSync(it.file, 'utf8')) as { stars: Array<Record<string, unknown>> }
    // as an older app kept it: cut first, with half a key at the end
    Object.assign(saved.stars[0], { preview: `use ${KEY.slice(0, 14)}`, text: `use ${KEY.slice(0, 14)}\n${KEY.slice(14)} now` })
    fs.writeFileSync(it.file, JSON.stringify(saved))
    const again = mac()
    again.open('a', 'c1')
    expect((await again.list()).stars[0].preview).toBe('use [REDACTED] now')
})

test('T1602 a sign-in address cut over two lines does not reach a view-only phone', async () => {
    const it = mac()
    it.open('a', 'c1')
    it.star('a', 'Open https://app.example.com/cb?co\nde=abc123 and go on.')
    const id = it.kept.list()[0].id
    expect(((await it.get(`/${id}`, 'watch')).body as { text: string }).text).toBe('Open (link) and go on.')
    expect((await it.list('watch')).stars[0].preview).not.toContain('abc123')
    expect(((await it.get(`/${id}`, 'drive')).body as { text: string }).text).toContain('abc123')
})

test('T1602 a star moved and moved back: the phone reads the message it is on, in the list and whole', async () => {
    const it = mac()
    it.open('a', 'c1')
    it.star('a', 'the first message')
    const { id } = it.kept.list()[0]
    expect((await it.list()).stars[0].preview).toBe('the first message')
    it.moveOn('a', 'the second one')
    expect((await it.list()).stars[0].preview).toBe('the second one')
    expect((await it.get(`/${id}`)).body).toEqual({ text: 'the second one' })
    expect(it.kept.undoMove(id, null)).toEqual({ ok: true })
    expect((await it.get(`/${id}`)).body, 'and back').toEqual({ text: 'the first message' })
})

test('T1602 moved to the same words said by the person: read as they are kept now, without the answer they quote', async () => {
    const it = mac()
    const words = withReply({ at: '2026-12-20T00:59:00.000Z', quote: 'only the quoted answer' }, 'and my own line')
    it.open('a', 'c1')
    it.star('a', words)
    const { id } = it.kept.list()[0]
    expect(((await it.get(`/${id}`)).body as { text: string }).text).toContain('only the quoted answer')
    it.moveOn('a', words, 'user')
    expect((await it.get(`/${id}`)).body).toEqual({ text: 'and my own line' })
    expect((await it.list()).stars).toMatchObject([{ by: 'You', preview: 'and my own line' }])
})

test('T1602 a move, and one undone after its session closed, takes the note of that close with it', async () => {
    const it = mac()
    it.open('a', 'c1')
    it.star('a', 'the first message')
    it.moveOn('a', 'the second one')
    it.close('a')
    expect(await given(it), 'closed on the second').toBe(true)
    expect(it.kept.undoMove(it.kept.list()[0].id, null)).toEqual({ ok: true })
    expect(await given(it), 'back on the first').toBe(false)
    expect(new StarStore(it.file).list()[0]).toMatchObject({ workspaceId: 'w-shop', text: 'the first message' })
    expect(new StarStore(it.file).list()[0].listedWhenClosed).toBeUndefined()
})

test('T1602 moved in the second of two sessions on one conversation, the first closed as listed: undone, that note is gone too', async () => {
    const it = mac()
    it.open('a', 'c1')
    it.open('b', 'c1')
    it.star('a', 'the first message')
    it.close('a')
    it.moveOn('b', 'the second one')
    it.change('b', { putAway: 'b' })
    it.close('b')
    expect(await given(it), 'closed hidden').toBe(false)
    expect(it.kept.undoMove(it.kept.list()[0].id, null)).toEqual({ ok: true })
    expect(await given(it), 'the move undone').toBe(false)
})

test('T1602 a star from before the app kept its workspace has it once it is moved', async () => {
    const it = mac()
    it.open('a', 'c1')
    it.star('a')
    const old = JSON.parse(fs.readFileSync(it.file, 'utf8')) as { stars: Array<Record<string, unknown>> }
    delete old.stars[0].workspaceId
    fs.writeFileSync(it.file, JSON.stringify(old))
    const again = mac()
    again.open('a', 'c1')
    again.said('c1', 'said in a')
    again.moveOn('a', 'the next answer')
    again.close('a')
    expect(await given(again)).toBe(true)
})

test('T1602 long messages are hidden once, not each time the list is asked for', async () => {
    const it = mac()
    for (let index = 0; index < 40; index++) {
        it.open(`s${index}`, `c${index}`)
        it.star(`s${index}`, `${index}: The quick brown fox jumps over the lazy dog, again and again.\n`.repeat(300))
    }
    const first = performance.now()
    await it.list()
    const took = performance.now() - first
    const masked = it.masks()
    expect(masked).toBeGreaterThanOrEqual(40)
    const second = performance.now()
    await it.list()
    const onlyNames = it.masks() - masked
    for (let ask = 0; ask < 4; ask++) await it.list()
    expect(onlyNames, 'no message is hidden again').toBeLessThanOrEqual(masked - 40)
    expect(it.masks()).toBe(masked + onlyNames * 5)
    expect((performance.now() - second) / 5).toBeLessThan(Math.max(20, took / 2))
})
