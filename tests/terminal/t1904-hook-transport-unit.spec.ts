import { randomUUID } from 'node:crypto'
import { test, expect } from '@playwright/test'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { HostCatalog } from '../../src/main/HostCatalog'
import { TextHooks } from '../../src/main/TextHooks'
import { TextHookShareService } from '../../src/main/TextHookShareService'
import type { HookGroup } from '../../src/main/TextHookGroup'

let dir: string
test.beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 't1904-'))) })
test.afterEach(() => rmSync(dir, { recursive: true, force: true }))

function fixture(members = ['studio', 'book'], text = 'Read this draft', empty = false) {
    let bytes = 0
    let gets = 0
    let sets = 0
    let marks = 0
    const peers = new Map<string, TextHookShareService>()
    const requests: Record<string, unknown>[] = []
    const off = new Set<string>()
    const addresses = new Map<string, string>()
    const broken = new Set<string>()
    const waiting = new Map<string, Promise<void>>()
    const updates: string[] = []
    const replies = new Map<string, unknown>()
    let lost = false
    let old = false
    const add = (id: string, kept = new Map<string, unknown>()) => {
        const group: HookGroup = { id: members[0] === 'studio' ? 'family' : 'g'.repeat(36), members }
        const home = join(dir, id)
        let saves = 0
        const hooks = new TextHooks({
            fileMark: () => String(saves),
            store: { get: (key) => { gets++; return kept.get(key) }, set: (key, value) => { sets++; saves++; kept.set(key, structuredClone(value)) } },
            group: { me: () => id, group: () => group, receipts: () => peers.get(id)?.receipts() ?? {}, problem: () => peers.get(id)?.problem() },
            home, root: join(home, '.climanager'),
            sessions: () => [], ownFolders: () => [], install: () => broken.has(id) ? { problem: 'disableAllHooks' } : {}, onChange: () => undefined
        })
        const service = new TextHookShareService({
            hooks, me: () => id, group: () => group, nameOf: (peer) => peer, apiOn: () => !off.has(id),
            isAt: (peer, target) => peer === target,
            hostOf: (peer) => ({ host: { hostId: peer, name: peer, target: addresses.get(peer) ?? peer }, reachable: !off.has(addresses.get(peer) ?? peer), older: false }),
            onChange: () => updates.push(id),
            call: async (host, request) => {
                if (request.path !== '/v1/hook-copies' || request.method !== 'POST') throw Error('wrong route')
                const body = JSON.parse(request.body!.toString())
                requests.push(body)
                if (waiting.has(host.target)) await waiting.get(host.target)
                if (old) return { status: 404, body: Buffer.from('{"error":{"code":"no_route"}}') }
                const answer = body.kind === 'take' && replies.has(body.key) ? replies.get(body.key)
                    : await peers.get(host.target)!.handle(body, request.client + '@' + id, true)
                if (lost && id === 'book' && body.kind === 'change') {
                    lost = false
                    throw Error('lost')
                }
                const response = Buffer.from(JSON.stringify(answer))
                bytes += request.body!.length + response.length
                return { status: answer ? 200 : 403, body: response }
            }
        })
        peers.set(id, service)
        const tick = async () => {
            for (const to of group.members) {
                if (to === id || off.has(to)) continue
                const mark = old ? undefined : peers.get(to)!.mark(id)
                marks += Buffer.byteLength(JSON.stringify({ hooks: mark })) - 1
                service.seen(to, mark)
            }
            await service.tick()
        }
        return { hooks, service, group, tick, kept }
    }
    const macs = members.map((id) => add(id))
    const [studio, book] = macs
    const input = { name: 'Checklist', text, macs: 'group', for: { all: true } }
    const result = empty ? { ok: true as const, id: '' } : studio.hooks.create(input, { via: 'app' })
    if (!result.ok) throw Error(result.message)
    const round = async () => {
        const calls = requests.length
        const previous = bytes
        const read = gets
        const written = sets
        const overhead = marks
        await Promise.all(macs.map((mac) => mac.tick()))
        return { requests: requests.length - calls, bytes: bytes - previous, marks: marks - overhead, gets: gets - read, sets: sets - written }
    }
    return { replies, addresses, broken, waiting, updates, id: result.id, studio, book, macs, add, input, round, requests, off, lose: () => { lost = true }, setOld: () => { old = true } }
}

