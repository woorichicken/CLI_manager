import React, { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Bell, Bot, Globe, ListChecks, ListTree, LockKeyhole, Megaphone, Monitor, Puzzle, Repeat, Share2, StickyNote, X, type LucideIcon } from 'lucide-react'
import { BOARD_TAB_ID, BOTS_TAB_ID, CHECKLISTS_TAB_ID, INBOX_TAB_ID, isAppPageTab, LOOP_TAB_ID, MAP_TAB_ID, MEMOS_TAB_ID, MONITOR_TAB_ID, NOTICES_TAB_ID, PLUGINS_TAB_ID } from '../../hooks/usePluginTabs'
import { browserTabAddress, openerLabel, type BrowserTab } from '../../../../shared/browser'
import { TabNameInput } from './SessionTabBar'

/** Same width rule as a session tab (SessionTabBar's TAB_WIDTH). */
const TAB_WIDTH = 'flex-none min-w-[80px] max-w-[200px]'

/** The app's own pages: icon and the tooltip's second half. One table for the tab and its page (fb-1203). */
export const APP_PAGES: Readonly<Record<string, { icon: LucideIcon; about: string }>> = {
    [BOARD_TAB_ID]: { icon: ListTree, about: 'what waits for you, your bots and every session' },
    [MAP_TAB_ID]: { icon: Share2, about: 'who opened whom' },
    [MONITOR_TAB_ID]: { icon: Monitor, about: "this Mac's CPU, memory, disk and queues" },
    [PLUGINS_TAB_ID]: { icon: Puzzle, about: 'install, browse and turn plugins on or off' },
    [LOOP_TAB_ID]: { icon: Repeat, about: 'promoted /loop terminals and Autocron jobs' },
    [NOTICES_TAB_ID]: { icon: Megaphone, about: 'what every session should know for a while' },
    [BOTS_TAB_ID]: { icon: Bot, about: "each bot's notes, items and Autocron jobs" },
    [MEMOS_TAB_ID]: { icon: StickyNote, about: "every session's memo" },
    [INBOX_TAB_ID]: { icon: Bell, about: 'requests from your sessions' },
    [CHECKLISTS_TAB_ID]: { icon: ListChecks, about: 'every checklist, and what waits for you' }
}

