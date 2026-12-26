import { expect, test } from '@playwright/test'
import { ComponentRunner, loadComponent } from './fixtures/component-runner'

/**
 * T1568 (unit) — words typed in a session's memo on the phone that the Mac did not take, because its save was refused or
 * failed after the page had moved to another session: the memo asks about them when it is opened again, with the band it
 * has. The real panel, no window; the Mac is a stand-in that keeps pages by session and refuses an old version.
 */

const PANEL = 'src/renderer/src/phone/PhoneMemoPanel.tsx'
const START: Record<string, string[]> = { A: ['ALPHA'], B: ['BRAVO'], C: ['CHARLIE'] }
interface Write { to: string; pages: string[]; status: number | 'cut' }
/** What becomes of a save that waits: it goes on, its connection is cut before the Mac has it, or only its answer is lost. */
type End = 'goes' | 'cut' | 'answer lost' | 'answer waits' | 'refused'

const pause = (ms = 0): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const browser = globalThis as unknown as Record<string, unknown>
const FAKED = ['window', 'document', 'fetch', 'localStorage', 'setInterval', 'clearInterval']
const real = Object.fromEntries(FAKED.map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)]))
const fake = (name: string, value: unknown): void => { Object.defineProperty(globalThis, name, { value, configurable: true, writable: true }) }
test.afterEach(() => {
    for (const name of FAKED) {
        const own = real[name]
        if (own) Object.defineProperty(globalThis, name, own)
        else delete browser[name]
    }
})