test('T1904 · only verified direct requests carry hooks, in responses. An old app gets no copy', async () => {
    const { studio, book, requests, setOld } = fixture()
    await studio.tick()
    expect(studio.service.status('book')).toBe('Added')
    expect(book.hooks.state().hooks[0].text).toBe('Read this draft')
    expect(book.service.checkedAt('studio')).toBeGreaterThan(0)
    expect(requests).toHaveLength(3)
    expect(JSON.stringify(requests)).not.toContain('Read this draft')
    await studio.tick()
    expect(requests).toHaveLength(3)
    for (const req of requests.slice(0, 3)) {
        expect(await book.service.handle(req, 'api', false)).toBeNull()
        expect(await book.service.handle(req, 'api@third', true)).toBeNull()
    }
    setOld()
    await studio.tick()
    expect(studio.service.status('book')).toBe('Update needed')
    expect(book.hooks.state().hooks[0].text).toBe('Read this draft')
    book.group.members = ['book']
    book.service.rangeChanged()
    expect(book.hooks.state().hooks).toEqual([])
})

test('T1904 · an API edit is sent once with the caller and revision, a conflict shows the owner’s current words', async () => {
    const { studio, book, id, requests } = fixture()
    await studio.tick()
    const rev = book.hooks.state().hooks[0].rev!
    const who = { via: 'api' as const, by: 'review agent' }
    const edit = { change: 'update' as const, id, input: { text: 'Latest draft' } }
    expect((await book.service.change(edit, who)).ok).toBe(false)
    expect(await book.service.change({ ...edit, rev }, who)).toMatchObject({ ok: true, id })
    expect(studio.hooks.state().hooks[0].change).toMatchObject({ ...who, macId: 'book' })
    expect(book.hooks.state().hooks[0].text).toBe('Latest draft')
    expect(JSON.stringify(requests)).not.toContain('Latest draft')
    expect(await book.service.change({ ...edit, rev, ownerId: 'studio', input: { text: 'Overwritten' } }, who)).toMatchObject({ ok: false, status: 409 })
    expect(book.hooks.state().hooks[0].text).toBe('Latest draft')
    expect(await book.service.change(edit, who, true)).toMatchObject({ ok: false, status: 403 })
})

test('T1904 · a lost edit answer reads the list back, no second change. Local mute works offline', async () => {
    const { studio, book, id, requests, off, lose } = fixture()
    await studio.tick()
    const who = { via: 'api' as const, by: 'writer' }
    lose()
    const rev = book.hooks.state().hooks[0].rev!
    const reply = await book.service.change({ change: 'update', id, rev, input: { text: 'Done' } }, who)
    expect(reply).toMatchObject({ ok: false })
    expect(requests.filter((req) => req.kind === 'change')).toHaveLength(1)
    expect(book.hooks.state().hooks[0].text).toBe('Done')
    off.add('studio')
    expect(await book.service.change({ change: 'remove', id, rev: book.hooks.state().hooks[0].rev, input: {} }, who)).toMatchObject({ ok: false })
    expect(await book.service.change({ change: 'mute', id, ownerId: 'studio', input: { muted: true } }, who)).toMatchObject({ ok: true })
    expect(studio.hooks.state().hooks[0].text).toBe('Done')
})

test('T1904 · removing and undoing at a peer use the owner, with no previous text in a deleted copy', async () => {
    const { studio, book, id } = fixture()
    await studio.tick()
    const who = { via: 'app' as const }
    const edit = { id, ownerId: 'studio', input: {} }
    const current = () => book.hooks.state().hooks.find((row) => row.id === id)!
    expect(await book.service.change({ ...edit, change: 'remove', rev: current().rev }, who)).toMatchObject({ ok: true })
    expect(JSON.stringify(book.hooks.state())).not.toContain('Read this draft')
    expect(await book.service.change({ ...edit, change: 'undo', rev: current().rev }, who)).toMatchObject({ ok: true })
    expect(current().text).toBe('Read this draft')
    expect(current().before).toBeUndefined()
    const result = await book.service.change({ ...edit, change: 'update', rev: current().rev, input: { macs: ['studio'] } }, who)
    expect(result).toMatchObject({ ok: true, scope: { id, ownerId: 'studio', macs: ['studio'] } })
    expect(JSON.stringify(result)).not.toContain('Read this draft')
    expect(book.hooks.state().hooks).toEqual([])
})