interface PageTabProps {
    id: string
    title: string
    /** A Browser web page (decision 0026): drawn with its name, who is using it, and a rename on double-click. */
    browser?: BrowserTab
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
export function PageTab(props: PageTabProps): React.ReactElement {
    if (props.browser) return <BrowserPageTab {...props} browser={props.browser} />
    const { id, title, active, onSelect, onClose, onDragStart, onDragOver, onDragEnd, dropBefore = false, dropAfter = false } = props
    const appPage = isAppPageTab(id)
    const known = APP_PAGES[id]
    const Icon = known?.icon ?? (appPage ? ListTree : Puzzle)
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

function BrowserPageTab({ id, title, browser, active, onSelect, onClose, onDragStart, onDragOver, onDragEnd, dropBefore = false, dropAfter = false }: PageTabProps & { browser: BrowserTab }): React.ReactElement {
    const [renaming, setRenaming] = useState(false)
    const [menu, setMenu] = useState<{ x: number; y: number } | null>(null)
    const meta = [`by ${openerLabel(browser.openedBy)}`, ...browser.tags.map((tag) => `#${tag}`)].join(' · ')
    const inUse = browser.inUse
    return (
        <div
            data-page-tab={id}
            data-browser-tab={browser.id}
            data-feedback-kit={browser.isPrivate ? 'private' : undefined}
            data-feedback-private={browser.isPrivate ? '' : undefined}
            data-opened-by={browser.openedBy.kind}
            data-session={browser.sessionId ?? undefined}
            data-in-use={inUse ? inUse.label : undefined}
            data-active={active ? 'true' : undefined}
            role="tab"
            aria-selected={active}
            title={browser.isPrivate ? 'Private tab' : `${title}\n${browserTabAddress(browser)}\n${meta}${inUse ? `\nIn use by ${inUse.label}${inUse.cdp ? ' (CDP)' : ''}` : ''}\nDouble-click to rename`}
            draggable={Boolean(onDragStart) && !renaming}
            onDragStart={onDragStart}
            onDragOver={onDragOver}
            onDragEnd={onDragEnd}
            onClick={() => { if (!renaming) onSelect(id) }}
            onDoubleClick={() => { if (!browser.isPrivate) setRenaming(true) }}
            onContextMenu={(event) => {
                event.preventDefault()
                setMenu({ x: event.clientX, y: event.clientY })
            }}
            onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); onClose(id) } }}
            onMouseDown={(event) => { if (event.button === 1) event.preventDefault() }}
            className={`group relative no-drag flex items-center gap-1.5 pl-3 pr-1.5 ${TAB_WIDTH} ${renaming ? '' : 'cursor-pointer select-none'} border-r border-white/10 text-xs transition-colors ${
                active ? 'bg-white/10 text-white' : 'text-gray-400 hover:bg-white/5 hover:text-gray-200'
            }`}
        >
            {active && <span className="absolute left-0 right-0 top-0 h-0.5 bg-blue-400" aria-hidden />}
            {dropBefore && <span className="absolute left-0 top-1 bottom-1 w-0.5 bg-blue-400" aria-hidden />}
            {dropAfter && <span className="absolute right-0 top-1 bottom-1 w-0.5 bg-blue-400" aria-hidden />}
            {browser.isPrivate ? <LockKeyhole data-private-tab-lock size={12} className="shrink-0 text-violet-300" /> :
                <Globe size={12} className={`shrink-0 ${browser.loading ? 'animate-pulse text-blue-300' : 'text-blue-300'}`} />}
            {renaming ? (
                <TabNameInput
                    name={browser.name ?? title}
                    label="Tab name"
                    onFinish={(name) => {
                        setRenaming(false)
                        if (name !== null && name.trim() !== title) void window.api.browser.rename(browser.id, name)
                    }}
                />
            ) : (
                <span className="truncate flex-1 min-w-0" data-page-tab-name data-browser-tab-title>{title}</span>
            )}
            {inUse && !renaming && (
                <button
                    type="button"
                    data-browser-tab-release
                    aria-label={`In use by ${inUse.label} — take it back`}
                    title={`In use by ${inUse.label}${inUse.cdp ? ' over CDP' : ''} — other sessions wait. Click to take it back.`}
                    className="shrink-0 h-5 w-5 flex items-center justify-center rounded bg-amber-500/15 text-amber-300 hover:bg-amber-500/30"
                    onClick={(event) => {
                        event.stopPropagation()
                        void window.api.browser.release(browser.id)
                    }}
                >
                    <Bot size={11} />
                </button>
            )}
            <button
                type="button"
                data-page-tab-close={id}
                aria-label={`Close tab ${title}`}
                title="Close tab"
                onClick={(event) => { event.stopPropagation(); onClose(id) }}
                className={`p-0.5 rounded hover:bg-white/15 text-gray-400 hover:text-white shrink-0 ${active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'}`}
            >
                <X size={12} />
            </button>
            {menu && (
                <BrowserTabMenu
                    at={menu}
                    onClose={() => setMenu(null)}
                    items={[
                        ...(browser.isPrivate ? [] : [{ label: 'Rename…', run: () => setRenaming(true) }]),
                        { label: 'Copy address', run: () => void navigator.clipboard.writeText(browserTabAddress(browser)).catch(() => undefined) },
                        { label: 'Reload', run: () => void window.api.browser.history(browser.id, 'reload') },
                        ...(inUse ? [{ label: `Take it back from ${inUse.label}`, run: () => void window.api.browser.release(browser.id) }] : []),
                        { label: 'Close tab', run: () => onClose(id) }
                    ]}
                />
            )}
        </div>
    )
}

function BrowserTabMenu({ at, items, onClose }: { at: { x: number; y: number }; items: Array<{ label: string; run: () => void }>; onClose: () => void }): React.ReactElement {
    const list = useRef<HTMLDivElement>(null)
    useEffect(() => {
        list.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
    }, [])
    const moveFocus = (event: React.KeyboardEvent): void => {
        if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp' && event.key !== 'Home' && event.key !== 'End') return
        event.preventDefault()
        const buttons = Array.from(list.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])
        const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
            : (at + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
        buttons[next]?.focus()
    }
    useEffect(() => {
        const close = (): void => onClose()
        const escape = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            onClose()
        }
        window.addEventListener('mousedown', close)
        window.addEventListener('blur', close)
        window.addEventListener('keydown', escape, true)
        return () => {
            window.removeEventListener('mousedown', close)
            window.removeEventListener('blur', close)
            window.removeEventListener('keydown', escape, true)
        }
    }, [onClose])
    return createPortal(
        <div
            ref={list}
            role="menu"
            data-browser-tab-menu
            className="fixed z-[200] min-w-[180px] rounded-md border border-white/15 bg-[#1b1d24] shadow-2xl py-1 text-xs text-gray-200"
            style={{ left: Math.min(at.x, window.innerWidth - 200), top: Math.min(at.y, window.innerHeight - (items.length * 28 + 12)) }}
            onKeyDown={moveFocus}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={(event) => event.stopPropagation()}
            onDoubleClick={(event) => event.stopPropagation()}
            onContextMenu={(event) => { event.preventDefault(); event.stopPropagation() }}
        >
            {items.map((item) => (
                <button
                    key={item.label}
                    type="button"
                    role="menuitem"
                    className="w-full text-left px-3 py-1.5 hover:bg-white/10 focus:bg-white/10 outline-none"
                    onClick={() => {
                        onClose()
                        item.run()
                    }}
                >
                    {item.label}
                </button>
            ))}
        </div>,
        document.body
    )
}
