import React, { useState, useEffect, useCallback } from 'react'
import {
    UserSettings,
    KeyBinding,
    KeyboardShortcutMap,
    ShortcutAction,
    ShortcutGroup,
    DEFAULT_SHORTCUTS,
    effectiveShortcuts,
    SHORTCUT_LABELS,
    SHORTCUT_GROUP_NAMES,
} from '../../../shared/types'
import { RotateCcw } from 'lucide-react'
import { hasPrimaryModifier, hasTerminalOnlyModifier } from '../utils/platform'
import { keyFromCode, matchShortcut } from '../hooks/useKeyboardShortcuts'
import { actionUsing, sameChord } from '../../../shared/shortcutKeys'
import { formatBinding } from '../utils/shortcutHints'
import { Button, Switch } from './ui'

interface KeyboardSettingsProps {
    settings: UserSettings
    setSettings: React.Dispatch<React.SetStateAction<UserSettings>>
}

function getShortcuts(settings: UserSettings): KeyboardShortcutMap {
    return effectiveShortcuts(settings.keyboard?.shortcuts)
}

const GROUP_ORDER: ShortcutGroup[] = ['navigation', 'tabs', 'views', 'splitView', 'search', 'ui', 'actions', 'chat', 'memo']

function ShortcutRow({
    action,
    binding,
    isRecording,
    conflict,
    onStartRecording,
    onCancelRecording,
}: {
    action: ShortcutAction
    binding: KeyBinding
    isRecording: boolean
    conflict: string | null
    onStartRecording: () => void
    onCancelRecording: () => void
}) {
    const info = SHORTCUT_LABELS[action]

    return (
        <div className="flex items-center justify-between py-2">
            <div className="flex-1 min-w-0 mr-3">
                <p className="text-ds-label text-ds-ink">{info.label}</p>
                <p className="text-ds-control text-ds-ink-2">{info.description}</p>
            </div>
            <button
                onClick={isRecording ? onCancelRecording : onStartRecording}
                className={`px-3 py-1.5 rounded text-ds-control font-mono min-w-[100px] text-center transition-colors ${
                    isRecording
                        ? 'bg-ds-primary text-white animate-pulse'
                        : 'bg-ds-line text-gray-300 hover:bg-white/15'
                }`}
            >
                {isRecording ? 'Press keys...' : binding.code ? formatBinding(binding) : 'Not set'}
            </button>
            {conflict && (
                <p className="text-ds-control text-ds-danger ml-2">{conflict}</p>
            )}
        </div>
    )
}

