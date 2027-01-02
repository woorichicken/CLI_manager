import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import WebSocket from 'ws'
import { PhoneDevices } from '../../src/main/phone/PhoneDevices'
import { PhoneServer } from '../../src/main/phone/PhoneServer'
import { chatThreadParentIds, chatThreadsFor } from '../../src/main/chatThreads'
import type { ChatThread } from '../../src/shared/conversation'
import type { SessionRelation } from '../../src/shared/types'

/**
 * T262 — the phone's thread chips, the server side (phone gap ③). No Electron.
 *
 *  GET /api/phone/chat/<id>/threads answers what the Mac's `chat-threads` IPC answers for that parent
 *  (main index.ts `readChatThreads` = `chatThreadsFor` over the anchored parents — expected values built with
 *  those functions, not by hand): only anchored, outward, not-removed forks whose child is still there, the
 *  waiting state before working. A view-only device reads it (a chip only opens a session to read), no cookie or
 *  a disconnected device 401, an unknown session 404, a POST from another origin 403. A server without the
 *  threads dependency (older wiring) has no such route.
 *  The chat socket: a change in the parent's chips reaches its open socket as `{ type: 'threads' }` (no second
 *  socket) — and once as it opens, since the page read its chips before the socket subscribed — its subscription
 *  ends with the socket, and a socket from another origin is refused (403) before any.
 */

const PARENT = 't262-parent-4000-8000-000000000001'
const ASKING = 't262-asking-4000-8000-000000000002'
const BUSY = 't262-busy-00-4000-8000-000000000003'
const QUIET = 't262-quiet-0-4000-8000-000000000004'
const PLAIN = 't262-plain-0-4000-8000-000000000005'
const HAND = 't262-hand-00-4000-8000-000000000006'
const GONE = 't262-gone-00-4000-8000-000000000007'
const CLOSED = 't262-closed-4000-8000-000000000008'
const OTHER = 't262-other-0-4000-8000-000000000009'
const OTHER_CHILD = 't262-o-kid-0-4000-8000-00000000000a'

const RELATIONS: SessionRelation[] = [
    { from: PARENT, to: ASKING, kind: 'opened', at: 1_000, anchor: { turnTs: '2026-12-03T01:00:00.000Z', turnIndex: 1 } },
    { from: PARENT, to: BUSY, kind: 'opened', at: 2_000, anchor: { turnTs: '2026-12-03T01:00:00.000Z', turnIndex: 1 } },
    { from: PARENT, to: QUIET, kind: 'opened', at: 3_000, anchor: { turnTs: '2026-12-03T02:00:00.000Z', turnIndex: 3 } },
    // a session the parent opened without an answer to hang it on: Related, not a chip
    { from: PARENT, to: PLAIN, kind: 'opened', at: 4_000 },
    { from: PARENT, to: HAND, kind: 'manual', at: 5_000, anchor: { turnTs: '2026-12-03T02:00:00.000Z' } },
    { from: PARENT, to: GONE, kind: 'opened', at: 6_000, dismissed: true, anchor: { turnTs: '2026-12-03T02:00:00.000Z' } },
    // its child was closed: no session to open
    { from: PARENT, to: CLOSED, kind: 'opened', at: 7_000, anchor: { turnTs: '2026-12-03T02:00:00.000Z' } },
    { from: OTHER, to: OTHER_CHILD, kind: 'opened', at: 8_000, anchor: { turnTs: '2026-12-03T03:00:00.000Z' } }
]
const SESSIONS = [PARENT, ASKING, BUSY, QUIET, PLAIN, HAND, GONE, OTHER, OTHER_CHILD].map((id) => ({ id, name: `T262 ${id.slice(5, 11)}`, workspaceName: 'lab' }))
const screen = {
    hasExited: () => false,
    // ASKING asks while it works: a question wins
    screenStatus: (id: string) => ({ busy: id === BUSY || id === ASKING, question: id === ASKING ? 'Which colour?' : null }),
    lastOutputAt: (id: string) => (id === QUIET ? 0 : id === BUSY ? 50_000 : id === ASKING ? 40_000 : 0),
    replies: (id: string) => (id === QUIET ? 2 : undefined)
}
/** the Mac's `chat-threads` answer (main index.ts readChatThreads) */
const macThreads = (parentId: string): ChatThread[] =>
    chatThreadParentIds(RELATIONS).has(parentId) ? chatThreadsFor(parentId, RELATIONS, SESSIONS, screen) : []

