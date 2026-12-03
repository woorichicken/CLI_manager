import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import { PhoneServer } from '../../src/main/phone/PhoneServer'
import { relatedForPhone } from '../../src/main/phone/phoneRelated'
import { sessionTreeFor, unlistedSessionIds, type RelatedEntry, type TreeEntry } from '../../src/renderer/src/utils/relatedSessions'
import type { SessionEntry } from '../../src/renderer/src/utils/sessionNavigation'
import type { PhoneRelatedResponse } from '../../src/shared/phone'
import type { SessionRelation, Workspace } from '../../src/shared/types'

/**
 * T246 — the phone's Related sheet, the server side (agent visualisation ④, phone gap). No Electron.
 *
 *  relatedForPhone (main): T40's seed — a chief opened three leads, lead A opened a worker and the worker a helper —
 *  plus a pair added by hand under lead A, a pair that lost its place to a hand-added parent (Also related), a
 *  removed pair and a reply thread. Lead A's four groups are the Mac's RelationTree groups from `sessionTreeFor`
 *  over the sessions the phone's list sends (expected values built with that function, not by hand), indents as
 *  the Mac's. The invariants are asserted directly: no removed pair, no thread, `manual` kept, a thread asked about
 *  still gets its own tree, an unknown session null.
 *  The route (a real PhoneServer, devices paired in a temp folder): GET /api/phone/related/<id> — drive and
 *  view-only 200, no cookie or a disconnected device 401, an unknown id or a broken `%` 404.
 */

const CHIEF = 't246-chief-0-4000-8000-000000000001'
const LEAD_A = 't246-lead-a-4000-8000-000000000002'
const LEAD_B = 't246-lead-b-4000-8000-000000000003'
const LEAD_C = 't246-lead-c-4000-8000-000000000004'
const WORKER = 't246-worker-4000-8000-000000000005'
const HELPER = 't246-helper-4000-8000-000000000006'
const HAND = 't246-hand-00-4000-8000-000000000007'
const MOVED = 't246-moved-0-4000-8000-000000000008'
const GONE = 't246-gone-00-4000-8000-000000000009'
const THREAD = 't246-thread-4000-8000-00000000000a'
const SOLO = 't246-solo-00-4000-8000-00000000000b'

const RELATIONS: SessionRelation[] = [
    { from: CHIEF, to: LEAD_A, kind: 'opened', at: 1 },
    { from: CHIEF, to: LEAD_B, kind: 'opened', at: 2 },
    { from: CHIEF, to: LEAD_C, kind: 'opened', at: 3 },
    { from: LEAD_A, to: WORKER, kind: 'opened', at: 4 },
    { from: WORKER, to: HELPER, kind: 'connected', at: 5 },
    { from: LEAD_A, to: HAND, kind: 'manual', at: 6 },
    // lead A opened it, then it was dropped on lead B by hand: lead B's child, lead A's «Also related»
    { from: LEAD_A, to: MOVED, kind: 'opened', at: 7 },
    { from: LEAD_B, to: MOVED, kind: 'manual', at: 8 },
    { from: LEAD_A, to: GONE, kind: 'opened', at: 9, dismissed: true },
    { from: LEAD_A, to: THREAD, kind: 'opened', at: 10, anchor: { turnTs: '2026-12-02T10:00:00.000Z' } }
]

const session = (id: string, name: string) => ({ id, name, cwd: '/tmp' }) as Workspace['sessions'][number]
const WORKSPACES: Workspace[] = [
    {
        id: 'ws-chief', name: 'chief', path: '/tmp/chief', createdAt: 0,
        sessions: [session(CHIEF, 'T246 chief'), session(LEAD_C, 'T246 lead C'), session(GONE, 'T246 gone'), session(SOLO, 'T246 solo')]
    } as Workspace,
    {
        id: 'ws-lab', name: 'lab', path: '/tmp/lab', createdAt: 0,
        sessions: [
            session(LEAD_A, 'T246 lead A'), session(LEAD_B, 'T246 lead B'), session(WORKER, 'T246 worker'), session(HELPER, 'T246 helper'),
            session(HAND, 'T246 hand'), session(MOVED, 'T246 moved'), session(THREAD, 'T246 lead A · thread')
        ]
    } as Workspace
]

