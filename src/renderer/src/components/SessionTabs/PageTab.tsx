import React from 'react'
import { Columns3, Puzzle, Share2, X } from 'lucide-react'
import { isAppPageTab, MAP_TAB_ID } from '../../hooks/usePluginTabs'

/** Same width rule as a session tab (SessionTabBar's TAB_WIDTH). */
const TAB_WIDTH = 'flex-none min-w-[80px] max-w-[200px]'

interface PageTabProps {
    id: string
    title: string
    active: boolean
    onSelect: (id: string) => void
    onClose: (id: string) => void
}

/**
 * A tab for an app page that is not a session — a plugin's panel (decision 0016) or the app's own Board (`app:board`,
 * agent visualisation ③) and Map (`app:map`, ④). It sits after the session tabs: no drag, no rename, no menu, and closing it stops nothing
 * (the plugin keeps running; the Board's sessions are untouched).
 */
export function PageTab({ id, title, active, onSelect, onClose }: PageTabProps): React.ReactElement {
    const appPage = isAppPageTab(id)
    const map = id === MAP_TAB_ID
    return (
        <div
            data-page-tab={id}
            data-active={active ? 'true' : undefined}
            role="tab"
            aria-selected={active}
            title={map ? `${title} — who opened whom` : appPage ? `${title} — every session as a card` : `${title} — a plugin's page`}
            onClick={() => onSelect(id)}
            onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); onClose(id) } }}
            onMouseDown={(event) => { if (event.button === 1) event.preventDefault() }}
            className={`group relative no-drag flex items-center gap-1.5 pl-3 pr-1.5 ${TAB_WIDTH} cursor-pointer select-none border-r border-white/10 text-xs transition-colors ${
                active ? 'bg-white/10 text-white' : 'text-gray-400 hover:bg-white/5 hover:text-gray-200'
            }`}
        >
            {active && <span className={`absolute left-0 right-0 top-0 h-0.5 ${appPage ? 'bg-blue-400' : 'bg-violet-400'}`} aria-hidden />}
            {map ? <Share2 size={12} className="shrink-0 text-blue-300" /> : appPage ? <Columns3 size={12} className="shrink-0 text-blue-300" /> : <Puzzle size={12} className="shrink-0 text-violet-300" />}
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
