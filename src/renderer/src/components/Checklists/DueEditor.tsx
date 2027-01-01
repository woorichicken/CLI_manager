import React, { useEffect, useRef, useState } from 'react'
import { CalendarDays, X } from 'lucide-react'
import { describeItemDue, DUE_TONE_CLASSES } from '../../utils/dueDate'
import { Button } from '../ui/Button'
import { Input } from '../ui/Field'

// A deadline picked or typed is saved this long after the last change, without waiting for blur:
// picking a day in the calendar does not blur the field, and nobody expects to click away to save.
const DUE_SAVE_DELAY_MS = 600

/**
 * A date worth saving while the field is still being edited: empty (cleared), or complete with a
 * four-digit year. Typing a year digit by digit reports 0002, 0020, 0202 on the way to 2026.
 */
const isSettledDue = (value: string): boolean => value === '' || /^[1-9]\d{3}-\d{2}-\d{2}/.test(value)

/** The day and the time as their fields say them; null while a part is missing. */
type Draft = [day: string | null, time: string | null]

const draftOf = (due = ''): Draft => [due.slice(0, 10), due.slice(11)]
/** `kept`: the time to stay with while the one in its field is half typed — the day is whole all the same. */
const dueOf = ([day, time]: Draft, kept: string): string | null => {
    const at = time ?? kept
    return day && at ? `${day} ${at}` : day
}
/** The browser gives an empty value also while a part is missing. */
const partIn = (input: HTMLInputElement | null): string | null => (!input ? '' : input.validity.badInput ? null : input.value)

interface DueEditorProps {
    due?: string
    /** `localMinute()`. */
    now: string
    /** The words of the item it is of: it can have a time then. Without: the checklist's own. */
    item?: string
    /** Every item is checked: the deadline no longer matters, so it is shown grey. */
    complete: boolean
    onSave: (due: string | null) => void
    /** An edit begins; false: the field stays closed. */
    onStart?: () => boolean | void
    /** It cannot be begun yet: a change is on its way, or its Mac has not said what it is now. */
    disabled?: boolean
    /** It can only be looked at. */
    readOnly?: boolean
}

/**
 * A deadline: a chip ("Tue", "2d overdue") that turns into a date field on
 * click, or "Set due" when there is none. An empty field clears it.
 */
