import {
    DEFAULT_SHORTCUTS,
    effectiveShortcuts,
    SHORTCUT_GROUP_NAMES,
    SHORTCUT_LABELS,
    type KeyBinding,
    type KeyboardShortcutMap,
    type ShortcutAction,
    type UserSettings
} from '../shared/types'
import { actionUsing, sameChord, sameChordOnUsKeys } from '../shared/shortcutKeys'

export type SavedShortcuts = Partial<KeyboardShortcutMap>

export interface ShortcutRefusal {
    ok: false
    status: number
    code: 'unknown_shortcut' | 'bad_shortcut' | 'shortcut_in_use'
    message: string
    action: string
    usedBy?: ShortcutAction
}

export interface ApiShortcut {
    action: ShortcutAction
    label: string
    description: string
    group: string
    /** The keys in effect; null: none. */
    binding: KeyBinding | null
    default: KeyBinding | null
    /** The keys in effect are not the default ones. */
    changed: boolean
}

export interface ApiShortcuts {
    shortcuts: ApiShortcut[]
    scrollShortcuts: boolean
    showScrollButtons: boolean
}

const ACTIONS = Object.keys(DEFAULT_SHORTCUTS) as ShortcutAction[]
const MODIFIERS: KeyBinding['modifiers'] = ['mod', 'shift', 'alt']
const UNBOUND: KeyBinding = { key: '', modifiers: [], code: '' }
const NAMED_KEYS = [
    'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End',
    'Enter', 'Tab', 'Backspace', 'Delete', 'Insert', 'Clear', 'Help',
    ...Array.from({ length: 24 }, (_, index) => `F${index + 1}`)
]
/** Settings › Keyboard never records these: Escape cancels, and a modifier waits for the key it goes with. */
const NEVER_RECORDED = new Set(['escape', 'meta', 'control', 'shift', 'alt'])

export function isShortcutAction(value: string): value is ShortcutAction {
    return Object.prototype.hasOwnProperty.call(DEFAULT_SHORTCUTS, value)
}

export function chordText(binding: KeyBinding): string {
    return [...binding.modifiers, binding.code].join('+')
}

function keyLabel(binding: KeyBinding): string {
    const known = ACTIONS.map((action) => DEFAULT_SHORTCUTS[action]).find((candidate) => candidate.code && sameChord(candidate, binding))
    if (known) return known.key
    return binding.code.length === 1 ? binding.code.toUpperCase() : binding.code
}

function readCode(value: unknown): { ok: true; code: string } | { ok: false; message: string } {
    if (typeof value !== 'string') return { ok: false, message: 'code must be a string: the key, e.g. "b", "]" or "ArrowLeft".' }
    if (NEVER_RECORDED.has(value.toLowerCase())) return { ok: false, message: `"${value}" can't be a shortcut's key.` }
    const named = NAMED_KEYS.find((name) => name.toLowerCase() === value.toLowerCase())
    if (named) return { ok: true, code: named }
    if ([...value].length === 1 && !/\p{C}/u.test(value)) return { ok: true, code: value.toLowerCase() }
    return { ok: false, message: `"${value}" is not a key: send one character, or one of ${NAMED_KEYS.slice(0, 15).join(', ')}, F1–F24.` }
}

/**
 * What Settings › Keyboard would record. `key` (the label shown) is made here, so a label never names another key.
 * An empty binding is «no key», which the screen saves for an action whose default was given to another.
 */
