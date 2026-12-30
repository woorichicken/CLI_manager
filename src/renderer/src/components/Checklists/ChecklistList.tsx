import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Plus, Tag, X } from 'lucide-react'
import { ownerMacName } from '../../../../shared/sharedCrons'
import { tagsInUse } from '../../../../shared/sessionLabels'
import type { Workspace } from '../../../../shared/types'
import { checklistProgress } from '../../../../shared/bots'
import { checklistKey, type CurrentChecklist, type HeaderChecklist } from '../../hooks/useChecklists'
import { Button, FindField, Select } from '../ui'
import { CopyNotice, useCopyWithNotice } from '../Sidebar/CopyNotice'
import { ChecklistRow } from './ChecklistRow'
import { ChecklistRowMenu, type ChecklistMenuAt } from './ChecklistRowMenu'
import type { ChecklistStars } from './ChecklistStar'
import { ChecklistSelectionBar } from './ChecklistSelectionBar'
import type { ChecklistFind } from './useChecklistFind'
import type { ChecklistSelection } from './useChecklistSelection'
import { NewChecklistForm, useNewChecklist } from './NewChecklistForm'

const DONE_OPEN = 'checklists-done-open'

interface ChecklistListProps {
    nav: CurrentChecklist
    find: ChecklistFind
    stars: ChecklistStars
    selection: ChecklistSelection
    workspaces: Workspace[]
    activeWorkspaceId?: string
    todayKey: string
    stacked: boolean
    newRef: React.RefObject<HTMLInputElement | null>
    onCreated: () => void
    /** Delete of a row's menu: the open checklist is asked about, under it. */
    onDelete: (key: string) => void
}

export function ChecklistList({ nav, find, stars, selection, workspaces, activeWorkspaceId, todayKey, stacked, newRef, onCreated, onDelete }: ChecklistListProps): React.ReactElement {
    const { checklists, current, macs, onMac, setOnMac, select, tag, setTag } = nav
    const form = useNewChecklist(activeWorkspaceId, (id) => {
        setOnMac(null)
        if (tag) setTag(null)
        select(id)
        onCreated()
    })
    const stackedHeight = selection.items.size ? 'max-h-[34%]' : selection.lists.size ? 'max-h-[54%]' : 'max-h-[42%]'
    const finding = find.words.length > 0
    const writing = form.creating || (!tag && !finding && checklists.length === 0)
    const isDone = (list: HeaderChecklist): boolean => checklistProgress(list.items).complete
    const open = checklists.filter((list) => !isDone(list))
    const done = checklists.filter(isDone)
    const picked = current && checklistKey(current)
    const [unfolded, setUnfolded] = useState(() => {
        try { return localStorage.getItem(DONE_OPEN) === 'true' } catch { return false }
    })
    const toggleDone = (): void => {
        setUnfolded(!unfolded)
        try { localStorage.setItem(DONE_OPEN, String(!unfolded)) } catch {}
    }
    const expanded = unfolded || finding
    const Arrow = expanded ? ChevronDown : ChevronRight
    const selectedDone = done.filter(list => selection.lists.has(checklistKey(list))).length
    const currentDone = current && isDone(current)
    const doneRows = expanded ? done : currentDone ? [current] : []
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

    const box = useRef<HTMLDivElement>(null)
    const before = useRef({ top: 0, picked })
    const search = (query: string): void => {
        if (!finding && box.current) before.current = { top: box.current.scrollTop, picked }
        find.setQuery(query)
    }
    useLayoutEffect(() => {
        if (!box.current) return
        box.current.scrollTop = finding ? 0 : before.current.top
        if (!finding && picked !== before.current.picked) pickedRow.current?.scrollIntoView({ block: 'nearest' })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [finding])

    const projectOf = (list: HeaderChecklist): string | undefined => workspaces.find(w => w.id === list.workspaceId)?.name
    const { notice, copy } = useCopyWithNotice()
    const [menu, setMenu] = useState<ChecklistMenuAt | null>(null)
    const menuList = menu && [...open, ...doneRows].find((list) => checklistKey(list) === menu.key)
    const closeMenu = (): void => {
        setMenu(null)
        menu?.row.focus({ preventScroll: true })
    }

    if (menu && !menuList) setMenu(null)

    const rows = (lists: HeaderChecklist[]): React.ReactNode => lists.map((list) => {
        const key = checklistKey(list)
        return (
            <ChecklistRow
                key={key}
                rowRef={key === picked ? pickedRow : undefined}
                list={list}
                star={stars(list)}
                words={find.words}
                foundItem={find.itemOf(key)}
                selection={selection}
                picked={key === picked}
                project={projectOf(list)}
                todayKey={todayKey}
                onPick={() => select(key)}
                onMenu={setMenu}
            />
        )
    })

    return (
        <div data-testid="checklist-list" className={`relative flex flex-col min-h-0 border-white/10 ${stacked ? `${stackedHeight} shrink-0 border-b` : 'w-[42%] max-w-[300px] shrink-0 border-r'}`}>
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
                    <Button data-testid="checklist-new" onClick={() => { find.setQuery(''); form.start() }} className="ml-auto">
                        <Plus /> New checklist
                    </Button>
                )}
            </div>
            <TagFilter nav={nav} />
            {find.offered && (
                <div className="mx-3 mt-1.5 mb-1.5 shrink-0">
                    <FindField ref={find.field} data-testid="checklist-find" label="Find in checklists" shortcut value={find.query} onChange={search} matches={checklists.length} total={nav.all.length} />
                </div>
            )}
            {writing && <NewChecklistForm form={form} inputRef={newRef} />}
            <div ref={box} className="flex-1 min-h-0 overflow-y-auto px-1.5 scroll-py-1">
                {finding && checklists.length === 0 && <p className="p-3 text-ds-control text-ds-ink-2">No matching checklists.</p>}
                {open.length > 0 && (
                    <section data-checklist-section="open" className="pb-3">
                        <h2 className="px-3 pt-1.5 pb-1 text-ds-meta text-ds-ink-2">Open</h2>
                        {rows(open)}
                    </section>
                )}
                {done.length > 0 && (
                    <section data-checklist-section="done" className="pb-3" onKeyDown={followPage}>
                        <h2 className="px-3 text-ds-meta text-ds-ink-2">
                            <button type="button" aria-expanded={expanded} disabled={finding} onClick={toggleDone}
                                className="ds-focus flex h-9 w-full items-center gap-2 rounded text-left enabled:hover:text-ds-ink">
                                <Arrow size={14} aria-hidden="true" />
                                <span className="shrink-0 font-medium">Done {done.length}</span>
                                {!expanded && selectedDone > 0 && <span>· {selectedDone} selected</span>}
                            </button>
                        </h2>
                        {rows(doneRows)}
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
            {menu && menuList && <ChecklistRowMenu key={menu.key} list={menuList} at={menu} project={projectOf(menuList)} onCopy={(text, label) => void copy(text, label)} onDelete={() => {
                setMenu(null)
                onDelete(menu.key)
            }} onClose={closeMenu} />}
            <CopyNotice notice={notice} />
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
