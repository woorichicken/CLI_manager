import { test, expect } from '@playwright/test'
import assert from 'node:assert/strict'
import type { ChatPreferences } from '../../src/shared/conversation'
import { QUICK_REPLY_SOURCE_KEY, QuickReplySource } from '../../src/main/QuickReplySource'
import { quickRepliesView } from '../../src/main/quickReplyApi'
import type { OwnerCallResult } from '../../src/main/OwnerCalls'

/**
 * T2026 — decision 0042 in mixed orders: three Macs that choose each other's list and their own again, change theirs, go
 * off, restart and get another name, that leave the group and are taken in again or make a new one, that cannot save who is in
 * it, or whose list they use, or either, or cannot read the group, with answers that come late and in
 * another order. After every step: each Mac's own list is what its person last made of it; the chosen Mac's is used exactly
 * while it is in the group this Mac knows of; and what is not on the disk is said. `T2026_SEED`, `T2026_RUNS`.
 */

const RUNS = Number(process.env.T2026_RUNS ?? 400)
const FIRST_SEED = Number(process.env.T2026_SEED ?? 1)
const NAMES = ['Book', 'Desk', 'Mini']

function random(seed: number): () => number {
    let state = seed
    return () => {
        state = (state + 0x6d2b79f5) | 0
        let t = Math.imul(state ^ (state >>> 15), 1 | state)
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
        return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296
    }
}

interface Group { rows: Record<string, { name: string }> }
interface Mac {
    name: string; disk: Map<string, unknown>; own: ChatPreferences; had: Set<string>; source: QuickReplySource
    down: boolean; fullForGroup: boolean; fullForChoice: boolean; unread: boolean
    /** Who is in the group, as this Mac knows it and as its disk does. */
    group: Group | null; groupOnDisk: Group | null
    /** The last choice, in use and on the disk. */
    choice: string; choiceOnDisk: string
}

