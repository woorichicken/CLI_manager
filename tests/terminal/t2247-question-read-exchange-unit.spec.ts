import { expect, test } from '@playwright/test'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { HostCatalog } from '../../src/main/HostCatalog'
import { readSharedItem, type SharedItem } from '../../src/shared/sharedWork'
import { CatalogNet, type SimMac } from './fixtures/host-catalog-net'

/**
 * T2247 — a question marked read, as the other Macs of the group know it: it goes beside the items as their deadlines do.
 * An app that knows the deadlines and not this mark can be the owner, the one in between or the reader, and be updated
 * later; the items and the deadlines come meanwhile as before.
 */

const NEWER_KIND = 'checklist-item-read'
const withoutMarks = (body: Buffer | undefined): Buffer => Buffer.from(JSON.stringify(JSON.parse(body!.toString()), (key, value) =>
    key === 'items' && Array.isArray(value) ? value.filter((entry) => entry?.kind !== NEWER_KIND) : value))

const question = (more: { askRead?: boolean; ask?: string; due?: string } = {}): SharedItem[] => [
    readSharedItem({ kind: 'checklist', id: 'trip', rev: '0123456789abcdef', title: 'Trip', createdAt: 1, tags: [], starred: false })!,
    readSharedItem({ kind: 'checklist-item', id: 'seats', rev: '0123456789abcdef', checklistId: 'trip', n: 1, text: 'Seats', status: 'needs_you', due: more.due ?? '2027-02-01', askRead: more.askRead, ask: { id: more.ask ?? 'q1', text: 'Which?', replies: [], at: 5 } })!
]

let net: CatalogNet
const older = new Set<string>()
test.beforeEach(() => {
    older.clear()
    net = new CatalogNet()
    const exchange = net.exchange.bind(net)
    net.exchange = async (from, host, request) => {
        if (!older.has(from.name) && !older.has(host.target)) return exchange(from, host, request)
        const answer = await exchange(from, host, { ...request, body: withoutMarks(request.body) })
        return { ...answer, body: withoutMarks(answer.body) }
    }
})
test.afterEach(() => net.close())

const catalog = (name: string): HostCatalog => net.macs.get(name)!.catalog as unknown as HostCatalog
const rounds = async (count = 5): Promise<void> => { for (let i = 0; i < count; i++) await net.round() }
const change = (writer: SimMac, items: SharedItem[]): void => {
    writer.items = items
    ;(writer.catalog as unknown as HostCatalog).ownChanged()
}
const seen = (at: string): { read: boolean; due?: string; ask?: string | null } | undefined => {
    const { item } = catalog(at).items('checklist-item').find((entry) => entry.item.id === 'seats') ?? {}
    return item && { read: !!item.askRead, due: item.due, ask: item.ask?.id }
}
/** An app of another version on the same files. The older one keeps no such mark, nor says it knows the kind. */
function install(name: string, version: 'older' | 'this'): void {
    const mac = net.macs.get(name)!
    catalog(name).stop()
    const file = join(mac.dir, 'shared-items.json')
    if (version === 'this' && existsSync(file)) {
        const kept = JSON.parse(readFileSync(file, 'utf8'))
        kept.dues = { ...kept.dues, kinds: ['checklist-item-due'], items: kept.dues.items.filter((entry: { kind: string }) => entry.kind !== NEWER_KIND) }
        writeFileSync(file, JSON.stringify(kept))
    }
    if (version === 'older') older.add(name)
    else older.delete(name)
    net.start(mac)
}
function chain(items: SharedItem[]): SimMac {
    net.add('reader')
    net.add('relay')
    const writer = net.add('writer', { items })
    net.link('reader', 'relay')
    net.link('relay', 'writer')
    return writer
}

test('T2247 read, unread and asked again reach every Mac, through one in between too', async () => {
    const writer = chain(question())
    await rounds()
    expect(seen('reader')).toEqual({ read: false, due: '2027-02-01', ask: 'q1' })
    for (const [items, expected] of [
        [question({ askRead: true }), { read: true, due: '2027-02-01', ask: 'q1' }],
        [question(), { read: false, due: '2027-02-01', ask: 'q1' }],
        [question({ askRead: true }), { read: true, due: '2027-02-01', ask: 'q1' }],
        [question({ ask: 'q2' }), { read: false, due: '2027-02-01', ask: 'q2' }]
    ] as const) {
        change(writer, [...items])
        await rounds(4)
        for (const at of ['relay', 'reader']) expect(seen(at), at).toEqual(expected)
    }
})

test('T2247 a mark for the question before does not count for the one that is here', async () => {
    const writer = chain(question({ askRead: true }))
    await rounds()
    // the newer question comes, the mark's end is lost on the way
    const exchange = net.exchange.bind(net)
    net.exchange = async (from, host, request) => {
        const answer = await exchange(from, host, request)
        return { ...answer, body: Buffer.from(JSON.stringify(JSON.parse(answer.body.toString()), (key, value) => (key === 'dues' ? undefined : value))) }
    }
    change(writer, question({ ask: 'q2' }))
    await rounds(3)
    expect(seen('relay')).toEqual({ read: false, due: '2027-02-01', ask: 'q2' })
})

for (const old of ['reader', 'relay', 'writer']) test(`T2247 the ${old} on an older app: items and deadlines as before, and its update brings the mark to it`, async () => {
    const writer = chain(question({ askRead: old !== 'writer' }))
    install(old, 'older')
    await rounds()
    for (const at of ['relay', 'reader']) expect(seen(at), at).toMatchObject({ due: '2027-02-01', ask: 'q1' })
    expect(seen(old === 'reader' ? 'reader' : 'relay')!.read, 'not known there').toBe(false)
    install(old, 'this')
    change(writer, question({ askRead: true }))
    await rounds()
    for (const at of old === 'relay' ? ['relay'] : ['relay', 'reader']) expect(seen(at), at).toEqual({ read: true, due: '2027-02-01', ask: 'q1' })
})

test('T2247 a restart keeps it, and nothing is sent while nothing changes', async () => {
    chain(question({ askRead: true }))
    await rounds()
    for (const name of ['reader', 'relay', 'writer']) net.restart(name)
    await rounds(3)
    net.resetStats()
    await rounds(3)
    expect(seen('reader')!.read).toBe(true)
    const parts = net.wire.flatMap((call) => [call.asked.shared?.dues, call.answered.shared?.dues])
    expect(parts.reduce((sum, part) => sum + (part?.items?.length ?? 0), 0)).toBe(0)
})
