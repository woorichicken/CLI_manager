import { useCallback, useEffect, useRef, useState } from 'react'
import { Bell } from 'lucide-react'
import clsx from 'clsx'
import { Workspace } from '../../../../shared/types'
import { ownerMacName } from '../../../../shared/sharedCrons'
import type { InboxRow } from '../../../../shared/sharedInbox'
import { useInbox } from '../../hooks/useInbox'
import { screenChoiceCount } from '../../utils/screenChoice'
import { InboxPopover } from './InboxPopover'
import { replyDrafts, replyNeedsLook } from './InboxReply'
import { badgeText } from './inboxFormat'
import { RAIL_ICON_SIZE, RAIL_ITEM } from '../Sidebar/SidebarRail'

const COMING_MS = 5_000

interface InboxButtonProps {
    /** Where it sits: the sidebar header, or — the sidebar closed — its rail, or the main header in a narrow window. */
    placement: 'sidebar' | 'header' | 'rail'
    workspaces: Workspace[]
    linkSchemes?: string[]
    /** Show the session a request came from (the same path as a session link). */
    onShowSession: (sessionId: string) => void
    /** Smaller, for the split-view header row. */
    compact?: boolean
}

/**
 * The inbox bell: unread count in red, and the request list below it. Opening a
 * request (or its link) only shows it; a request turns read when the user checks
 * it off or uses "Mark all read" — report b165acc4: reading on open hid what was
 * still to do.
 */
export function InboxButton({ placement, workspaces, linkSchemes, onShowSession, compact }: InboxButtonProps) {
    const requests = useInbox()
    const unread = requests.filter((r) => !r.readAt).length
    const replies = replyDrafts.useAll()
    const notSent = requests.some((r) => replyNeedsLook(replies.get(r.id)))
    const buttonRef = useRef<HTMLButtonElement>(null)
    const [anchor, setAnchor] = useState<DOMRect | null>(null)

    const close = useCallback(() => setAnchor(null), [])
    const toggle = (): void => {
        if (anchor) return close()
        const rect = buttonRef.current?.getBoundingClientRect()
        if (rect) setAnchor(rect)
    }

    const [coming, setComing] = useState<{ request: InboxRow; choices: number; until: number } | null>(null)
    const [problems, setProblems] = useState<Record<string, string>>({})
    const here = (sessionId: string): boolean => workspaces.some((workspace) => workspace.sessions?.some((session) => session.id === sessionId))
    const openRequest = async (request: InboxRow): Promise<void> => {
        if (request.owner && !here(request.sessionId)) {
            const macName = ownerMacName(request.owner)
            const choices = screenChoiceCount()
            setProblems((kept) => ({ ...kept, [request.id]: `Opening it from ${macName}…` }))
            const answer = await window.api.openInboxElsewhere(request.owner.id, request.sessionId)
            if (answer.ok) setComing({ request, choices, until: Date.now() + COMING_MS })
            else setProblems((kept) => ({ ...kept, [request.id]: answer.message }))
            return
        }
        close()
        onShowSession(request.sessionId)
    }

    // main has the session; this list gets it a moment later
    useEffect(() => {
        if (!coming) return
        const { request, choices, until } = coming
        const settle = (problem?: string): void => {
            setComing(null)
            setProblems(({ [request.id]: _done, ...kept }) => (problem ? { ...kept, [request.id]: problem } : kept))
        }
        if (!here(request.sessionId)) {
            const late = setTimeout(() => settle(`Its session did not come up here. Open it on ${ownerMacName(request.owner!)}.`), Math.max(0, until - Date.now()))
            return () => clearTimeout(late)
        }
        settle()
        // someone who went on to something else is not taken away from it
        if (screenChoiceCount() === choices) {
            close()
            onShowSession(request.sessionId)
        }
        return undefined
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [coming, workspaces])

    const openLink = (request: InboxRow): void => {
        if (!request.url) return
        void window.api.openExternal(request.url)
    }

    const rail = placement === 'rail'
    const iconSize = rail ? RAIL_ICON_SIZE : compact ? 13 : 14
    return (
        <>
            <button
                ref={buttonRef}
                data-testid="inbox-button"
                data-inbox-placement={placement}
                data-unread={unread}
                onClick={toggle}
                className={clsx(
                    rail ? `${RAIL_ITEM} text-gray-400 hover:bg-white/10 hover:text-gray-100` : 'relative rounded transition-colors no-drag hover:bg-white/10',
                    rail ? '' : compact ? 'p-0.5' : placement === 'header' ? 'p-1.5' : 'p-1',
                    anchor && 'bg-white/10'
                )}
                title={`${unread > 0 ? `Inbox — ${unread} unread request${unread === 1 ? '' : 's'}` : 'Inbox — no unread requests'}${notSent ? '\nA reply did not go, or may not have — its request says which' : ''}`}
            >
                <Bell size={iconSize} className={unread > 0 ? 'text-gray-200' : rail ? undefined : 'text-gray-500'} />
                {rail && <span>Inbox</span>}
                {notSent && <span data-testid="inbox-reply-not-sent" className={clsx('absolute w-1.5 h-1.5 rounded-full bg-amber-400', rail ? 'top-[14px] left-1/2 ml-[8px]' : '-bottom-0.5 -right-0.5')} />}
                {unread > 0 && (
                    <span
                        data-testid="inbox-count"
                        className={clsx(rail ? 'absolute top-[2px] left-1/2 ml-[5px]' : 'absolute -top-1 -right-1', 'min-w-[14px] h-[14px] px-[3px] rounded-full bg-red-500 text-[9px] leading-[14px] font-semibold text-white text-center')}
                    >
                        {badgeText(unread)}
                    </span>
                )}
            </button>
            {anchor && (
                <InboxPopover
                    anchor={anchor}
                    requests={requests}
                    workspaces={workspaces}
                    linkSchemes={linkSchemes}
                    onOpenRequest={(request) => void openRequest(request)}
                    problems={problems}
                    onOpenLink={openLink}
                    onMarkRead={(request) => void window.api.markInboxRead(request.id)}
                    onMarkAllRead={() => void window.api.markInboxAllRead()}
                    onClearRead={() => void window.api.clearInboxRead()}
                    onClose={close}
                />
            )}
        </>
    )
}