/** what the phone's list sends as rows: every session but the unlisted ones (phoneSetup listSessions) */
function listedEntries(): SessionEntry[] {
    const unlisted = unlistedSessionIds(RELATIONS, WORKSPACES)
    return WORKSPACES.flatMap((workspace) => workspace.sessions.filter((s) => !unlisted.has(s.id)).map((s) => ({ workspace, session: s })))
}

/** the expected answer, from the Mac's own function over the same listed sessions regrouped */
function expected(sessionId: string): PhoneRelatedResponse {
    const listed = listedEntries()
    const grouped = new Map<string, Workspace>()
    const self = WORKSPACES.flatMap((w) => w.sessions.map((s) => ({ workspace: w, session: s }))).find((e) => e.session.id === sessionId)!
    for (const { workspace, session: s } of listed.some((e) => e.session.id === sessionId) ? listed : [...listed, self]) {
        const holder = grouped.get(workspace.id) ?? { ...workspace, sessions: [] }
        holder.sessions = [...holder.sessions, s]
        grouped.set(workspace.id, holder)
    }
    const tree = sessionTreeFor(RELATIONS, sessionId, [...grouped.values()], 'newest')
    const deepest = tree.ancestors.reduce((max, e) => Math.max(max, e.depth), 0)
    const row = (e: RelatedEntry, indent: number) => ({ id: e.session.id, name: e.session.name, workspaceName: e.workspace.name, kind: e.kind, indent })
    return {
        name: self.session.name,
        below: tree.descendants.map((e: TreeEntry) => row(e, e.depth - 1)),
        above: tree.ancestors.map((e: TreeEntry) => row(e, deepest - e.depth)),
        beside: tree.siblings.map((e) => row(e, 0)),
        also: tree.other.map((e) => row(e, 0))
    }
}

const ids = (rows: Array<{ id: string }>) => rows.map((r) => r.id)

test('T246 relatedForPhone: lead A gets the Mac groups over the listed sessions', () => {
    const answer = relatedForPhone(RELATIONS, listedEntries(), WORKSPACES, LEAD_A)
    expect(answer).toEqual(expected(LEAD_A))
    // the four groups hold what the seed says, wherever the order puts them
    expect(new Set(ids(answer!.below))).toEqual(new Set([WORKER, HELPER, HAND]))
    expect(ids(answer!.above)).toEqual([CHIEF])
    expect(new Set(ids(answer!.beside))).toEqual(new Set([LEAD_B, LEAD_C]))
    expect(ids(answer!.also)).toEqual([MOVED])
    const all = [...answer!.below, ...answer!.above, ...answer!.beside, ...answer!.also]
    // a removed pair and a reply thread are not rows; every session shows once
    expect(ids(all)).not.toContain(GONE)
    expect(ids(all)).not.toContain(THREAD)
    expect(new Set(ids(all)).size).toBe(all.length)
    // the hand-added pair keeps its kind (the sheet's «by hand»), the helper its «connected»
    expect(all.find((r) => r.id === HAND)?.kind).toBe('manual')
    expect(all.find((r) => r.id === HELPER)?.kind).toBe('connected')
    // the helper sits one level under the worker
    expect(answer!.below.find((r) => r.id === HELPER)?.indent).toBe((answer!.below.find((r) => r.id === WORKER)?.indent ?? -9) + 1)
    expect(answer!.name).toBe('T246 lead A')
    expect(answer!.below.find((r) => r.id === WORKER)?.workspaceName).toBe('lab')
})

test('T246 relatedForPhone: other sessions, a thread asked about, a lone and an unknown session', () => {
    for (const id of [CHIEF, LEAD_B, WORKER, HELPER, MOVED]) {
        expect(relatedForPhone(RELATIONS, listedEntries(), WORKSPACES, id), id).toEqual(expected(id))
    }
    // the helper: two levels above, the root at the edge
    const helper = relatedForPhone(RELATIONS, listedEntries(), WORKSPACES, HELPER)!
    expect(ids(helper.above)).toEqual(expect.arrayContaining([CHIEF, LEAD_A, WORKER]))
    expect(helper.above[0].id).toBe(CHIEF)
    expect(helper.above[0].indent).toBe(0)
    // a thread is not listed, yet asked about it joins the tree: its parent is above
    const thread = relatedForPhone(RELATIONS, listedEntries(), WORKSPACES, THREAD)!
    expect(thread).toEqual(expected(THREAD))
    expect(ids(thread.above)).toContain(LEAD_A)
    const solo = relatedForPhone(RELATIONS, listedEntries(), WORKSPACES, SOLO)!
    expect([solo.below, solo.above, solo.beside, solo.also].every((group) => group.length === 0)).toBe(true)
    expect(relatedForPhone(RELATIONS, listedEntries(), WORKSPACES, 'no-such-session')).toBeNull()
})