test('T1904 · a direct peer must redeem a live offer exactly once. A self-reported owner cannot submit words', async () => {
    const { studio, book, requests } = fixture()
    await studio.tick()
    const redeemed = requests.find((req) => req.kind === 'take')!
    expect(await studio.service.handle(redeemed, 'hook-share@book', true)).toBeNull()
    const forged = { from: 'studio', to: 'book', groupId: 'family', kind: 'copy', key: 'fake', packet: { hooks: [] } }
    expect(await book.service.handle(forged, 'hook-share@studio', true)).toBeNull()
    expect(book.hooks.state().hooks[0].text).toBe('Read this draft')
    book.hooks.setReceiving(false)
    const before = requests.length
    await studio.tick()
    expect(requests.length - before).toBe(0)
    expect(studio.service.status('book')).toBe('Waiting')
    expect(book.hooks.state().hooks).toEqual([])
})

test('T1904 · an empty first list makes no calls. A replacement disk learns a copy still exists', async () => {
    const { studio, book, add, requests } = fixture()
    await book.tick()
    expect(requests).toEqual([])
    expect(studio.hooks.receipt('book')).toBeNull()
    await studio.tick()
    const replacement = add('studio')
    await replacement.tick()
    expect(replacement.service.problem()).toContain('book')
    expect(book.hooks.state().hooks[0].text).toBe('Read this draft')
    replacement.group.members = ['studio']
    replacement.service.rangeChanged()
    expect(replacement.service.problem()).toBeUndefined()
})

for (const count of [2, 5, 10]) {
    test(`T1904 · JSON traffic for ${count} Macs, one 4 KiB hook each`, async () => {
        const ids = Array.from({ length: count }, (_, i) => String(i).padStart(36, 'a'))
        const { macs, input, round } = fixture(ids, 'x'.repeat(4096))
        for (const mac of macs.slice(1)) expect(mac.hooks.create(input, { via: 'app' }).ok).toBe(true)
        const first = await round()
        const quiet = await round()
        const pairs = count * (count - 1)
        expect(first.requests).toBe(pairs * 3)
        expect(first.bytes).toBeGreaterThan(pairs * 4096)
        expect(quiet).toMatchObject({ requests: 0, bytes: 0, gets: 0, sets: 0 })
        expect(quiet.marks).toBeLessThan(pairs * 280)
        for (const mac of macs) expect(mac.hooks.state().hooks).toHaveLength(count)
        console.log('T1904 JSON', JSON.stringify({ count, first, quiet }))
    })
}

test('T1904 · 30 empty rounds and 30 settled rounds make no calls and never read or write the hook store', async () => {
    const { studio, book, round, input } = fixture(undefined, undefined, true)
    studio.service.start()
    book.service.start()
    const quiet = async () => {
        for (let i = 0; i < 30; i++) {
            const stats = await round()
            expect(stats).toMatchObject({ requests: 0, bytes: 0, gets: 0, sets: 0 })
        }
    }
    await quiet()
    expect(book.hooks.receipt('studio')).toBeNull()
    expect(studio.hooks.create({ ...input, text: 'second' }, { via: 'app' }).ok).toBe(true)
    await round()
    await new Promise(resolve => setImmediate(resolve))
    expect(book.hooks.state().hooks[0].text).toBe('second')
    await quiet()
})

test('T1904 · a rolled back receiver, opt-out and rejoining all converge from the next direct marks', async () => {
    const { studio, book, requests, id, add } = fixture()
    await studio.tick()
    const previous = structuredClone(book.kept.get('textHookCopies'))
    expect(studio.hooks.update(id, { text: 'now' }, { via: 'app' }).ok).toBe(true)
    await studio.tick()
    expect(book.hooks.state().hooks[0].text).toBe('now')
    const rolledBack = add('book', new Map([['textHookCopies', previous]]))
    expect(rolledBack.hooks.state().hooks[0].text).toBe('Read this draft')
    await studio.tick()
    expect(rolledBack.hooks.state().hooks[0].text).toBe('now')
    rolledBack.hooks.setReceiving(false)
    const before = requests.length
    await studio.tick()
    expect(requests).toHaveLength(before)
    rolledBack.hooks.setReceiving(true)
    await studio.tick()
    expect(rolledBack.hooks.state().hooks[0].text).toBe('now')
    rolledBack.group.members = ['book']
    rolledBack.service.rangeChanged()
    expect(rolledBack.hooks.state().hooks).toHaveLength(0)
    rolledBack.group.members = ['book', 'studio']
    rolledBack.service.rangeChanged()
    await studio.tick()
    expect(rolledBack.hooks.state().hooks[0].text).toBe('now')
})

