import { Bell } from 'lucide-react'
import clsx from 'clsx'
import { useInbox } from '../../hooks/useInbox'
import { replyDrafts, replyNeedsLook } from './InboxReply'
import { badgeText } from './inboxFormat'
import { RAIL_ICON_SIZE, RAIL_ITEM } from '../Sidebar/SidebarRail'

interface InboxButtonProps {
    placement: 'sidebar' | 'header' | 'rail'
    inFront: boolean
    onToggle: () => void
    compact?: boolean
}

export function InboxButton({ placement, inFront, onToggle, compact }: InboxButtonProps) {
    const requests = useInbox()
    const unread = requests.filter((r) => !r.readAt).length
    const replies = replyDrafts.useAll()
    const notSent = requests.some((r) => replyNeedsLook(replies.get(r.id)))
    const rail = placement === 'rail'
    const iconSize = rail ? RAIL_ICON_SIZE : compact ? 13 : 14
    return (
        <button
            data-testid="inbox-button"
            data-inbox-placement={placement}
            data-unread={unread}
            aria-label={`Inbox, ${unread} unread${notSent ? ', check your replies' : ''}`}
            aria-pressed={inFront}
            onClick={onToggle}
            className={clsx(
                rail ? `${RAIL_ITEM} text-gray-400 hover:bg-white/10 hover:text-gray-100` : 'ds-focus relative rounded transition-colors no-drag hover:bg-white/10',
                rail ? '' : compact ? 'p-0.5' : placement === 'header' ? 'p-1.5' : 'p-1',
                inFront && 'bg-white/10'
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
    )
}
