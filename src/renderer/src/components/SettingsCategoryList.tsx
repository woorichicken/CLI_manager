import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Search, X } from 'lucide-react'
import { SETTINGS_INDEX, searchSettings, searchShortcuts, type SettingsCategory, type SettingsEntry } from './settingsIndex'
import { hasPrimaryModifier, hasTerminalOnlyModifier } from '../utils/platform'
import { keyFromCode, matchShortcut } from '../hooks/useKeyboardShortcuts'
import { formatBinding } from '../utils/shortcutHints'
import { SHORTCUT_LABELS, type KeyBinding, type KeyboardShortcutMap, type ShortcutAction } from '../../../shared/types'
import { PREVIEW_SETTINGS_CATEGORIES } from '../../../shared/preview'
import { PreviewMark } from './PreviewMark'

export interface SettingsCategoryGroup {
    label: string
    items: { id: SettingsCategory; label: string; icon: ReactNode }[]
}

/** The key that focuses the search box while Settings is open (the handler below); the box shows it (fb-1129 cbbb5d7d). Fixed — not one of the remappable shortcuts. */
const SETTINGS_SEARCH_KEY: KeyBinding = { key: 'F', modifiers: ['mod'], code: 'f' }

/** Matches listed under a tab before its «+N more». */
const MATCHES_SHOWN = 2

/** Shortcuts listed under «Shortcuts» before its «+N more» — the group is its own heading, so a few more fit. */
const SHORTCUTS_SHOWN = 3

/** The «+N more» key of the Shortcuts group (the others are keyed by their tab). */
const SHORTCUTS_GROUP = 'shortcuts'

/** ⌘ letters the search box keeps for its text (select all, copy, paste, cut, undo): pressing one there finds nothing. */
const TEXT_BOX_KEYS = new Set(['a', 'c', 'v', 'x', 'z'])
/** Keys that move the caret or delete with ⌘ (and ⌥⌘) in a text box — kept by the box whatever else is held. */
const CARET_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Backspace', 'Delete', 'Home', 'End'])

const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Shift', 'Alt'])

/** A key pressed in the search box: how it reads, and the shortcuts bound to it now. */
export interface PressedKeys {
    keys: string
    actions: ShortcutAction[]
}

/**
 * The shortcuts a ⌘ key pressed in the search box would run — matched as the app matches them, so a key the person
 * rebound shows its new action. Null for a key the box keeps: a plain or ⇧ letter, a lone modifier, ⌘A/C/V/X/Z (on any layout), a caret or delete key.
 */
export function pressedShortcut(event: KeyboardEvent, shortcuts: KeyboardShortcutMap): PressedKeys | null {
    if (event.isComposing || MODIFIER_KEYS.has(event.key) || !hasPrimaryModifier(event) || hasTerminalOnlyModifier(event)) return null
    if (CARET_KEYS.has(event.key)) return null
    // The physical key first: a Korean layout reports ⌘A as «ㅁ», and ⌥ turns letters into symbols.
    const key = keyFromCode(event.code) || event.key
    if (!event.altKey && TEXT_BOX_KEYS.has(key.toLowerCase())) return null
    const modifiers: KeyBinding['modifiers'] = ['mod']
    if (event.shiftKey) modifiers.push('shift')
    if (event.altKey) modifiers.push('alt')
    const keys = formatBinding({ key: key.length === 1 ? key.toUpperCase() : key, modifiers, code: key })
    const actions = (Object.keys(shortcuts) as ShortcutAction[]).filter((action) => shortcuts[action]?.code && matchShortcut(event, shortcuts[action]))
    return { keys, actions }
}

/** How long a found setting stays lit after the search scrolls to it. */
const HIGHLIGHT_MS = 1600

/**
 * Scrolls `container` to the setting titled `title` and lights it for a moment. The title is matched as the
 * whole text of a heading or label, so «Show Session Tree» does not land on a description that mentions it.
 */
export function revealSetting(container: HTMLElement | null, title: string): boolean {
    if (!container) return false
    const found = Array.from(container.querySelectorAll<HTMLElement>('h3, h4, p, label, span')).find((node) => node.textContent?.trim() === title)
    if (!found) return false
    // the setting's row (title, description and its control), else the title itself
    const near = found.closest<HTMLElement>('.flex.items-center.justify-between')
    const row = near && container.contains(near) ? near : found
    row.scrollIntoView({ block: 'center' })
    row.setAttribute('data-settings-found', 'true')
    row.classList.add('settings-found')
    window.setTimeout(() => {
        row.removeAttribute('data-settings-found')
        row.classList.remove('settings-found')
    }, HIGHLIGHT_MS)
    return true
}