test('T1904 · the catalog reads a mark exclusively from the direct answer, never from a push', async () => {
    const seen: unknown[] = []
    const mark = { groupId: 'family', receiving: true, receipt: null }
    const host = { hostId: 'h', name: 'Peer', target: 'peer' }
    const catalog = new HostCatalog({
        dir: join(dir, 'catalog'), hosts: () => [host], visible: () => false, sessionsHere: () => [],
        ownRows: () => [], dismissed: () => [], macName: () => 'Studio', onChange: () => undefined,
        group: { shares: () => true, members: () => ['peer'], mark: () => '', isAt: (id, target) => id === target },
        hookMark: () => mark, hooksSeen: (id, other) => seen.push({ id, other }),
        call: async () => ({ status: 200, body: Buffer.from(JSON.stringify({ mac: { id: 'peer' }, seq: 1, hooks: mark })) })
    })
    const answer = catalog.answer({ mac: { id: 'peer' }, hooks: { ...mark, receiving: false } })
    expect(answer.hooks).toEqual(mark)
    expect(seen).toEqual([])
    await catalog.readNow(host.hostId)
    host.target = 'outside'
    await catalog.readNow(host.hostId)
    expect(seen).toEqual([{ id: 'peer', other: mark }])
})

test('T1904 · an approved recovery can replace the known revision once, including a member first seen later', async () => {
    const { studio, book, macs, id, add, off } = fixture(['studio', 'book', 'mini'])
    const backup = structuredClone(studio.kept)
    const who = { via: 'app' as const }
    expect(studio.hooks.update(id, { text: 'Newer' }, who).ok).toBe(true)
    await studio.tick()
    const mini = macs[2]
    const old = mini.hooks.receipt('studio')!
    expect(old).toBeTruthy()
    off.add('mini')
    const restored = add('studio', backup)
    await restored.tick()
    expect(restored.service.receipts()).toEqual({ book: old })
    expect(book.hooks.state().hooks[0].text).toBe('Newer')
    const token = restored.hooks.state().recovery!.token
    const result = await restored.service.change({ change: 'recover', input: { token } }, who)
    expect(result.ok).toBe(true)
    await restored.tick()
    expect(restored.service.problem()).toBeUndefined()
    expect(book.hooks.state().hooks[0].text).toBe('Read this draft')
    expect(mini.hooks.state().hooks[0].text).toBe('Newer')
    off.delete('mini')
    await restored.tick()
    expect(mini.hooks.state().hooks[0].text).toBe('Read this draft')
    expect(mini.hooks.receipt('studio')!.generation).not.toBe(old.generation)
    expect(restored.hooks.outgoing('mini')?.replace).toBeUndefined()
})

test('T1904 · a sleeping group member cannot be replaced by another host at a different address', async () => {
    const { studio, book, addresses, off, requests, id } = fixture()
    addresses.set('book', 'outside')
    studio.service.seen('book', book.service.mark('studio'))
    off.add('book')
    await studio.service.tick()
    expect(await studio.service.handle({ from: 'book', to: 'studio', groupId: 'family', kind: 'copy', key: 'fake' }, 'hook-share@book', true)).toBeNull()
    expect(await studio.service.change({ change: 'remove', ownerId: 'book', id, rev: '1', input: {} }, { via: 'app' })).toMatchObject({ ok: false })
    expect(requests).toHaveLength(0)
})

test('T1904 · one slow Mac cannot hold up other delivery notifications or start a retry loop', async () => {
    const { studio, waiting, requests, updates, off } = fixture(['studio', 'book', 'mini'])
    let release!: () => void
    waiting.set('book', new Promise<void>(resolve => { release = resolve }))
    const first = studio.tick()
    await new Promise(resolve => setImmediate(resolve))
    expect(studio.service.status('mini')).toBe('Added')
    const before = updates.slice()
    const repeats = Array.from({ length: 10 }, () => studio.tick())
    off.add('book')
    release()
    await Promise.all([first, ...repeats])
    expect(before).toContain('studio')
    expect(requests.filter(row => row.to === 'book')).toHaveLength(1)
})

test('T1904 · a saved copy with installation disabled waits without resending text', async () => {
    const { studio, book, broken, requests } = fixture()
    broken.add('book')
    for (let i = 0; i < 3; i++) await studio.tick()
    expect(book.hooks.receipt('studio')).toBeTruthy()
    expect(requests.filter(req => req.kind === 'copy')).toHaveLength(1)
    expect(studio.service.status('book')).toBe('Waiting')
    broken.clear()
    book.hooks.start()
    await studio.tick()
    expect(studio.service.status('book')).toBe('Added')
    expect(requests.filter(req => req.kind === 'copy')).toHaveLength(1)
})

