import React, { useEffect, useRef, useState } from 'react'
import { CalendarDays } from 'lucide-react'
import { describeDue, DUE_TONE_CLASSES } from '../../utils/dueDate'

// A deadline picked or typed is saved this long after the last change, without waiting for blur:
// picking a day in the calendar does not blur the field, and nobody expects to click away to save.
const DUE_SAVE_DELAY_MS = 600

/**
 * A date worth saving while the field is still being edited: empty (cleared), or complete with a
 * four-digit year. Typing a year digit by digit reports 0002, 0020, 0202 on the way to 2026.
 */
function isSettledDue(value: string): boolean {
    if (value === '') return true
    const match = /^(\d{4})-\d{2}-\d{2}$/.exec(value)
    return match !== null && Number(match[1]) >= 1000
}

/** What the field says, or null while a part of the day is missing: the browser gives an empty value for that too. */
const dueIn = (input: HTMLInputElement): string | null => (input.validity.badInput ? null : input.value)

interface DueEditorProps {
    due?: string
    todayKey: string
    /** Every item is checked: the deadline no longer matters, so it is shown grey. */
    complete: boolean
    onSave: (due: string | null) => void
    /** An edit begins. */
    onStart?: () => void
    /** It cannot be begun yet. */
    disabled?: boolean
}

/**
 * The checklist's deadline: a chip ("Tue", "2d overdue") that turns into a date field on
 * click, or "Set due" when there is none. An empty field clears it.
 */
export function DueEditor({ due, todayKey, complete, onSave, onStart, disabled = false }: DueEditorProps) {
    const [editing, setEditing] = useState(false)
    const [draft, setDraft] = useState(due ?? '')
    const inputRef = useRef<HTMLInputElement>(null)
    // Esc ends the edit by blurring the field; the blur must not save what Esc discarded.
    const discardRef = useRef(false)
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    // The delayed save compares with the deadline main sent last, not the one this render saw.
    const savedRef = useRef(due ?? '')
    savedRef.current = due ?? ''
    const openedWithRef = useRef('')
    const readRef = useRef<string | null>('')
    // sent and not back yet (another Mac takes a second): the blur after a picked day must not send it twice
    const sentRef = useRef<string | null>(null)
    const saveDraftRef = useRef(() => {})

    // the panel can close under the field, which then hears no blur: a day picked just before is saved all the same
    useEffect(() => () => {
        if (!timerRef.current) return
        clearTimeout(timerRef.current)
        saveDraftRef.current()
    }, [])

    useEffect(() => {
        if (!editing) return
        const input = inputRef.current
        input?.focus()
        try {
            input?.showPicker()
        } catch {
            // showPicker needs a user gesture; typing the date still works.
        }
    }, [editing])

    const save = (value: string): void => {
        const isUnchanged = sentRef.current === null ? value === openedWithRef.current || value === savedRef.current : value === sentRef.current
        if (isUnchanged) return
        sentRef.current = value
        onSave(value || null)
    }
    saveDraftRef.current = () => save(draft)

    // also after each key: the last part taken out of a day empties the field without a change event
    const read = (input: HTMLInputElement): void => {
        const value = dueIn(input)
        if (value === readRef.current) return
        readRef.current = value
        setDraft(input.value)
        if (timerRef.current) clearTimeout(timerRef.current)
        timerRef.current = value !== null && isSettledDue(value) ? setTimeout(() => {
            timerRef.current = null
            save(value)
        }, DUE_SAVE_DELAY_MS) : null
    }

    // Blur and Enter save at once; Esc drops what is waiting.
    const commit = (): void => {
        setEditing(false)
        if (timerRef.current) clearTimeout(timerRef.current)
        timerRef.current = null
        if (discardRef.current) {
            discardRef.current = false
            return
        }
        const value = inputRef.current && dueIn(inputRef.current)
        if (value !== null && isSettledDue(value)) save(value)
    }

    const keys = (e: React.KeyboardEvent<HTMLInputElement>): void => {
        e.stopPropagation()
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
            discardRef.current = true
            e.currentTarget.blur()
        }
    }

    const start = (): void => {
        setDraft(due ?? '')
        openedWithRef.current = due ?? ''
        readRef.current = due ?? ''
        sentRef.current = null
        onStart?.()
        setEditing(true)
    }

    if (editing) {
        return (
            <input
                ref={inputRef}
                type="date"
                data-testid="checklist-due-input"
                value={draft}
                onChange={(e) => read(e.target)}
                onKeyUp={(e) => read(e.currentTarget)}
                onBlur={commit}
                onKeyDown={keys}
                className="w-[7.5rem] max-w-full bg-white/10 rounded px-1 text-[11px] text-gray-100 outline-none [color-scheme:dark]"
            />
        )
    }

    if (!due) {
        return (
            <button data-testid="checklist-set-due" disabled={disabled} onClick={start} className="flex items-center gap-1 text-gray-500 hover:text-gray-300" title="Set a deadline">
                <CalendarDays size={11} />
                Set due
            </button>
        )
    }

    const described = describeDue(due, todayKey)
    return (
        <button
            data-testid="checklist-due"
            data-due-tone={described.tone}
            disabled={disabled}
            onClick={start}
            className={`px-1.5 rounded border text-[10px] leading-4 tabular-nums ${complete ? 'text-gray-500 border-white/10' : DUE_TONE_CLASSES[described.tone]}`}
            title={`Due ${due} — click to change`}
        >
            Due {described.label}
        </button>
    )
}