async function phone(secretPages: Record<string, number[]> = {}) {
    const store = structuredClone(START)
    const writes: Write[] = []
    const stored: unknown[] = []
    const waiting: Record<string, (end: End) => void> = {}
    const holds = new Set<string>()
    const slowReads = new Map<string, () => void>()
    const ticks = new Set<() => void>()
    const version = (pages: string[]): string => JSON.stringify(pages)
    const view = (id: string) => ({ pages: store[id], hidden: store[id].map((_, i) => secretPages[id]?.includes(i) === true), revision: version(store[id]) })
    const json = (status: number, body: unknown) => ({ ok: status < 400, status, json: async () => structuredClone(body) })
    const down = { offline: false, gone: false, broken: false }

    fake('window', globalThis)
    const page = { visibilityState: 'visible', activeElement: null as unknown, addEventListener() {}, removeEventListener() {} }
    fake('document', page)
    fake('localStorage', { getItem: () => null, setItem: (...given: unknown[]) => stored.push(given), removeItem() {} })
    fake('setInterval', (run: () => void) => { ticks.add(run); return run })
    fake('clearInterval', (run: () => void) => { ticks.delete(run) })
    fake('fetch', async (url: string, init: { method?: string; body?: string } = {}) => {
        const id = decodeURIComponent(url.split('/').pop()!)
        if (init.method !== 'POST') {
            if (down.offline) throw new TypeError('Failed to fetch')
            const answer = json(200, view(id))
            if (slowReads.has(id)) await new Promise<void>((go) => { slowReads.set(id, go) })
            return answer
        }
        const { pages, revision } = JSON.parse(init.body!) as { pages: string[]; revision: string }
        const write: Write = { to: id, pages, status: 'cut' }
        writes.push(write)
        const end = holds.delete(id) ? await new Promise<End>((go) => { waiting[id] = go }) : 'goes'
        if (end === 'cut' || down.offline) throw new TypeError('Failed to fetch')
        if (end === 'refused' || down.broken) return json((write.status = 500), { error: 'broken' })
        if (down.gone) return json((write.status = 404), { error: 'unknown_session' })
        const isCurrent = revision === version(store[id])
        if (isCurrent) store[id] = pages
        write.status = isCurrent ? 200 : 409
        if (end === 'answer lost') throw new TypeError('Failed to fetch')
        const answer = json(write.status, isCurrent ? { status: 'saved', revision: version(pages) } : { status: 'memo_changed', message: 'changed', ...view(id) })
        if (end === 'answer waits') await new Promise<void>((go) => { waiting[id] = () => go() })
        return answer
    })

    const { PhoneMemoPanel } = await loadComponent<{ PhoneMemoPanel: (props: unknown) => unknown }>(PANEL)
    const open = async (sessionId: string, canWrite = true) => {
        const box = { value: '', focus() { page.activeElement = box } }
        const pad = new ComponentRunner(PhoneMemoPanel, { sessionId, name: sessionId, canWrite, onClose() {} }, (props) => (props['data-testid'] === 'phone-memo-input' ? box : null))
        const settle = async (): Promise<void> => {
            await pause(5)
            pad.act(() => undefined)
        }
        await settle()
        const words = (drawn = pad.byTestId('phone-memo-text')[0]): string => drawn.children.flatMap((child) => pad.all((d) => d.type === 'span' || d.type === 'p', child)).map((d) => String(d.props.children)).join('')
        const has = (id: string): boolean => pad.byTestId(id).length > 0
        return {
            settle,
            band: () => (has('phone-memo-conflict') ? pad.byTestId('phone-memo-conflict')[0].props['data-reason'] : null),
            bandWords: () => String(pad.all((d) => d.type === 'span', pad.byTestId('phone-memo-conflict')[0])[0].props.children),
            shown: () => (has('phone-memo-input') ? pad.byTestId('phone-memo-input')[0].props.value : words()),
            isSecret: () => has('phone-memo-hidden'),
            type(text: string): void {
                if (!has('phone-memo-input')) pad.act(() => pad.byTestId('phone-memo-text')[0].props.onClick({ target: { closest: () => null } }))
                page.activeElement = box
                pad.act(() => pad.byTestId('phone-memo-input')[0].props.onChange({ target: { value: text } }))
            },
            /** The caret leaves the page: what was typed is sent at once. */
            async leavePage(): Promise<void> {
                page.activeElement = null
                pad.act(() => pad.byTestId('phone-memo-input')[0].props.onBlur())
                await settle()
            },
            async press(id: string): Promise<void> {
                pad.act(() => pad.byTestId(id)[0].props.onClick())
                await settle()
            },
            /** The next of the reads that an open pad makes every two seconds. */
            async read(): Promise<void> {
                for (const tick of ticks) tick()
                await settle()
            },
            async role(may: boolean): Promise<void> {
                pad.update({ canWrite: may })
                await settle()
            },
            async away(): Promise<void> {
                page.activeElement = null
                pad.unmount()
                await pause(5)
            }
        }
    }
    type Pad = Awaited<ReturnType<typeof open>>
    /** The first words leave and wait, more are typed, and the page moves to another session. */
    const moveWhileSaving = async (id: string, first: string, more = first): Promise<Pad> => {
        const pad = await open(id)
        holds.add(id)
        pad.type(first)
        await pad.leavePage()
        expect(writes.at(-1)).toMatchObject({ to: id, pages: [first] })
        if (more !== first) pad.type(more)
        await pad.away()
        return pad
    }
    const release = (id: string) => {
        const go = waiting[id]
        return async (how: End): Promise<void> => {
            go(how)
            await pause(10)
        }
    }
    const end = (id: string, how: End): Promise<void> => release(id)(how)
    /** The next reads of that memo wait until the returned function is called. */
    const holdReads = (id: string) => {
        slowReads.set(id, () => undefined)
        return async (): Promise<void> => {
            const go = slowReads.get(id)!
            slowReads.delete(id)
            go()
            await pause(10)
        }
    }
    return { store, writes, stored, holdReads, down, open, moveWhileSaving, release, end }
}

const refuse = async (at: Awaited<ReturnType<typeof phone>>): Promise<void> => {
    await at.moveWhileSaving('A', 'ALPHA from the phone')
    at.store.A = ['ALPHA from the Mac']
    await at.end('A', 'goes')
    expect(at.writes.map((write) => write.status)).toEqual([409])
}

test('T1568 refused after the page moved: the memo asks when it is opened again, and keeps the phone\'s words when told to', async () => {
    const at = await phone()
    await refuse(at)
    const other = await at.open('B')
    expect(other.band()).toBeNull()
    expect(other.shown()).toBe('BRAVO')
    await other.away()

    const again = await at.open('A')
    expect(again.band()).toBe('changed')
    expect(again.bandWords()).toBe('Changed on the Mac while you were writing.')
    expect(again.shown()).toBe('ALPHA from the phone')
    await again.read()
    expect(at.store.A, 'nothing is written over the Mac\'s words by itself').toEqual(['ALPHA from the Mac'])
    expect(at.writes).toHaveLength(1)

    await again.press('phone-memo-keep-mine')
    expect(at.store.A).toEqual(['ALPHA from the phone'])
    expect(at.writes).toHaveLength(2)
    expect(again.band()).toBeNull()
    await again.away()
    const later = await at.open('A')
    expect(later.band()).toBeNull()
    expect(at.writes).toHaveLength(2)
    expect(at.stored, 'nothing is put in the phone\'s storage').toEqual([])
})