test('T1904 · revisions diverging at the same counter require confirmation', async () => {
    const { studio, book, add, id } = fixture()
    const saved = structuredClone(studio.kept)
    studio.hooks.update(id, { text: 'First' }, { via: 'app' })
    await studio.tick()
    const restored = add('studio', saved)
    restored.hooks.update(id, { text: 'Other' }, { via: 'app' })
    await restored.tick()
    expect(restored.service.status('book')).toBe('Waiting')
    expect(restored.service.problem()).toContain('book')
    expect(book.hooks.state().hooks[0].text).toBe('First')
})

test('T1904 · unconfirmed hello cannot change the last checked time', async () => {
    const { studio, requests } = fixture()
    const hello = { from: 'book', to: 'studio', groupId: 'family', kind: 'hello' }
    await studio.service.handle(hello, 'hook-share@book', true)
    await studio.service.handle({ ...hello, kind: 'read', key: 'invalid' }, 'hook-share@book', true)
    expect(studio.service.checkedAt('book')).toBeUndefined()
    expect(requests).toHaveLength(0)
})

test('T1904 · malformed remote editors or edit requests are refused before saving', async () => {
    const { studio, id, replies } = fixture()
    const rev = studio.hooks.state().hooks[0].rev
    const valid = { change: 'update', id, ownerId: 'studio', rev, input: { text: 'Rejected' } }
    const check = async (request: unknown, who: unknown) => {
        const key = randomUUID()
        replies.set(key, { id: 'book', groupId: 'family', offer: { kind: 'change', request, who } })
        const body = { from: 'book', to: 'studio', groupId: 'family', kind: 'change', key }
        expect(await studio.service.handle(body, 'hook-share@book', true)).toBeNull()
    }
    for (const who of [undefined, { via: 'other' }, { via: 'api', by: 'a'.repeat(100000) }, { via: 'app', by: 'a\nb' }]) await check(valid, who)
    for (const fields of [{ input: null }, { input: [] }, { input: 7 }, { rev: 1 }, { id: ['rule'] }]) {
        await check({ ...valid, ...fields }, { via: 'api' })
    }
    expect(studio.hooks.state().hooks[0].text).toBe('Read this draft')
})

test('T1904 · recovery ignores malformed catalog revisions', async () => {
    const { studio } = fixture()
    for (const revision of [undefined, 'short', 'x'.repeat(64), 1]) {
        studio.service.seen('book', { groupId: 'family', receiving: true, applying: true, receipt: { generation: 'old', version: 2, revision } })
        expect(studio.service.receipts()).toEqual({})
    }
})

test('T1904 · two edits after a rollback cannot silently revive a removed hook', async () => {
    const { studio, book, add, id } = fixture()
    const saved = structuredClone(studio.kept)
    studio.hooks.remove(id, { via: 'app' })
    await studio.tick()
    const restored = add('studio', saved)
    restored.hooks.update(id, { text: 'Old branch' }, { via: 'app' })
    restored.hooks.update(id, { text: 'Two changes' }, { via: 'app' })
    await restored.tick()
    expect(restored.service.status('book')).toBe('Waiting')
    expect(restored.hooks.state().recovery).toBeDefined()
    expect(book.hooks.state().hooks[0].change.what).toBe('removed')
})

test('T1904 · choose among registered destinations before ranking two names for one Mac', async () => {
    const hosts = ['lan', 'book'].map(target => ({ hostId: target, name: target, target }))
    const catalog = new HostCatalog({
        dir: join(dir, 'catalog'), hosts: () => hosts, visible: () => false, sessionsHere: () => [],
        ownRows: () => [], dismissed: () => [], macName: () => 'Studio', onChange: () => undefined,
        group: { shares: () => true, members: () => ['book'], mark: () => '', isAt: (id, target) => id === target },
        call: async () => ({ status: 200, body: Buffer.from(JSON.stringify({ mac: { id: 'book' }, seq: 1 })) })
    })
    for (const host of hosts) await catalog.readNow(host.hostId)
    expect(catalog.hostOf('book')?.host.target).toBe('lan')
    expect(catalog.groupHostOf('book')?.host.target).toBe('book')
    hosts.reverse()
    expect(catalog.groupHostOf('book')?.host.target).toBe('book')
    hosts.unshift({ hostId: 'outside', name: 'Other', target: 'outside' })
    await catalog.readNow('outside')
    expect(catalog.groupHostOf('book')?.host.target).toBe('book')
    hosts.splice(1, 1)
    expect(catalog.groupHostOf('book')).toBeNull()
})