async function run(seed: number): Promise<{ used: number; late: number; rejoined: number }> {
    const next = random(seed)
    const pick = <T>(all: readonly T[]): T => all[Math.floor(next() * all.length)]
    const did: string[] = []
    const macs = new Map<string, Mac>()
    const onTheWay: Array<() => void> = []
    const counts = { used: 0, late: 0, rejoined: 0 }
    const all = (): Group => ({ rows: Object.fromEntries(NAMES.map((name) => [name, { name }])) })
    let group: Group | null = all()
    const rowsOf = (mac: Mac): Group['rows'] => (mac.unread || !mac.group?.rows[mac.name] ? {} : mac.group.rows)
    const settled = async (): Promise<void> => { for (let i = 0; i < 4; i++) await Promise.resolve() }
    const start = (mac: Mac): void => {
        const source: QuickReplySource = new QuickReplySource({
            store: {
                get: (key) => structuredClone(mac.disk.get(key)),
                set: (key, value) => {
                    // the app that quit writes nothing any more
                    if (mac.source !== source) return
                    if (mac.fullForChoice) throw new Error('ENOSPC')
                    mac.disk.set(key, structuredClone(value))
                    mac.choiceOnDisk = mac.choice
                }
            },
            macs: () => Object.entries(rowsOf(mac)).filter(([id]) => id !== mac.name).map(([id, { name }]) => ({ id, name })),
            read: (id) => new Promise<OwnerCallResult>((done) => {
                const there = macs.get(id)!
                const answer: OwnerCallResult = there.down ? { ok: false, why: 'unreachable', message: 'off' } : { ok: true, body: JSON.parse(JSON.stringify({ ...quickRepliesView(there.source.chat()), from: there.source.from })) }
                onTheWay.push(() => done(answer))
            }),
            onChange: () => undefined
        })
        mac.source = source
        mac.group = mac.groupOnDisk
        mac.choice = mac.choiceOnDisk
        source.start()
    }
    const edit = (mac: Mac): void => {
        const quickReplies = Array.from({ length: Math.floor(next() * 4) }, () => `${mac.name}-${Math.floor(next() * 5)}`)
        mac.own = { enterSends: false, quickReplies: [...new Set(quickReplies)], quickReplyColors: next() < 0.5 && quickReplies.length ? { [quickReplies[0]]: 'teal' } : undefined }
        mac.disk.set('settings', { fontSize: 12, chat: structuredClone(mac.own) })
        mac.had.add(shown(mac.own))
    }
    const shown = (chat: ChatPreferences | undefined): string => JSON.stringify(quickRepliesView(chat).quickReplies)
    /** What is said of the group reaches a Mac: in use at once, on the disk when it takes it. */
    const hear = (mac: Mac): void => {
        mac.group = structuredClone(group)
        if (!mac.fullForGroup) mac.groupOnDisk = mac.group
        mac.source.checkGroup()
    }
    // `node:assert`: a hundred thousand steps of `expect` take minutes
    const check = (): void => {
        for (const mac of macs.values()) {
            const say = (what: string): string => `seed ${seed}: ${did.join(' · ')} — ${mac.name} ${what}`
            assert.deepEqual(JSON.parse(JSON.stringify(mac.disk.get('settings'))), JSON.parse(JSON.stringify({ fontSize: 12, chat: mac.own })), say('has another list of its own'))
            const { from } = mac.source
            const chosen = mac.choice
            assert.equal(from?.id ?? '', rowsOf(mac)[chosen] ? chosen : '', say(`uses ${from?.id}, chose ${mac.choice}`))
            const used = shown(mac.source.chat())
            const isOwn = used === shown(mac.own)
            assert(isOwn || (from && macs.get(from.id)!.had.has(used)), say(`uses ${used} from ${from?.id}`))
            assert.equal(mac.source.chat()?.enterSends, false)
            const onDisk = mac.disk.get(QUICK_REPLY_SOURCE_KEY) as { list?: unknown } | null | undefined
            const isSaved = mac.choice === mac.choiceOnDisk && (!from || JSON.stringify(onDisk?.list ?? null) === JSON.stringify(mac.source.view().list))
            assert(isSaved || (chosen && !from) || mac.source.view().problem?.includes('could not be saved'), say('does not say that it is not saved'))
            if (!isOwn) counts.used += 1
        }
    }
    for (const name of NAMES) macs.set(name, { name, disk: new Map(), own: {}, had: new Set(), down: false, fullForGroup: false, fullForChoice: false, unread: false, source: null as never, group: null, groupOnDisk: structuredClone(group), choice: '', choiceOnDisk: '' })
    for (const mac of macs.values()) { edit(mac); start(mac) }
    for (let step = 0; step < 50; step++) {
        const mac = macs.get(pick(NAMES))!
        const kind = next()
        if (kind < 0.18) { edit(mac); did.push(`${mac.name} edits`) }
        else if (kind < 0.34) {
            const ref = pick([null, ...NAMES])
            const before = mac.choice
            mac.choice = ref && rowsOf(mac)[ref] && ref !== mac.name ? ref : ''
            if (mac.source.choose(ref) !== 'done') mac.choice = before
            did.push(`${mac.name} chooses ${ref}`)
        } else if (kind < 0.4) { mac.down = !mac.down; did.push(`${mac.name} ${mac.down ? 'off' : 'back'}`) }
        else if (kind < 0.44) { mac.fullForGroup = !mac.fullForGroup; did.push(`${mac.name} ${mac.fullForGroup ? 'cannot save' : 'saves'} the group`) }
        else if (kind < 0.5) { mac.fullForChoice = !mac.fullForChoice; did.push(`${mac.name} ${mac.fullForChoice ? 'cannot save' : 'saves'} its choice`) }
        else if (kind < 0.57) { start(mac); did.push(`${mac.name} restarts`) }
        else if (kind < 0.65) {
            const isIn = !!group?.rows[mac.name]
            group ??= { rows: {} }
            if (isIn) delete group.rows[mac.name]
            else group.rows[mac.name] = { name: mac.name }
            did.push(`${mac.name} ${isIn ? 'leaves' : 'is taken in'}`)
            if (!isIn) counts.rejoined += [...macs.values()].filter((one) => one.fullForGroup || one.fullForChoice).length
            // the others hear of it now or later
            for (const one of macs.values()) if (next() < 0.8) hear(one)
        } else if (kind < 0.67) {
            group = group && next() < 0.5 ? null : all()
            for (const one of macs.values()) hear(one)
            did.push(group ? 'a new group' : 'the group ends')
        } else if (kind < 0.69) {
            if (group?.rows[mac.name]) group.rows[mac.name].name += '!'
            for (const one of macs.values()) hear(one)
            did.push(`${mac.name} gets a new name`)
        } else if (kind < 0.72) { mac.unread = !mac.unread; start(mac); did.push(`${mac.name} group ${mac.unread ? 'unread' : 'read'}`) }
        else if (kind < 0.76) { hear(mac); did.push(`${mac.name} hears`) }
        else if (kind < 0.88) { for (const one of macs.values()) void one.source.look(); did.push('look') }
        else if (onTheWay.length) { const [answer] = onTheWay.splice(Math.floor(next() * onTheWay.length), 1); if (onTheWay.length) counts.late += 1; answer(); did.push('an answer') }
        await settled()
        check()
    }
    for (const mac of macs.values()) {
        Object.assign(mac, { down: false, fullForGroup: false, fullForChoice: false, unread: false })
        hear(mac)
    }
    for (let i = 0; i < 4; i++) {
        for (const mac of macs.values()) void mac.source.look()
        for (const answer of onTheWay.splice(0)) answer()
        await settled()
    }
    check()
    for (const mac of macs.values()) {
        const from = mac.source.from && macs.get(mac.source.from.id)!
        if (from && !from.source.from) expect(shown(mac.source.chat()), `seed ${seed}: ${did.join(' · ')} — ${mac.name} in the end`).toBe(shown(from.own))
        if (from?.source.from) expect(mac.source.view().problem).toContain(`uses the quick replies of ${from.source.from.name}`)
    }
    for (const mac of macs.values()) {
        mac.source.choose(null)
        expect(shown(mac.source.chat())).toBe(shown(mac.own))
        expect(mac.disk.get(QUICK_REPLY_SOURCE_KEY)).toBeNull()
    }
    return counts
}

test('whatever the order, a Mac\'s own list stays what its person made it, and only the chosen Mac\'s is used beside it', async () => {
    const all = { used: 0, late: 0, rejoined: 0 }
    // a full disk is said each time
    const { warn } = console
    console.warn = () => undefined
    for (let seed = FIRST_SEED; seed < FIRST_SEED + RUNS; seed++) {
        const { used, late, rejoined } = await run(seed)
        all.used += used
        all.late += late
        all.rejoined += rejoined
    }
    console.warn = warn
    expect(all.used, 'another Mac\'s list was in use often').toBeGreaterThan(RUNS / 4)
    expect(all.late, 'answers came out of order').toBeGreaterThan(RUNS / 4)
    expect(all.rejoined, 'a Mac was taken in again while one could not save').toBeGreaterThan(RUNS / 4)
})
