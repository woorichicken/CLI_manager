import { test, expect } from '@playwright/test'
import * as types from '../../src/shared/types'
import * as docPanes from '../../src/renderer/src/utils/docPanes'
import { editsText, keyFromCode } from '../../src/renderer/src/hooks/useKeyboardShortcuts'

/**
 * T332 — fb-1205b keys, the pure parts (no Electron).
 *
 *  - 653d44b2 «mine agent 둘다 단축키 필요함»: two actions for the chat's Mine and Agents chips, ⌥⌘M · ⌥⌘G.
 *  - d91de9f3 «이것도, 단축키가 있는지 궁금함» (the header's ‹ ›): Back · Forward through the sessions shown, ⌥⌘[ · ⌥⌘]
 *    (a browser's ⌘[ ⌘] are Previous / Next Session here).
 *    The four: labelled, in the right groups, on keys no other default uses, on keys the chat's message box does not
 *    edit with (`editsText`), matched on the physical key (⌥ changes what the key types), and stepping aside for a person
 *    who already put one of those keys on another action.
 *  - 58428d34 (Control API close leaves an empty split): `splitPanesGone` — the session panes whose session left the
 *    list, and only those that were there before (a layout restored before the list loads keeps its panes).
 * Expected values come from the rule (the keys as written in the report's answer), not from the code's tables. On
 * origin/main the actions and `splitPanesGone` do not exist: five of the six fail (the physical-key check holds already).
 */

const NEW_KEYS: Record<string, { code: string; modifiers: string[]; group: string }> = {
    chatOnlyMine: { code: 'm', modifiers: ['mod', 'alt'], group: 'chat' },
    chatHideAgents: { code: 'g', modifiers: ['mod', 'alt'], group: 'chat' },
    sessionHistoryBack: { code: '[', modifiers: ['mod', 'alt'], group: 'navigation' },
    sessionHistoryForward: { code: ']', modifiers: ['mod', 'alt'], group: 'navigation' },
}
const PHYSICAL: Record<string, string> = { m: 'KeyM', g: 'KeyG', '[': 'BracketLeft', ']': 'BracketRight' }

const defaults = types.DEFAULT_SHORTCUTS as unknown as Record<string, types.KeyBinding>
const labels = types.SHORTCUT_LABELS as unknown as Record<string, types.ShortcutInfo>
const chord = (binding: types.KeyBinding): string => `${[...binding.modifiers].sort().join('+')}+${binding.code.toLowerCase()}`

test.describe('T332 653d44b2 · d91de9f3: four new shortcut actions', () => {
    test('each is bound to its key, labelled and grouped', () => {
        for (const [action, want] of Object.entries(NEW_KEYS)) {
            const binding = defaults[action]
            expect(binding, action).toBeTruthy()
            expect(binding.code).toBe(want.code)
            expect([...binding.modifiers].sort()).toEqual([...want.modifiers].sort())
            expect(labels[action]?.group).toBe(want.group)
            expect(labels[action]?.label.length).toBeGreaterThan(0)
            expect(labels[action]?.description.length).toBeGreaterThan(0)
        }
    })

    test('no other default has the same chord, and the labels are not another action\'s label or description', () => {
        for (const action of Object.keys(NEW_KEYS)) {
            const mine = chord(defaults[action])
            const clashes = Object.entries(defaults).filter(([other, binding]) => other !== action && binding.code && chord(binding) === mine).map(([other]) => other)
            expect(clashes, action).toEqual([])
            const label = labels[action].label
            const others = Object.entries(labels).filter(([other]) => other !== action)
            expect(others.filter(([, info]) => info.label === label || info.description === label).map(([o]) => o), action).toEqual([])
        }
    })

    test('the keys are not ones the message box edits with, and ⌥ does not hide them (matched on the physical key)', () => {
        for (const want of Object.values(NEW_KEYS)) {
            const code = PHYSICAL[want.code]
            // with ⌥ macOS reports what the key types (µ, ©, “, ‘), not the key: the binding is found by the code
            expect(keyFromCode(code)).toBe(want.code)
            expect(editsText({ key: want.code, code })).toBe(false)
        }
    })

    test('a person who already put ⌥⌘M on another action keeps it; Only My Messages steps aside (Not set)', () => {
        const stored = { memoNewPage: { key: 'M', modifiers: ['mod', 'alt'], code: 'm' } } as Partial<types.KeyboardShortcutMap>
        const effective = types.effectiveShortcuts(stored) as unknown as Record<string, types.KeyBinding>
        expect(effective.memoNewPage.code).toBe('m')
        expect(effective.chatOnlyMine.code).toBe('')
        // the other three are untouched
        expect(effective.chatHideAgents.code).toBe('g')
        expect(effective.sessionHistoryBack.code).toBe('[')
    })
})

test.describe('T332 58428d34: the split panes whose session went', () => {
    const fn = (docPanes as unknown as { splitPanesGone?: (ids: string[], before: Set<string>, now: Set<string>) => string[] }).splitPanesGone

    test('panes of sessions that left the list, and only those', () => {
        expect(typeof fn).toBe('function')
        const before = new Set(['a', 'b', 'c'])
        expect(fn!(['a', 'b'], before, new Set(['c']))).toEqual(['a', 'b'])
        expect(fn!(['a', 'b'], before, new Set(['b', 'c']))).toEqual(['a'])
        expect(fn!(['a', 'b'], before, before)).toEqual([])
    })

    test('a document pane is never a session; a pane never seen in the list (restored before it loaded) stays', () => {
        const before = new Set(['a'])
        expect(fn!(['a', 'doc:1'], before, new Set())).toEqual(['a'])
        expect(fn!(['x', 'y'], new Set(), new Set())).toEqual([])
        expect(fn!(['x', 'y'], new Set(), new Set(['x']))).toEqual([])
    })
})