test('T1568 refused, and the Mac\'s words taken: nothing is sent, and it does not ask again', async () => {
    const at = await phone()
    await refuse(at)
    const again = await at.open('A')
    await again.press('phone-memo-load-mac')
    expect(again.shown()).toBe('ALPHA from the Mac')
    await again.away()
    const later = await at.open('A')
    expect(later.band()).toBeNull()
    expect(later.shown()).toBe('ALPHA from the Mac')
    expect(at.writes).toHaveLength(1)
})

test('T1568 failed after the page moved: all that was typed is there, sent only when told to', async () => {
    const at = await phone()
    await at.moveWhileSaving('A', 'ALPHA one', 'ALPHA one two')
    await at.end('A', 'cut')
    at.down.offline = true
    const without = await at.open('A')
    expect(without.band(), 'the Mac does not answer yet').toBeNull()
    at.down.offline = false
    await without.read()
    expect(without.band()).toBe('unsaved')
    expect(without.bandWords()).toBe('The Mac does not have your last change.')
    expect(without.shown()).toBe('ALPHA one two')
    expect(at.writes).toHaveLength(1)
    await without.press('phone-memo-keep-mine')
    expect(at.store.A).toEqual(['ALPHA one two'])
})

test('T1568 only the answer was lost: no question when the Mac has the words, one when more was typed', async () => {
    const same = await phone()
    await same.moveWhileSaving('A', 'ALPHA one')
    await same.end('A', 'answer lost')
    const kept = await same.open('A')
    expect(kept.band()).toBeNull()
    expect(kept.shown()).toBe('ALPHA one')

    const more = await phone()
    await more.moveWhileSaving('A', 'ALPHA one', 'ALPHA one two')
    await more.end('A', 'answer lost')
    const asks = await more.open('A')
    expect(asks.band()).toBe('changed')
    expect(asks.shown()).toBe('ALPHA one two')
})

test('T1568 back before the save fails: the open memo asks, but not under the caret', async () => {
    const at = await phone()
    await at.moveWhileSaving('A', 'ALPHA one')
    const back = await at.open('A')
    expect(back.shown()).toBe('ALPHA')
    back.type('ALPHA')
    await at.end('A', 'cut')
    await back.read()
    expect(back.band()).toBeNull()
    await back.leavePage()
    await back.read()
    expect(back.band()).toBe('unsaved')
    expect(back.shown()).toBe('ALPHA one')
})

test('T1568 two sessions in a row: each memo asks about its own words', async () => {
    const at = await phone()
    await at.moveWhileSaving('A', 'ALPHA one')
    await at.moveWhileSaving('B', 'BRAVO one')
    await at.end('B', 'cut')
    await at.end('A', 'cut')
    const third = await at.open('C')
    expect([third.band(), third.shown()]).toEqual([null, 'CHARLIE'])
    await third.away()
    for (const [id, words] of [['A', 'ALPHA one'], ['B', 'BRAVO one']]) {
        const pad = await at.open(id)
        expect([pad.band(), pad.shown()]).toEqual(['unsaved', words])
        await pad.away()
    }
    expect(at.writes).toHaveLength(2)
})

test('T1568 saved after the page moved: no question', async () => {
    const at = await phone()
    await at.moveWhileSaving('A', 'ALPHA one', 'ALPHA one two')
    await at.end('A', 'goes')
    expect(at.store.A).toEqual(['ALPHA one two'])
    const again = await at.open('A')
    expect([again.band(), again.shown()]).toEqual([null, 'ALPHA one two'])
    expect(at.writes).toHaveLength(2)
})

test('T1568 a device that may only watch: no question and nothing sent, until it may type again', async () => {
    const at = await phone()
    await refuse(at)
    const watch = await at.open('A', false)
    await watch.read()
    expect([watch.band(), watch.shown()]).toEqual([null, 'ALPHA from the Mac'])
    expect(at.writes).toHaveLength(1)
    await watch.role(true)
    expect([watch.band(), watch.shown()]).toEqual(['changed', 'ALPHA from the phone'])
})

