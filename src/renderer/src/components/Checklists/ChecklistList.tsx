import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Plus, Tag, X } from 'lucide-react'
import { ownerMacName } from '../../../../shared/sharedCrons'
import { tagsInUse } from '../../../../shared/sessionLabels'
import type { Workspace } from '../../../../shared/types'
import { checklistProgress, itemState } from '../../../../shared/bots'
import { checklistKey, type CurrentChecklist, type HeaderChecklist } from '../../hooks/useChecklists'
import { describeDueInList } from '../../utils/dueDate'
import { OwnerMacMark } from '../LoopDashboard/OwnerCrons'
import { Button, ListRow, Select } from '../ui'
import { ChecklistStar, type ChecklistStars } from './ChecklistStar'
import { ChecklistSelectionBar } from './ChecklistSelectionBar'
import type { ChecklistSelection } from './useChecklistSelection'
import { NewChecklistForm, useNewChecklist } from './NewChecklistForm'

const DONE_OPEN = 'checklists-done-open'

interface ChecklistListProps {
    nav: CurrentChecklist
    stars: ChecklistStars
    selection: ChecklistSelection
    workspaces: Workspace[]
    activeWorkspaceId?: string
    todayKey: string
    stacked: boolean
    newRef: React.RefObject<HTMLInputElement | null>
    onCreated: () => void
}

