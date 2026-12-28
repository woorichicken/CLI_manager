import { expect, test } from '@playwright/test'
import type { HookGroup, HookSnapshot } from '../../src/main/TextHookGroup'
import { TextHookShare, type HookLink } from '../../src/main/TextHookShare'
import type { TextHook } from '../../src/shared/textHooks'

const group = (): HookGroup => ({ id: 'family', members: ['studio', 'book'] })
const rule: TextHook = {
    id: 'rule', name: 'Review', when: ['compact'], target: { all: true }, enabled: true,
    text: 'Read @~/notes.md', createdAt: 10, change: { what: 'added', at: 10, via: 'app' },
    groupId: 'family', macs: 'group'
}

class Mac {
    group: HookGroup | null = group()
    receiving = true
    originals: TextHook[] | null = []
    generation = 'first'
    version = 1
    readonly copies = new Map<string, HookSnapshot>()
    readonly applied: HookSnapshot[] = []
    readonly sends: HookSnapshot[] = []
    readonly calls: string[] = []
    connect: (id: string) => Promise<HookLink | null> = async () => null
    readonly share = new TextHookShare({
        me: () => this.id, group: () => this.group, receiving: () => this.receiving,
        snapshot: (id) => this.snapshot(id),
        connect: (id) => {
            this.calls.push(id)
            return this.connect(id)
        },
        receipt: (id) => {
            const copy = this.copies.get(id)
            return copy ? { generation: copy.generation, version: copy.version } : null
        },
        accept: (id, value) => {
            const packet = value as HookSnapshot
            this.applied.push(packet)
            this.copies.set(id, packet)
            return true
        }
    })

    constructor(readonly id: string) {}

    snapshot(recipientId: string): HookSnapshot | null {
        if (!this.originals || !this.group) return null
        return {
            groupId: this.group.id, ownerId: this.id, recipientId, generation: this.generation,
            version: this.version, hooks: this.originals
        }
    }

    link(other: Mac): HookLink {
        return {
            ...other.share.hello(this.id),
            send: async (packet) => {
                this.sends.push(packet)
                return other.share.receive(this.id, structuredClone(packet))
            }
        }
    }
}

function pair() {
    const studio = new Mac('studio')
    const book = new Mac('book')
    studio.originals = [rule]
    studio.connect = async () => studio.link(book)
    return { studio, book }
}

test('T1904 · aliases share one direct link and unchanged rounds send no hook body', async () => {
    const { studio, book } = pair()
    studio.group!.members.push('book')
    expect(studio.share.status('book')).toBe('Waiting')
    await studio.share.tick()
    expect(studio.calls).toEqual(['book'])
    expect(studio.share.status('book')).toBe('Added')
    expect(book.copies.get('studio')?.hooks).toEqual([rule])
    await studio.share.tick()
    expect(studio.sends).toHaveLength(1)
    book.copies.clear()
    await studio.share.tick()
    expect(book.applied).toHaveLength(2)
})

test('T1904 · offline copies keep working until the current full list replaces them, including an intentional deletion', async () => {
    const { studio, book } = pair()
    await studio.share.tick()
    studio.connect = async () => null
    studio.version++
    studio.originals = [{ ...rule, text: 'Never reached' }]
    await studio.share.tick()
    expect(studio.share.status('book')).toBe('Waiting')
    expect(book.copies.get('studio')?.hooks).toEqual([rule])
    studio.version++
    studio.originals = []
    studio.connect = async () => studio.link(book)
    await studio.share.tick()
    expect(book.applied.map((row) => row.version)).toEqual([1, 3])
    expect(book.copies.get('studio')?.hooks).toEqual([])
    await studio.share.tick()
    expect(studio.sends).toHaveLength(2)
    book.share.receive('studio', studio.sends[0])
    book.share.receive('studio', studio.sends[1])
    expect(book.applied).toHaveLength(2)
})

test('T1904 · a missing store, a rollback or a new disk does not erase the last good list', async () => {
    const { studio, book } = pair()
    studio.version = 4
    await studio.share.tick()
    studio.originals = null
    await studio.share.tick()
    expect(studio.share.status('book')).toBe('Waiting')
    studio.originals = []
    studio.version = 1
    await studio.share.tick()
    studio.generation = 'replacement'
    studio.version = 5
    await studio.share.tick()
    expect(studio.sends).toHaveLength(1)
    expect(book.share.receive('studio', studio.snapshot('book'))).toBe(false)
    expect(book.copies.get('studio')?.hooks).toEqual([rule])
})

