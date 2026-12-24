import { useEffect, useState } from 'react'

/** The three things Settings reads as it opens and writes back on Save. */
export const SAVED_PARTS = ['settings', 'templates', 'loop'] as const
export type SavedPart = (typeof SAVED_PARTS)[number]
export type ReadParts = Partial<Record<SavedPart, 'read' | 'failed'>>

/** Why Save must wait, or null: what was not read would be written over with the defaults drawn in its place. */
export function saveHeldBecause(parts: ReadParts): 'reading' | 'failed' | null {
    if (SAVED_PARTS.some((part) => parts[part] === 'failed')) return 'failed'
    return SAVED_PARTS.every((part) => parts[part] === 'read') ? null : 'reading'
}

const WORDS = { reading: 'Reading your saved settings…', failed: 'Your saved settings could not be read, so Save is off.' }
/** Reading takes a few milliseconds: no word about it before this. */
const SAY_READING_AFTER_MS = 400

export function SettingsSaveNote({ held, onRetry }: { held: 'reading' | 'failed'; onRetry: () => void }) {
    const [isSlow, setSlow] = useState(false)
    useEffect(() => {
        const timer = window.setTimeout(() => setSlow(true), SAY_READING_AFTER_MS)
        return () => window.clearTimeout(timer)
    }, [])
    if (held === 'reading' && !isSlow) return null
    return (
        <p id="settings-save-note" role="status" className="mr-auto text-xs text-amber-300" data-testid="settings-save-note" data-held={held}>
            {WORDS[held]}{' '}
            {held === 'failed' && (
                <button type="button" onClick={onRetry} className="underline hover:text-amber-200">
                    Read again
                </button>
            )}
        </p>
    )
}
