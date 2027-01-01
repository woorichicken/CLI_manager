import React from 'react'
import { ownerMacName } from '../../../../shared/sharedCrons'
import { checklistProgress, itemState } from '../../../../shared/bots'
import { checklistKey, type HeaderChecklist } from '../../hooks/useChecklists'
import { describeDueInList } from '../../utils/dueDate'
import { workHighlights } from '../../utils/workSearch'
import { OwnerMacMark } from '../LoopDashboard/OwnerCrons'
import { ListRow } from '../ui'
import type { ChecklistMenuAt } from './ChecklistRowMenu'
import { ChecklistStar, type ChecklistStars } from './ChecklistStar'
import type { ChecklistSelection } from './useChecklistSelection'

function Marked({ text, words }: { text: string; words: readonly string[] }): React.ReactElement {
    if (words.length === 0) return <>{text}</>
    return <>{workHighlights(text, words).map((part, i) => part.hit
        ? <mark key={i} className="rounded-sm bg-blue-500/35 text-ds-ink">{part.text}</mark> : part.text)}</>
}

const LEAD_CHARS = 16

/** One line of the item, from shortly before the first match on: the row may be narrow. */
function MarkedItem({ text, words }: { text: string; words: readonly string[] }): React.ReactElement {
    const parts = workHighlights(text, words)
    const lead = parts[0]?.hit || parts.length < 2 ? '' : parts[0].text
    const word = lead.trimEnd().lastIndexOf(' ') + 1
    const cut = lead.length <= LEAD_CHARS ? 0 : lead.length - word <= LEAD_CHARS ? word : lead.length
    return (
        <span data-testid="checklist-row-item" title={text} className="flex-1 min-w-0 truncate">
            {cut > 0 && '…'}<Marked text={text.normalize('NFC').slice(cut)} words={words} />
        </span>
    )
}

interface ChecklistRowProps {
    list: HeaderChecklist
    words: readonly string[]
    foundItem?: string
    star: ReturnType<ChecklistStars>
    selection: ChecklistSelection
    picked: boolean
    project?: string
    todayKey: string
    rowRef?: React.Ref<HTMLButtonElement>
    onPick: () => void
    onMenu: (at: ChecklistMenuAt) => void
}

export function ChecklistRow({ list, words, foundItem, star, selection, picked, project, todayKey, rowRef, onPick, onMenu }: ChecklistRowProps): React.ReactElement {
    const { done, total, complete } = checklistProgress(list.items)
    const asking = list.items.filter((item) => itemState(item) === 'needs_you')
    const unread = asking.filter((item) => !item.ask?.readAt).length
    const waiting = unread || asking.length
    const waitingWords = unread ? `${unread} waiting for your answer` : `${waiting} read, not answered`
    const due = list.due && !complete ? describeDueInList(list.due, todayKey) : null
    const key = checklistKey(list)
    const selected = selection.lists.has(key)
    const active = selection.lists.size > 0
    const isFound = (tag: string): boolean => workHighlights(`#${tag}`, words).some((part) => part.hit)
    const tags = [...list.tags ?? []].sort((a, b) => Number(isFound(b)) - Number(isFound(a)))
    const secondary = (
        <span className="flex w-full min-w-0 items-center gap-1">
            {list.other && <OwnerMacMark mac={list.other.mac} plain />}
            {foundItem ? <MarkedItem text={foundItem} words={words} />
                : <span className="flex-1 min-w-0 truncate">{(list.other ? list.other.project : project) ?? 'No project'}</span>}
            {!foundItem && tags.length > 0 && (
                <span title={tags.map((tag) => `#${tag}`).join(' ')} className="flex min-w-0 max-w-[48%] items-center gap-1 overflow-hidden text-slate-300">
                    <span className="truncate"><Marked text={`#${tags[0]}`} words={words} /></span>
                    {tags.length > 1 && <span className="shrink-0 text-gray-400">+{tags.length - 1}</span>}
                </span>
            )}
            {due && <span data-testid="checklist-row-due" data-due-tone={due.tone} title={`Due ${list.due}`} className={`shrink-0 ${due.className}`}>{due.label}</span>}
        </span>
    )
    return (
        <div
            className="group relative"
            onContextMenu={(e) => {
                e.preventDefault()
                const row = e.currentTarget.querySelector<HTMLElement>('[data-checklist-control="row"]')
                if (row) onMenu({ key, x: e.clientX, y: e.clientY, row, keyboard: false })
            }}
        >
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
                aria-haspopup="menu"
                aria-keyshortcuts="Shift+F10"
                onClick={onPick}
                onKeyDown={(e) => {
                    if (e.key !== 'ContextMenu' && !(e.key === 'F10' && e.shiftKey)) return
                    e.preventDefault()
                    const { left, bottom } = e.currentTarget.getBoundingClientRect()
                    onMenu({ key, x: left + 12, y: bottom, row: e.currentTarget, keyboard: true })
                }}
                secondary={secondary}
                className="relative rounded-md !pr-10"
            >
                <span className={`flex items-center gap-2 ${active ? 'pl-6' : 'group-hover:pl-6 group-focus-within:pl-6'}`}>
                    <span title={list.title} className={`flex-1 min-w-0 truncate ${complete ? 'text-ds-ink-2' : ''}`}><Marked text={list.title} words={words} /></span>
                    {waiting > 0 && <span data-testid="checklist-row-needs-you" title={waitingWords} aria-label={waitingWords} className={`shrink-0 text-ds-meta tabular-nums ${unread ? 'text-ds-warning' : 'text-ds-ink-2'}`}>{waiting}</span>}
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
