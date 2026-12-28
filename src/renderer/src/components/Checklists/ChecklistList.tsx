import React, { useEffect, useRef } from 'react'
import { ChevronDown, Plus, Tag, X } from 'lucide-react'
import { ownerMacName } from '../../../../shared/sharedCrons'
import { tagsInUse } from '../../../../shared/sessionLabels'
import type { Workspace } from '../../../../shared/types'
import { checklistProgress, itemState } from '../../../../shared/bots'
import { checklistKey, type CurrentChecklist, type HeaderChecklist } from '../../hooks/useChecklists'
import { describeDueInList } from '../../utils/dueDate'
import { OwnerMacMark } from '../LoopDashboard/OwnerCrons'
import { Select } from '../ui/Field'
import { NewChecklistForm, useNewChecklist } from './NewChecklistForm'

interface ChecklistListProps {
    nav: CurrentChecklist
    workspaces: Workspace[]
    activeWorkspaceId?: string
    todayKey: string
    stacked: boolean
    newRef: React.RefObject<HTMLInputElement | null>
    onCreated: () => void
}

export function ChecklistList({ nav, workspaces, activeWorkspaceId, todayKey, stacked, newRef, onCreated }: ChecklistListProps): React.ReactElement {
    const { checklists, current, macs, onMac, setOnMac, select, tag, setTag } = nav
    const form = useNewChecklist(activeWorkspaceId, (id) => {
        setOnMac(null)
        if (tag) setTag(null)
        select(id)
        onCreated()
    })
    const writing = form.creating || (!tag && checklists.length === 0)
    const isDone = (list: HeaderChecklist): boolean => checklistProgress(list.items).complete
    const open = checklists.filter((list) => !isDone(list))
    const done = checklists.filter(isDone)
    const picked = current && checklistKey(current)
    const pickedRow = useRef<HTMLButtonElement>(null)
    useEffect(() => pickedRow.current?.scrollIntoView({ block: 'nearest' }), [picked])

    const section = (title: string, lists: HeaderChecklist[]): React.ReactNode => lists.length > 0 && (
        <section data-checklist-section={title.toLowerCase()} className="pb-3">
            <h2 className="px-3 pt-1.5 pb-1 text-[11px] text-gray-500">{title}</h2>
            {lists.map((list) => {
                const key = checklistKey(list)
                return <ChecklistRow key={key} rowRef={key === picked ? pickedRow : undefined} list={list} picked={key === picked} project={workspaces.find((w) => w.id === list.workspaceId)?.name} todayKey={todayKey} onPick={() => select(key)} />
            })}
        </section>
    )

    return (
        <div data-testid="checklist-list" className={`flex flex-col min-h-0 border-white/10 ${stacked ? 'max-h-[42%] shrink-0 border-b' : 'w-[42%] max-w-[300px] shrink-0 border-r'}`}>
            <div className="flex items-center gap-2 px-3 pt-3 pb-1.5 text-xs text-gray-400">
                <span data-testid="checklist-open-count" className="shrink-0">{open.length} open</span>
                {macs.length > 0 && (
                    <select
                        data-testid="checklist-mac-filter"
                        aria-label="Which Mac's checklists"
                        value={onMac ?? ''}
                        onChange={(e) => setOnMac(e.target.value || null)}
                        className="min-w-0 truncate rounded bg-white/5 px-1 h-6 text-[11px] text-gray-300 outline-none [color-scheme:dark]"
                    >
                        <option value="">All Macs</option>
                        <option value="this">This Mac</option>
                        {macs.map((mac) => <option key={mac.id} value={mac.id}>{ownerMacName(mac)}</option>)}
                    </select>
                )}
                {!writing && (
                    <button data-testid="checklist-new" onClick={form.start} title="New checklist" className="ml-auto shrink-0 flex items-center gap-1 h-6 px-2 rounded bg-white/10 text-gray-200 hover:bg-white/15 whitespace-nowrap">
                        <Plus size={12} /> New checklist
                    </button>
                )}
            </div>
            <TagFilter nav={nav} />
            {writing && <NewChecklistForm form={form} inputRef={newRef} />}
            <div className="flex-1 min-h-0 overflow-y-auto px-1.5">
                {section('Open', open)}
                {section('Done', done)}
            </div>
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
    picked: boolean
    project?: string
    todayKey: string
    rowRef?: React.Ref<HTMLButtonElement>
    onPick: () => void
}

function ChecklistRow({ list, picked, project, todayKey, rowRef, onPick }: ChecklistRowProps): React.ReactElement {
    const { done, total, complete } = checklistProgress(list.items)
    const waiting = list.items.filter((item) => itemState(item) === 'needs_you').length
    const due = list.due && !complete ? describeDueInList(list.due, todayKey) : null
    return (
        <button
            type="button"
            ref={rowRef}
            data-testid="checklist-row"
            data-checklist-key={checklistKey(list)}
            aria-current={picked}
            onClick={onPick}
            className={`w-full text-left rounded-md px-3 py-2 outline-none focus-visible:ring-1 focus-visible:ring-blue-400/60 ${picked ? 'bg-blue-500/20' : 'hover:bg-white/5'}`}
        >
            <span className="flex items-center gap-2">
                <span title={list.title} className={`flex-1 min-w-0 truncate text-[13px] ${complete ? 'text-gray-500' : 'font-medium text-gray-200'}`}>{list.title}</span>
                {waiting > 0 && <span data-testid="checklist-row-needs-you" title={`${waiting} waiting for your answer`} aria-label={`${waiting} waiting for your answer`} className="shrink-0 min-w-[18px] h-[18px] px-1 rounded-full bg-amber-400 text-[11px] leading-[18px] text-center font-semibold text-black tabular-nums">{waiting}</span>}
                <span data-testid="checklist-row-progress" className="shrink-0 text-[11px] text-gray-400 tabular-nums">{done}/{total}</span>
            </span>
            <span className="block h-[3px] my-1.5 rounded bg-white/10">
                <span className="block h-full rounded bg-emerald-500" style={{ width: total ? `${(done / total) * 100}%` : 0 }} />
            </span>
            <span className="flex items-center gap-1.5 text-[11px] text-gray-500">
                {list.other && <OwnerMacMark mac={list.other.mac} />}
                <span className="flex-1 min-w-0 truncate">{(list.other ? list.other.project : project) ?? 'No project'}</span>
                {!!list.tags?.length && (
                    <span title={list.tags.map((tag) => `#${tag}`).join(' ')} className="flex min-w-0 max-w-[48%] items-center gap-1 overflow-hidden text-slate-300">
                        <span className="truncate">#{list.tags[0]}</span>
                        {list.tags.length > 1 && <span className="shrink-0 text-gray-400">+{list.tags.length - 1}</span>}
                    </span>
                )}
                {due && <span data-testid="checklist-row-due" data-due-tone={due.tone} title={`Due ${list.due}`} className={`shrink-0 ${due.className}`}>{due.label}</span>}
            </span>
        </button>
    )
}
