import React from 'react'
import { Bot, ChevronDown, ChevronRight, TerminalSquare } from 'lucide-react'
import clsx from 'clsx'
import type { ChecklistItem } from '../../../../shared/types'
import { itemState, type ItemState } from '../../../../shared/bots'

/** Planned and done show nothing: the checkbox already says it. */
const STATE_PILLS: Partial<Record<ItemState, { label: string; className: string }>> = {
    working: { label: 'Working', className: 'bg-sky-500/15 text-sky-200' },
    waiting: { label: 'Waiting', className: 'bg-white/10 text-gray-300' },
    needs_you: { label: 'Needs you', className: 'bg-amber-500/20 text-amber-200' },
    canceled: { label: 'Canceled', className: 'bg-white/5 text-gray-500' }
}

interface ItemWorkChipsProps {
    item: ChecklistItem
    sessionNames: Map<string, string>
    doneMeansOpen: boolean
    onToggleDoneMeans: () => void
    onShowSession?: (sessionId: string) => void
    /** The name another Mac gives its session, which is not open here. */
    assigneeName?: string | null
}

/** The work line under an item: who does it, its state, and the "Done means" toggle. Nothing for a plain item. */
export function ItemWorkChips({ item, sessionNames, doneMeansOpen, onToggleDoneMeans, onShowSession, assigneeName }: ItemWorkChipsProps) {
    const state = itemState(item)
    const pill = STATE_PILLS[state]
    const assignee = item.assignee
    if (!assignee && !pill && !item.doneMeans) return null
    const sessionName = assignee?.kind === 'session' ? sessionNames.get(assignee.id) : undefined
    const chip = 'inline-flex items-center gap-1 max-w-[10rem] rounded px-1 h-4 text-[10px] leading-4'

    return (
        <div className="flex flex-wrap items-center gap-1 mt-0.5">
            {assignee?.kind === 'bot' && (
                <span data-testid="checklist-item-assignee" data-assignee={`bot:${assignee.name}`} className={clsx(chip, 'bg-violet-500/15 text-violet-200')} title={`Bot ${assignee.name}`}>
                    <Bot size={10} className="shrink-0" />
                    <span className="truncate">{assignee.name}</span>
                </span>
            )}
            {assignee?.kind === 'session' && (
                <button
                    data-testid="checklist-item-assignee"
                    data-assignee={`session:${assignee.id}`}
                    data-closed={sessionName === undefined ? 'true' : 'false'}
                    disabled={sessionName === undefined || !onShowSession}
                    onClick={() => onShowSession?.(assignee.id)}
                    className={clsx(chip, 'bg-white/10 text-gray-300 enabled:hover:bg-white/15 enabled:hover:text-gray-100')}
                    title={sessionName === undefined ? assigneeName ? 'A session of the Mac this checklist is on' : 'The session was closed' : `Go to ${sessionName}`}
                >
                    <TerminalSquare size={10} className="shrink-0" />
                    <span className="truncate">{sessionName ?? assigneeName ?? 'closed'}</span>
                </button>
            )}
            {pill && (
                <span data-testid="checklist-item-status" data-status={state} className={clsx(chip, pill.className)} title={state === 'waiting' && item.wait ? `Waiting on ${item.wait}` : undefined}>
                    {pill.label}
                    {state === 'waiting' && item.wait && <span className="truncate text-gray-400">· {item.wait}</span>}
                </span>
            )}
            {item.doneMeans && (
                <button
                    data-testid="checklist-item-done-means-toggle"
                    aria-expanded={doneMeansOpen}
                    onClick={onToggleDoneMeans}
                    className={clsx(chip, 'text-gray-500 hover:text-gray-300')}
                >
                    {doneMeansOpen ? <ChevronDown size={10} /> : <ChevronRight size={10} />}
                    Done means
                </button>
            )}
        </div>
    )
}