/**
 * The left column of Settings: a search box over the grouped tabs (74c893e6). Typing keeps only the tabs with
 * a setting that holds every word, each with one or two of those settings in faint text under it; Enter or a
 * click opens that tab at the setting. The shortcuts that match follow under «Shortcuts», each with its keys
 * (fb-1201 16b8be39 r2); a click opens Keyboard at its row. ⌘F focuses the box; Esc empties it (and only then
 * leaves the box).
 */
export function SettingsCategoryList({
    groups,
    activeCategory,
    shortcuts,
    onOpen
}: {
    groups: SettingsCategoryGroup[]
    activeCategory: SettingsCategory
    /** the bindings as Settings holds them now — a key just recorded in Keyboard shows before Save */
    shortcuts: KeyboardShortcutMap
    onOpen: (category: SettingsCategory, entry?: SettingsEntry) => void
}) {
    const [query, setQuery] = useState('')
    /** a ⌘ key pressed in the box: the list shows what it is bound to, until the next typed letter */
    const [pressed, setPressed] = useState<PressedKeys | null>(null)
    const input = useRef<HTMLInputElement>(null)
    const order = groups.flatMap((group) => group.items)
    const results = pressed ? [] : searchSettings(query, order)
    const shortcutMatches = pressed
        ? pressed.actions.map((action) => SETTINGS_INDEX.find((entry) => entry.action === action)).filter((entry): entry is SettingsEntry => !!entry)
        : searchShortcuts(query) ?? []
    const latestShortcuts = useRef(shortcuts)
    latestShortcuts.current = shortcuts
    /** the groups whose «+N more» was pressed: all their matches listed (a search for «memo» finds six shortcuts) */
    const [expanded, setExpanded] = useState<ReadonlySet<SettingsCategory | typeof SHORTCUTS_GROUP>>(new Set())
    useEffect(() => setExpanded(new Set()), [query, pressed])

    // ⌘F (Ctrl+F off macOS — on a Mac Ctrl+F is a text box's own key) while Settings is open: the search box
    useEffect(() => {
        const onKey = (event: KeyboardEvent): void => {
            // the key's name, or the physical key: with a Korean input source ⌘F says 'ㄹ' (as useKeyboardShortcuts reads it)
            if (hasPrimaryModifier(event) && !event.altKey && !event.shiftKey && (event.key.toLowerCase() === 'f' || keyFromCode(event.code) === 'f')) {
                event.preventDefault()
                event.stopPropagation()
                input.current?.focus()
                input.current?.select()
                return
            }
            // shown only: the key still does what it does (⌘, closes Settings)
            if (event.target === input.current) {
                const found = pressedShortcut(event, latestShortcuts.current)
                if (found) {
                    setQuery('')
                    setPressed(found)
                }
            }
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
    }, [])

    const button = (category: { id: SettingsCategory; label: string; icon: ReactNode }, matches?: SettingsEntry[]) => (
        <div key={category.id}>
            <button
                data-testid={`settings-category-${category.id}`}
                onClick={() => onOpen(category.id, matches?.[0])}
                className={`w-full flex items-center gap-2 px-3 py-2 rounded text-sm transition-colors ${activeCategory === category.id
                        ? 'bg-blue-600/20 text-blue-300 border border-blue-500/30'
                        : 'text-gray-400 hover:bg-white/5 hover:text-white'
                    }`}
            >
                {category.icon}
                {PREVIEW_SETTINGS_CATEGORIES.has(category.id) ? <PreviewMark>{category.label}</PreviewMark> : <span>{category.label}</span>}
            </button>
            {matches && (
                <div className="pl-9 pr-2 pb-1" data-testid="settings-search-matches">
                    {(expanded.has(category.id) ? matches : matches.slice(0, MATCHES_SHOWN)).map((entry) => (
                        <button
                            key={entry.title}
                            type="button"
                            data-testid="settings-search-match"
                            data-category={category.id}
                            onClick={() => onOpen(category.id, entry)}
                            className="block w-full text-left truncate text-[11px] leading-4 text-gray-500 hover:text-gray-300"
                            title={entry.title}
                        >
                            {entry.title}
                        </button>
                    ))}
                    {matches.length > MATCHES_SHOWN && !expanded.has(category.id) && (
                        <button
                            type="button"
                            data-testid="settings-search-more"
                            data-category={category.id}
                            onClick={() => setExpanded((current) => new Set(current).add(category.id))}
                            className="block text-[10px] text-gray-600 hover:text-gray-300"
                        >
                            +{matches.length - MATCHES_SHOWN} more
                        </button>
                    )}
                </div>
            )}
        </div>
    )

    const shortcutsOpen = expanded.has(SHORTCUTS_GROUP)
    const shortcutGroup = (
        <div data-testid="settings-search-shortcuts" className={results && results.length > 0 ? 'mt-2' : ''}>
            <div data-testid="settings-search-shortcuts-title" className="px-3 pt-1 pb-1 text-[10px] font-semibold uppercase tracking-wider text-gray-500 select-none">
                Shortcuts
            </div>
            {(shortcutsOpen ? shortcutMatches : shortcutMatches.slice(0, SHORTCUTS_SHOWN)).map((entry) => {
                const binding = entry.action ? shortcuts[entry.action] : undefined
                const keys = binding?.code ? formatBinding(binding) : 'Not set'
                return (
                    <button
                        key={entry.title}
                        type="button"
                        data-testid="settings-search-shortcut"
                        data-action={entry.action}
                        onClick={() => onOpen('keyboard', entry)}
                        className="w-full flex items-center gap-2 pl-3 pr-2 py-1 rounded text-left text-[11px] leading-4 text-gray-400 hover:bg-white/5 hover:text-white"
                        title={`${entry.title} (${keys})${entry.action ? `\n${SHORTCUT_LABELS[entry.action].description}` : ''}`}
                    >
                        <span data-shortcut-title className="flex-1 min-w-0 truncate">{entry.title}</span>
                        <span data-shortcut-keys className={`shrink-0 text-[10px] ${binding?.code ? 'text-gray-400' : 'text-gray-600 italic'}`}>{keys}</span>
                    </button>
                )
            })}
            {shortcutMatches.length > SHORTCUTS_SHOWN && !shortcutsOpen && (
                <button
                    type="button"
                    data-testid="settings-search-more"
                    data-category={SHORTCUTS_GROUP}
                    onClick={() => setExpanded((current) => new Set(current).add(SHORTCUTS_GROUP))}
                    className="block pl-3 text-[10px] text-gray-600 hover:text-gray-300"
                >
                    +{shortcutMatches.length - SHORTCUTS_SHOWN} more
                </button>
            )}
        </div>
    )

    return (
        <>
            <div className="p-2 pb-0">
                <div className="relative">
                    <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none" aria-hidden="true" />
                    <input
                        ref={input}
                        type="text"
                        value={query}
                        data-testid="settings-search"
                        placeholder={`Search (${formatBinding(SETTINGS_SEARCH_KEY)})`}
                        title={`Search settings (${formatBinding(SETTINGS_SEARCH_KEY)})`}
                        aria-label="Search settings"
                        spellCheck={false}
                        onChange={(event) => {
                            setPressed(null)
                            setQuery(event.target.value)
                        }}
                        onKeyDown={(event) => {
                            if (event.key === 'Escape' && (query || pressed)) {
                                event.preventDefault()
                                event.stopPropagation()
                                setQuery('')
                                setPressed(null)
                            } else if (event.key === 'Enter' && results && results.length > 0) {
                                event.preventDefault()
                                onOpen(results[0].category, results[0].matches[0])
                            } else if (event.key === 'Enter' && shortcutMatches.length > 0) {
                                // no setting matched: the first shortcut, at its row in Keyboard
                                event.preventDefault()
                                onOpen('keyboard', shortcutMatches[0])
                            }
                        }}
                        className="w-full bg-black/30 border border-white/10 rounded pl-6 pr-6 py-1.5 text-xs text-white placeholder-gray-500 focus:outline-none focus:border-blue-500"
                    />
                    {(query || pressed) && (
                        <button type="button" aria-label="Clear search" data-testid="settings-search-clear" onClick={() => (setQuery(''), setPressed(null), input.current?.focus())} className="absolute right-1.5 top-1/2 -translate-y-1/2 text-gray-500 hover:text-gray-300">
                            <X size={12} />
                        </button>
                    )}
                </div>
            </div>
            <div className="flex-1 overflow-y-auto p-2">
                {pressed && (
                    <div data-testid="settings-search-pressed" className="px-3 pt-1 pb-1 text-[11px] text-gray-400">
                        <kbd className="rounded bg-white/10 px-1.5 font-mono text-[11px] text-gray-200">{pressed.keys}</kbd>
                        {pressed.actions.length === 0 && <span data-testid="settings-search-pressed-none" className="ml-2 text-gray-500">No shortcut uses this key</span>}
                    </div>
                )}
                {results === null ? (
                    groups.map((group) => (
                        <div key={group.label} data-settings-group={group.label} className="mb-2 last:mb-0">
                            <div className="px-3 pt-2 pb-1 text-[10px] font-semibold uppercase tracking-wider text-gray-500 select-none">{group.label}</div>
                            {group.items.map((category) => button(category))}
                        </div>
                    ))
                ) : results.length === 0 && shortcutMatches.length === 0 ? (
                    pressed ? null :
                    <p className="px-3 py-4 text-xs text-gray-500" data-testid="settings-search-empty">
                        No settings match
                    </p>
                ) : (
                    <div data-testid="settings-search-results">
                        {results.map((result) => button(order.find((item) => item.id === result.category)!, result.matches))}
                        {shortcutMatches.length > 0 && shortcutGroup}
                    </div>
                )}
            </div>
        </>
    )
}
