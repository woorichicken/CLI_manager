import { test, expect } from '@playwright/test'
import fs from 'fs'
import os from 'os'
import path from 'path'
import {
    checkInboxInput,
    InboxStore,
    INBOX_KEY,
    INBOX_MAX_REQUESTS,
    INBOX_READ_RETENTION_MS,
    INBOX_TEXT_MAX
} from '../../src/main/InboxStore'
import { ControlApiServer } from '../../src/main/ControlApiServer'
import type { ControlApiService } from '../../src/main/ControlApiService'
import { DEFAULT_CONTROL_API, type InboxRequest } from '../../src/shared/types'

/**
 * T53 — InboxStore rules, without Electron: input checks, the repeat rule,
 * the 200 cap, read retention, and what goes when a session goes.
 * The last two are the unknown-field refusals of POST /v1/inbox and the MCP tool inbox_notify, over real HTTP (backlog qa-1217).
 */

function fakeStore(initial: Record<string, unknown> = {}) {
    const data: Record<string, unknown> = { ...initial }
    return { get: (key: string) => data[key], set: (key: string, value: unknown) => void (data[key] = value), data }
}

const base = { sessionId: 's1', kind: 'login' as const, text: 'Sign in', client: 'test' }

test.describe('T53 inbox store', () => {
    test('input: kind defaults to other, text folds to one line and is cut at 200, links are checked', () => {
        expect(checkInboxInput({ text: 'a\n\tb  c ' })).toEqual({ ok: true, kind: 'other', text: 'a b c' })
        const long = checkInboxInput({ kind: 'review', text: 'x'.repeat(250) })
        expect(long.ok && long.text.length).toBe(INBOX_TEXT_MAX)
        expect(checkInboxInput({ kind: 'nope', text: 'x' }).ok).toBe(false)
        expect(checkInboxInput({ text: '   ' }).ok).toBe(false)
        expect(checkInboxInput({}).ok).toBe(false)
        expect(checkInboxInput({ text: 'x', url: '' })).toEqual({ ok: true, kind: 'other', text: 'x' })
        expect(checkInboxInput({ text: 'x', url: 'https://example.com/a' })).toMatchObject({ ok: true, url: 'https://example.com/a' })
        expect(checkInboxInput({ text: 'x', url: 'obsidian://open?vault=v' })).toMatchObject({ ok: true })
        for (const bad of ['javascript:alert(1)', 'data:text/html,hi', 'vbscript:x', 'blob:https://a/b', 'about:blank', 'relative/path', 42]) {
            expect(checkInboxInput({ text: 'x', url: bad }).ok, String(bad)).toBe(false)
        }
        expect(checkInboxInput({ text: 'x', url: `https://e.com/${'a'.repeat(2000)}` }).ok).toBe(false)
    })

    test('T2206 unread requests of a session that is handed over stay, under the session that takes its place', () => {
        const store = fakeStore()
        const changes: number[] = []
        const alerts: string[] = []
        const inbox = new InboxStore(store, (all) => changes.push(all.length), (request) => alerts.push(request.id))
        const read = inbox.add({ ...base, text: 'Seen' }, 1000).request
        inbox.markRead(read.id, 1100)
        const mine = inbox.add({ ...base, url: 'https://e.com/mine' }, 2000).request
        const same = inbox.add({ ...base, sessionId: 's2', url: 'https://e.com/theirs' }, 3000).request
        changes.length = alerts.length = 0
        inbox.forget('s1', 's2')
        expect(inbox.list()).toEqual([same, { ...mine, sessionId: 's2' }])
        expect(changes).toEqual([2])
        expect(alerts).toEqual([])
        const restarted = new InboxStore(store, () => undefined)
        restarted.prune(new Set(['s2']), 4000)
        expect(restarted.markRead(mine.id, 5000)).toMatchObject({ id: mine.id, readAt: 5000 })
        expect(restarted.list({ unreadOnly: true })).toEqual([same])
        restarted.forget('s2')
        expect(restarted.list()).toEqual([])
    })

    test('the same unread request is kept once and moves to the top; after it is read a repeat is new', () => {
        const store = fakeStore()
        const changes: number[] = []
        const inbox = new InboxStore(store, (all) => changes.push(all.length))
        const first = inbox.add(base, 1000)
        inbox.add({ ...base, sessionId: 's2', text: 'Other' }, 2000)
        const repeat = inbox.add({ ...base, url: 'https://e.com/new' }, 3000)
        expect(repeat.created).toBe(false)
        expect(repeat.request.id).toBe(first.request.id)
        expect(inbox.list().map((r) => [r.sessionId, r.at, r.url])).toEqual([['s1', 3000, 'https://e.com/new'], ['s2', 2000, undefined]])
        expect(inbox.list()[0].createdAt).toBe(1000)
        // Another kind or another session is another request.
        expect(inbox.add({ ...base, kind: 'question' }, 3500).created).toBe(true)
        inbox.markRead(first.request.id, 4000)
        expect(inbox.add(base, 5000).created).toBe(true)
        expect(inbox.unreadCount()).toBe(3)
        expect(changes.length).toBeGreaterThan(0)
    })

    test('reading: one, all; unknown id is null', () => {
        const inbox = new InboxStore(fakeStore())
        const a = inbox.add(base, 1).request
        inbox.add({ ...base, text: 'two' }, 2)
        inbox.add({ ...base, sessionId: 's2' }, 3)
        expect(inbox.markRead('nope')).toBeNull()
        expect(inbox.markRead(a.id, 10)?.readAt).toBe(10)
        expect(inbox.markRead(a.id, 20)?.readAt).toBe(10)
        // Reading one leaves the others — even the same session's (report b165acc4).
        expect(inbox.list({ unreadOnly: true }).map((r) => `${r.sessionId}:${r.text}`)).toEqual(['s2:Sign in', 's1:two'])
        expect(inbox.markAllRead(40)).toBe(2)
        expect(inbox.unreadCount()).toBe(0)
    })

    test('over 200, the oldest read requests go first, then the oldest unread', () => {
        const inbox = new InboxStore(fakeStore())
        for (let i = 0; i < INBOX_MAX_REQUESTS; i++) inbox.add({ ...base, text: `r${i}` }, i)
        inbox.markRead(inbox.list().find((r) => r.text === 'r150')!.id)
        inbox.add({ ...base, text: 'new1' }, 1000)
        expect(inbox.list()).toHaveLength(INBOX_MAX_REQUESTS)
        expect(inbox.list().some((r) => r.text === 'r150')).toBe(false)
        expect(inbox.list().some((r) => r.text === 'r0')).toBe(true)
        inbox.add({ ...base, text: 'new2' }, 1001)
        expect(inbox.list()).toHaveLength(INBOX_MAX_REQUESTS)
        expect(inbox.list().some((r) => r.text === 'r0')).toBe(false)
    })

    test('a closed session takes its requests; startup drops missing sessions and old read ones', () => {
        const now = 100 * INBOX_READ_RETENTION_MS
        const seeded: InboxRequest[] = [
            { id: 'old-read', sessionId: 's1', kind: 'login', text: 'a', at: 1, createdAt: 1, readAt: now - INBOX_READ_RETENTION_MS - 1, client: 't' },
            { id: 'fresh-read', sessionId: 's1', kind: 'login', text: 'b', at: 2, createdAt: 2, readAt: now - 1000, client: 't' },
            { id: 'old-unread', sessionId: 's1', kind: 'login', text: 'c', at: 3, createdAt: 3, client: 't' },
            { id: 'gone', sessionId: 'gone', kind: 'login', text: 'd', at: 4, createdAt: 4, client: 't' },
            { id: 's2-req', sessionId: 's2', kind: 'login', text: 'e', at: 5, createdAt: 5, client: 't' }
        ]
        const store = fakeStore({ [INBOX_KEY]: seeded })
        const inbox = new InboxStore(store)
        inbox.prune(new Set(['s1', 's2']), now)
        expect(inbox.list().map((r) => r.id).sort()).toEqual(['fresh-read', 'old-unread', 's2-req'])
        inbox.forget('s1')
        expect(inbox.list().map((r) => r.id)).toEqual(['s2-req'])
        expect((store.data[INBOX_KEY] as InboxRequest[]).map((r) => r.id)).toEqual(['s2-req'])
    })

    test('POST /v1/inbox refuses a field it does not know, naming it and what it takes; a known body goes through', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t53-'))
        const calls: Array<Record<string, unknown>> = []
        const service = {
            clearOpenedBy: () => {},
            notifyInbox: (input: Record<string, unknown>) => {
                calls.push(input)
                return { request: { id: 'r1' }, created: true }
            }
        } as unknown as ControlApiService
        const server = new ControlApiServer({ service, store: fakeStore(), appVersion: 't53', homeDir: home })
        try {
            const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
            expect(state.running, state.error).toBe(true)
            const post = async (body: Record<string, unknown>) => {
                const res = await fetch(state.url + '/v1/inbox', {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/json', 'X-Client-Name': 't53' },
                    body: JSON.stringify(body)
                })
                return { status: res.status, json: await res.json() }
            }

            // backlog qa-1217: a link sent as `link` used to come back 201 with the link silently gone
            const bad = await post({ kind: 'login', text: 'Sign in', link: 'https://example.com/login' })
            expect(bad.status).toBe(400)
            expect(bad.json.error.code).toBe('unknown_field')
            expect(bad.json.error.message).toContain('"link"')
            for (const field of ['kind', 'text', 'url', 'sessionId']) expect(bad.json.error.message).toContain(field)
            expect(bad.json.error.fields).toEqual(['link'])
            expect(calls).toHaveLength(0)

            const two = await post({ text: 'x', link: 'https://a', href: 'https://b' })
            expect(two.status).toBe(400)
            expect(two.json.error.fields).toEqual(['link', 'href'])
            expect(two.json.error.message).toContain('Unknown fields')

            // what senders send today — kind, text, url, sessionId — still goes through
            const good = await post({ kind: 'review', text: 'Look at the draft', url: 'https://example.com/draft', sessionId: 's1' })
            expect(good.status).toBe(200)
            expect(calls).toHaveLength(1)
            expect(calls[0]).toMatchObject({ kind: 'review', text: 'Look at the draft', url: 'https://example.com/draft', sessionId: 's1' })
        } finally {
            await server.apply({ ...DEFAULT_CONTROL_API, enabled: false })
            fs.rmSync(home, { recursive: true, force: true })
        }
    })

    test('the MCP tool inbox_notify refuses an argument it does not take; what it takes goes through', async () => {
        const home = fs.mkdtempSync(path.join(os.tmpdir(), 'climanger-t53-'))
        const calls: Array<Record<string, unknown>> = []
        const service = {
            clearOpenedBy: () => {},
            onChecklistOwner: async () => null,
            notifyInbox: (input: Record<string, unknown>) => {
                calls.push(input)
                return { request: { id: 'r1' }, created: true }
            }
        } as unknown as ControlApiService
        const server = new ControlApiServer({ service, store: fakeStore(), appVersion: 't53', homeDir: home })
        try {
            const state = await server.apply({ ...DEFAULT_CONTROL_API, enabled: true, port: 0 })
            expect(state.running, state.error).toBe(true)
            const notify = async (args: Record<string, unknown>) => {
                const res = await fetch(state.url + '/mcp', {
                    method: 'POST',
                    headers: { Authorization: `Bearer ${state.token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'X-Client-Name': 't53' },
                    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'inbox_notify', arguments: args } })
                })
                return JSON.stringify(await res.json())
            }

            const bad = await notify({ text: 'Sign in', link: 'https://example.com/login' })
            expect(bad).toContain('Unknown argument')
            expect(bad).toContain('link')
            expect(bad).toContain('kind, text, url, session_id')
            expect(calls).toHaveLength(0)

            const good = await notify({ kind: 'review', text: 'Look at the draft', url: 'https://example.com/draft', session_id: 's1' })
            expect(good).toContain('r1')
            expect(calls).toHaveLength(1)
            expect(calls[0]).toMatchObject({ kind: 'review', text: 'Look at the draft', url: 'https://example.com/draft', sessionId: 's1' })

            // what an agent CLI adds by itself is not the caller's mistake
            expect(await notify({ text: 'Sign in', session_id: 's1', wait_for_previous: true, wait_for_previous_tools: true, _meta: {} })).toContain('r1')
            expect(calls).toHaveLength(2)
        } finally {
            await server.apply({ ...DEFAULT_CONTROL_API, enabled: false })
            fs.rmSync(home, { recursive: true, force: true })
        }
    })
})