export function DueEditor({ due, now, item, complete, onSave, onStart, readOnly = false, disabled: waiting = false }: DueEditorProps) {
    const disabled = readOnly || waiting
    const testId = item === undefined ? 'checklist' : 'checklist-item'
    const [editing, setEditing] = useState(false)
    const [draft, setDraft] = useState<Draft>(() => draftOf(due))
    const dayRef = useRef<HTMLInputElement>(null)
    const timeRef = useRef<HTMLInputElement>(null)
    const chipRef = useRef<HTMLButtonElement>(null)
    // Esc ends the edit by blurring the field; the blur must not save what Esc discarded.
    const discardRef = useRef(false)
    /** Opened with the mouse. An open calendar takes the keys meant for the field, and its Enter picks another day. */
    const calendarRef = useRef(false)
    /** Ended from the keyboard, which goes on from the chip. */
    const refocusRef = useRef(false)
    /** A press that took the keyboard away is not over: closing the field now would pull the rows from under it. */
    const pressRef = useRef<'none' | 'down' | 'left'>('none')
    const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    // The delayed save compares with the deadline main sent last, not the one this render saw.
    const savedRef = useRef(due ?? '')
    savedRef.current = due ?? ''
    /** What this edit last did with a day: it opened with it, sent it, or found it set already. Only another one is the person's. */
    const settledRef = useRef('')
    const readRef = useRef<string | null>('')
    // what was sent takes a second to come back from another Mac: until then the deadline shown is an old one
    const hasSentRef = useRef(false)
    const saveDraftRef = useRef(() => {})

    // the tab can go behind under the field, which then hears no blur: a day picked just before is saved all the same
    useEffect(() => () => {
        if (!timerRef.current) return
        clearTimeout(timerRef.current)
        saveDraftRef.current()
    }, [])

    useEffect(() => {
        if (!editing) {
            if (refocusRef.current) chipRef.current?.focus()
            refocusRef.current = false
            return
        }
        const input = dayRef.current
        input?.focus()
        if (!calendarRef.current) return
        try {
            input?.showPicker()
        } catch {
            // showPicker needs a user gesture; typing the date still works.
        }
    }, [editing])

    useEffect(() => {
        if (!editing) return undefined
        pressRef.current = 'none'
        const down = (): void => {
            pressRef.current = 'down'
        }
        const up = (): void => void setTimeout(() => {
            if (pressRef.current === 'left') setEditing(false)
            pressRef.current = 'none'
        })
        document.addEventListener('pointerdown', down, true)
        for (const over of ['pointerup', 'pointercancel']) document.addEventListener(over, up, true)
        return () => {
            document.removeEventListener('pointerdown', down, true)
            for (const over of ['pointerup', 'pointercancel']) document.removeEventListener(over, up, true)
        }
    }, [editing])

    const save = (value: string): void => {
        if (value === settledRef.current) return
        settledRef.current = value
        if (!hasSentRef.current && value === savedRef.current) return
        hasSentRef.current = true
        onSave(value || null)
    }
    const valueOf = (parts: Draft): string | null => dueOf(parts, settledRef.current.slice(11))
    saveDraftRef.current = () => save(valueOf(draft) ?? settledRef.current)

    // also after each key: the last part taken out of a day empties the field without a change event
    const read = (): void => {
        const next: Draft = [partIn(dayRef.current), partIn(timeRef.current)]
        setDraft(next)
        const value = valueOf(next)
        if (value === readRef.current) return
        readRef.current = value
        if (timerRef.current) clearTimeout(timerRef.current)
        timerRef.current = value !== null && isSettledDue(value) ? setTimeout(() => {
            timerRef.current = null
            save(value)
        }, DUE_SAVE_DELAY_MS) : null
    }

    const close = (): void => {
        if (pressRef.current === 'down') pressRef.current = 'left'
        else setEditing(false)
        if (timerRef.current) clearTimeout(timerRef.current)
        timerRef.current = null
    }

    // Leaving the fields and Enter save at once; Esc drops what is waiting.
    const commit = (): void => {
        close()
        if (discardRef.current || !dayRef.current) {
            discardRef.current = false
            return
        }
        const value = valueOf([partIn(dayRef.current), partIn(timeRef.current)])
        if (value !== null && isSettledDue(value)) save(value)
    }

    const keys = (e: React.KeyboardEvent<HTMLElement>): void => {
        e.stopPropagation()
        const { target } = e
        if (!(target instanceof HTMLElement) || (e.key !== 'Escape' && !(e.key === 'Enter' && target instanceof HTMLInputElement))) return
        // the chip takes the keyboard at once: the same Enter would press it
        e.preventDefault()
        discardRef.current = e.key === 'Escape'
        refocusRef.current = true
        target.blur()
    }

    const start = (e: React.MouseEvent): void => {
        if (disabled || onStart?.() === false) return
        calendarRef.current = e.detail > 0
        setDraft(draftOf(due))
        settledRef.current = due ?? ''
        readRef.current = due ?? ''
        hasSentRef.current = false
        setEditing(true)
    }

    if (editing) {
        const [day, time] = draft
        const field = 'tabular-nums [color-scheme:dark]'
        return (
            <span
                onKeyUp={read}
                onKeyDown={keys}
                onBlur={(e) => {
                    if (!e.currentTarget.contains(e.relatedTarget)) commit()
                }}
                className={item === undefined ? '-my-1.5' : 'order-last basis-full flex items-center gap-2 pl-5'}
            >
                <Input ref={dayRef} type="date" data-testid={`${testId}-due-input`} aria-label="Deadline" value={day ?? ''} onChange={read} className={`max-w-[8.5rem] ${field}`} />
                {item !== undefined && <>
                    <Input ref={timeRef} type="time" data-testid="checklist-item-due-time" aria-label="Time (optional)" title="Time (optional)" value={time ?? ''} disabled={day === ''} onChange={read} className={`max-w-[7rem] disabled:opacity-40 ${field}`} />
                    {due && <Button
                        iconOnly
                        data-testid="checklist-item-due-clear"
                        aria-label="Clear deadline"
                        title="Clear deadline"
                        onClick={() => {
                            refocusRef.current = true
                            close()
                            save('')
                        }}
                    ><X /></Button>}
                </>}
            </span>
        )
    }

    if (!due) {
        if (readOnly) return null
        return (
            <button
                ref={chipRef}
                data-testid={`${testId}-set-due`}
                aria-disabled={disabled}
                onClick={start}
                className={item === undefined ? 'flex items-center gap-1 text-gray-500 hover:text-gray-300' : 'shrink-0 mt-1 text-gray-500 hover:text-sky-300 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity'}
                title="Set a deadline"
                aria-label={item === undefined ? undefined : `Set a deadline for "${item}"`}
            >
                <CalendarDays size={item === undefined ? 11 : 12} />
                {item === undefined && 'Set due'}
            </button>
        )
    }

    const described = describeItemDue(due, now)
    return (
        <button
            ref={chipRef}
            data-testid={`${testId}-due`}
            data-due-tone={described.tone}
            aria-disabled={disabled}
            onClick={start}
            className={`shrink-0 px-1.5 rounded border text-[10px] leading-4 whitespace-nowrap tabular-nums ${item === undefined ? '' : 'mt-px'} ${complete ? 'text-gray-500 border-white/10' : DUE_TONE_CLASSES[described.tone]}`}
            title={`Due ${due}${disabled ? '' : ' — click to change'}`}
            aria-label={item === undefined ? undefined : `Due ${described.label}: "${item}"`}
        >
            {item === undefined && 'Due '}{described.label}
        </button>
    )
}
