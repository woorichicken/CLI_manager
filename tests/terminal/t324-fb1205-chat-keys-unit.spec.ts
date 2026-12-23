import { test, expect } from '@playwright/test'
import * as hideAgentsStore from '../../src/renderer/src/components/ChatView/hideAgentsStore'
import * as types from '../../src/shared/types'
import * as viewRequest from '../../src/renderer/src/utils/sidebarViewRequest'

/**
 * T324 — fb-1205 chat · keys, the pure parts (no Electron).
 *
 *  - 2b12a31d «agent hidden 이 각 세션이 아니라 공통적으로 적용되었다면 좋겠다는거였어»: «Agents hidden» is one choice for
 *    every chat, kept in localStorage under its own key. The per-session list it replaced (`chat-hide-agents`, fb-1204b
 *    a2ac84b9) moves over once: any session on there → on; the old key goes either way. Every chat listening hears a change.
 *  - f23569f9 «각 view 에 대한 단축키 필요»: five actions — the sidebar's Folders · List · Tree and the Board · Map tabs —
 *    on ⌘1–⌘5 (Finder's View menu: ⌘1 icons · ⌘2 list · ⌘3 columns), in their own group, clashing with no other default,
 *    and stepping aside («Not set») for a person who already put one of those keys on another action. Tree is no key's
 *    business while Settings › Show Session Tree is off.
 * Expected values are written from the rule, not from the code's tables. On origin/main the store is per session and the
 * view actions and `sidebarViewRequest` do not exist, so every test fails.
 */

const OLD_KEY = 'chat-hide-agents'
const NEW_KEY = 'chat-hide-agents-all'

const store = new Map<string, string>()
test.beforeAll(() => {
    ;(globalThis as unknown as { localStorage: Storage }).localStorage = {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
        clear: () => store.clear(),
        key: () => null,
        get length() { return store.size }
    }
})

const api = hideAgentsStore as unknown as {
    hidesAgents: () => boolean
    setHidesAgents: (on: boolean) => void
    subscribeHidesAgents?: (listener: () => void) => () => void
    reloadHiddenAgentsForTest: () => void
}

test.describe('T324 2b12a31d: «Agents hidden» is one choice for every chat', () => {
    test.beforeEach(() => {
        store.clear()
        api.reloadHiddenAgentsForTest()
    })

    test('off at first; on is on for every session, kept across a reload, off writes off', () => {
        expect(api.hidesAgents()).toBe(false)
        api.setHidesAgents(true)
        expect(api.hidesAgents()).toBe(true)
        expect(store.get(NEW_KEY)).toBe('true')
        api.reloadHiddenAgentsForTest()
        expect(api.hidesAgents()).toBe(true)
        api.setHidesAgents(false)
        expect(store.get(NEW_KEY)).toBe('false')
        api.reloadHiddenAgentsForTest()
        expect(api.hidesAgents()).toBe(false)
    })

    test('the old per-session list moves over once: a session on there turns it on, the old key goes', () => {
        store.set(OLD_KEY, JSON.stringify(['a-closed-session']))
        api.reloadHiddenAgentsForTest()
        expect(api.hidesAgents()).toBe(true)
        expect(store.has(OLD_KEY)).toBe(false)
        expect(store.get(NEW_KEY)).toBe('true')
    })

    test('an empty, broken or hand-made old list is off — and it goes too', () => {
        for (const old of ['[]', '{not json', JSON.stringify([3, '', null]), '"a"']) {
            store.clear()
            store.set(OLD_KEY, old)
            api.reloadHiddenAgentsForTest()
            expect(api.hidesAgents(), old).toBe(false)
            expect(store.has(OLD_KEY), old).toBe(false)
        }
    })

    test('the new choice wins over an old list still there', () => {
        store.set(NEW_KEY, 'false')
        store.set(OLD_KEY, JSON.stringify(['a']))
        api.reloadHiddenAgentsForTest()
        expect(api.hidesAgents()).toBe(false)
        expect(store.has(OLD_KEY)).toBe(false)
    })

    test('every listener hears a change, and only a change', () => {
        expect(typeof api.subscribeHidesAgents).toBe('function')
        let heard = 0
        const stop = api.subscribeHidesAgents!(() => { heard += 1 })
        api.setHidesAgents(true)
        api.setHidesAgents(true)
        expect(heard).toBe(1)
        api.setHidesAgents(false)
        expect(heard).toBe(2)
        stop()
        api.setHidesAgents(true)
        expect(heard).toBe(2)
    })

    test('another window changed it: a chat that listens hears it, and one opened after nobody listened reads it again (review #294)', () => {
        const handlers = new Map<string, (event: unknown) => void>()
        const g = globalThis as unknown as { window?: unknown }
        const saved = g.window
        g.window = {
            addEventListener: (type: string, fn: (event: unknown) => void) => void handlers.set(type, fn),
            removeEventListener: (type: string) => void handlers.delete(type)
        }
        try {
            // nobody listening: the value is read and kept, then another window writes it
            expect(api.hidesAgents()).toBe(false)
            store.set(NEW_KEY, 'true')
            let heard = 0
            const stop = api.subscribeHidesAgents!(() => { heard += 1 })
            expect(api.hidesAgents()).toBe(true)
            // while listening: the `storage` event brings the next write in
            store.set(NEW_KEY, 'false')
            handlers.get('storage')!({ key: NEW_KEY })
            expect(heard).toBe(1)
            expect(api.hidesAgents()).toBe(false)
            handlers.get('storage')!({ key: 'something-else' })
            expect(heard).toBe(1)
            stop()
            expect(handlers.has('storage')).toBe(false)
        } finally {
            g.window = saved
        }
    })

    test('no per-session prune any more', () => {
        expect((hideAgentsStore as Record<string, unknown>).pruneHiddenAgents).toBeUndefined()
    })
})

