import React, { useMemo } from 'react'
import { Bot, ListTree, Map as MapIcon, PanelLeft, Search, Smartphone, StickyNote, type LucideIcon } from 'lucide-react'
import type { ShortcutAction } from '../../../../shared/types'
import type { BotView } from '../../../../shared/bots'
import { remoteBotKey } from '../../../../shared/remoteBots'
import { BOARD_TAB_ID, BOTS_TAB_ID, MAP_TAB_ID, MEMOS_TAB_ID, requestAppPageTab } from '../../hooks/usePluginTabs'
import { useBots } from '../../hooks/useBots'
import { useChecklists } from '../../hooks/useChecklists'
import { usePhoneState } from '../../hooks/usePhoneState'
import { useRemoteBots } from '../../hooks/useRemoteBots'
import { useScreenStatusCounts } from '../../hooks/useSessionScreenStatus'
import { botItems, unreadCount, unreadOf } from '../../utils/bots'
import { useShortcutHint } from '../../utils/shortcutHints'

/** Pages that open as a tab; the rail stays. One line per page. */
const RAIL_PAGES: readonly { id: string; label: string; icon: LucideIcon; action?: ShortcutAction }[] = [
    { id: BOARD_TAB_ID, label: 'Work', icon: ListTree, action: 'openBoard' },
    { id: MAP_TAB_ID, label: 'Map', icon: MapIcon, action: 'openMap' },
    { id: BOTS_TAB_ID, label: 'Bots', icon: Bot },
    { id: MEMOS_TAB_ID, label: 'Memos', icon: StickyNote, action: 'openMemos' }
]

export const RAIL_ITEM = 'relative w-full shrink-0 flex flex-col items-center gap-[3px] py-1.5 rounded-md text-[10px] leading-3 transition-colors no-drag outline-none focus-visible:ring-1 focus-visible:ring-blue-400'
export const RAIL_ICON_SIZE = 17

interface SidebarRailProps {
    onOpen: () => void
    /** Opens the sidebar with its search. */
    onSearch: () => void
    inboxSlot: React.ReactNode
    /** The page tab in front, marked. */
    activePageId: string | null
    /** Sessions the sidebar would list and those a person hid: how many of them wait on the person. */
    sessionIds: readonly string[]
    showBots: boolean
    bots: readonly BotView[]
    hiddenBots: readonly string[]
    onOpenPhoneSettings: () => void
    /** Split view: the header row beside it is shorter, the traffic lights with it. */
    compact: boolean
}

function RailItem({ icon: Icon, label, title, onClick, active = false, waiting = 0, waitingWords, testId }: {
    icon: LucideIcon
    label: string
    title: string
    onClick: () => void
    active?: boolean
    /** An amber count: what waits on the person there. */
    waiting?: number
    waitingWords?: string
    testId: string
}): React.ReactElement {
    const words = waiting > 0 && waitingWords ? `${title} — ${waiting} ${waitingWords}` : title
    return (
        <button
            type="button"
            data-testid={testId}
            data-active={active ? 'true' : undefined}
            aria-current={active ? 'page' : undefined}
            title={words}
            aria-label={words}
            onClick={onClick}
            className={`${RAIL_ITEM} ${active ? 'bg-white/10 text-white' : 'text-gray-400 hover:bg-white/10 hover:text-gray-100'}`}
        >
            <Icon size={RAIL_ICON_SIZE} aria-hidden="true" />
            <span>{label}</span>
            {waiting > 0 && (
                <span data-rail-waiting={waiting} className="absolute top-[2px] left-1/2 ml-[5px] min-w-[15px] h-[15px] px-[3px] rounded-full bg-amber-400 text-[9.5px] leading-[15px] font-semibold text-black text-center tabular-nums">
                    {waiting > 99 ? '99+' : waiting}
                </span>
            )}
        </button>
    )
}

/**
 * What the closed sidebar leaves (479b53c7): a column as wide as the macOS traffic lights over it, with the ways back in —
 * the sidebar, its search, the inbox — and the pages that need no sidebar. The amber counts say what waits meanwhile.
 * A window narrower than 640 has no room for it: App then keeps the two buttons in the main header.
 */
export function SidebarRail({ onOpen, onSearch, inboxSlot, activePageId, sessionIds, showBots, bots, hiddenBots, onOpenPhoneSettings, compact }: SidebarRailProps): React.ReactElement {
    const hint = useShortcutHint()
    const [phone] = usePhoneState()
    const { enabled, waiting } = useScreenStatusCounts(sessionIds)
    const checklists = useChecklists()
    useBots(showBots)
    const remoteHosts = useRemoteBots(showBots)
    const questions = useMemo(() => {
        if (!showBots) return 0
        const items = botItems(checklists)
        const here = bots.reduce((sum, bot) => sum + unreadCount(items, bot.name), 0)
        return remoteHosts.reduce((sum, host) => sum + host.bots.reduce((count, bot) => count + (hiddenBots.includes(remoteBotKey(host.hostId, bot.name)) ? 0 : unreadOf(bot)), 0), here)
    }, [showBots, checklists, bots, remoteHosts, hiddenBots])
    return (
        <nav aria-label="Sidebar, closed" data-testid="sidebar-rail" className="glass-panel m-2 rounded-lg flex flex-col shrink-0 overflow-hidden w-[72px]">
            <div aria-hidden data-rail-lights className={`${compact ? 'h-6' : 'h-10'} shrink-0 border-b border-white/10 draggable`} />
            <div className="flex-1 min-h-0 overflow-y-auto px-1.5 py-2 flex flex-col gap-1">
                <RailItem testId="rail-open" icon={PanelLeft} label="Sessions" title={hint('Open Sidebar', 'toggleSidebar')} onClick={onOpen} waiting={enabled ? waiting : 0} waitingWords="waiting for you" />
                <RailItem testId="rail-search" icon={Search} label="Search" title={hint('Search sessions', 'searchSessions', false)} onClick={onSearch} />
                {inboxSlot}
                <div role="separator" className="my-1 mx-2 border-t border-white/10 shrink-0" />
                {RAIL_PAGES.map(({ id, label, icon, action }) => (
                    <RailItem
                        key={id}
                        testId={`rail-page-${label.toLowerCase()}`}
                        icon={icon}
                        label={label}
                        title={action ? hint(label, action, false) : label}
                        active={activePageId === id}
                        onClick={() => requestAppPageTab(id, label)}
                        waiting={id === BOTS_TAB_ID ? questions : 0}
                        waitingWords={questions === 1 ? 'question for you' : 'questions for you'}
                    />
                ))}
            </div>
            {phone?.running && (
                <div className="px-1.5 pb-2 shrink-0">
                    <button
                        type="button"
                        data-testid="rail-phone"
                        title={phone.tailscale.stopped ? 'Phone on · Tailscale off — Settings › Phone' : `Phone on · ${phone.connected} connected — Settings › Phone`}
                        onClick={onOpenPhoneSettings}
                        className={`${RAIL_ITEM} ${phone.tailscale.stopped ? 'text-amber-300' : 'text-emerald-300'} hover:bg-white/10`}
                    >
                        <Smartphone size={RAIL_ICON_SIZE} aria-hidden="true" />
                        <span>{phone.tailscale.stopped ? 'Off' : `${phone.connected} on`}</span>
                    </button>
                </div>
            )}
        </nav>
    )
}
