import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Check, ChevronLeft, ChevronRight, Copy, Plus, Trash2, X } from 'lucide-react'
import type { Workspace } from '../../../../shared/types'
import type { CurrentChecklist, HeaderChecklist } from '../../hooks/useChecklists'
import { useChecklistOps } from '../../utils/checklistOps'
import { useItemDraft } from '../../utils/itemDrafts'
import { OwnerMacMark } from '../LoopDashboard/OwnerCrons'
import { ChecklistItemRow } from './ChecklistItemRow'
import { DueEditor } from './DueEditor'
import { checklistForAgent } from '../../utils/checklistForAgent'
import { checklistProgress } from '../../../../shared/bots'

interface ChecklistPanelProps {
    nav: CurrentChecklist
    workspaces: Workspace[]
    activeWorkspaceId?: string
    todayKey: string
    onClose: () => void
    /** Brings a session into view — the maker line opens the session that made the checklist (41323382). */
    onShowSession?: (sessionId: string) => void
    style: React.CSSProperties
}

// Delay before focusing a field the panel just rendered (ms) — the beat the memo uses.
const FOCUS_DELAY_MS = 50

/** A new checklist's title, half written when the panel was closed from elsewhere in it: there when it opens next. */
let leftTitle = ''
// The second click on Delete must come within this time, or the first one is forgotten.
const DELETE_CONFIRM_MS = 3000
// How long "Copied" stays on the button.
const COPIED_MS = 1500

/** The names another Mac gives the sessions on its checklist: they are not among this Mac's. */
const theirNames = (other: HeaderChecklist['other']): Array<[string, string]> => Object.entries(other?.sessionNames ?? {})

/** A field where ← → and Esc mean something already (a checkbox is not one). */
function isTextField(target: EventTarget | null): boolean {
    if (target instanceof HTMLInputElement) return target.type !== 'checkbox'
    return target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement
}

/**
 * The checklist panel under the header chip: ‹ › pages through checklists (also ← → when no
 * field has focus), the title renames on double-click, project and deadline sit under it,
 * then the items and a field to add one. "New checklist" starts another one for the
 * project in view.
 */