const VIEW_ACTIONS = ['viewFolders', 'viewList', 'viewTree', 'openBoard', 'openMap', 'openMemos'] as const

test.describe('T324 f23569f9: a key for each view', () => {
    const defaults = types.DEFAULT_SHORTCUTS as unknown as Record<string, { key: string; modifiers: string[]; code: string }>
    const labels = types.SHORTCUT_LABELS as unknown as Record<string, { label: string; description: string; group: string }>
    const same = (a: { code: string; modifiers: string[] }, b: { code: string; modifiers: string[] }): boolean =>
        a.code.toLowerCase() === b.code.toLowerCase() && a.modifiers.length === b.modifiers.length && a.modifiers.every((m) => b.modifiers.includes(m))

    test('six actions on ⌘1–⌘6, in order, in their own group with a name', () => {
        VIEW_ACTIONS.forEach((action, i) => {
            expect(defaults[action], action).toEqual({ key: String(i + 1), modifiers: ['mod'], code: String(i + 1) })
            expect(labels[action]?.group, action).toBe('views')
        })
        expect((types.SHORTCUT_GROUP_NAMES as Record<string, string>).views).toBeTruthy()
    })

    test('no default key is on two actions', () => {
        const bound = Object.entries(defaults).filter(([, binding]) => binding.code)
        for (let i = 0; i < bound.length; i++) for (let j = i + 1; j < bound.length; j++) {
            expect(same(bound[i][1], bound[j][1]), `${bound[i][0]} / ${bound[j][0]}`).toBe(false)
        }
    })

    test('labels are their own: none repeats another label or any description', () => {
        const all = Object.values(labels)
        for (const action of VIEW_ACTIONS) {
            const { label } = labels[action]
            expect(all.filter((info) => info.label === label), label).toHaveLength(1)
            expect(all.some((info) => info.description === label), label).toBe(false)
        }
    })

    test('a person who has ⌘2 on another action keeps it: List starts «Not set»', () => {
        const effective = types.effectiveShortcuts({ fileSearch: { key: '2', modifiers: ['mod'], code: '2' } } as never) as unknown as Record<string, { code: string }>
        expect(effective.viewList.code).toBe('')
        expect(effective.viewFolders.code).toBe('1')
        expect(effective.fileSearch.code).toBe('2')
    })

    test('what each key opens; Tree is nothing while the tree is off', () => {
        const target = (viewRequest as unknown as { viewShortcutTarget: (action: string, showTree: boolean) => unknown }).viewShortcutTarget
        expect(target('viewFolders', true)).toEqual({ kind: 'sidebar', view: 'folders' })
        expect(target('viewList', true)).toEqual({ kind: 'sidebar', view: 'list' })
        expect(target('viewTree', true)).toEqual({ kind: 'sidebar', view: 'tree' })
        expect(target('viewTree', false)).toBeNull()
        expect(target('viewList', false)).toEqual({ kind: 'sidebar', view: 'list' })
        expect(target('openBoard', false)).toEqual({ kind: 'page', page: 'board' })
        expect(target('openMap', true)).toEqual({ kind: 'page', page: 'map' })
        expect(target('openMemos', false)).toEqual({ kind: 'page', page: 'memos' })
        expect(target('nextSession', true)).toBeNull()
    })

    test('a view asked for while the sidebar is closed waits for it, once', () => {
        const api = viewRequest as unknown as { requestSidebarView: (view: string) => void; takeSidebarViewRequest: () => string | null }
        const events: string[] = []
        const listeners = new Map<string, () => void>()
        ;(globalThis as unknown as { window: unknown }).window = {
            dispatchEvent: (event: Event) => { events.push(event.type); listeners.get(event.type)?.(); return true },
            addEventListener: () => undefined,
            removeEventListener: () => undefined
        }
        expect(api.takeSidebarViewRequest()).toBeNull()
        api.requestSidebarView('tree')
        api.requestSidebarView('list')
        expect(events).toHaveLength(2)
        expect(api.takeSidebarViewRequest()).toBe('list')
        expect(api.takeSidebarViewRequest()).toBeNull()
    })
})
