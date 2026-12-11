import { test, expect } from '@playwright/test'
import { chordDigit, frameShortcutFor, keyFromCode, shortcutMatches, type KeyPress } from '../../src/shared/shortcutKeys'
import { DEFAULT_SHORTCUTS, effectiveShortcuts } from '../../src/shared/types'

/**
 * T466 — which keys pressed inside a plugin's frame are the app's (147a14f2), Electron-free.
 *
 * `frameShortcutFor` is what main asks in `before-input-event`: the app's shortcut table (a person's own keys included)
 * with the primary modifier, never the keys a page edits text with. `shortcutMatches` is the hook's old matcher moved to
 * shared — the same answers for the cases the renderer relied on (Korean input source, Shift+] typing '}', Ctrl on macOS).
 */

const press = (key: string, code: string, mods: Partial<Pick<KeyPress, 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>> = {}): KeyPress => ({
    key,
    code,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    shiftKey: false,
    ...mods
})
const cmd = { metaKey: true }
const table = effectiveShortcuts(undefined)

test.describe('T466 frame shortcut keys', () => {
    test('the app\'s keys with ⌘ are the app\'s: the views, the memo, the sidebar, the tab row, Related, ⌘T', () => {
        expect(frameShortcutFor(press('j', 'KeyJ', cmd), table, true)).toBe('toggleMemo')
        expect(frameShortcutFor(press('L', 'KeyL', { ...cmd, shiftKey: true }), table, true)).toBe('toggleRelated')
        expect(frameShortcutFor(press('4', 'Digit4', cmd), table, true)).toBe('openBoard')
        expect(frameShortcutFor(press('1', 'Digit1', cmd), table, true)).toBe('viewFolders')
        expect(frameShortcutFor(press(']', 'BracketRight', cmd), table, true)).toBe('nextSession')
        expect(frameShortcutFor(press('[', 'BracketLeft', cmd), table, true)).toBe('prevSession')
        expect(frameShortcutFor(press('>', 'Period', { ...cmd, shiftKey: true }), table, true)).toBe('nextTab')
        expect(frameShortcutFor(press('W', 'KeyW', { ...cmd, shiftKey: true }), table, true)).toBe('closeTab')
        expect(frameShortcutFor(press('b', 'KeyB', cmd), table, true)).toBe('toggleSidebar')
        expect(frameShortcutFor(press('t', 'KeyT', cmd), table, true)).toBe('newSession')
        expect(frameShortcutFor(press('w', 'KeyW', cmd), table, true)).toBe('closeSession')
        // ⌥⌘ keys: the memo's pages, Mine / Agents — ⌥⌘C and ⌥⌘← are not text editing
        expect(frameShortcutFor(press('ç', 'KeyC', { ...cmd, altKey: true }), table, true)).toBe('memoCopyPage')
        expect(frameShortcutFor(press('ArrowLeft', 'ArrowLeft', { ...cmd, altKey: true }), table, true)).toBe('memoPrevPage')
        // a Korean input source: the letter the key types is 'ㅓ', its place is KeyJ
        expect(frameShortcutFor(press('ㅓ', 'KeyJ', cmd), table, true)).toBe('toggleMemo')
    })

    test('the page keeps letters, ⌘C ⌘V ⌘X ⌘A ⌘Z (±⇧), the arrows, Esc and Enter', () => {
        for (const [key, code] of [['c', 'KeyC'], ['v', 'KeyV'], ['x', 'KeyX'], ['a', 'KeyA'], ['z', 'KeyZ']] as const) {
            expect(frameShortcutFor(press(key, code, cmd), table, true)).toBeNull()
            expect(frameShortcutFor(press(key.toUpperCase(), code, { ...cmd, shiftKey: true }), table, true)).toBeNull()
        }
        for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Enter', 'Escape', 'Backspace']) {
            expect(frameShortcutFor(press(key, key, cmd), table, true)).toBeNull()
            expect(frameShortcutFor(press(key, key), table, true)).toBeNull()
        }
        for (const [key, code] of [['j', 'KeyJ'], ['4', 'Digit4'], ['b', 'KeyB'], ['ㅓ', 'KeyJ']] as const) {
            expect(frameShortcutFor(press(key, code), table, true)).toBeNull()
            expect(frameShortcutFor(press(key, code, { shiftKey: true }), table, true)).toBeNull()
        }
    })

    test('a person\'s own keys: a rebound action follows, the old key goes back to the page; an edit key stays the page\'s', () => {
        const mine = effectiveShortcuts({ ...DEFAULT_SHORTCUTS, viewList: { key: 'Y', modifiers: ['mod', 'shift'], code: 'y' }, toggleMemo: { key: 'C', modifiers: ['mod'], code: 'c' } })
        expect(frameShortcutFor(press('Y', 'KeyY', { ...cmd, shiftKey: true }), mine, true)).toBe('viewList')
        expect(frameShortcutFor(press('2', 'Digit2', cmd), mine, true)).toBeNull()
        // bound to ⌘C: still the page's copy
        expect(frameShortcutFor(press('c', 'KeyC', cmd), mine, true)).toBeNull()
        expect(frameShortcutFor(press('j', 'KeyJ', cmd), mine, true)).toBeNull()
        // an unset action (code '') matches nothing
        expect(frameShortcutFor(press('', '', cmd), table, true)).toBeNull()
    })

    test('macOS: Ctrl is the page\'s; elsewhere Ctrl is the primary modifier and ⌘ (Meta) is not', () => {
        expect(frameShortcutFor(press('j', 'KeyJ', { ctrlKey: true }), table, true)).toBeNull()
        expect(frameShortcutFor(press('j', 'KeyJ', { metaKey: true, ctrlKey: true }), table, true)).toBeNull()
        expect(frameShortcutFor(press('j', 'KeyJ', { ctrlKey: true }), table, false)).toBe('toggleMemo')
        expect(frameShortcutFor(press('j', 'KeyJ', cmd), table, false)).toBeNull()
        expect(frameShortcutFor(press('c', 'KeyC', { ctrlKey: true }), table, false)).toBeNull()
    })

    test('the shared matcher answers as the hook\'s did', () => {
        expect(shortcutMatches(press('}', 'BracketRight', { ...cmd, shiftKey: true }), DEFAULT_SHORTCUTS.nextWorkspace, true)).toBe(true)
        expect(shortcutMatches(press('ㅅ', 'KeyT', cmd), DEFAULT_SHORTCUTS.newSession, true)).toBe(true)
        expect(shortcutMatches(press('t', 'KeyT', { ...cmd, shiftKey: true }), DEFAULT_SHORTCUTS.newSession, true)).toBe(false)
        expect(shortcutMatches(press('t', 'KeyT', { ctrlKey: true }), DEFAULT_SHORTCUTS.newSession, true)).toBe(false)
        expect(keyFromCode('KeyQ')).toBe('q')
        expect(keyFromCode('Digit0')).toBe('0')
        expect(keyFromCode('Backquote')).toBe('`')
        expect(keyFromCode('F5')).toBeNull()
    })

    test('the template digit after ⌘T is a bare 0–9', () => {
        expect(chordDigit(press('1', 'Digit1'))).toBe(true)
        expect(chordDigit(press('0', 'Digit0'))).toBe(true)
        expect(chordDigit(press('1', 'Digit1', cmd))).toBe(false)
        expect(chordDigit(press('a', 'KeyA'))).toBe(false)
        expect(chordDigit(press('Enter', 'Enter'))).toBe(false)
    })
})