test('the Mac rows: anchored outward forks only, a question before work, newest first', () => {
    const rows = macThreads(PARENT)
    expect(rows.map((row) => row.childId)).toEqual([ASKING, BUSY, QUIET].sort((a, b) => {
        const at = (id: string) => rows.find((row) => row.childId === id)!.lastActivityAt
        return at(b) - at(a)
    }))
    expect(rows.find((row) => row.childId === ASKING)?.status).toBe('waiting')
    expect(rows.find((row) => row.childId === BUSY)?.status).toBe('working')
    expect(rows.find((row) => row.childId === QUIET)).toMatchObject({ status: 'idle', replies: 2, turnIndex: 3 })
    for (const absent of [PLAIN, HAND, GONE, CLOSED, OTHER_CHILD]) expect(rows.some((row) => row.childId === absent), absent).toBe(false)
    // a session no fork hangs from: none
    expect(macThreads(ASKING)).toEqual([])
})

test.describe('T262 phone server: GET /api/phone/chat/<id>/threads and the chat socket', () => {
    let server: PhoneServer
    let bare: PhoneServer
    let base = ''
    let bareBase = ''
    let devices: PhoneDevices
    let dataDir = ''
    const subscribed: string[] = []
    const listeners = new Map<string, Set<() => void>>()
    const pairDevice = (role: 'drive' | 'watch', label: string): { cookie: string; id: string } => {
        const { code } = devices.startPairing(role)
        const paired = devices.pair(code, label)
        if ('error' in paired) throw new Error(paired.error)
        return { cookie: `climanager_phone=${paired.token}`, id: paired.device.id }
    }
    const get = (id: string, cookie?: string, at = base) =>
        fetch(`${at}/api/phone/chat/${encodeURIComponent(id)}/threads`, { headers: { ...(cookie ? { cookie } : {}), origin: at } })
    const deps = (extra: Record<string, unknown>) => ({
        devices,
        push: { forgetOwner: () => undefined, publicKey: () => 'key', keysProblem: () => null, count: () => 0, onStatus: () => undefined } as never,
        tailscale: { read: async () => ({ found: false, owner: null, dnsName: null }), peek: () => null } as never,
        staticDir: dataDir,
        onStateChange: () => undefined,
        statusPoller: { start: () => undefined, stop: () => undefined },
        listSessions: () => ({ sessions: [] }) as never,
        sessionExists: (id: string) => SESSIONS.some((s) => s.id === id),
        conversation: { subscribe: () => undefined, unsubscribe: () => undefined } as never,
        saveAttachment: () => ({ status: 'attached', path: '/tmp/x' }) as never,
        maskLine: (text: string) => text,
        recordPhoneInput: () => undefined,
        terminals: {} as never,
        subscribeConversation: () => () => undefined,
        ...extra
    })

    test.beforeAll(async () => {
        dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 't262-server-'))
        devices = new PhoneDevices(path.join(dataDir, 'devices.json'))
        server = new PhoneServer(deps({
            chatThreads: macThreads,
            subscribeThreads: (sessionId: string, onChange: () => void) => {
                subscribed.push(sessionId)
                let set = listeners.get(sessionId)
                if (!set) listeners.set(sessionId, (set = new Set()))
                set.add(onChange)
                return () => set!.delete(onChange)
            }
        }) as never)
        base = `http://127.0.0.1:${(await server.apply({ enabled: true, port: 0 } as never)).port}`
        bare = new PhoneServer(deps({}) as never)
        bareBase = `http://127.0.0.1:${(await bare.apply({ enabled: true, port: 0 } as never)).port}`
    })
    test.afterAll(() => {
        server.stop()
        bare.stop()
        fs.rmSync(dataDir, { recursive: true, force: true })
    })

    test('drive and view-only read the Mac rows; no cookie or a revoked device 401; unknown 404; foreign POST 403', async () => {
        const drive = await get(PARENT, pairDevice('drive', 'Driver').cookie)
        expect(drive.status).toBe(200)
        expect(await drive.json()).toEqual({ threads: macThreads(PARENT) })
        const watch = await get(PARENT, pairDevice('watch', 'Watcher').cookie)
        expect(watch.status, 'a view-only device sees the chips: tapping one only opens a session to read').toBe(200)
        expect(await watch.json()).toEqual({ threads: macThreads(PARENT) })
        // a parent with no forks: an empty list, not an error
        const none = await get(OTHER_CHILD, pairDevice('drive', 'Driver 2').cookie)
        expect(await none.json()).toEqual({ threads: [] })

        expect((await get(PARENT)).status).toBe(401)
        const gone = pairDevice('watch', 'Gone')
        expect((await get(PARENT, gone.cookie)).status).toBe(200)
        devices.revoke(gone.id)
        expect((await get(PARENT, gone.cookie)).status).toBe(401)

        const cookie = pairDevice('drive', 'Driver 3').cookie
        const unknown = await get('no-such-session', cookie)
        expect(unknown.status).toBe(404)
        expect(((await unknown.json()) as { error: string }).error).toBe('unknown_session')
        // GETs are read from the page's own origin or none (as every phone GET); a change from elsewhere is refused
        const foreign = await fetch(`${base}/api/phone/chat/${PARENT}/threads`, { method: 'POST', headers: { cookie, origin: 'https://evil.example', 'content-type': 'application/json' }, body: '{}' })
        expect(foreign.status).toBe(403)
        // the route reads only: a POST from the page itself changes nothing
        const post = await fetch(`${base}/api/phone/chat/${PARENT}/threads`, { method: 'POST', headers: { cookie, origin: base, 'content-type': 'application/json' }, body: '{}' })
        expect(post.status).not.toBe(200)

        // a server wired without threads (older main): no such route
        const bareDevices = cookie
        const old = await get(PARENT, bareDevices, bareBase)
        expect(old.status).toBe(404)
    })

    test('a chip change reaches the open chat socket as { type: "threads" }; it ends with the socket; foreign origin 403', async () => {
        const { cookie } = pairDevice('watch', 'Socket watcher')
        const before = subscribed.length
        const ws = new WebSocket(`ws://127.0.0.1:${new URL(base).port}/api/phone/chat/${PARENT}/events`, { headers: { cookie, origin: base } })
        const messages: unknown[] = []
        ws.on('message', (raw) => messages.push(JSON.parse(String(raw))))
        await new Promise<void>((resolve, reject) => {
            ws.once('open', () => resolve())
            ws.once('error', reject)
        })
        await expect.poll(() => subscribed.length).toBe(before + 1)
        expect(subscribed.at(-1)).toBe(PARENT)
        expect(listeners.get(PARENT)?.size).toBe(1)
        // one of each at once: the page read its chat and chips before this socket subscribed, a change in between is read again
        await expect.poll(() => messages.length).toBe(2)
        expect(messages).toEqual([{ type: 'changed', revision: 0 }, { type: 'threads' }])
        for (const listener of listeners.get(PARENT)!) listener()
        await expect.poll(() => messages.length).toBe(3)
        expect(messages[2]).toEqual({ type: 'threads' })
        ws.close()
        await expect.poll(() => listeners.get(PARENT)?.size).toBe(0)

        const refused = await new Promise<number>((resolve) => {
            const other = new WebSocket(`ws://127.0.0.1:${new URL(base).port}/api/phone/chat/${PARENT}/events`, { headers: { cookie, origin: 'https://evil.example' } })
            other.on('unexpected-response', (_req, res) => resolve(res.statusCode ?? 0))
            other.on('open', () => resolve(101))
            other.on('error', () => undefined)
        })
        expect(refused).toBe(403)
        expect(subscribed.length, 'a refused socket subscribes to nothing').toBe(before + 1)
    })
})
