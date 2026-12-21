import { test, expect } from '@playwright/test'
import { chordDigit, FRAME_SHORTCUT_ACTIONS, frameShortcutFor, keyFromCode, shortcutMatches, type KeyPress } from '../../src/shared/shortcutKeys'
import { DEFAULT_SHORTCUTS, effectiveShortcuts } from '../../src/shared/types'

/**
 * T466 — which keys pressed inside a plugin's frame are the app's (147a14f2), Electron-free.
 *
 * `frameShortcutFor` is what main asks in `before-input-event`: the actions in `FRAME_SHORTCUT_ACTIONS` (a person's own
 * keys for them included) with the primary modifier, never the keys a page edits text with. The memo's, Chat's,
 * terminal's, Rename and path keys stay the page's (#357 review: they acted on the session hidden under a plugin tab). `shortcutMatches` is the hook's old matcher moved to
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
    test('the app\'s keys that show something with the page in front: sessions, tabs, views, the sidebar, Related, ⌘T', () => {
        expect(frameShortcutFor(press('L', 'KeyL', { ...cmd, shiftKey: true }), table, true)).toBe('toggleRelated')
        expect(frameShortcutFor(press('4', 'Digit4', cmd), table, true)).toBe('openBoard')
        expect(frameShortcutFor(press('1', 'Digit1', cmd), table, true)).toBe('viewFolders')
        expect(frameShortcutFor(press(']', 'BracketRight', cmd), table, true)).toBe('nextSession')
        expect(frameShortcutFor(press('[', 'BracketLeft', cmd), table, true)).toBe('prevSession')
        expect(frameShortcutFor(press('“', 'BracketLeft', { ...cmd, altKey: true }), table, true)).toBe('sessionHistoryBack')
        expect(frameShortcutFor(press('>', 'Period', { ...cmd, shiftKey: true }), table, true)).toBe('nextTab')
        expect(frameShortcutFor(press('W', 'KeyW', { ...cmd, shiftKey: true }), table, true)).toBe('closeTab')
        expect(frameShortcutFor(press('b', 'KeyB', cmd), table, true)).toBe('toggleSidebar')
        expect(frameShortcutFor(press(',', 'Comma', cmd), table, true)).toBe('toggleSettings')
        expect(frameShortcutFor(press('S', 'KeyS', { ...cmd, shiftKey: true }), table, true)).toBe('searchSessions')
        expect(frameShortcutFor(press('t', 'KeyT', cmd), table, true)).toBe('newSession')
        expect(frameShortcutFor(press('w', 'KeyW', cmd), table, true)).toBe('closeSession')
        // a Korean input source: the letter the key types is 'ㅠ', its place is KeyB
        expect(frameShortcutFor(press('ㅠ', 'KeyB', cmd), table, true)).toBe('toggleSidebar')
    })

    test('keys for the session hidden under the page stay the page\'s (#357 review): memo, Chat, terminal, Rename, paths, dictation, the split pane ⌘`', () => {
        const pageKeys: [string, string, Partial<KeyPress>][] = [
            ['j', 'KeyJ', cmd], ['ㅓ', 'KeyJ', cmd], ['k', 'KeyK', cmd], ['f', 'KeyF', cmd], ['r', 'KeyR', cmd],
            ['M', 'KeyM', { ...cmd, shiftKey: true }], ['I', 'KeyI', { ...cmd, shiftKey: true }], ['D', 'KeyD', { ...cmd, shiftKey: true }],
            ['PageUp', 'PageUp', { ...cmd, shiftKey: true }], ['PageDown', 'PageDown', { ...cmd, shiftKey: true }],
            ['µ', 'KeyM', { ...cmd, altKey: true }], ['©', 'KeyG', { ...cmd, altKey: true }],
            ['O', 'KeyO', { ...cmd, shiftKey: true }], ['E', 'KeyE', { ...cmd, shiftKey: true }],
            ['ç', 'KeyC', { ...cmd, altKey: true }], ['˜', 'KeyN', { ...cmd, altKey: true }], ['Backspace', 'Backspace', { ...cmd, altKey: true }],
            ['ArrowLeft', 'ArrowLeft', { ...cmd, altKey: true }], ['J', 'KeyJ', { ...cmd, shiftKey: true }],
            ['P', 'KeyP', { ...cmd, shiftKey: true }], ['p', 'KeyP', cmd], ['F', 'KeyF', { ...cmd, shiftKey: true }],
            ['`', 'Backquote', cmd], ['~', 'Backquote', { ...cmd, shiftKey: true }]
        ]
        for (const [key, code, mods] of pageKeys) expect(frameShortcutFor(press(key, code, mods), table, true), `${JSON.stringify(mods)} ${key}`).toBeNull()
        for (const action of ['toggleMemo', 'clearSession', 'findInChat', 'renameSession', 'toggleChatView', 'focusChatInput', 'toggleDictation', 'revealInFinder', 'openInEditor', 'chatOnlyMine', 'chatHideAgents', 'memoCopyPage', 'toggleChecklists', 'fileSearch', 'toggleTabPin', 'nextSplitPane', 'prevSplitPane'] as const) {
            expect(FRAME_SHORTCUT_ACTIONS.has(action)).toBe(false)
        }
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
        const mine = effectiveShortcuts({ ...DEFAULT_SHORTCUTS, viewList: { key: 'Y', modifiers: ['mod', 'shift'], code: 'y' }, toggleSidebar: { key: 'C', modifiers: ['mod'], code: 'c' } })
        expect(frameShortcutFor(press('Y', 'KeyY', { ...cmd, shiftKey: true }), mine, true)).toBe('viewList')
        expect(frameShortcutFor(press('2', 'Digit2', cmd), mine, true)).toBeNull()
        // bound to ⌘C: still the page's copy
        expect(frameShortcutFor(press('c', 'KeyC', cmd), mine, true)).toBeNull()
        expect(frameShortcutFor(press('b', 'KeyB', cmd), mine, true)).toBeNull()
        // an unset action (code '') matches nothing
        expect(frameShortcutFor(press('', '', cmd), table, true)).toBeNull()
    })

    test('macOS: Ctrl is the page\'s; elsewhere Ctrl is the primary modifier and ⌘ (Meta) is not', () => {
        expect(frameShortcutFor(press('b', 'KeyB', { ctrlKey: true }), table, true)).toBeNull()
        expect(frameShortcutFor(press('b', 'KeyB', { metaKey: true, ctrlKey: true }), table, true)).toBeNull()
        expect(frameShortcutFor(press('b', 'KeyB', { ctrlKey: true }), table, false)).toBe('toggleSidebar')
        expect(frameShortcutFor(press('b', 'KeyB', cmd), table, false)).toBeNull()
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
