import type React from 'react'
import { MessagesSquare, Plus, Star } from 'lucide-react'
import { Button } from '../ui'
import { SidebarViewMenu, type SidebarView } from './SidebarViewMenu'

export type AllSessionsLayout = 'list' | 'tree'

/** The Threads icon — All sessions only. */
interface ThreadsToggle {
    open: boolean
    onToggle: () => void
    /** threads waiting for the person; the icon's badge, none at 0 */
    waiting: number
}

interface AllSessionsToolbarProps {
    /** The view on screen; the View ▾ chip names it. */
    view: SidebarView
    /** Settings › Sidebar › Show Session Tree: off, the dropdown has no Tree. */
    showTree: boolean
    onChooseView: (view: SidebarView) => void
    /** False when there is no project to start a session in. */
    canCreate: boolean
    /** Opens the New session dialog (drawn by the sidebar, outside the list). */
    onNewSession: () => void
    newSessionOpen: boolean
    /** All sessions only: on, the Threads list replaces the sessions; the dropdown dims meanwhile. */
    threads?: ThreadsToggle
    /** Both views: on, the starred messages replace the list. */
    starred: { open: boolean; onToggle: () => void }
    /** The role/tag filter button (decision 0015), drawn after the Threads icon. All sessions only. */
    labelFilter?: React.ReactNode
}

/**
 * The row above the sidebar list, in both views: View ▾ (Folders · List · Tree) on the left, "New
 * session" on the right (report c63a93c0). The dropdown replaced the header's view toggle and the
 * List / Tree buttons (view-filter-1127, person 11-27). All sessions adds the Threads icon and the
 * role/tag filter between them.
 *
 * It sits above the scrolling list, not in it: it holds the only way to change the view, so a long
 * list must not scroll it away. The New session dialog is drawn by the sidebar outside the list:
 * inside it, the list's pointer tracking would treat the dialog as "pointer in the list" and hold the
 * new session's place in the recent order back.
 */
export function AllSessionsToolbar({
    view,
    showTree,
    onChooseView,
    canCreate,
    onNewSession,
    newSessionOpen,
    threads,
    starred,
    labelFilter
}: AllSessionsToolbarProps) {
    // with the filter button too, «New session» fits the default sidebar only without its plus and with the row drawn closer
    const tight = Boolean(labelFilter)
    return (
        <div className={`flex items-center ${tight ? 'gap-0.5' : 'gap-1'} px-1 pb-1.5`} data-testid="all-sessions-toolbar" data-view={view}>
            <SidebarViewMenu view={view} showTree={showTree} dimmed={threads?.open || starred.open} onChoose={onChooseView} />
            {threads && (
                <Button iconOnly
                    data-testid="all-sessions-threads"
                    aria-pressed={threads.open}
                    aria-label={threads.waiting > 0 ? `Threads (${threads.waiting} waiting for you)` : 'Threads'}
                    onClick={threads.onToggle}
                    className={`relative !h-[22px] !w-[26px] ${threads.open ? '!border-blue-500/50 bg-ds-selected' : '!text-ds-ink-2 hover:bg-white/5'}`}
                    title={threads.open ? 'Back to the session list' : 'Every thread in the app'}
                >
                    <MessagesSquare size={13} />
                    {threads.waiting > 0 && (
                        <span
                            data-testid="all-sessions-threads-badge"
                            className="absolute -top-1.5 -right-1.5 min-w-[15px] h-[15px] px-1 rounded-full bg-amber-500 text-[#1a1204] text-[10px] font-bold leading-[15px] text-center"
                        >
                            {threads.waiting}
                        </span>
                    )}
                </Button>
            )}
            <Button iconOnly
                data-testid="sidebar-starred-toggle"
                aria-pressed={starred.open}
                aria-label="Starred messages"
                onClick={starred.onToggle}
                className={`relative !h-[22px] !w-[26px] ${starred.open ? '!border-blue-500/50 bg-ds-selected !text-amber-400' : '!text-ds-ink-2 hover:bg-white/5'}`}
                title={starred.open ? 'Back to the session list' : 'Starred messages'}
            >
                <Star size={13} fill={starred.open ? 'currentColor' : 'none'} />
            </Button>
            {labelFilter}
            <Button
                data-testid="all-sessions-new-session"
                onClick={onNewSession}
                disabled={!canCreate}
                aria-haspopup="dialog"
                aria-expanded={newSessionOpen}
                className="ml-auto min-w-0 !shrink !h-[22.5px] !gap-1 !px-1.5 !text-ds-meta !font-normal enabled:hover:bg-white/5"
                title={!canCreate ? 'Add a workspace first' : 'New session'}
            >
                {!tight && <Plus size={12} className="shrink-0" />}
                <span className="truncate">New session</span>
            </Button>
        </div>
    )
}