test('T1568 the question is there again when the memo was put away without an answer', async () => {
    const at = await phone()
    await refuse(at)
    for (let i = 0; i < 2; i++) {
        const pad = await at.open('A')
        expect([pad.band(), pad.shown()]).toEqual(['changed', 'ALPHA from the phone'])
        await pad.away()
    }
    expect(at.writes).toHaveLength(1)
})

for (const [what, macs, says] of [['the Mac as it was', 'ALPHA', 'unsaved'], ['the Mac changed too', 'ALPHA from the Mac', 'changed']]) {
    test(`T1568 failed, ${what}: the band says which, also after it was put away without an answer`, async () => {
        const at = await phone()
        await at.moveWhileSaving('A', 'ALPHA one')
        await at.end('A', 'cut')
        at.store.A = [macs]
        for (let i = 0; i < 3; i++) {
            const pad = await at.open('A')
            expect([pad.band(), pad.shown()]).toEqual([says, 'ALPHA one'])
            await pad.away()
        }
        at.store.A = ['ALPHA, later']
        const later = await at.open('A')
        expect(later.band()).toBe('changed')
        await later.press('phone-memo-keep-mine')
        expect(at.store.A).toEqual(['ALPHA one'])
        expect(at.writes).toHaveLength(2)
    })
}

test('T1568 told to keep the phone\'s words, and that save fails too: not saved, over the Mac\'s words of then', async () => {
    const at = await phone()
    await refuse(at)
    const pad = await at.open('A')
    at.down.offline = true
    await pad.press('phone-memo-keep-mine')
    expect(pad.band()).toBeNull()
    await pad.away()
    at.down.offline = false
    const again = await at.open('A')
    expect([again.band(), again.shown()]).toEqual(['unsaved', 'ALPHA from the phone'])
})

test('T1568 the bands of a memo that stays open are as they were', async () => {
    const at = await phone()
    const pad = await at.open('A')
    pad.type('ALPHA from the phone')
    at.store.A = ['ALPHA from the Mac']
    await pad.leavePage()
    expect(pad.bandWords()).toBe('Changed on the Mac while you were writing.')
    await pad.press('phone-memo-keep-mine')
    at.store.A = ['ALPHA over it']
    await pad.read()
    expect([pad.band(), pad.bandWords()]).toEqual(['overwritten', 'The Mac saved over your last change.'])
})

test('T1568 back while the save waits, other words typed, and away again: both are asked about, one after the other', async () => {
    const at = await phone()
    await at.moveWhileSaving('A', 'ALPHA one')
    const failFirst = at.release('A')
    await at.moveWhileSaving('A', 'ALPHA two')
    await failFirst('cut')
    await at.end('A', 'cut')
    const pad = await at.open('A')
    const asked: string[] = []
    for (; pad.band(); await pad.read()) {
        asked.push(pad.shown())
        await pad.press('phone-memo-load-mac')
    }
    expect(asked).toEqual(['ALPHA one', 'ALPHA two'])
    expect(pad.shown()).toBe('ALPHA')
    expect(at.writes).toHaveLength(2)
})

test('T1568 put away before its read is answered: that late answer does not take the words along', async () => {
    const at = await phone()
    await at.moveWhileSaving('A', 'ALPHA one')
    await at.end('A', 'cut')
    const answer = at.holdReads('A')
    const pad = await at.open('A')
    await pad.away()
    await answer()
    const again = await at.open('A')
    expect([again.band(), again.shown()]).toEqual(['unsaved', 'ALPHA one'])
    expect(at.writes).toHaveLength(1)
})

test('T1568 the same words sent twice, given up for the Mac\'s, and the second save fails later: not asked again', async () => {
    for (const isFailingFirst of [true, false]) {
        const at = await phone()
        await at.moveWhileSaving('A', 'ALPHA one')
        const first = at.release('A')
        await at.moveWhileSaving('A', 'ALPHA one')
        await first('cut')
        const pad = await at.open('A')
        expect(pad.shown()).toBe('ALPHA one')
        if (isFailingFirst) await at.end('A', 'cut')
        await pad.press('phone-memo-load-mac')
        if (!isFailingFirst) await at.end('A', 'cut')
        await pad.read()
        expect([pad.band(), pad.shown()]).toEqual([null, 'ALPHA'])
        await pad.away()
        const later = await at.open('A')
        expect([later.band(), later.shown()]).toEqual([null, 'ALPHA'])
        await later.away()

        await at.moveWhileSaving('A', 'ALPHA one')
        await at.end('A', 'cut')
        for (let i = 0; i < 2; i++) {
            const typedAgain = await at.open('A')
            expect([typedAgain.band(), typedAgain.shown()], 'the same words, typed after that').toEqual(['unsaved', 'ALPHA one'])
            await typedAgain.away()
        }
    }
})

