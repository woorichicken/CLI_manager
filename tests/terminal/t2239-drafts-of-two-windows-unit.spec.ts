import './fixtures/memory-local-storage'
import { expect, test } from '@playwright/test'

/** T2239 — a window saves the draft that was written in it and leaves the others in storage as they are. */

type DraftStore = typeof import('../../src/renderer/src/components/ChatView/draftStore')
const KEYS = ['chat-drafts', 'chat-draft-targets']

/** The store as each window has it: loaded on its own, over the same storage. */
function openWindow(): DraftStore {
    const key = require.resolve('../../src/renderer/src/components/ChatView/draftStore')
    const loaded = require.cache[key]
    delete require.cache[key]
    try {
        return require(key) as DraftStore
    } finally {
        if (loaded) require.cache[key] = loaded
        else delete require.cache[key]
    }
}
const stored = (key = KEYS[0]): unknown => JSON.parse(localStorage.getItem(key) ?? '{}')
const clear = (): void => KEYS.forEach((key) => localStorage.removeItem(key))
/** Storage refuses every save while `run` goes on. */
function whileFull(run: () => void): void {
    const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!
    const refuse = (): never => { throw new Error('QuotaExceededError') }
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { ...localStorage, setItem: refuse } })
    try {
        run()
    } finally {
        Object.defineProperty(globalThis, 'localStorage', storage)
    }
}
test.beforeEach(clear)
test.afterAll(clear)

test('T2239 a draft of another window, and the conversation it is for, outlive a letter typed here', () => {
    const [a, b] = [openWindow(), openWindow()]
    b.saveDraft('child', 'written in B', undefined, 'conversation 1')
    a.saveDraft('other', 'x', undefined, 'conversation 2')
    expect(stored()).toEqual({ child: 'written in B', other: 'x' })
    expect(stored(KEYS[1])).toEqual({ child: 'conversation 1', other: 'conversation 2' })
    const again = openWindow()
    expect([again.readDraft('child'), again.readDraftTarget('child')]).toEqual(['written in B', 'conversation 1'])
})

test('T2239 a draft sent or deleted in one window does not come back with a save of the other', () => {
    openWindow().saveDraft('child', 'old words', undefined, 'conversation 1')
    const [a, b] = [openWindow(), openWindow()]
    a.saveDraft('child', '')
    b.saveDraft('other', 'x')
    expect(stored()).toEqual({ other: 'x' })
    expect(stored(KEYS[1])).toEqual({})
})

test('T2239 the same session in two windows: the last words stand, with the conversation they are for', () => {
    const [a, b] = [openWindow(), openWindow()]
    a.saveDraft('child', 'from A', undefined, 'conversation 1')
    b.saveDraft('child', 'from B')
    expect(stored()).toEqual({ child: 'from B' })
    a.saveDraft('child', 'from A again', undefined, 'conversation 1')
    const again = openWindow()
    expect([again.readDraft('child'), again.readDraftTarget('child')]).toEqual(['from A again', 'conversation 1'])
})

test('T2239 words added to a draft of another window leave the conversation it is for', () => {
    const [a, b] = [openWindow(), openWindow()]
    b.saveDraft('child', 'written in B', undefined, 'conversation 1')
    a.addToDraft('child', 'from the terminal of A')
    expect(openWindow().readDraftTarget('child')).toBe('conversation 1')
    a.saveDraft('child', '')
    expect(stored(KEYS[1])).toEqual({})
})

test('T2239 a conversation left over from an emptied draft does not replace the one of a draft another window wrote', () => {
    localStorage.setItem(KEYS[1], '{"child":"conversation 1"}')
    const [a, b] = [openWindow(), openWindow()]
    b.saveDraft('child', 'written in B', undefined, 'conversation 2')
    a.addToDraft('child', 'from the terminal of A')
    expect(openWindow().readDraftTarget('child')).toBe('conversation 2')
})

test('T2239 a draft begun without a conversation takes the one of the words typed next, not that of the other window', () => {
    const [a, b] = [openWindow(), openWindow()]
    b.saveDraft('child', 'written in B', undefined, 'conversation X')
    a.addToDraft('child', 'from the terminal of A')
    expect(openWindow().readDraftTarget('child')).toBe('conversation X')
    a.saveDraft('child', 'from the terminal of A, more', undefined, 'conversation Y')
    expect(a.readDraftTarget('child')).toBe('conversation Y')
    expect(openWindow().readDraftTarget('child')).toBe('conversation Y')
})

