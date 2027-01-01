import React, { useEffect, useRef, useState } from 'react'
import { UserPlus, X } from 'lucide-react'
import type { ChecklistItem } from '../../../../shared/types'
import { itemState } from '../../../../shared/bots'
import type { ChecklistOpResult, ChecklistOps } from '../../utils/checklistOps'
import { hasPrimaryModifier, isMac } from '../../utils/platform'
import { ItemWorkChips } from './ItemWorkChips'
import { ItemAskBox, ItemKeptAnswer } from './ItemAskBox'
import { assignDrafts, ItemAssignForm } from './ItemAssignForm'
import { answerKey } from '../../utils/answerDrafts'
import { Button } from '../ui/Button'
import { CopyButton } from '../ui/CopyButton'
import { AnswerDelivery } from './AnswerDelivery'
import { DueEditor } from './DueEditor'
import { useDueSaves } from './useDueSaves'

interface ChecklistItemRowProps {
    /** The Mac the checklist is on, when that is another. */
    owner?: string
    /** Esc in its answer box. */
    onEscape?: () => void
    checklistId: string
    item: ChecklistItem
    /** What its copy button copies. */
    details: string
    /** `localMinute()`. */
    now: string
    /** Someone else changed the item while its deadline was edited. */
    onDueRefused: () => void
    selected: boolean
    onSelect: (range: boolean) => void
    ops: ChecklistOps
    /** It cannot be changed from here now (another Mac's, not reached). */
    readOnly?: boolean
    /** A change of it is on its way to its Mac. */
    busy?: boolean
    /** Its words are all here, as they are kept. */
    whole?: boolean
    /** It is on this Mac's own checklist: an answer that was not delivered is sent again from here. */
    here: boolean
    /** The sessions it can be given to, when not every open one (another Mac's own). */
    assignable?: Map<string, string>
    assigneeName?: string | null
    /** Open sessions by id: the assignee chip's name, the Assign… session list. */
    sessionNames: Map<string, string>
    onShowSession?: (sessionId: string) => void
}

/**
 * One item: check it, double-click the text to rename it, × to delete. A checked item
 * keeps its place and is struck through — the order is the plan. Every change goes to
 * main, which sends the new list back; the row keeps no copy of its own.
 */
