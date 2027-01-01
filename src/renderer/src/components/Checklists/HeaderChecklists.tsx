import React from 'react'
import { ListChecks } from 'lucide-react'
import { checklistKey, useCurrentChecklist } from '../../hooks/useChecklists'
import { describeDue, type DueTone } from '../../utils/dueDate'
import { useLocalMinute } from '../../hooks/useLocalMinute'
import { shortcutDescription, useShortcutHint } from '../../utils/shortcutHints'
import { checklistProgress, itemState } from '../../../../shared/bots'

interface HeaderChecklistsProps {
    /** The Checklists tab is in front. */
    inFront: boolean
    /** Opens the tab, or sends it back when it is in front. */
    onToggle: () => void
    /** Split view: the header is shorter. */
    compact: boolean
    /** Turned off in Settings › Header buttons (d5efaf86): ⌘⇧J still opens the tab. */
    hidden?: boolean
    /** The project of the session in view: its checklist comes up in the chip. */
    activeWorkspaceId?: string
}

/** The deadline on the small chip is a dot in its tone (6ab4bf73); the label is in the tooltip and the tab. */
const DUE_DOT_CLASSES: Record<DueTone, string> = {
    overdue: 'bg-red-400',
    today: 'bg-amber-300',
    soon: 'bg-sky-300',
    later: 'bg-gray-400'
}

/** The checklist chip in the main header. Checklists belong to no session, so it is in the one header every view shares. */
export function HeaderChecklists({ inFront, onToggle, compact, hidden = false, activeWorkspaceId }: HeaderChecklistsProps): React.ReactElement {
    const nav = useCurrentChecklist(activeWorkspaceId)
    const hint = useShortcutHint()
    const current = nav.current && checklistProgress(nav.current.items).complete
        ? nav.checklists.find(list => activeWorkspaceId && list.workspaceId === activeWorkspaceId && !checklistProgress(list.items).complete)
            ?? nav.checklists.find(list => !checklistProgress(list.items).complete) ?? null
        : nav.current

    const todayKey = useLocalMinute().slice(0, 10)
    const { done, total } = checklistProgress(current?.items ?? [])
    // Any checklist, not only the one shown: a question waiting on the user is not to be missed.
    const asking = nav.all.flatMap((c) => c.items.filter((i) => itemState(i) === 'needs_you'))
    const needsYou = asking.length
    const unread = asking.filter((i) => !i.ask?.readAt).length
    const due = current?.due ? describeDue(current.due, todayKey) : null

    // The key comes from Settings › Keyboard, like every other button's tooltip (386b0c76).
    // The checklist's own line comes first; what the key does goes last (78a79526).
    const label = hint('Checklists', 'toggleChecklists', false)
    const dueText = due ? ` · due ${due.label} (${current?.due})` : ''
    const needsYouText = needsYou > 0 ? ` · ${needsYou} need${needsYou === 1 ? 's' : ''} you` : ''
    const tooltip = `${current
        ? `${label} — ${current.title} · ${done}/${total}${dueText}${needsYouText}`
        : label}\n${shortcutDescription('toggleChecklists')}`

    return (
        <button
            // display: none, not the hidden attribute — the `flex` class would win over it
            style={hidden ? { display: 'none' } : undefined}
            data-testid="checklist-chip"
            data-checklist-id={current?.id ?? ''}
            data-progress={current ? `${done}/${total}` : ''}
            onClick={() => {
                if (!inFront && current) nav.select(checklistKey(current))
                onToggle()
            }}
            title={tooltip}
            aria-label={current ? `Checklists — ${done} of ${total} done` : 'Checklists'}
            aria-pressed={inFront}
            className={`no-drag shrink-0 flex items-center gap-1 rounded-md border transition-colors ${
                compact ? 'h-5 px-1 text-[10px]' : 'h-7 px-1.5 text-xs'
            } ${
                inFront
                    ? 'bg-sky-500/25 border-sky-400/40 text-sky-100'
                    : current
                        ? 'bg-sky-500/10 border-sky-400/25 text-sky-200 hover:bg-sky-500/20'
                        : 'border-transparent text-gray-500 hover:bg-white/10 hover:text-gray-300'
            }`}
        >
            <ListChecks size={compact ? 12 : 14} />
            {/* A small button (6ab4bf73): the count at a glance, the deadline as a dot; the title and the
                deadline's words are in the tooltip, and a click opens the tab with all of it. */}
            {current && (
                <>
                    <span className="tabular-nums text-gray-300">{done}/{total}</span>
                    {due && (
                        <span
                            data-testid="checklist-chip-due"
                            data-due-tone={due.tone}
                            aria-label={`Due ${due.label}`}
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${DUE_DOT_CLASSES[due.tone]}`}
                        />
                    )}
                </>
            )}
            {unread > 0 && (
                <span
                    data-testid="checklist-chip-needs-you"
                    data-count={unread}
                    aria-label={`${unread} waiting for you`}
                    className="w-1.5 h-1.5 rounded-full shrink-0 bg-amber-400"
                />
            )}
        </button>
    )
}