test('T1568 told to keep the phone\'s words, and the Mac fails twice: they are asked about until it has them', async () => {
    const at = await phone()
    await at.moveWhileSaving('A', 'ALPHA one')
    await at.end('A', 'cut')
    const pad = await at.open('A')
    at.down.broken = true
    await pad.press('phone-memo-keep-mine')
    await pad.away()
    at.down.broken = false
    expect(at.writes.map((write) => write.status)).toEqual(['cut', 500, 500])
    const again = await at.open('A')
    expect([again.band(), again.shown()]).toEqual(['unsaved', 'ALPHA one'])
    await again.press('phone-memo-keep-mine')
    await again.away()
    const later = await at.open('A')
    expect([later.band(), later.shown()]).toEqual([null, 'ALPHA one'])
    expect(at.writes).toHaveLength(4)
})

test('T1568 the device may only watch before the question is answered: the words are there when it may type again', async () => {
    const at = await phone()
    await refuse(at)
    const pad = await at.open('A')
    at.down.offline = true
    await pad.press('phone-memo-keep-mine')
    await pad.role(false)
    await pad.away()
    at.down.offline = false
    const again = await at.open('A')
    expect(again.shown()).toBe('ALPHA from the phone')
})

type Handset = Awaited<ReturnType<typeof phone>>
interface Order { id: string; other: string; words: string; isLate: boolean }
type Asks = [string | null, string]

/** The same words are sent twice, and the first of the two saves fails. */
const sentTwice = async (at: Handset, { id, words }: Order) => {
    await at.moveWhileSaving(id, words)
    const first = at.release(id)
    await at.moveWhileSaving(id, words)
    const second = at.release(id)
    await first('cut')
    return second
}
const reopened = async (at: Handset, id: string): Promise<Asks> => {
    const pad = await at.open(id)
    const asks: Asks = [pad.band(), pad.shown()]
    await pad.away()
    return asks
}
/** Each returns what the memos say when they are opened again, and what they have to say. */
const ORDERS: Record<string, (at: Handset, order: Order) => Promise<Array<{ asks: Asks; expected: Asks }>>> = {
    async 'a read older than the save of other words'(at, { id, words }) {
        const macs = at.store[id]
        await at.moveWhileSaving(id, words)
        const pad = await at.open(id)
        at.store[id] = [words]
        const answer = at.holdReads(id)
        await pad.read()
        at.store[id] = macs
        await at.end(id, 'cut')
        pad.type(`${words}, other`)
        await pad.leavePage()
        await answer()
        await pad.away()
        return [{ asks: await reopened(at, id), expected: ['changed', words] }]
    },
    async 'a read answered after its pad was put away'(at, { id, words, isLate }) {
        const macs = at.store[id]
        await at.moveWhileSaving(id, words)
        await at.end(id, 'cut')
        if (isLate) at.store[id] = [words]
        const answer = at.holdReads(id)
        await (await at.open(id)).away()
        at.store[id] = macs
        await answer()
        return [{ asks: await reopened(at, id), expected: ['unsaved', words] }]
    },
    async 'given up before or after the second save fails'(at, order) {
        const second = await sentTwice(at, order)
        const pad = await at.open(order.id)
        if (!order.isLate) await second('cut')
        await pad.press('phone-memo-load-mac')
        if (order.isLate) await second('cut')
        await pad.read()
        await pad.away()
        return [{ asks: await reopened(at, order.id), expected: [null, at.store[order.id][0]] }]
    },
    async 'saved, and an older save of the same words fails'(at, order) {
        const second = await sentTwice(at, order)
        const pad = await at.open(order.id)
        await pad.press('phone-memo-keep-mine')
        await pad.away()
        if (order.isLate) at.store[order.id] = ['typed on the Mac after it']
        await second('cut')
        return [{ asks: await reopened(at, order.id), expected: [null, at.store[order.id][0]] }]
    },
    async 'kept over the Mac\'s, whose words are newer than a save of the same words'(at, order) {
        const second = await sentTwice(at, order)
        const pad = await at.open(order.id)
        await second('goes')
        at.store[order.id] = ['typed on the Mac after it']
        at.down.broken = order.isLate
        await pad.press('phone-memo-keep-mine')
        await pad.away()
        at.down.broken = false
        return [{ asks: await reopened(at, order.id), expected: ['changed', order.words] }]
    },
    async 'typed again after the Mac changed them, and only then the first save is answered'(at, { id, words, isLate }) {
        await at.moveWhileSaving(id, words)
        const first = at.release(id)
        await first('answer waits')
        const answerFirst = at.release(id)
        at.store[id] = ['typed on the Mac after it']
        await at.moveWhileSaving(id, words)
        const second = at.release(id)
        if (isLate) await second('cut')
        await answerFirst('goes')
        if (!isLate) await second('cut')
        return [{ asks: await reopened(at, id), expected: ['unsaved', words] }]
    },
    async 'given up, typed again, and the older save fails last'(at, order) {
        const second = await sentTwice(at, order)
        const pad = await at.open(order.id)
        await pad.press('phone-memo-load-mac')
        await pad.away()
        await at.moveWhileSaving(order.id, order.words)
        const typedAgain = at.release(order.id)
        for (const fail of order.isLate ? [typedAgain, second] : [second, typedAgain]) await fail('cut')
        return [{ asks: await reopened(at, order.id), expected: ['unsaved', order.words] }]
    },
    async 'two sessions'(at, { id, other, words, isLate }) {
        await at.moveWhileSaving(id, words)
        await at.moveWhileSaving(other, `${words}, there`)
        for (const failing of isLate ? [other, id] : [id, other]) await at.end(failing, 'cut')
        return [
            { asks: await reopened(at, other), expected: ['unsaved', `${words}, there`] },
            { asks: await reopened(at, id), expected: ['unsaved', words] }
        ]
    },
    async 'two pads of one memo'(at, { id, isLate }) {
        const [before] = at.store[id]
        const untouched = await at.open(id)
        at.store[id] = ['typed on the Mac']
        await at.moveWhileSaving(id, before)
        if (isLate) await untouched.away()
        await at.end(id, 'cut')
        if (!isLate) await untouched.away()
        return [{ asks: await reopened(at, id), expected: ['unsaved', before] }]
    }
}