test('T1904 · check the direct peer, membership on both ends, version and opt-out before sending words', async () => {
    const { studio, book } = pair()
    studio.connect = async () => ({ ...studio.link(book), supported: false })
    await studio.share.tick()
    expect(studio.share.status('book')).toBe('Update needed')
    studio.connect = async () => studio.link(new Mac('different'))
    await studio.share.tick()
    expect(studio.share.status('book')).toBe('Waiting')
    studio.connect = async () => studio.link(book)
    book.receiving = false
    await studio.share.tick()
    expect(book.share.receive('studio', studio.snapshot('book'))).toBe(false)
    book.receiving = true
    for (const state of [null, { id: 'elsewhere', members: ['book', 'studio'] }, { id: 'family', members: ['book'] }]) {
        book.group = state
        await studio.share.tick()
        expect(book.share.receive('studio', studio.snapshot('book'))).toBe(false)
    }
    book.group = group()
    studio.connect = async () => {
        const link = studio.link(book)
        studio.group = null
        return link
    }
    await studio.share.tick()
    await studio.share.tick()
    expect(studio.sends).toEqual([])
    expect(book.applied).toEqual([])
})

test('T1904 · a third member cannot forward another owner’s words or pass on a different recipient’s list', () => {
    const { studio, book } = pair()
    book.group!.members.push('third')
    const packet = studio.snapshot('book')!
    expect(book.share.receive('third', packet)).toBe(false)
    expect(book.share.receive('studio', studio.snapshot('third'))).toBe(false)
    for (const invalid of [null, {}, { ...packet, version: -1 }, { ...packet, hooks: null }, { ...packet, groupId: 'former' }]) {
        expect(book.share.receive('studio', invalid)).toBe(false)
    }
    expect(book.applied).toEqual([])
})

test('T1904 · no local, session-only, unrelated or undo text goes out even in a bad snapshot', async () => {
    const { studio, book } = pair()
    for (const hook of [
        { ...rule, macs: 'local' as const }, { ...rule, macs: ['studio', 'third'] },
        { ...rule, groupId: 'former' }, { ...rule, target: { sessionIds: ['only-here'] } },
        { ...rule, before: { ...rule, text: 'private draft' } }, { ...rule, text: 'Read @/tmp/private.txt' }
    ]) {
        studio.originals = [hook]
        await studio.share.tick()
    }
    expect(studio.sends).toEqual([])
    expect(book.applied).toEqual([])
})

test('T1904 · a lost acknowledgement is reconciled without retransmitting text', async () => {
    const { studio, book } = pair()
    studio.connect = async () => {
        const link = studio.link(book)
        return { ...link, send: async (packet) => {
            await link.send(packet)
            throw new Error('answer lost')
        } }
    }
    await studio.share.tick()
    expect(studio.share.status('book')).toBe('Waiting')
    await studio.share.tick()
    expect(studio.share.status('book')).toBe('Added')
    expect(studio.sends).toHaveLength(1)
})

test('T1904 · changes while waiting for the first answer cause one fresh pass', async () => {
    const { studio, book } = pair()
    let again: Promise<void> | undefined
    studio.connect = async () => {
        const link = studio.link(book)
        return { ...link, send: async (packet) => {
            const ok = await link.send(packet)
            if (packet.version === 1) {
                studio.version++
                studio.originals = []
                studio.share.invalidate()
                again = studio.share.tick()
            }
            return ok
        } }
    }
    await studio.share.tick()
    await again
    await new Promise(resolve => setImmediate(resolve))
    expect(book.applied.map((row) => row.version)).toEqual([1, 2])
    expect(book.copies.get('studio')?.hooks).toEqual([])
})

test('T1904 · a late success cannot mark the newer pending revision as added', async () => {
    const { studio, book } = pair()
    const statuses: string[] = []
    studio.connect = async () => {
        const link = studio.link(book)
        if (studio.version > 1) statuses.push(studio.share.status('book'))
        return { ...link, send: async packet => {
            const ok = await link.send(packet)
            if (packet.version === 1) {
                studio.version++
                studio.share.invalidate()
                void studio.share.tick()
            }
            return ok
        } }
    }
    await studio.share.tick()
    await new Promise(resolve => setImmediate(resolve))
    expect(statuses).toEqual(['Waiting'])
    expect(studio.share.status('book')).toBe('Added')
})