test('T2239 words that come back after a reload keep the conversation still in storage', () => {
    localStorage.setItem(KEYS[1], '{"child":"conversation 1"}')
    const window = openWindow()
    window.addToDraft('child', 'from the terminal')
    expect([window.readDraftTarget('child'), openWindow().readDraftTarget('child')]).toEqual(['conversation 1', 'conversation 1'])
})

test('T2239 storage that is blocked, or holds something else: the draft is kept in the window and nothing throws', () => {
    for (const broken of ['{', '[1]', 'null', '"text"']) {
        KEYS.forEach((key) => localStorage.setItem(key, broken))
        const window = openWindow()
        window.saveDraft('child', 'words', undefined, 'conversation 1')
        expect([stored(), stored(KEYS[1])], broken).toEqual([{ child: 'words' }, { child: 'conversation 1' }])
    }
    const storage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!
    const working = localStorage
    for (const methods of [['setItem'], ['getItem', 'setItem']]) {
        const window = openWindow()
        const refuse = (): never => { throw new Error('QuotaExceededError') }
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { ...working, ...Object.fromEntries(methods.map((name) => [name, refuse])) } })
        try {
            window.saveDraft('child', 'not stored')
            expect(window.readDraft('child')).toBe('not stored')
        } finally {
            Object.defineProperty(globalThis, 'localStorage', storage)
        }
        expect(stored()).toEqual({ child: 'words' })
        window.saveDraft('child', 'stored again')
        expect(stored()).toEqual({ child: 'stored again' })
        window.saveDraft('child', 'words')
    }
})

test('T2239 what storage refused goes in with the next save, whichever session that one is for', () => {
    openWindow().saveDraft('sent', 'already sent', undefined, 'conversation 1')
    const [a, b] = [openWindow(), openWindow()]
    whileFull(() => {
        a.saveDraft('sent', '')
        a.saveDraft('child', 'written while storage was full', undefined, 'conversation 2')
    })
    b.saveDraft('of B', 'words of B', undefined, 'conversation 3')
    a.saveDraft('other', 'x')
    expect(stored()).toEqual({ child: 'written while storage was full', 'of B': 'words of B', other: 'x' })
    expect(stored(KEYS[1])).toEqual({ child: 'conversation 2', 'of B': 'conversation 3' })
    b.saveDraft('child', 'newer words of B')
    a.saveDraft('other', 'xy')
    expect(stored(), 'put in once').toMatchObject({ child: 'newer words of B', other: 'xy' })
})

test('T2239 storage that breaks while the window is open gets back what the window holds', () => {
    for (const broken of [[KEYS[0]], [KEYS[1]], KEYS]) for (const left of ['{"child":', '{"child":null}', '{"child":7}']) {
        clear()
        const window = openWindow()
        window.saveDraft('child', 'words', undefined, 'conversation 1')
        broken.forEach((key) => localStorage.setItem(key, left))
        window.saveDraft('other', 'x')
        expect([stored(), stored(KEYS[1])], `${broken.join()} ${left}`).toEqual([{ child: 'words', other: 'x' }, { child: 'conversation 1' }])
    }
    localStorage.setItem(KEYS[0], '{}')
    const window = openWindow()
    window.saveDraft('child', 'words')
    localStorage.setItem(KEYS[0], '{}')
    window.saveDraft('other', 'x')
    expect(stored(), 'empty is not broken').toEqual({ other: 'x' })
    localStorage.setItem(KEYS[0], '{"child":null,"other":"x"}')
    const opened = openWindow()
    expect([opened.readDraft('child'), opened.readDraft('other')], 'one that breaks before the window opens takes no other with it').toEqual(['', 'x'])
    opened.saveDraft('third', 'y')
    expect(stored()).toEqual({ other: 'x', third: 'y' })
})

test('T2239 the longest messages are kept whole', () => {
    const long = '가'.repeat(100_000)
    const [a, b] = [openWindow(), openWindow()]
    a.saveDraft('one', long)
    b.saveDraft('two', `${long}!`)
    expect(stored()).toEqual({ one: long, two: `${long}!` })
})