test('T1568 mixed orders of late answers, failures and choices: only the words nobody settled are asked about', async () => {
    let seed = 1568
    const random = (): number => {
        seed = (seed + 0x6d2b79f5) | 0
        let mixed = Math.imul(seed ^ (seed >>> 15), 1 | seed)
        mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed
        return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32
    }
    const both = Object.keys(ORDERS).flatMap((kind) => [true, false].map((isLate) => ({ kind, isLate })))
    const wrong: unknown[] = []
    for (let round = 0; round < 3; round++) {
        for (const { kind, isLate } of both.map((one) => ({ one, at: random() })).sort((a, b) => a.at - b.at).map(({ one }) => one)) {
            const [id, other] = random() < 0.5 ? ['A', 'B'] : ['B', 'A']
            const order: Order = { id, other, words: `words ${round}`, isLate }
            for (const { asks, expected } of await ORDERS[kind](await phone(), order)) {
                if (JSON.stringify(asks) !== JSON.stringify(expected)) wrong.push({ kind, order, asks, expected })
            }
        }
    }
    expect(wrong).toEqual([])
})

test('T1568 a page that hides a secret stays read only among the words that were kept', async () => {
    const at = await phone({ A: [0] })
    at.store.A = ['token=[REDACTED]', 'second']
    const pad = await at.open('A')
    await pad.press('phone-memo-next')
    at.down.offline = true
    pad.type('second from the phone')
    await pad.leavePage()
    await pad.away()
    at.down.offline = false
    const again = await at.open('A')
    expect([again.band(), again.shown(), again.isSecret()]).toEqual(['unsaved', 'second from the phone', false])
    await again.press('phone-memo-prev')
    expect(again.isSecret()).toBe(true)
})

test('T1568 a session that is gone on the Mac leaves nothing', async () => {
    const at = await phone()
    await at.moveWhileSaving('A', 'ALPHA one')
    at.down.gone = true
    await at.end('A', 'goes')
    at.down.gone = false
    const pad = await at.open('A')
    expect([pad.band(), pad.shown()]).toEqual([null, 'ALPHA'])
})
