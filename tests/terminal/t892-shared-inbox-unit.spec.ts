import { test, expect } from '@playwright/test'
import fs from 'fs'
import path from 'path'
import { InboxStore } from '../../src/main/InboxStore'
import { OwnerCalls } from '../../src/main/OwnerCalls'
import { RemoteControlApi } from '../../src/main/RemoteControlApi'
import { INBOX_READS_KEY, SharedInbox } from '../../src/main/SharedInbox'
import type { OwnerMac } from '../../src/shared/sharedCrons'
import { readSharedItem, type SharedInbox as Item } from '../../src/shared/sharedWork'
import type { InboxRequest } from '../../src/shared/types'
import { sandbox, type Sandbox } from './fixtures/fake-ssh-host'
import { memory, owner, type Owner } from './fixtures/owner-mac'

/**
 * T892 — decision 0034 slice 6: another Mac's inbox requests in this Mac's bell. Read here is read there: at once when it
 * answers, later when it is off, and never for something asked again since.
 */

test.describe('T892 another Mac\'s requests', () => {
    let box: Sandbox
    let mini: Owner
    let theirs: InboxStore
    let copied: InboxRequest[]
    let mac: OwnerMac
    let store: ReturnType<typeof memory>
    let sent: string[]
    let now: number

    const copy = (): void => void (copied = theirs.list())
    const make = (): SharedInbox => new SharedInbox({
        store,
        copies: () => copied.map((entry) => ({ owner: 'm', item: { kind: 'inbox', id: entry.id, rev: '0'.repeat(16), sessionId: entry.sessionId, sessionName: 'Mini lead', wants: entry.kind, text: entry.text, url: entry.url ?? null, at: entry.at, readAt: entry.readAt ?? null } as Item })),
        macs: () => [mac], now: () => now,
        ask: async (id, request) => {
            sent.push(request.path)
            return calls.ask(id, request)
        }
    })
    let calls: OwnerCalls

    test.beforeEach(async () => {
        box = sandbox({ tmux: false, apiForward: true })
        theirs = new InboxStore(memory())
        mini = await owner(box, { inbox: theirs })
        store = memory()
        copied = []
        sent = []
        now = 1_000_000
        mac = { id: 'm', name: 'Mini', direct: true, reachable: true, older: false, hostIds: ['h'], asOf: null }
        const api = new RemoteControlApi({ sshBinary: path.join(box.bin, 'ssh'), controlDir: path.join(box.root, 'control'), thisMac: 'Book', timeoutMs: 8_000 })
        calls = new OwnerCalls({
            hostOf: () => ({ host: { target: 'mini', hostId: 'h', name: 'Mini' }, reachable: mac.reachable, older: false }), nameOf: () => 'Mini', apiOn: () => true, readAgain: async () => true,
            call: (host, request) => api.forward(host.target, host.name, { ...request, contentType: 'application/json', client: 'shared' })
        })
    })
    test.afterEach(async () => {
        await mini.stop()
        fs.rmSync(box.root, { recursive: true, force: true })
    })
    const asked = (text: string, at = now): string => theirs.add({ sessionId: 's1', kind: 'login', text, client: 'x' }, at).request.id

    test('shown as its Mac has it; read here counts at once and is read there', async () => {
        const id = asked('Sign in')
        asked('Other')
        copy()
        const inbox = make()
        expect(inbox.rows()).toMatchObject([{ text: 'Other' }, { id, text: 'Sign in', kind: 'login', sessionId: 's1', sessionName: 'Mini lead', owner: { name: 'Mini' } }])
        expect(inbox.markRead((row) => row.id === id)).toBe(true)
        expect(inbox.rows().find((row) => row.id === id)?.readAt, 'before its Mac answers').toBeTruthy()
        expect(inbox.rows().filter((row) => !row.readAt)).toHaveLength(1)
        await expect.poll(() => theirs.unreadCount()).toBe(1)
        copy()
        await inbox.tell()
        expect(store.get(INBOX_READS_KEY), 'nothing left to say').toEqual([])
        expect(sent).toEqual(['/v1/inbox/read'])
        expect(inbox.markRead((row) => row.id === id), 'already read').toBe(false)
    })

    test('off: kept over a restart and told when it is back; asked again meanwhile, it stays unread', async () => {
        const id = asked('Sign in')
        const again = asked('Review')
        copy()
        mac = { ...mac, reachable: false }
        make().markRead(() => true)
        expect(sent).toEqual([])
        expect(store.get(INBOX_READS_KEY)).toHaveLength(2)
        // while it was off the session asked for the review once more
        asked('Review', now + 5_000)

        const later = make()
        expect(later.rows().every((row) => row.readAt)).toBe(true)
        mac = { ...mac, reachable: true }
        copy()
        await later.tell()
        expect(theirs.list().map((entry) => [entry.id, !!entry.readAt])).toEqual([[again, false], [id, true]])
        copy()
        expect(later.rows().find((row) => row.id === again)?.readAt).toBeUndefined()
        await later.tell()
        expect(store.get(INBOX_READS_KEY)).toEqual([])
    })

    test('a call that failed is made again, not at every change; a repeat that raced past the copy is not read', async () => {
        const id = asked('Sign in')
        copy()
        const inbox = make()
        const broken = calls
        calls = { ask: async () => ({ ok: false, why: 'unknown', message: 'no answer' }) } as unknown as OwnerCalls
        inbox.markRead(() => true)
        await inbox.tell()
        await inbox.tell()
        expect(sent).toHaveLength(1)
        calls = broken
        // asked again after the copy was made: its Mac compares the time, not only the id
        asked('Sign in', now + 1)
        now += 60_000
        await inbox.tell()
        expect(sent).toHaveLength(2)
        expect(theirs.list()).toMatchObject([{ id }])
        expect(theirs.unreadCount()).toBe(1)
    })

    test('cleared while its Mac is off, right after it was read: gone there too, but not what was asked again', async () => {
        asked('Sign in')
        const again = asked('Review')
        copy()
        mac = { ...mac, reachable: false }
        const inbox = make()
        inbox.markRead(() => true)
        expect(inbox.clearRead()).toBe(2)
        expect(inbox.rows()).toEqual([])
        asked('Review', now + 5_000)
        mac = { ...mac, reachable: true }
        copy()
        expect(inbox.rows().map((row) => [row.id, row.readAt])).toEqual([[again, undefined]])
        await inbox.tell()
        expect(theirs.list().map((entry) => [entry.id, entry.readAt])).toEqual([[again, undefined]])
        copy()
        await inbox.tell()
        expect(store.get(INBOX_READS_KEY)).toEqual([])
    })

    test('left untold, it is looked at again by itself: after a start with nothing new, and ever more rarely while it fails', async () => {
        const real = globalThis.setTimeout
        const waits: Array<() => void> = []
        globalThis.setTimeout = ((run: () => void, ms?: number, ...rest: unknown[]) => (ms === 30_000 ? (waits.push(run), {}) : real(run, ms, ...rest))) as typeof setTimeout
        try {
            asked('Sign in')
            copy()
            mac = { ...mac, reachable: false }
            make().markRead(() => true)
            waits.length = 0
            const later = make()
            await later.tell()
            expect(waits, 'its Mac is off: looked at again').toHaveLength(1)
            const broken = calls
            calls = { ask: async () => ({ ok: false, why: 'unknown', message: 'no answer' }) } as unknown as OwnerCalls
            mac = { ...mac, reachable: true }
            for (let i = 0; i < 40; i += 1) {
                now += 30_000
                waits.splice(0).forEach((run) => run())
                await new Promise((resolve) => real(resolve, 0))
            }
            expect(sent.length, 'twenty minutes of failing').toBeGreaterThan(3)
            expect(sent.length).toBeLessThan(8)
            calls = broken
            now += 15 * 60_000
            waits.splice(0).forEach((run) => run())
            await expect.poll(() => theirs.unreadCount()).toBe(0)
        } finally {
            globalThis.setTimeout = real
        }
    })

    test('a link is said to be left out only when there was one', () => {
        const item = (url: string | null, text: string): Item | null => readSharedItem({ kind: 'inbox', id: 'a', rev: '0'.repeat(16), sessionId: 's', wants: 'login', text, url, at: 1 }, (value) => value.replace('/Users/x', '~').replace('sk-1', '[REDACTED]')) as Item | null
        expect(item(null, 'see /Users/x/a')).toMatchObject({ cut: true, url: null })
        expect(item(null, 'see /Users/x/a')).not.toHaveProperty('linkCut')
        const cut = item('https://e.com/?k=sk-1', 'go')
        expect(cut).toMatchObject({ url: null, linkCut: true })
        expect(readSharedItem(cut), 'read again by the other Mac').toMatchObject({ linkCut: true })
    })

    test('clear read goes to its Mac; a wild body is refused; a Mac that left takes its reads along', async () => {
        const id = asked('Sign in')
        asked('Review')
        theirs.markRead(id)
        copy()
        const inbox = make()
        expect(inbox.clearRead()).toBe(1)
        expect(inbox.rows(), 'gone here at once').toHaveLength(1)
        await expect.poll(() => theirs.list().length).toBe(1)
        for (const requests of [null, [{ id }], [{ id, seenAt: 'x' }], Array.from({ length: 1_001 }, () => ({ id, seenAt: 1 }))]) {
            expect(await calls.ask('m', { method: 'POST', path: '/v1/inbox/read', body: { requests } })).toMatchObject({ ok: false, status: 400 })
        }
        expect(theirs.unreadCount()).toBe(1)
        mac = { ...mac, reachable: false }
        inbox.markRead(() => true)
        mac = { ...mac, id: 'someone-else' }
        await inbox.tell()
        expect(store.get(INBOX_READS_KEY)).toEqual([])
        expect(inbox.rows()).toEqual([])
    })
})