test.describe('T246 phone server: GET /api/phone/related/<id>', () => {
    let server: PhoneServer
    let base = ''
    let devices: PhoneDevices
    let dataDir = ''
    const pairDevice = (role: 'drive' | 'watch', label: string): { cookie: string; id: string } => {
        const { code } = devices.startPairing(role)
        const paired = devices.pair(code, label)
        if ('error' in paired) throw new Error(paired.error)
        return { cookie: `climanager_phone=${paired.token}`, id: paired.device.id }
    }
    const pairAs = (role: 'drive' | 'watch', label: string): string => pairDevice(role, label).cookie
    const get = (id: string, cookie?: string) => fetch(`${base}/api/phone/related/${id}`, { headers: { ...(cookie ? { cookie } : {}), origin: base } })

    test.beforeAll(async () => {
        dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 't246-server-'))
        devices = new PhoneDevices(path.join(dataDir, 'devices.json'))
        server = new PhoneServer({
            devices,
            push: { forgetOwner: () => undefined, publicKey: () => 'key', keysProblem: () => null, count: () => 0, onStatus: () => undefined } as never,
            tailscale: { read: async () => ({ found: false, owner: null, dnsName: null }), peek: () => null } as never,
            staticDir: dataDir,
            onStateChange: () => undefined,
            statusPoller: { start: () => undefined, stop: () => undefined },
            listSessions: () => ({ sessions: [] }) as never,
            sessionExists: (id: string) => WORKSPACES.some((w) => w.sessions.some((s) => s.id === id)),
            conversation: {} as never,
            saveAttachment: () => ({ status: 'attached', path: '/tmp/x' }) as never,
            maskLine: (text: string) => text,
            recordPhoneInput: () => undefined,
            terminals: {} as never,
            subscribeConversation: () => () => undefined,
            readRelated: (id: string) => relatedForPhone(RELATIONS, listedEntries(), WORKSPACES, id)
        } as never)
        const state = await server.apply({ enabled: true, port: 0 } as never)
        base = `http://127.0.0.1:${state.port}`
    })
    test.afterAll(() => {
        server.stop()
        fs.rmSync(dataDir, { recursive: true, force: true })
    })

    test('drive and view-only read it, no cookie or a revoked device 401, unknown and broken ids 404', async () => {
        const drive = await get(LEAD_A, pairAs('drive', 'Driver'))
        expect(drive.status).toBe(200)
        expect(await drive.json()).toEqual(expected(LEAD_A))
        const watch = await get(LEAD_A, pairAs('watch', 'Watcher'))
        expect(watch.status, 'a view-only device reads it, as it reads the memo').toBe(200)
        expect(await watch.json()).toEqual(expected(LEAD_A))
        expect((await get(LEAD_A)).status).toBe(401)
        // a disconnected device reads nothing more
        const gone = pairDevice('watch', 'Gone')
        expect((await get(LEAD_A, gone.cookie)).status).toBe(200)
        devices.revoke(gone.id)
        expect((await get(LEAD_A, gone.cookie)).status).toBe(401)
        const cookie = pairAs('drive', 'Driver 2')
        const unknown = await get('no-such-session', cookie)
        expect(unknown.status).toBe(404)
        expect(((await unknown.json()) as { error: string }).error).toBe('unknown_session')
        expect((await get('%E0%A4%A', cookie)).status).toBe(404)
        // a POST is not a read: no route answers it
        const post = await fetch(`${base}/api/phone/related/${LEAD_A}`, { method: 'POST', headers: { cookie, origin: base, 'content-type': 'application/json' }, body: '{}' })
        expect(post.status).not.toBe(200)
    })
})