export function ChecklistPanel({ nav, workspaces, activeWorkspaceId, todayKey, onClose, onShowSession, style }: ChecklistPanelProps) {
    const { checklists, current: picked, index, page, select, macs, onMac, setOnMac } = nav
    const other = picked?.other
    const { shown: current, readOnly, ops, problem, asked, titleWhole, itemWhole } = useChecklistOps(picked)
    const titleSeenRef = useRef<{ title: string; rev: string | undefined }>({ title: '', rev: undefined })
    // one edit of the deadline can save more than once: each starts from what the one before it left
    const dueEditRef = useRef<{ of?: string | null; seen: string | undefined; saved: Promise<void>; refused?: boolean }>({ seen: undefined, saved: Promise.resolve() })
    const [dueRefusals, setDueRefusals] = useState(0)
    // two Macs set up from one copy can hold checklists of the same id
    const shownKey = current && `${other?.mac.id ?? ''}/${current.id}`
    const ref = useRef<HTMLDivElement>(null)
    const addRef = useRef<HTMLInputElement>(null)
    const newRef = useRef<HTMLInputElement>(null)
    const problemRef = useRef<HTMLParagraphElement>(null)
    const itemsRef = useRef<HTMLUListElement>(null)
    const [creating, setCreating] = useState(() => leftTitle !== '')
    const [newTitle, setNewTitle] = useState(() => leftTitle)
    const itemDraft = useItemDraft(shownKey ?? '', current?.items ?? [])
    const [editingTitle, setEditingTitle] = useState(false)
    const [titleDraft, setTitleDraft] = useState('')
    const [confirmDelete, setConfirmDelete] = useState(false)
    const [copied, setCopied] = useState(false)
    const showNewForm = creating || checklists.length === 0

    const sessionNames = useMemo(() => {
        const names = new Map<string, string>()
        for (const workspace of workspaces) for (const session of workspace.sessions ?? []) names.set(session.id, session.name)
        return names
    }, [workspaces])
    // another Mac's items go to its own sessions; the ones that show here carry the same ids
    const hostIds = other?.mac.hostIds
    const assignable = useMemo(() => {
        if (!hostIds) return undefined
        return new Map(workspaces.flatMap((workspace) => (workspace.sessions ?? []).filter((session) => session.remote?.hostId && hostIds.includes(session.remote.hostId)).map((session): [string, string] => [session.id, session.name])))
    }, [workspaces, hostIds])

    // First field on open: the item field when there is a checklist, else the new title.
    useEffect(() => {
        const timer = setTimeout(() => (checklists.length > 0 ? addRef.current : newRef.current)?.focus(), FOCUS_DELAY_MS)
        return () => clearTimeout(timer)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    useEffect(() => {
        const onPointerDown = (e: PointerEvent): void => {
            const target = e.target as HTMLElement | null
            if (ref.current?.contains(target) || target?.closest('[data-testid="checklist-chip"]')) return
            onClose()
        }
        document.addEventListener('pointerdown', onPointerDown, true)
        return () => document.removeEventListener('pointerdown', onPointerDown, true)
    }, [onClose])

    useEffect(() => {
        leftTitle = ''
    }, [])
    // Esc that was not in the field of a new title: what is half written there is not what it drops
    const closeKeepingTitle = useCallback((): void => {
        leftTitle = showNewForm ? newTitle : ''
        onClose()
    }, [showNewForm, newTitle, onClose])

    // What had the keys can go with an answer or a delete: nothing in the panel hears Esc then.
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent): void => {
            if (e.key === 'Escape' && !e.defaultPrevented && e.target === document.body) closeKeepingTitle()
        }
        document.addEventListener('keydown', onKeyDown)
        return () => document.removeEventListener('keydown', onKeyDown)
    }, [closeKeepingTitle])

    useEffect(() => {
        setConfirmDelete(false)
        setEditingTitle(false)
    }, [shownKey])

    // The checklist can change under someone typing an item (it was deleted, the panel follows a session): the rest of
    // the line is not the next one's. The keyboard stays in the panel, in nothing that takes words.
    const shownBefore = useRef(shownKey)
    /** The keyboard is on the items because it was moved there, not by a press: arrows are still the line's. */
    const keysMoved = useRef(false)
    useLayoutEffect(() => {
        if (shownBefore.current === shownKey) return
        shownBefore.current = shownKey
        if (document.activeElement !== document.body) return
        ;(itemsRef.current ?? ref.current)?.focus({ preventScroll: true })
        keysMoved.current = true
    }, [shownKey])

    useEffect(() => {
        if (!confirmDelete) return
        const timer = setTimeout(() => setConfirmDelete(false), DELETE_CONFIRM_MS)
        return () => clearTimeout(timer)
    }, [confirmDelete])

    const panelKeys = (e: React.KeyboardEvent): void => {
        // The terminal listens on the window: keep typing here out of it.
        e.stopPropagation()
        if (e.key === 'Escape' && !isTextField(e.target)) closeKeepingTitle()
        if (!isTextField(e.target) && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
            e.preventDefault()
            page(e.key === 'ArrowLeft' ? -1 : 1)
        }
    }

    // Arrows meant for the date or the item that was being typed do not turn to another checklist.
    const keepArrows = (e: React.KeyboardEvent): void => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') e.stopPropagation()
    }

    // Esc in a field: first leaves an edit, else closes the panel.
    const fieldKeys = (e: React.KeyboardEvent<HTMLInputElement>, onEscape: () => void): void => {
        e.stopPropagation()
        if (e.key === 'Escape') onEscape()
    }

    const createChecklist = async (e: React.FormEvent): Promise<void> => {
        e.preventDefault()
        const title = newTitle.trim()
        if (!title) return
        const id = await window.api.createChecklist(title, activeWorkspaceId)
        if (!id) return
        // closed meanwhile, the panel left the title for the next time
        leftTitle = ''
        // made on this Mac: a filter on another would hide it, and the next line typed would go to that Mac's list
        setOnMac(null)
        select(id)
        setNewTitle('')
        setCreating(false)
        setTimeout(() => addRef.current?.focus(), FOCUS_DELAY_MS)
    }

    const addItem = async (e: React.FormEvent): Promise<void> => {
        e.preventDefault()
        if (current && !asked.has(current.id)) await itemDraft.add(ops.addItem)
    }

    const commitTitle = (): void => {
        setEditingTitle(false)
        const title = titleDraft.replace(/\s+/g, ' ').trim()
        if (current && title && title !== titleSeenRef.current.title) void ops.update({ title }, titleSeenRef.current.rev)
    }

    // The open field shows only the day picked in it. Told that it changed, the person is to see what the deadline is now:
    // the field closes, and a day not sent from it yet goes with it. So does one opened again on the same old deadline.
    const saveDue = (due: string | null): void => {
        const edit = dueEditRef.current
        const save = async (): Promise<void> => {
            if (edit.refused) return
            const answer = await ops.update({ due }, edit.seen)
            if (answer.ok && answer.headRev) edit.seen = answer.headRev
            if (answer.ok || !answer.changed) return
            edit.refused = true
            const open = dueEditRef.current
            if (open.of !== edit.of || open.seen !== edit.seen) return
            open.refused = true
            setDueRefusals((n) => n + 1)
        }
        edit.saved = edit.saved.then(save, save)
    }

    // the keyboard was in the field that closed: it goes to the refusal, just under it — never from where someone types by now
    useLayoutEffect(() => {
        if (dueRefusals > 0 && document.activeElement === document.body) (problemRef.current ?? ref.current)?.focus()
    }, [dueRefusals])

    const copyForAgent = async (): Promise<void> => {
        if (!current) return
        const project = other ? other.project ?? undefined : workspaces.find((w) => w.id === current.workspaceId)?.name
        await navigator.clipboard.writeText(checklistForAgent(current, project, new Map([...sessionNames, ...theirNames(other)])))
        setCopied(true)
        setTimeout(() => setCopied(false), COPIED_MS)
    }

    const remove = (): void => {
        if (!current) return
        if (!confirmDelete) return setConfirmDelete(true)
        void ops.remove()
        setConfirmDelete(false)
    }

    const { done, total, complete } = checklistProgress(current?.items ?? [])
    const showSession = onShowSession && ((id: string) => {
        onClose()
        onShowSession(id)
    })
    const maker = current?.createdBy ? sessionNames.get(current.createdBy) : undefined
    const pagerButton = 'w-6 h-6 shrink-0 flex items-center justify-center rounded text-gray-400 hover:bg-white/10 hover:text-gray-200 disabled:opacity-30 disabled:hover:bg-transparent'

    return (
        <div
            ref={ref}
            data-testid="checklist-panel"
            onKeyDown={panelKeys}
            tabIndex={-1}
            className="fixed z-[100] flex flex-col rounded-lg border border-white/10 bg-[#1e1e1e]/95 backdrop-blur shadow-2xl text-gray-200 outline-none"
            style={style}
        >
            {macs.length > 0 && (
                <select
                    data-testid="checklist-mac-filter"
                    aria-label="Which Mac's checklists"
                    value={onMac ?? ''}
                    onChange={(e) => setOnMac(e.target.value || null)}
                    onKeyDown={(e) => e.stopPropagation()}
                    className="mx-2 mt-2 rounded bg-white/5 px-1 h-6 text-[11px] text-gray-300 outline-none [color-scheme:dark]"
                >
                    <option value="">All Macs</option>
                    <option value="this">This Mac</option>
                    {macs.map((mac) => <option key={mac.id} value={mac.id}>{mac.name}</option>)}
                </select>
            )}
            {current && (
                <>
                    <div className="flex items-center gap-1 px-2 pt-2">
                        <button data-testid="checklist-prev" onClick={() => page(-1)} disabled={checklists.length < 2} className={pagerButton} title="Previous checklist (←)" aria-label="Previous checklist">
                            <ChevronLeft size={14} />
                        </button>
                        {editingTitle ? (
                            <input
                                data-testid="checklist-title-input"
                                autoFocus
                                value={titleDraft}
                                onChange={(e) => setTitleDraft(e.target.value)}
                                onBlur={commitTitle}
                                onKeyDown={(e) => {
                                    fieldKeys(e, () => setEditingTitle(false))
                                    if (e.key === 'Enter') e.currentTarget.blur()
                                }}
                                maxLength={200}
                                className="flex-1 min-w-0 bg-white/10 rounded px-1 text-[13px] font-semibold outline-none"
                            />
                        ) : (
                            <span
                                data-testid="checklist-title"
                                onDoubleClick={() => {
                                    if (readOnly || !titleWhole) return
                                    titleSeenRef.current = { title: current.title, rev: ops.headSeen() }
                                    setTitleDraft(current.title)
                                    setEditingTitle(true)
                                }}
                                title={`${current.title} — double-click to rename`}
                                className="flex-1 min-w-0 truncate text-[13px] font-semibold cursor-default"
                            >
                                {current.title}
                            </span>
                        )}
                        <span data-testid="checklist-position" className="shrink-0 text-[11px] text-gray-500 tabular-nums">{index + 1} / {checklists.length}</span>
                        <button data-testid="checklist-next" onClick={() => page(1)} disabled={checklists.length < 2} className={pagerButton} title="Next checklist (→)" aria-label="Next checklist">
                            <ChevronRight size={14} />
                        </button>
                        <button onClick={onClose} className={pagerButton} aria-label="Close checklists">
                            <X size={12} />
                        </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5 px-3 pt-1 pb-2 text-[11px] text-gray-400">
                        {other && <OwnerMacMark mac={other.mac} />}
                        {other && other.project && <span data-testid="checklist-project-name" className="max-w-[9rem] truncate" title={`Project on ${other.mac.name}`}>{other.project}</span>}
                        {!other && <select
                            data-testid="checklist-project"
                            value={current.workspaceId ?? ''}
                            onChange={(e) => void ops.update({ workspaceId: e.target.value || null })}
                            onKeyDown={(e) => e.stopPropagation()}
                            className="max-w-[9rem] truncate bg-white/5 rounded px-1 py-0.5 outline-none [color-scheme:dark]"
                            title="Project"
                        >
                            <option value="">No project</option>
                            {workspaces.map((w) => (
                                <option key={w.id} value={w.id}>{w.name}</option>
                            ))}
                        </select>}
                        {readOnly ? current.due && <span>{current.due}</span> : <DueEditor
                            key={`${shownKey}/${dueRefusals}`}
                            due={current.due}
                            todayKey={todayKey}
                            complete={complete}
                            disabled={!titleWhole}
                            onStart={() => {
                                dueEditRef.current = { of: shownKey, seen: ops.headSeen(), saved: Promise.resolve() }
                            }}
                            onSave={saveDue}
                        />}
                        {maker && current.createdBy && (showSession ? (
                            <button
                                data-testid="checklist-maker"
                                onClick={() => showSession(current.createdBy!)}
                                className="truncate rounded px-0.5 -mx-0.5 hover:bg-white/10 hover:text-gray-200"
                                title={`Go to ${maker}`}
                            >
                                by {maker}
                            </button>
                        ) : (
                            <span data-testid="checklist-maker" className="truncate">by {maker}</span>
                        ))}
                    </div>
                    {problem && <p ref={problemRef} tabIndex={-1} onKeyDown={keepArrows} data-testid="checklist-owner-problem" role="alert" className="outline-none mx-3 mb-1.5 text-[11px] leading-4 text-amber-300">{problem}</p>}
                    <div className="h-[3px] mx-3 mb-1 rounded bg-white/10" title={`${done} of ${total} checked`}>
                        <div className="h-full rounded bg-emerald-500 transition-all" style={{ width: total ? `${(done / total) * 100}%` : 0 }} />
                    </div>
                    <ul ref={itemsRef} tabIndex={-1} onKeyDown={(e) => keysMoved.current && e.target === e.currentTarget && keepArrows(e)} onPointerDown={() => { keysMoved.current = false }} onBlur={() => { keysMoved.current = false }} data-testid="checklist-items" className="flex-1 min-h-0 overflow-y-auto py-1 outline-none">
                        {current.items.length === 0 && (
                            <li className="px-3 py-2 text-[11px] text-gray-500">No items yet — add one below.</li>
                        )}
                        {current.items.map((item) => (
                            <ChecklistItemRow key={`${shownKey}/${item.id}`} here={!other} onEscape={closeKeepingTitle} owner={other ? other.mac.hostIds[0] ?? other.mac.id : undefined} checklistId={current.id} item={item} ops={ops} readOnly={readOnly} busy={asked.has(item.id)} whole={itemWhole(item.id)} assignable={assignable} assigneeName={other?.assigneeNames[item.id]} sessionNames={sessionNames} onShowSession={showSession} />
                        ))}
                    </ul>
                    {!readOnly && <form onSubmit={addItem} className="flex items-center gap-1.5 mx-2 mt-1 px-2 h-7 rounded bg-white/5">
                        <input
                            key={shownKey}
                            ref={addRef}
                            data-testid="checklist-add-input"
                            value={itemDraft.text}
                            onChange={(e) => itemDraft.write(e.target.value)}
                            onKeyDown={(e) => fieldKeys(e, () => {
                                itemDraft.write('')
                                onClose()
                            })}
                            placeholder="Add an item…"
                            maxLength={200}
                            spellCheck={false}
                            className="flex-1 min-w-0 bg-transparent text-xs placeholder-gray-600 outline-none"
                        />
                        <button type="submit" disabled={!itemDraft.text.trim()} className="shrink-0 text-gray-400 hover:text-gray-200 disabled:opacity-30" aria-label="Add item">
                            <Plus size={14} />
                        </button>
                    </form>}
                </>
            )}
            {showNewForm ? (
                <form onSubmit={createChecklist} className="flex items-center gap-1.5 m-2 px-2 h-7 rounded bg-white/5 border border-sky-500/30">
                    <input
                        ref={newRef}
                        data-testid="checklist-new-input"
                        autoFocus={creating}
                        value={newTitle}
                        onChange={(e) => setNewTitle(e.target.value)}
                        onKeyDown={(e) => fieldKeys(e, () => (checklists.length > 0 ? setCreating(false) : onClose()))}
                        placeholder="New checklist title…"
                        maxLength={200}
                        spellCheck={false}
                        className="flex-1 min-w-0 bg-transparent text-xs placeholder-gray-500 outline-none"
                    />
                    <button type="submit" disabled={!newTitle.trim()} className="shrink-0 text-[11px] text-sky-300 disabled:opacity-30">Create</button>
                </form>
            ) : (
                <div className="flex items-center justify-between px-3 py-2 text-[11px] text-gray-500">
                    <button data-testid="checklist-new" onClick={() => setCreating(true)} className="hover:text-gray-300">+ New checklist</button>
                    <button
                        data-testid="checklist-copy-agent"
                        onClick={() => void copyForAgent()}
                        className="flex items-center gap-1 hover:text-gray-300"
                        title="Copy this checklist with how an agent checks items off — paste it to an agent"
                    >
                        {copied ? <Check size={11} /> : <Copy size={11} />}
                        {copied ? 'Copied' : 'Copy for agent'}
                    </button>
                    <button
                        data-testid="checklist-delete"
                        data-state={confirmDelete ? 'confirm' : 'idle'}
                        onClick={remove}
                        disabled={readOnly || (!!current && asked.has(current.id))}
                        className={`flex items-center gap-1 ${confirmDelete ? 'text-red-300' : 'hover:text-red-300'}`}
                        title="Delete this checklist"
                    >
                        <Trash2 size={11} />
                        {confirmDelete ? 'Click again to delete' : 'Delete'}
                    </button>
                </div>
            )}
        </div>
    )
}