export function readBinding(value: unknown): { ok: true; binding: KeyBinding } | { ok: false; message: string } {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return { ok: false, message: 'send { "modifiers": ["mod", "shift"], "code": "u" }, or null for the default.' }
    const { key, modifiers, code, ...others } = value as Record<string, unknown>
    const other = Object.keys(others)[0]
    if (other !== undefined) return { ok: false, message: `there is no field "${other}" (fields: modifiers, code; key is written by the app).` }
    if (key !== undefined && typeof key !== 'string') return { ok: false, message: 'key must be a string (the app writes its own).' }
    if (!Array.isArray(modifiers)) return { ok: false, message: 'modifiers must be a list of "mod", "shift", "alt".' }
    for (const modifier of modifiers) {
        if (MODIFIERS.includes(modifier)) continue
        const why = /^(ctrl|control)$/i.test(String(modifier)) ? ' Ctrl belongs to the terminal on a Mac; "mod" is ⌘ there and Ctrl elsewhere.' : ' "mod" is ⌘ on a Mac and Ctrl elsewhere.'
        return { ok: false, message: `"${String(modifier)}" is not a modifier: use "mod", "shift", "alt".${why}` }
    }
    if (code === '' && modifiers.length === 0) return { ok: true, binding: { ...UNBOUND, modifiers: [] } }
    if (modifiers.length === 0) return { ok: false, message: 'a shortcut needs at least one of "mod", "shift", "alt".' }
    const read = readCode(code)
    if (!read.ok) return read
    const binding: KeyBinding = { key: '', modifiers: MODIFIERS.filter((modifier) => modifiers.includes(modifier)), code: read.code }
    return { ok: true, binding: { ...binding, key: keyLabel(binding) } }
}

/**
 * The saved map with the sent actions changed (null: back to the default), or why not. Checked as one change, so two
 * actions can swap their keys. Only a clash that involves a sent action refuses it.
 */
export function changeShortcuts(saved: SavedShortcuts | undefined, sent: Record<string, unknown>): { ok: true; shortcuts: SavedShortcuts | undefined } | ShortcutRefusal {
    const next: SavedShortcuts = { ...saved }
    const wanted: KeyboardShortcutMap = { ...effectiveShortcuts(saved) }
    const actions = Object.keys(sent)
    for (const action of actions) {
        if (!isShortcutAction(action)) {
            return { ok: false, status: 404, code: 'unknown_shortcut', action, message: `There is no shortcut "${action}". GET /v1/keyboard-shortcuts lists them.` }
        }
        if (sent[action] === null) {
            delete next[action]
            wanted[action] = DEFAULT_SHORTCUTS[action]
            continue
        }
        const read = readBinding(sent[action])
        if (!read.ok) return { ok: false, status: 400, code: 'bad_shortcut', action, message: read.message }
        next[action] = read.binding
        wanted[action] = read.binding
    }
    for (const action of actions as ShortcutAction[]) {
        const binding = wanted[action]
        const usedBy = binding.code ? actionUsing(wanted, action, (existing) => sameChordOnUsKeys(existing, binding)) : null
        if (!usedBy) continue
        const which = sent[action] === null ? `its default ${chordText(binding)}` : chordText(binding)
        return { ok: false, status: 409, code: 'shortcut_in_use', action, usedBy, message: `${which} is already used by "${SHORTCUT_LABELS[usedBy]?.label ?? usedBy}" (${usedBy}). Change that one first, or both in one PATCH /v1/settings.` }
    }
    return { ok: true, shortcuts: Object.keys(next).length > 0 ? next : undefined }
}

const orNull = (binding: KeyBinding): KeyBinding | null => (binding.code ? binding : null)

function shortcutRow(inEffect: KeyboardShortcutMap, action: ShortcutAction): ApiShortcut {
    const { label, description, group } = SHORTCUT_LABELS[action]
    const fallback = DEFAULT_SHORTCUTS[action]
    return { action, label, description, group: SHORTCUT_GROUP_NAMES[group], binding: orNull(inEffect[action]), default: orNull(fallback), changed: !sameChord(inEffect[action], fallback) }
}

export function shortcutView(keyboard: UserSettings['keyboard'], action: ShortcutAction): ApiShortcut {
    return shortcutRow(effectiveShortcuts(keyboard?.shortcuts), action)
}

export function shortcutsView(keyboard: UserSettings['keyboard']): ApiShortcuts {
    const inEffect = effectiveShortcuts(keyboard?.shortcuts)
    return {
        shortcuts: ACTIONS.map((action) => shortcutRow(inEffect, action)),
        scrollShortcuts: keyboard?.scrollShortcuts ?? true,
        showScrollButtons: keyboard?.showScrollButtons ?? true
    }
}
