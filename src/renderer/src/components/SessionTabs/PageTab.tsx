import React from 'react'
import { Columns3, Megaphone, Monitor, Puzzle, Repeat, Share2, X, type LucideIcon } from 'lucide-react'
import { BOARD_TAB_ID, isAppPageTab, LOOP_TAB_ID, MAP_TAB_ID, MONITOR_TAB_ID, NOTICES_TAB_ID, PLUGINS_TAB_ID } from '../../hooks/usePluginTabs'

/** Same width rule as a session tab (SessionTabBar's TAB_WIDTH). */
const TAB_WIDTH = 'flex-none min-w-[80px] max-w-[200px]'

/** The app's own pages: icon and the tooltip's second half. One table for the tab and its page (fb-1203). */
export const APP_PAGES: Readonly<Record<string, { icon: LucideIcon; about: string }>> = {
    [BOARD_TAB_ID]: { icon: Columns3, about: 'every session as a card' },
    [MAP_TAB_ID]: { icon: Share2, about: 'who opened whom' },
    [MONITOR_TAB_ID]: { icon: Monitor, about: "this Mac's CPU, memory, disk and queues" },
    [PLUGINS_TAB_ID]: { icon: Puzzle, about: 'install, browse and turn plugins on or off' },
    [LOOP_TAB_ID]: { icon: Repeat, about: 'promoted /loop terminals and Autocron jobs' },
    [NOTICES_TAB_ID]: { icon: Megaphone, about: 'what every session should know for a while' }
}

interface PageTabProps {
    id: string
    title: string
    active: boolean
    onSelect: (id: string) => void
    onClose: (id: string) => void
    /** Drag it among the session tabs (fb-1203 d9eeace2) — the row reads the drop, as for a session tab. */
    onDragStart?: (event: React.DragEvent) => void
    onDragOver?: (event: React.DragEvent) => void
    onDragEnd?: () => void
    dropBefore?: boolean
    dropAfter?: boolean
}

/**
 * A tab for an app page that is not a session — a plugin's panel (decision 0016) or one of the app's own pages
 * (APP_PAGES: Board, Map, System Monitor, Plugins, Loop). It opens after the session tabs and can be dragged anywhere among
 * them (the place is kept in memory only); no rename, no menu, and closing it stops nothing (the plugin keeps running;
 * the Board's sessions are untouched).
 */
export function PageTab({ id, title, active, onSelect, onClose, onDragStart, onDragOver, onDragEnd, dropBefore = false, dropAfter = false }: PageTabProps): React.ReactElement {
    const appPage = isAppPageTab(id)
    const known = APP_PAGES[id]
    const Icon = known?.icon ?? (appPage ? Columns3 : Puzzle)
    return (
        <div
            data-page-tab={id}
            data-active={active ? 'true' : undefined}
            role="tab"
            aria-selected={active}
            title={known ? `${title} — ${known.about}` : appPage ? title : `${title} — a plugin's page`}
            draggable={Boolean(onDragStart)}
            onDragStart={onDragStart}
            onDragOver={onDragOver}
            onDragEnd={onDragEnd}
            onClick={() => onSelect(id)}
            onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); onClose(id) } }}
            onMouseDown={(event) => { if (event.button === 1) event.preventDefault() }}
            className={`group relative no-drag flex items-center gap-1.5 pl-3 pr-1.5 ${TAB_WIDTH} cursor-pointer select-none border-r border-white/10 text-xs transition-colors ${
                active ? 'bg-white/10 text-white' : 'text-gray-400 hover:bg-white/5 hover:text-gray-200'
            }`}
        >
            {active && <span className={`absolute left-0 right-0 top-0 h-0.5 ${appPage ? 'bg-blue-400' : 'bg-violet-400'}`} aria-hidden />}
            {dropBefore && <span className="absolute left-0 top-1 bottom-1 w-0.5 bg-blue-400" aria-hidden />}
            {dropAfter && <span className="absolute right-0 top-1 bottom-1 w-0.5 bg-blue-400" aria-hidden />}
            <Icon size={12} className={`shrink-0 ${appPage ? 'text-blue-300' : 'text-violet-300'}`} />
            <span className="truncate flex-1 min-w-0" data-page-tab-name>{title}</span>
            <button
                type="button"
                data-page-tab-close={id}
                aria-label={`Close tab ${title}`}
                title={appPage ? 'Close tab' : 'Close tab (the plugin keeps running)'}
                onClick={(event) => { event.stopPropagation(); onClose(id) }}
                className={`p-0.5 rounded hover:bg-white/15 text-gray-400 hover:text-white shrink-0 ${active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'}`}
            >
                <X size={12} />
            </button>
        </div>
    )
}
