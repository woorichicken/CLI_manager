import { useEffect, useState } from 'react'

/** The three things Settings reads as it opens and writes back on Save. */
export const SAVED_PARTS = ['settings', 'templates', 'loop'] as const
export type SavedPart = (typeof SAVED_PARTS)[number]
export type ReadParts = Partial<Record<SavedPart, 'read' | 'failed'>>
export type SaveFailure = 'settings' | 'settings-after-hook' | 'templates' | 'claude-account'

/** Why Save must wait, or null: what was not read would be written over with the defaults drawn in its place. */
export function saveHeldBecause(parts: ReadParts): 'reading' | 'failed' | null {
    if (SAVED_PARTS.some((part) => parts[part] === 'failed')) return 'failed'
    return SAVED_PARTS.every((part) => parts[part] === 'read') ? null : 'reading'
}

const WORDS = { reading: 'Reading your saved settings…', failed: 'Your saved settings could not be read, so Save is off.' }
const FAILURE_WORDS: Record<SaveFailure, string> = {
    settings: 'Your settings could not be saved. Try again.',
    'settings-after-hook': 'Your hook was saved, but settings could not be saved. Try again.',
    templates: 'Your settings were saved, but templates could not be saved. Try again.',
    'claude-account': 'The Claude account could not be saved. See Agents.'
}
/** Reading takes a few milliseconds: no word about it before this. */
const SAY_READING_AFTER_MS = 400

export function SettingsSaveNote({ held, failed, onRetry }: { held?: 'reading' | 'failed'; failed?: SaveFailure; onRetry?: () => void }) {
    const [isSlow, setSlow] = useState(false)
    useEffect(() => {
        if (held !== 'reading') return
        const timer = window.setTimeout(() => setSlow(true), SAY_READING_AFTER_MS)
        return () => window.clearTimeout(timer)
    }, [held])
    if (held) {
        if (held === 'reading' && !isSlow) return null
        return (
            <p id="settings-save-note" role="status" className="mr-auto text-xs text-amber-300" data-testid="settings-save-note" data-held={held}>
                {WORDS[held]}{' '}
                {held === 'failed' && onRetry && (
                    <button type="button" onClick={onRetry} className="underline hover:text-amber-200">
                        Read again
                    </button>
                )}
            </p>
        )
    }
    if (!failed) return null
    return (
        <p id="settings-save-note" role="alert" className="mr-auto text-ds-control text-ds-danger" data-testid="settings-save-note" data-failed={failed}>
            {FAILURE_WORDS[failed]}
        </p>
    )
}