export function ChecklistItemRow({ owner, onEscape, checklistId, item, details, now, onDueRefused, selected, onSelect, ops, readOnly = false, busy = false, whole = true, here, assignable, assigneeName, sessionNames, onShowSession }: ChecklistItemRowProps) {
    const done = item.doneAt !== undefined
    const state = itemState(item)
    const [editing, setEditing] = useState(false)
    const draftKey = answerKey(owner, checklistId, item.id)
    const [assigning, setAssigning] = useState(() => assignDrafts.has(draftKey))
    const [doneMeansOpen, setDoneMeansOpen] = useState(false)
    const [draft, setDraft] = useState(item.text)
    const inputRef = useRef<HTMLInputElement>(null)
    // the item as it was when the edit began
    const seenRef = useRef<{ text: string; rev: string | undefined }>({ text: item.text, rev: undefined })
    const assignSeenRef = useRef<string | undefined>(undefined)
    const locked = readOnly || busy
    const dueSaves = useDueSaves(draftKey, () => ops.itemDueSeen(item), (due, seen) => ops.setItemDue(item.id, due, seen), onDueRefused)
    const [reopenError, setReopenError] = useState<string>()
    const reopen = async (): Promise<void> => {
        if (!item.answer?.id) return
        try {
            const result = await window.api.reopenChecklistQuestion(checklistId, item.id, item.answer.id)
            setReopenError(result.ok ? undefined : result.message)
        } catch {
            setReopenError('Could not reopen the question.')
        }
    }
    const openAssign = (open: boolean): void => {
        if (open) assignSeenRef.current = ops.itemSeen(item.id)
        else assignDrafts.delete(draftKey)
        setAssigning(open)
    }
    // Esc ends the edit by blurring the input; the blur must not save what Esc discarded.
    const discardRef = useRef(false)
    const assign = async (assignee: string | null): Promise<ChecklistOpResult> => {
        // told that it changed, the person tries again on the item as it is shown by then; that is the one seen until told so again
        const seen = assignSeenRef.current ?? ops.itemSeen(item.id)
        assignSeenRef.current = seen
        const result = await ops.assign(item.id, assignee, seen)
        if (!result.ok && result.changed) assignSeenRef.current = undefined
        return result
    }

    useEffect(() => {
        if (editing) inputRef.current?.select()
    }, [editing])

    const commit = (): void => {
        leaveRef.current = null
        setEditing(false)
        if (discardRef.current) {
            discardRef.current = false
            return
        }
        const text = draft.replace(/\s+/g, ' ').trim()
        if (text && text !== seenRef.current.text) void ops.updateItem(item.id, { text }, seenRef.current.rev)
    }

    // taken away while it is edited (the tab goes behind, another checklist takes its place): no blur comes
    const leaveRef = useRef<(() => void) | null>(null)
    leaveRef.current = editing ? commit : null
    useEffect(() => () => leaveRef.current?.(), [])

    const keys = (e: React.KeyboardEvent<HTMLInputElement>): void => {
        e.stopPropagation()
        if (e.key === 'Enter') e.currentTarget.blur()
        if (e.key === 'Escape') {
            discardRef.current = true
            e.currentTarget.blur()
        }
    }

    return (
        <li
            data-checklist-item={item.id}
            data-item-done={done ? 'true' : 'false'}
            data-item-status={state}
            onContextMenu={(e) => {
                e.preventDefault()
                if (!locked) openAssign(true)
            }}
            className={`group px-3 py-1 ${selected ? 'bg-ds-selected' : 'hover:bg-white/5'}`}
        >
            <div className="flex flex-wrap items-start gap-x-2 gap-y-1">
                <input
                    type="checkbox"
                    data-testid="checklist-item-check"
                    checked={done}
                    disabled={locked}
                    onChange={() => void ops.updateItem(item.id, { done: !done })}
                    className="mt-1 shrink-0 accent-emerald-500 cursor-pointer disabled:cursor-default disabled:opacity-50"
                    aria-label={done ? `Uncheck "${item.text}"` : `Check "${item.text}"`}
                />
                {editing ? (
                    <input
                        ref={inputRef}
                        data-testid="checklist-item-input"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        onBlur={commit}
                        onKeyDown={keys}
                        maxLength={200}
                        className="flex-1 min-w-0 bg-white/10 rounded px-1 text-xs leading-5 text-gray-100 outline-none"
                    />
                ) : (
                    <span
                        data-testid="checklist-item-text"
                        role="button"
                        tabIndex={0}
                        aria-pressed={selected}
                        onMouseDown={e => {
                            if (e.button !== 0 || (!hasPrimaryModifier(e) && !e.shiftKey)) return
                            e.preventDefault()
                            e.currentTarget.focus()
                        }}
                        onClick={e => {
                            if (e.detail === 0 || hasPrimaryModifier(e) || e.shiftKey) onSelect(e.shiftKey)
                        }}
                        onKeyDown={e => {
                            if (e.key !== ' ' && e.key !== 'Enter') return
                            e.preventDefault()
                            if (!e.repeat && !e.nativeEvent.isComposing) onSelect(e.shiftKey)
                        }}
                        onDoubleClick={e => {
                            if (locked || !whole || hasPrimaryModifier(e) || e.shiftKey) return
                            seenRef.current = { text: item.text, rev: ops.itemSeen(item.id) }
                            setDraft(item.text)
                            setEditing(true)
                        }}
                        title={`${isMac ? '⌘' : 'Ctrl'}+click or Space to select · Shift+click or Shift+Space for a range · Double-click to edit`}
                        className={`ds-focus flex-1 min-w-0 text-xs leading-5 break-words cursor-default ${done || state === 'canceled' ? 'line-through text-gray-500' : 'text-gray-200'}`}
                    >
                        {item.text}
                    </span>
                )}
                <DueEditor key={dueSaves.refusals} item={item.text} due={item.due} now={now} complete={done || state === 'canceled'} readOnly={readOnly} disabled={busy || !whole} onStart={() => {
                    if (!ops.startItemDue()) return false
                    dueSaves.start()
                    return true
                }} onSave={dueSaves.save} />
                <CopyButton keepWidth data-testid="checklist-item-copy" label={`"${item.text}"`} value={details} title="Copy item — its number, ID and text, with the checklist's"
                    className="!w-3 !h-4 mt-0.5 [&>svg]:size-3 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity" />
                {!locked && <><button
                    data-testid="checklist-item-assign-open"
                    onClick={() => openAssign(!assigning)}
                    className="shrink-0 mt-1 text-gray-500 hover:text-sky-300 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                    title="Assign… (or right-click the item)"
                    aria-label={`Assign "${item.text}"`}
                >
                    <UserPlus size={12} />
                </button>
                <button
                    data-testid="checklist-item-remove"
                    onClick={() => void ops.removeItem(item.id)}
                    className="shrink-0 mt-1 text-gray-500 hover:text-red-300 opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
                    title="Delete item"
                    aria-label={`Delete "${item.text}"`}
                >
                    <X size={12} />
                </button></>}
            </div>
            <div className="pl-5">
                <ItemWorkChips
                    item={item}
                    sessionNames={sessionNames}
                    doneMeansOpen={doneMeansOpen}
                    onToggleDoneMeans={() => setDoneMeansOpen((open) => !open)}
                    onShowSession={onShowSession}
                    assigneeName={assigneeName}
                />
                {doneMeansOpen && item.doneMeans && (
                    <p data-testid="checklist-item-done-means" className="mt-0.5 whitespace-pre-wrap break-words text-[11px] leading-4 text-gray-400">{item.doneMeans}</p>
                )}
                {state !== 'needs_you' && item.answer && (item.answer.recordedInSession ? (
                    <div className="mt-1 flex flex-wrap items-center gap-2 text-ds-meta text-gray-400">
                        <span data-testid="checklist-item-answer" title={item.ask?.text}>Answered in session</span>
                        {here && state === 'working' && item.answer.id && item.ask?.id && (
                            <Button disabled={locked} onClick={reopen}>Reopen question</Button>
                        )}
                        {reopenError && <span role="alert" className="text-red-300">{reopenError}</span>}
                    </div>
                ) : (
                    <p data-testid="checklist-item-answer" title={item.ask?.text} className="mt-0.5 truncate text-[10px] text-gray-500">
                        Answered: {item.answer.text}
                    </p>
                ))}
                {here && <AnswerDelivery item={item} onSendAgain={(anyway) => window.api.answerChecklistItem(checklistId, item.id, item.answer?.text ?? '', item.ask?.id, anyway)} />}
                {state === 'needs_you' && item.ask && readOnly && <p className="mt-1 text-[11px] leading-4 text-amber-100/80 whitespace-pre-wrap break-words">{item.ask.text}</p>}
                {state === 'needs_you' && item.ask && !readOnly
                    ? <ItemAskBox owner={owner} onEscape={onEscape} reading={!whole} onAnswer={(text) => ops.answer(item.id, text, item.ask?.id)} onRead={here || item.ask.readAt !== undefined ? (read) => ops.markRead(item.id, read, item.ask?.id) : undefined} checklistId={checklistId} itemId={item.id} ask={item.ask} askedBy={item.ask.by ? sessionNames.get(item.ask.by) : undefined} />
                    : <ItemKeptAnswer owner={owner} checklistId={checklistId} itemId={item.id} saved={state === 'needs_you' ? undefined : item.answer?.text} />}
                {assigning && (
                    <ItemAssignForm draftKey={draftKey} onAssign={assign} current={item.assignee} sessionNames={assignable ?? sessionNames} here={here} onDone={() => openAssign(false)} />
                )}
            </div>
        </li>
    )
}