export function KeyboardSettings({ settings, setSettings }: KeyboardSettingsProps) {
    const [recordingAction, setRecordingAction] = useState<ShortcutAction | null>(null)
    const [conflict, setConflict] = useState<string | null>(null)

    const shortcuts = getShortcuts(settings)

    const saveShortcuts = useCallback((newShortcuts: KeyboardShortcutMap) => {
        setSettings(prev => ({
            ...prev,
            keyboard: {
                scrollShortcuts: prev.keyboard?.scrollShortcuts ?? true,
                showScrollButtons: prev.keyboard?.showScrollButtons ?? true,
                shortcuts: newShortcuts,
            }
        }))
    }, [setSettings])

    const findConflict = useCallback((press: KeyboardEvent, binding: KeyBinding, excludeAction: ShortcutAction): string | null => {
        const action = actionUsing(shortcuts, excludeAction, (existing) => sameChord(existing, binding) || matchShortcut(press, existing))
        return action && (SHORTCUT_LABELS[action]?.label ?? action)
    }, [shortcuts])

    useEffect(() => {
        if (!recordingAction) return

        const handleKeyDown = (e: KeyboardEvent) => {
            e.preventDefault()
            e.stopPropagation()

            // Escape cancels recording
            if (e.key === 'Escape') {
                setRecordingAction(null)
                setConflict(null)
                return
            }

            // Ignore bare modifier presses
            if (['Meta', 'Control', 'Shift', 'Alt'].includes(e.key)) return

            // Ctrl on macOS belongs to the terminal; recording it would recreate the conflict
            if (hasTerminalOnlyModifier(e)) return

            // Require at least one modifier
            const hasMod = hasPrimaryModifier(e)
            const hasShift = e.shiftKey
            const hasAlt = e.altKey
            if (!hasMod && !hasShift && !hasAlt) return

            const modifiers: ('mod' | 'shift' | 'alt')[] = []
            if (hasMod) modifiers.push('mod')
            if (hasShift) modifiers.push('shift')
            if (hasAlt) modifiers.push('alt')

            // With ⌥ held macOS reports what the key types ('ç' for C, 'Dead' for N), not the key:
            // record the physical key then, as the default ⌥⌘ bindings are stored.
            const pressed = (hasAlt && keyFromCode(e.code)) || e.key
            let displayKey = pressed
            if (displayKey.length === 1) {
                displayKey = displayKey.toUpperCase()
            }

            const newBinding: KeyBinding = {
                key: displayKey,
                modifiers,
                code: pressed,
            }

            // Check for conflicts
            const conflictName = findConflict(e, newBinding, recordingAction)
            if (conflictName) {
                setConflict(`Already used by "${conflictName}"`)
                return
            }

            // Save the new binding
            const newShortcuts = { ...shortcuts, [recordingAction]: newBinding }
            saveShortcuts(newShortcuts)
            setRecordingAction(null)
            setConflict(null)
        }

        window.addEventListener('keydown', handleKeyDown, true)
        return () => window.removeEventListener('keydown', handleKeyDown, true)
    }, [recordingAction, shortcuts, findConflict, saveShortcuts])

    const handleResetAll = () => {
        saveShortcuts({ ...DEFAULT_SHORTCUTS })
    }

    // Group actions by category
    const groupedActions = GROUP_ORDER.map(group => ({
        group,
        label: SHORTCUT_GROUP_NAMES[group],
        actions: (Object.keys(SHORTCUT_LABELS) as ShortcutAction[]).filter(
            action => SHORTCUT_LABELS[action].group === group
        ),
    })).filter(g => g.actions.length > 0)

    return (
        <div>
            <h3 className="text-ds-label font-semibold text-ds-ink mb-1">Keyboard Shortcuts</h3>
            <p className="text-ds-control text-ds-ink-2 mb-4">
                Configure keyboard shortcuts for terminal control
            </p>

            <div className="space-y-4">
                <Switch
                    label={<span className="inline-flex items-center gap-2">
                        <span>Scroll Shortcuts</span>
                        <kbd className="px-1.5 py-0.5 bg-ds-line rounded text-ds-meta text-ds-ink-2">⌘↑</kbd>
                        <kbd className="px-1.5 py-0.5 bg-ds-line rounded text-ds-meta text-ds-ink-2">⌘↓</kbd>
                    </span>}
                    aria-label="Scroll Shortcuts"
                    description="Jump to the top or bottom of the terminal."
                    more="Top or bottom of the terminal. In Chat they always go to the first or the latest message"
                    checked={settings.keyboard?.scrollShortcuts ?? true}
                    onClick={() => setSettings(prev => ({
                        ...prev,
                        keyboard: {
                            scrollShortcuts: !(prev.keyboard?.scrollShortcuts ?? true),
                            showScrollButtons: prev.keyboard?.showScrollButtons ?? true,
                            shortcuts: prev.keyboard?.shortcuts,
                        }
                    }))}
                />

                <Switch
                    label="Floating Scroll Buttons"
                    description="Show scroll arrows in the lower right of the terminal."
                    more="The arrows jump to the top or bottom even when Scroll Shortcuts is off."
                    checked={settings.keyboard?.showScrollButtons ?? true}
                    onClick={() => setSettings(prev => ({
                        ...prev,
                        keyboard: {
                            scrollShortcuts: prev.keyboard?.scrollShortcuts ?? true,
                            showScrollButtons: !(prev.keyboard?.showScrollButtons ?? true),
                            shortcuts: prev.keyboard?.shortcuts,
                        }
                    }))}
                />

                {/* Configurable Shortcuts */}
                <div className="mt-6 pt-4 border-t border-ds-line">
                    <div className="flex items-center justify-between mb-1">
                        <h4 className="text-ds-label font-medium text-ds-ink">Shortcut Bindings</h4>
                        <Button onClick={handleResetAll}>
                            <RotateCcw size={14} />
                            Reset all
                        </Button>
                    </div>
                    <p className="text-ds-control text-ds-ink-2 mb-3">
                        Click a shortcut to re-assign it. All shortcuts require at least one modifier key (⌘, ⇧, ⌥).
                    </p>

                    <div className="space-y-4">
                        {groupedActions.map(({ group, label, actions }) => (
                            <div key={group} className="p-4 bg-black/20 border border-ds-line rounded-lg">
                                <p className="text-ds-control font-medium text-ds-ink-2 uppercase tracking-wider mb-2">{label}</p>
                                <div className="divide-y divide-white/5">
                                    {actions.map(action => (
                                        <ShortcutRow
                                            key={action}
                                            action={action}
                                            binding={shortcuts[action]}
                                            isRecording={recordingAction === action}
                                            conflict={recordingAction === action ? conflict : null}
                                            onStartRecording={() => {
                                                setRecordingAction(action)
                                                setConflict(null)
                                            }}
                                            onCancelRecording={() => {
                                                setRecordingAction(null)
                                                setConflict(null)
                                            }}
                                        />
                                    ))}
                                </div>
                            </div>
                        ))}
                    </div>
                </div>

                {/* Footer */}
                <div className="mt-4 pt-4 border-t border-ds-line">
                    <p className="text-ds-control text-ds-ink-2">
                        <kbd className="px-1 py-0.5 bg-ds-line rounded text-ds-meta">⌘+/-/0</kbd> Font size · <kbd className="px-1 py-0.5 bg-ds-line rounded text-ds-meta">⌘↑/↓</kbd> Scroll
                    </p>
                </div>

                {/* Tip box */}
                <div className="p-3 bg-ds-selected border border-blue-500/20 rounded">
                    <p className="text-ds-control text-blue-200">
                        <strong>Tip:</strong> Click any shortcut to re-assign it. Press Escape to cancel.
                    </p>
                </div>
            </div>
        </div>
    )
}
