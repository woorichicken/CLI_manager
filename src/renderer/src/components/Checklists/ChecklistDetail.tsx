import React, { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import { ownerMacName } from '../../../../shared/sharedCrons'
import type { Workspace } from '../../../../shared/types'
import { checklistProgress } from '../../../../shared/bots'
import type { CurrentChecklist } from '../../hooks/useChecklists'
import type { ChecklistInPanel } from '../../utils/checklistOps'
import { checklistForAgent, checklistItemDetails, checklistText } from '../../utils/checklistForAgent'
import { ChecklistSelectionBar } from './ChecklistSelectionBar'
import type { ChecklistSelection } from './useChecklistSelection'
import { useItemDraft } from '../../utils/itemDrafts'
import { OwnerMacMark } from '../LoopDashboard/OwnerCrons'
import { Button, ScopeButton, ScopeSwitch } from '../ui'
import { ChecklistTags } from './ChecklistTags'
import { ChecklistActions } from './ChecklistActions'
import { ChecklistCopyAgent } from './ChecklistCopyAgent'
import { ChecklistItemRow } from './ChecklistItemRow'
import { ChecklistStar, type ChecklistStars } from './ChecklistStar'
import { ChecklistTitle } from './ChecklistTitle'
import { DueEditor } from './DueEditor'
import { useDueSaves } from './useDueSaves'
import type { ItemOrder } from './useItemOrder'

interface ChecklistDetailProps {
    nav: CurrentChecklist
    stars: ChecklistStars
    selection: ChecklistSelection
    detail: ChecklistInPanel
    askDelete: boolean
    onAsked: () => void
    order: ItemOrder
    workspaces: Workspace[]
    now: string
    addRef: React.RefObject<HTMLInputElement | null>
    onShowSession?: (sessionId: string) => void
    onBack: () => void
}

export function ChecklistDetail({ nav, stars, selection, detail, askDelete, onAsked, order, workspaces, now, addRef, onShowSession, onBack }: ChecklistDetailProps): React.ReactElement {
    const { current: picked } = nav
    const other = picked?.other
    const { shown: current, readOnly, ops, problem, asked, titleWhole, itemWhole, tagsEditable } = detail
    const shownKey = current && `${other?.mac.id ?? ''}/${current.id}`
    const ref = useRef<HTMLDivElement>(null)
    const scroller = useRef<HTMLDivElement>(null)
    const problemRef = useRef<HTMLParagraphElement>(null)
    const itemsRef = order.box
    const itemDraft = useItemDraft(shownKey ?? '', current?.items ?? [])
    const dueSaves = useDueSaves(shownKey, ops.headSeen, (due, seen) => ops.update({ due }, seen))
    const [itemRefusals, setItemRefusals] = useState(0)

    const sessionNames = useMemo(() => {
        const names = new Map<string, string>()
        for (const workspace of workspaces) for (const session of workspace.sessions ?? []) names.set(session.id, session.name)
        return names
    }, [workspaces])
    const hostIds = other?.mac.hostIds
    const assignable = useMemo(() => {
        if (!hostIds) return undefined
        return new Map(workspaces.flatMap((workspace) => (workspace.sessions ?? []).filter((session) => session.remote?.hostId && hostIds.includes(session.remote.hostId)).map((session): [string, string] => [session.id, session.name])))
    }, [workspaces, hostIds])

    const shownBefore = useRef(shownKey)
    const keysMovedToItems = useRef(false)
    useLayoutEffect(() => {
        if (shownBefore.current === shownKey) return
        shownBefore.current = shownKey
        scroller.current?.scrollTo(0, 0)
        if (document.activeElement !== document.body) return
        ;(itemsRef.current ?? ref.current)?.focus({ preventScroll: true })
        keysMovedToItems.current = true
    }, [shownKey])
    useLayoutEffect(() => {
        if (dueSaves.refusals + itemRefusals > 0 && document.activeElement === document.body) (problemRef.current ?? ref.current)?.focus()
    }, [dueSaves.refusals, itemRefusals])

    // what the keyboard goes to stops beside the notice, not under it
    useLayoutEffect(() => {
        const box = scroller.current
        const notice = problemRef.current
        if (!box || !notice) return
        const observer = new ResizeObserver(() => { box.style.scrollPaddingBlock = `${notice.offsetHeight}px` })
        observer.observe(notice)
        return () => {
            observer.disconnect()
            box.style.scrollPaddingBlock = ''
        }
    }, [problem])

    const keepArrows = (e: React.KeyboardEvent): void => {
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') e.stopPropagation()
    }
    const addItem = async (e: React.FormEvent): Promise<void> => {
        e.preventDefault()
        if (current && !asked.has(current.id)) await itemDraft.add(ops.addItem)
    }

    if (!current) {
        return (
            <div ref={ref} tabIndex={-1} data-testid="checklist-none" className="flex-1 min-w-0 flex items-center justify-center p-6 text-center text-xs text-gray-500 outline-none">
                {nav.tag ? (
                    <div className="space-y-2">
                        <p>No matching checklists.</p>
                        <Button onClick={() => nav.setTag(null)}>Clear filter</Button>
                    </div>
                ) : nav.all.length > 0 ? 'No checklists on the Mac you picked.' : 'No checklists yet. Write a title to start one — agents can make them too.'}
            </div>
        )
    }

    const { done, total, complete } = checklistProgress(current.items)
    const { items } = selection
    const names = new Map([...sessionNames, ...Object.entries(other?.sessionNames ?? {})])
    const whole = titleWhole && current.items.every(item => itemWhole(item.id))
    const maker = current.createdBy ? sessionNames.get(current.createdBy) : undefined
    const project = other ? other.project ?? undefined : workspaces.find((w) => w.id === current.workspaceId)?.name

    return (
        <div ref={ref} tabIndex={-1} data-testid="checklist-detail" className={`flex-1 min-w-0 min-h-0 flex flex-col outline-none ${readOnly ? 'pb-2' : 'pb-3'}`}>
            {/* what is over the items scrolls away only where they would get less than their 72 px; «Add an item…» stays. No bar: its width would wrap the buttons anew */}
            <div ref={scroller} data-testid="checklist-scroller" className={`flex-1 ${problem ? 'min-h-[120px]' : 'min-h-0'} flex flex-col px-3 pt-3 overflow-y-auto [scrollbar-width:none]`}>
            <div className="flex flex-wrap items-center gap-2 mx-3 [container-type:inline-size]">
                {picked && <ChecklistStar state={stars(picked)} />}
                {/* 120 px, renamed or not: with less, the buttons go under it together, and in the narrowest column all but Copy for agent.
                    Beside them it takes the room that is left */}
                <div className="flex min-w-0 grow-[9999] basis-[120px] [@container(max-width:251.98px)]:basis-[calc(100%-73px)]">
                    <ChecklistTitle key={shownKey} title={current.title} locked={readOnly || !titleWhole} ops={ops} />
                </div>
                <div className="flex min-w-0 grow flex-wrap items-center gap-2 [@container(max-width:251.98px)]:contents">
                    <ChecklistCopyAgent key={`copy/${shownKey}`} checklist={current} project={project} names={names} />
                    <ChecklistActions key={`actions/${shownKey}`} checklist={current} order={order} locked={readOnly || asked.has(current.id)} askDelete={askDelete} onAsked={onAsked} seen={ops.seen()} onRemove={(seen) => void ops.remove(seen)} />
                </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 px-3 pt-1.5 pb-2 text-[11px] text-gray-400">
                {other && <OwnerMacMark mac={other.mac} />}
                {other?.project && <span data-testid="checklist-project-name" className="max-w-[14rem] truncate" title={`Project on ${ownerMacName(other.mac)}`}>{other.project}</span>}
                {!other && (
                    <select
                        data-testid="checklist-project"
                        value={current.workspaceId ?? ''}
                        onChange={(e) => void ops.update({ workspaceId: e.target.value || null })}
                        className="max-w-[14rem] truncate bg-white/5 rounded px-1 py-0.5 outline-none [color-scheme:dark]"
                        title="Project"
                    >
                        <option value="">No project</option>
                        {workspaces.map((w) => (
                            <option key={w.id} value={w.id}>{w.name}</option>
                        ))}
                    </select>
                )}
                {readOnly ? current.due && <span>{current.due}</span> : (
                    <DueEditor key={`${shownKey}/${dueSaves.refusals}`} due={current.due} now={now} complete={complete} disabled={!titleWhole} onStart={dueSaves.start} onSave={dueSaves.save} />
                )}
                {maker && current.createdBy && (onShowSession ? (
                    <button data-testid="checklist-maker" onClick={() => onShowSession(current.createdBy!)} className="truncate rounded px-0.5 -mx-0.5 hover:bg-white/10 hover:text-gray-200" title={`Go to ${maker}`}>
                        by {maker}
                    </button>
                ) : (
                    <span data-testid="checklist-maker" className="truncate">by {maker}</span>
                ))}
            </div>
            <ChecklistTags
                key={`tags/${shownKey}`}
                tags={current.tags ?? picked?.tags ?? []}
                lists={nav.all}
                workspaces={workspaces}
                ops={ops}
                disabled={!tagsEditable || asked.has(current.id)}
            />
            {/* in place where there is room; scrolled past, it stays at that edge. The bar of the chosen items gives way to it */}
            {problem && <p ref={problemRef} tabIndex={-1} onKeyDown={keepArrows} data-testid="checklist-owner-problem" role="alert" className="sticky inset-y-0 z-10 shrink-0 max-h-full overflow-y-auto bg-ds-page outline-none px-3 pb-1.5 text-[11px] leading-4 text-amber-300">{problem}</p>}
            <div className="h-[3px] mx-3 mb-1 shrink-0 rounded bg-white/10" title={`${done} of ${total} checked`}>
                <div className="h-full rounded bg-emerald-500 transition-all" style={{ width: total ? `${(done / total) * 100}%` : 0 }} />
            </div>
            {(order.byDue || current.items.some((item) => item.due)) && (
                <div className="flex px-3 pt-1 pb-1.5">
                    <ScopeSwitch label="Order of the items">
                        <ScopeButton data-testid="checklist-order-list" selected={!order.byDue} onClick={() => order.setByDue(false)}>List order</ScopeButton>
                        <ScopeButton data-testid="checklist-order-due" selected={order.byDue} onClick={() => order.setByDue(true)}>By deadline</ScopeButton>
                    </ScopeSwitch>
                </div>
            )}
            <ul
                ref={itemsRef}
                tabIndex={-1}
                data-testid="checklist-items"
                onKeyDown={(e) => keysMovedToItems.current && e.target === e.currentTarget && keepArrows(e)}
                onPointerDown={() => { keysMovedToItems.current = false }}
                onBlur={() => { keysMovedToItems.current = false }}
                className="flex-1 min-h-[72px] overflow-y-auto py-1 outline-none"
            >
                {current.items.length === 0 && <li className="px-3 py-2 text-[11px] text-gray-500">No items yet — add one below.</li>}
                {order.hidden > 0 && order.items.length === 0 && <li data-testid="checklist-all-hidden" className="px-3 py-2 text-ds-meta text-ds-ink-2">Everything here is hidden.</li>}
                {order.items.map((item) => (
                    <ChecklistItemRow
                        key={`${shownKey}/${item.id}`}
                        here={!other}
                        onEscape={onBack}
                        owner={other ? other.mac.hostIds[0] ?? other.mac.id : undefined}
                        checklistId={current.id}
                        item={item}
                        details={checklistItemDetails(current, item, detail.original)}
                        now={now}
                        onDueRefused={() => setItemRefusals((n) => n + 1)}
                        selected={items.has(item.id)}
                        onSelect={range => selection.toggleItem(item.id, range)}
                        ops={ops}
                        readOnly={readOnly}
                        busy={asked.has(item.id)}
                        whole={itemWhole(item.id)}
                        assignable={assignable}
                        assigneeName={other?.assigneeNames[item.id]}
                        sessionNames={sessionNames}
                        onShowSession={onShowSession}
                    />
                ))}
            </ul>
            </div>
            {items.size > 0 && (
                <div className="px-3 min-h-0 overflow-y-auto">
                    <ChecklistSelectionBar
                        key={JSON.stringify([shownKey, ...items])}
                        clear={selection.clear}
                        selection={{
                            items,
                            text: agent => agent ? checklistForAgent(current, project, names, items, order.items) : checklistText(current, items, order.items),
                            problem: other && !whole ? `Could not read “${current.title}” on ${ownerMacName(other.mac)}.` : undefined
                        }}
                    />
                </div>
            )}
            {!readOnly && (
                <form onSubmit={addItem} className="flex items-center gap-1.5 mx-3 px-3 h-8 shrink-0 rounded bg-white/5">
                    <input
                        key={shownKey}
                        ref={addRef}
                        data-keeps-words
                        data-testid="checklist-add-input"
                        value={itemDraft.text}
                        onChange={(e) => itemDraft.write(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key !== 'Escape' || !itemDraft.text) return
                            e.stopPropagation()
                            if (!e.nativeEvent.isComposing) itemDraft.write('')
                        }}
                        placeholder="Add an item…"
                        maxLength={200}
                        spellCheck={false}
                        className="flex-1 min-w-0 bg-transparent text-xs placeholder-gray-600 outline-none"
                    />
                    <button type="submit" disabled={!itemDraft.text.trim()} className="shrink-0 text-gray-400 hover:text-gray-200 disabled:opacity-30" aria-label="Add item">
                        <Plus size={14} />
                    </button>
                </form>
            )}
        </div>
    )
}
