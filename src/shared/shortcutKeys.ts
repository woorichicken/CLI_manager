import type { KeyBinding, KeyboardShortcutMap, ShortcutAction } from './types'

export interface KeyPress {
    key: string
    code: string
    metaKey: boolean
    ctrlKey: boolean
    altKey: boolean
    shiftKey: boolean
}

export const CHORD_TIMEOUT_MS = 500

const PUNCTUATION_BY_CODE: Record<string, string> = {
    BracketLeft: '[', BracketRight: ']', Backquote: '`', Comma: ',', Period: '.',
    Slash: '/', Backslash: '\\', Semicolon: ';', Quote: "'", Minus: '-', Equal: '=',
}

/**
 * Unshifted character for the physical keys bindings use. `key` reports what the key types — '}' for Shift+], 'ㅅ' for T
 * under a Korean input source — so a binding stored as ']' or 't' would never match those presses on its own.
 */
export function keyFromCode(code: string): string | null {
    const letter = /^Key([A-Z])$/.exec(code)
    if (letter) return letter[1].toLowerCase()
    const digit = /^Digit([0-9])$/.exec(code)
    if (digit) return digit[1]
    return PUNCTUATION_BY_CODE[code] ?? null
}

/** The same chord as Settings › Keyboard records it: the key without its case, and the same modifiers in any order. */
export function sameChord(a: KeyBinding, b: KeyBinding): boolean {
    return a.code.toLowerCase() === b.code.toLowerCase()
        && a.modifiers.length === b.modifiers.length
        && a.modifiers.every((modifier) => b.modifiers.includes(modifier))
}

const UNSHIFTED_ON_US_KEYS: Record<string, string> = {
    '{': '[', '}': ']', '~': '`', '<': ',', '>': '.', '?': '/', '|': '\\', ':': ';', '"': "'", '_': '-', '+': '=',
    '!': '1', '@': '2', '#': '3', '$': '4', '%': '5', '^': '6', '&': '7', '*': '8', '(': '9', ')': '0'
}

/** `sameChord`, with ⇧} and ⇧] as one key: a binding typed by hand has no physical key to compare, so a US keyboard is assumed. */
export function sameChordOnUsKeys(a: KeyBinding, b: KeyBinding): boolean {
    const plain = (binding: KeyBinding): KeyBinding =>
        binding.modifiers.includes('shift') ? { ...binding, code: UNSHIFTED_ON_US_KEYS[binding.code] ?? binding.code } : binding
    return sameChord(plain(a), plain(b))
}

/** The action other than `except` whose binding `uses` the chord. An unbound action uses none. */
export function actionUsing(shortcuts: KeyboardShortcutMap, except: ShortcutAction, uses: (binding: KeyBinding) => boolean): ShortcutAction | null {
    for (const [action, binding] of Object.entries(shortcuts) as [ShortcutAction, KeyBinding][]) {
        if (action !== except && binding?.code && uses(binding)) return action
    }
    return null
}

export function shortcutMatches(press: KeyPress, binding: KeyBinding, isMac: boolean): boolean {
    const wanted = binding.code.toLowerCase()
    const keyMatches = press.key.toLowerCase() === wanted || keyFromCode(press.code) === wanted
    if (!keyMatches) return false
    if (isMac && press.ctrlKey) return false
    const hasMod = isMac ? press.metaKey : press.ctrlKey
    return binding.modifiers.includes('mod') === hasMod
        && binding.modifiers.includes('shift') === press.shiftKey
        && binding.modifiers.includes('alt') === press.altKey
}

const PAGE_EDIT_KEYS = new Set(['a', 'c', 'v', 'x', 'z', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Backspace', 'Delete', 'Home', 'End', 'Enter', 'Escape'])

function editsPageText(press: KeyPress): boolean {
    if (press.altKey) return false
    const typed = press.key.length === 1 ? press.key.toLowerCase() : press.key
    return PAGE_EDIT_KEYS.has(typed) || PAGE_EDIT_KEYS.has(keyFromCode(press.code) ?? '')
}

export const FRAME_SHORTCUT_ACTIONS: ReadonlySet<ShortcutAction> = new Set<ShortcutAction>([
    'nextSession', 'prevSession', 'sessionHistoryBack', 'sessionHistoryForward',
    'nextTab', 'prevTab', 'closeTab', 'closeSession',
    'nextWorkspace', 'prevWorkspace',
    'toggleSidebar', 'toggleSettings', 'searchSessions', 'newSession', 'toggleRelated',
    'viewFolders', 'viewList', 'viewTree', 'openBoard', 'openMap', 'openMemos',
])

export function frameShortcutFor(press: KeyPress, shortcuts: KeyboardShortcutMap, isMac: boolean): ShortcutAction | null {
    if (!(isMac ? press.metaKey : press.ctrlKey)) return null
    if (editsPageText(press)) return null
    for (const action of FRAME_SHORTCUT_ACTIONS) {
        const binding = shortcuts[action]
        if (binding?.code && shortcutMatches(press, binding, isMac)) return action
    }
    return null
}

export function chordDigit(press: KeyPress): boolean {
    return !press.metaKey && !press.ctrlKey && !press.altKey && /^[0-9]$/.test(press.key)
}