for (const path of ['hello', 'accept', 'change', 'read']) {
    test(`T1904 · a restored branch cannot revive a deletion through ${path}`, async () => {
        const { studio, book, add, id, lose, requests } = fixture()
        const who = { via: 'app' as const }
        await studio.tick()
        const saved = structuredClone(studio.kept)
        const stale = book.service.mark('studio')
        studio.hooks.remove(id, who)
        await studio.tick()
        const last = book.hooks.receipt('studio')
        const restored = add('studio', saved)
        restored.hooks.update(id, { text: 'First' }, who)
        restored.hooks.update(id, { text: 'Second' }, who)
        if (path === 'hello') {
            restored.service.seen('book', stale)
            await restored.service.tick()
            expect(restored.service.problem()).toContain('book')
            expect(restored.service.receipts().book).toEqual(last)
        } else if (path === 'accept') {
            expect(book.hooks.accept('studio', restored.hooks.snapshot('book'))).toBe(false)
        } else {
            if (path === 'read') lose()
            const rev = book.hooks.state().hooks[0].rev
            const result = await book.service.change({ change: 'undo', ownerId: 'studio', id, rev, input: {} }, who)
            expect(result.ok).toBe(false)
            expect(requests.some(row => row.kind === path)).toBe(true)
        }
        expect(book.hooks.receipt('studio')).toEqual(last)
        expect(book.hooks.state().hooks[0].change.what).toBe('removed')
    })
}

for (const mode of ['off', 'old']) {
    test(`T1904 · a mismatched peer going ${mode} releases shared edits`, async () => {
        const { studio, book, add, id, setOld } = fixture()
        const saved = structuredClone(studio.kept)
        studio.hooks.update(id, { text: 'Newer' }, { via: 'app' })
        await studio.tick()
        const restored = add('studio', saved)
        await restored.tick()
        expect(restored.hooks.state().recovery).toBeDefined()
        if (mode === 'off') book.hooks.setReceiving(false)
        else setOld()
        await restored.tick()
        expect(restored.service.problem()).toBeUndefined()
        expect(restored.hooks.state().recovery).toBeUndefined()
        expect(restored.hooks.update(id, { text: 'Unblocked' }, { via: 'app' }).ok).toBe(true)
    })
}

test('T1904 · enabling reception reads once without waiting for the next catalog exchange', async () => {
    const { book, requests } = fixture()
    const receive = (receiving: boolean) => book.service.change({ change: 'receive', input: { receiving } }, { via: 'app' })
    await receive(false)
    await receive(true)
    await new Promise(resolve => setImmediate(resolve))
    expect(book.hooks.state().hooks[0]?.text).toBe('Read this draft')
    await receive(true)
    expect(requests.filter(row => row.kind === 'read')).toHaveLength(1)
})

for (const move of [false, true]) {
    test(`T1904 · empty recovery closes the pending slot after reconnect, ID moved = ${move}`, async () => {
        const { studio, book, add, off, macs } = fixture(['studio', 'book', 'mini'])
        if (!move) off.add('mini')
        await studio.tick()
        const mini = macs[2]
        off.add('mini')
        const restored = add('studio')
        await restored.tick()
        const token = restored.hooks.state().recovery!.token
        await restored.service.change({ change: 'recover', input: { token } }, { via: 'app' })
        await restored.tick()
        expect(book.hooks.state().hooks).toHaveLength(0)
        const pending = () => (restored.kept.get('textHookOwner') as any).reset?.pending ?? {}
        expect(pending()).toEqual({ mini: null })
        if (move) {
            restored.group.members = ['studio', 'book', 'desk']
            restored.group.moves = { mini: 'desk' }
            restored.service.rangeChanged()
            expect(pending()).toEqual({ desk: null })
            const desk = add('desk', mini.kept)
            Object.assign(desk.group, restored.group)
            desk.service.rangeChanged()
            expect(desk.hooks.state().hooks).toHaveLength(1)
            await restored.tick()
            expect(desk.hooks.state().hooks).toHaveLength(0)
        } else {
            off.delete('mini')
            await restored.tick()
        }
        expect(pending()).toEqual({})
    })
}