export function ChecklistList({ nav, stars, selection, workspaces, activeWorkspaceId, todayKey, stacked, newRef, onCreated }: ChecklistListProps): React.ReactElement {
    const { checklists, current, macs, onMac, setOnMac, select, tag, setTag } = nav
    const form = useNewChecklist(activeWorkspaceId, (id) => {
        setOnMac(null)
        if (tag) setTag(null)
        select(id)
        onCreated()
    })
    const stackedHeight = selection.items.size ? 'max-h-[34%]' : selection.lists.size ? 'max-h-[54%]' : 'max-h-[42%]'
    const writing = form.creating || (!tag && checklists.length === 0)
    const isDone = (list: HeaderChecklist): boolean => checklistProgress(list.items).complete
    const open = checklists.filter((list) => !isDone(list))
    const done = checklists.filter(isDone)
    const picked = current && checklistKey(current)
    const [expanded, setExpanded] = useState(() => {
        try { return localStorage.getItem(DONE_OPEN) === 'true' } catch { return false }
    })
    const toggleDone = (): void => {
        setExpanded(!expanded)
        try { localStorage.setItem(DONE_OPEN, String(!expanded)) } catch {}
    }
    const Arrow = expanded ? ChevronDown : ChevronRight
    const selectedDone = done.filter(list => selection.lists.has(checklistKey(list))).length
    const currentDone = current && isDone(current)
    const pickedRow = useRef<HTMLButtonElement>(null)
    const follow = useRef<string | null>(null)
    const followPage = (e: React.KeyboardEvent): void => {
        if (expanded || checklists.length < 2 || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
        if (e.target instanceof HTMLElement) follow.current = e.target.dataset.checklistControl ?? null
    }
    useLayoutEffect(() => {
        const control = follow.current
        follow.current = null
        const row = pickedRow.current
        if (!control || !row || document.activeElement !== document.body) return
        const target = row.parentElement?.querySelector<HTMLElement>(`[data-checklist-control="${CSS.escape(control)}"]`)
        if (target && !target.matches(':disabled, [aria-disabled="true"]')) target.focus({ preventScroll: true })
        if (document.activeElement === document.body) row.focus({ preventScroll: true })
    }, [picked])
    useEffect(() => pickedRow.current?.scrollIntoView({ block: 'nearest' }), [picked, current?.starred, currentDone])

    const rows = (lists: HeaderChecklist[]): React.ReactNode => lists.map((list) => {
        const key = checklistKey(list)
        return (
            <ChecklistRow
                key={key}
                rowRef={key === picked ? pickedRow : undefined}
                list={list}
                star={stars(list)}
                selection={selection}
                picked={key === picked}
                project={workspaces.find(w => w.id === list.workspaceId)?.name}
                todayKey={todayKey}
                onPick={() => select(key)}
            />
        )
    })

    return (
        <div data-testid="checklist-list" className={`flex flex-col min-h-0 border-white/10 ${stacked ? `${stackedHeight} shrink-0 border-b` : 'w-[42%] max-w-[300px] shrink-0 border-r'}`}>
            <div className="flex flex-wrap items-center gap-2 px-3 pt-3 pb-1.5 text-ds-control text-ds-ink-2">
                <span data-testid="checklist-open-count" className="shrink-0">{open.length} open</span>
                {macs.length > 0 && (
                    <Select
                        data-testid="checklist-mac-filter"
                        aria-label="Which Mac's checklists"
                        value={onMac ?? ''}
                        onChange={(e) => setOnMac(e.target.value || null)}
                        className="flex-1 basis-24 truncate [color-scheme:dark]"
                    >
                        <option value="">All Macs</option>
                        <option value="this">This Mac</option>
                        {macs.map((mac) => <option key={mac.id} value={mac.id}>{ownerMacName(mac)}</option>)}
                    </Select>
                )}
                {!writing && (
                    <Button data-testid="checklist-new" onClick={form.start} className="ml-auto">
                        <Plus /> New checklist
                    </Button>
                )}
            </div>
            <TagFilter nav={nav} />
            {writing && <NewChecklistForm form={form} inputRef={newRef} />}
            <div className="flex-1 min-h-0 overflow-y-auto px-1.5 scroll-py-1">
                {open.length > 0 && (
                    <section data-checklist-section="open" className="pb-3">
                        <h2 className="px-3 pt-1.5 pb-1 text-ds-meta text-ds-ink-2">Open</h2>
                        {rows(open)}
                    </section>
                )}
                {done.length > 0 && (
                    <section data-checklist-section="done" className="pb-3" onKeyDown={followPage}>
                        <h2 className="px-3 text-ds-meta text-ds-ink-2">
                            <button type="button" aria-expanded={expanded} onClick={toggleDone}
                                className="ds-focus flex h-9 w-full items-center gap-2 rounded text-left hover:text-ds-ink">
                                <Arrow size={14} aria-hidden="true" />
                                <span className="shrink-0 font-medium">Done {done.length}</span>
                                {!expanded && selectedDone > 0 && <span>· {selectedDone} selected</span>}
                            </button>
                        </h2>
                        {rows(expanded ? done : currentDone ? [current] : [])}
                    </section>
                )}
            </div>
            {selection.lists.size > 0 && (
                <ChecklistSelectionBar
                    key={JSON.stringify([selection.visible.map(checklistKey), selection.lists.size])}
                    clear={selection.clear}
                    selection={{ lists: selection.visible, hidden: selection.lists.size - selection.visible.length, workspaces }}
                />
            )}
        </div>
    )
}

function TagFilter({ nav }: { nav: CurrentChecklist }): React.ReactElement | null {
    const { tag, setTag } = nav
    const options = tagsInUse(nav.all)
    if (!tag && !options.length) return null
    const value = tag?.toLowerCase() ?? ''
    if (tag && !options.some((option) => option.toLowerCase() === value)) options.unshift(tag)
    return (
        <div className="relative mx-3 mt-1.5 mb-1.5 shrink-0">
            <Tag size={13} className="pointer-events-none absolute top-2 left-2 text-ds-ink-2" />
            <Select
                data-testid="checklist-tag-filter"
                aria-label="Filter by tag"
                value={value}
                onChange={(e) => setTag(options.find((option) => option.toLowerCase() === e.target.value) ?? null)}
                className={`appearance-none truncate !px-8 [color-scheme:dark] ${tag ? '!text-blue-200 !bg-blue-500/15' : ''}`}
            >
                <option value="">All tags</option>
                {options.map((option) => <option key={option} value={option.toLowerCase()}>#{option}</option>)}
            </Select>
            {tag ? (
                <button type="button" aria-label="Clear tag filter" className="ds-focus absolute top-0 right-0 grid size-7 place-items-center text-blue-200 hover:text-white" onClick={() => setTag(null)}>
                    <X size={13} />
                </button>
            ) : <ChevronDown size={13} className="pointer-events-none absolute top-2 right-2 text-ds-ink-2" />}
        </div>
    )
}

interface ChecklistRowProps {
    list: HeaderChecklist
    star: ReturnType<ChecklistStars>
    selection: ChecklistSelection
    picked: boolean
    project?: string
    todayKey: string
    rowRef?: React.Ref<HTMLButtonElement>
    onPick: () => void
}

function ChecklistRow({ list, star, selection, picked, project, todayKey, rowRef, onPick }: ChecklistRowProps): React.ReactElement {
    const { done, total, complete } = checklistProgress(list.items)
    const waiting = list.items.filter((item) => itemState(item) === 'needs_you').length
    const due = list.due && !complete ? describeDueInList(list.due, todayKey) : null
    const key = checklistKey(list)
    const selected = selection.lists.has(key)
    const active = selection.lists.size > 0
    const secondary = (
        <span className="flex w-full min-w-0 items-center gap-1">
            {list.other && <OwnerMacMark mac={list.other.mac} plain />}
            <span className="flex-1 min-w-0 truncate">{(list.other ? list.other.project : project) ?? 'No project'}</span>
            {!!list.tags?.length && (
                <span title={list.tags.map((tag) => `#${tag}`).join(' ')} className="flex min-w-0 max-w-[48%] items-center gap-1 overflow-hidden text-slate-300">
                    <span className="truncate">#{list.tags[0]}</span>
                    {list.tags.length > 1 && <span className="shrink-0 text-gray-400">+{list.tags.length - 1}</span>}
                </span>
            )}
            {due && <span data-testid="checklist-row-due" data-due-tone={due.tone} title={`Due ${list.due}`} className={`shrink-0 ${due.className}`}>{due.label}</span>}
        </span>
    )
    return (
        <div className="group relative">
            <input
                data-checklist-control="checkbox"
                type="checkbox"
                checked={selected}
                onChange={() => selection.toggleList(key)}
                aria-label={`Select ${list.title}`}
                aria-description={list.other && ownerMacName(list.other.mac)}
                className={`ds-focus absolute top-3 left-3 z-10 size-3.5 cursor-pointer accent-blue-500 ${active ? '' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'}`}
            />
            <ListRow
                ref={rowRef}
                data-checklist-control="row"
                data-testid="checklist-row"
                data-checklist-key={key}
                selected={active ? selected : picked}
                aria-pressed={undefined}
                aria-current={picked}
                onClick={onPick}
                secondary={secondary}
                className="relative rounded-md !pr-10"
            >
                <span className={`flex items-center gap-2 ${active ? 'pl-6' : 'group-hover:pl-6 group-focus-within:pl-6'}`}>
                    <span title={list.title} className={`flex-1 min-w-0 truncate ${complete ? 'text-ds-ink-2' : ''}`}>{list.title}</span>
                    {waiting > 0 && <span data-testid="checklist-row-needs-you" title={`${waiting} waiting for your answer`} aria-label={`${waiting} waiting for your answer`} className="shrink-0 text-ds-meta text-ds-warning tabular-nums">{waiting}</span>}
                    <span data-testid="checklist-row-progress" className="shrink-0 text-ds-meta text-ds-ink-2 tabular-nums">{done}/{total}</span>
                </span>
                <span className="absolute bottom-1 left-3 right-3 h-0.5 rounded bg-white/10">
                    <span className="block h-full rounded bg-emerald-500" style={{ width: total ? `${(done / total) * 100}%` : 0 }} />
                </span>
            </ListRow>
            <ChecklistStar state={star} row />
            {star.error && <p role="alert" className="px-3 py-1 text-ds-meta text-ds-warning">{star.error}</p>}
        </div>
    )
}
