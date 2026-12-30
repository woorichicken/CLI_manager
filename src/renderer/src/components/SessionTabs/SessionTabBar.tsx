import React, { useEffect, useImperativeHandle, useLayoutEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { useSessionScreenStatus } from '../../hooks/useSessionScreenStatus'
import { SCREEN_STATUS_COLORS, screenStatusTitle } from '../Sidebar/SessionItem'
import { SessionTabMenu, type SessionTabMenuActions } from './SessionTabMenu'
import { PageTab } from './PageTab'
import type { BrowserTab } from '../../../../shared/browser'
import type { BotFaceInfo } from '../../hooks/useBotFaces'
import { BotFace, botFaceTitle } from '../BotFace'
import { RemoteHostMark } from '../RemoteHostMark'
import { moveInTabRow, splitTabRow, tabRow, type PageTabSlot } from '../../../../shared/sessionTabs'
import { returnFocusToSession } from '../../utils/sessionInputFocus'

export interface SessionTabEntry {
    id: string
    name: string
    /** A bot's session: its picture stands before the name, which is the bot's shown one (`title`). */
    bot?: BotFaceInfo
    title?: string
    /** The workspace name, shown in the tooltip — tabs from different projects can share a name. */
    workspaceName: string
    /** A preview tab: shown in italics, the next session on screen takes its place (Keep Open, a rename or a drag keeps it). */
    preview?: boolean
    /** Runs on another machine (decision 0018): the host shows beside the name. */
    remoteHost?: string
}

export interface SessionTabBarHandle {
    startRename(id: string): boolean
}

interface SessionTabBarProps {
    ref?: React.Ref<SessionTabBarHandle>
    tabs: SessionTabEntry[]
    /** The tab on screen: the active session, or the focused split pane. */
    activeId: string | null
    /** Sessions shown in split view panes — marked so the person sees which tabs are on screen. */
    visibleIds: string[]
    onSelect: (id: string) => void
    onClose: (id: string) => void
    onMove: (id: string, toIndex: number) => void
    /** Right-click menu. Without it a right-click does nothing (no browser menu either). */
    menu?: SessionTabMenuActions
    /** Split view: the header above shrinks to h-6, and the row follows. */
    compact?: boolean
    /** Rename a tab's session in place: right-click › Rename, or a double-click (13968765). */
    onRename?: (id: string, name: string) => Promise<boolean>
    /**
     * App pages that are not sessions (a plugin's panel, decision 0016; the Board, the Map …): after the session tabs,
     * or where the person dragged them (`slot`, fb-1203 d9eeace2).
     */
    pages?: { id: string; title: string; slot?: PageTabSlot; browser?: BrowserTab }[]
    /** The page in front of the sessions — then no session tab is the active one. */
    activePageId?: string | null
    onSelectPage?: (id: string) => void
    onClosePage?: (id: string) => void
    /** A drag moved a page tab, or moved a session tab past one: the page tabs' new order and places. */
    onArrangePages?: (slots: Array<{ id: string; slot?: PageTabSlot }>) => void
    /** A session's tab is being dragged: the session area takes it into split view. */
    onDragTab?: (id: string) => void
}

/**
 * Each tab keeps its name's width (80–200px) and the row scrolls sideways when they do not fit
 * (8cc1128f — shrinking to 80px cut every name to a few letters).
 */
const TAB_WIDTH = 'flex-none min-w-[80px] max-w-[200px]'

/** Every drag from this row. */
const TAB_DRAG_TYPE = 'application/x-climanager-tab'
/** A session's tab too, for split view. Not the type of a sidebar row: the sidebar would take the tab for one of them. */
export const SESSION_TAB_DRAG_TYPE = 'application/x-climanager-session-tab'
/** A rename field ignores a blur this soon after it opened (see TabNameInput). */
export const RENAME_FOCUS_GRACE_MS = 600

/**
 * The tab row under the main header, over the terminals. Each tab keeps its name width (up to
 * 200px); when they do not fit the row scrolls sideways (wheel, trackpad) and the tab on screen is
 * scrolled into view.
 */
export function SessionTabBar({ ref, tabs, activeId, visibleIds, onSelect, onClose, onMove, menu, compact = false, onRename, pages = [], activePageId = null, onSelectPage, onClosePage, onArrangePages, onDragTab }: SessionTabBarProps): React.ReactElement | null {
    const rowRef = useRef<HTMLDivElement>(null)
    const [dropIndex, setDropIndexState] = useState<number | null>(null)
    // The drop reads the ref: dragover and drop can come before a render in between.
    const dropIndexRef = useRef<number | null>(null)
    const setDropIndex = (index: number | null): void => { dropIndexRef.current = index; setDropIndexState(index) }
    const draggingRef = useRef<string | null>(null)
    const [menuAt, setMenuAt] = useState<{ id: string; x: number; y: number } | null>(null)
    const [renamingId, setRenamingId] = useState<string | null>(null)
    useImperativeHandle(ref, () => ({
        startRename(id) {
            if (!onRename || activePageId || !tabs.some((tab) => tab.id === id)) return false
            setRenamingId(id)
            return true
        }
    }), [activePageId, onRename, tabs])
    useLayoutEffect(() => {
        if (!renamingId) return
        rowRef.current?.querySelector(`[data-session-tab="${CSS.escape(renamingId)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    }, [renamingId])
    // a tab closed mid-rename takes its edit with it — reopened later it is a plain tab
    useEffect(() => {
        if (renamingId && !tabs.some((tab) => tab.id === renamingId)) setRenamingId(null)
    }, [renamingId, tabs])

    const showPages = Boolean(onSelectPage && onClosePage)
    // One row, session tabs and page tabs mixed: a page tab sits where it was dragged (fb-1203 d9eeace2)
    const row = tabRow(tabs.map((tab) => tab.id), showPages ? pages : [])
    const rowOrderKey = row.map((entry) => `${entry.kind}:${entry.id}`).join('\0')
    const tabById = new Map(tabs.map((tab) => [tab.id, tab]))
    const pageById = new Map(pages.map((page) => [page.id, page]))

    // The tab on screen stays in view when the row overflows — session tabs and app/plugin page tabs alike (7c7a40a3),
    // also when the window narrows or another tab opens.
    useEffect(() => {
        const container = rowRef.current
        const selector = activePageId
            ? `[data-page-tab="${CSS.escape(activePageId)}"]`
            : activeId
                ? `[data-session-tab="${CSS.escape(activeId)}"]`
                : null
        if (!selector || !container) return
        const reveal = (): void => {
            container.querySelector<HTMLElement>(selector)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
        }
        reveal()
        const observer = new ResizeObserver(reveal)
        observer.observe(container)
        return () => observer.disconnect()
    }, [activeId, activePageId, rowOrderKey])

    const dropAt = (event: React.DragEvent, index: number): void => {
        if (!event.dataTransfer.types.includes(TAB_DRAG_TYPE)) return
        event.preventDefault()
        const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
        setDropIndex(event.clientX < rect.left + rect.width / 2 ? index : index + 1)
    }

    const finishDrop = (event: React.DragEvent): void => {
        const id = draggingRef.current
        const target = dropIndexRef.current
        draggingRef.current = null
        setDropIndex(null)
        if (!id || target === null || !event.dataTransfer.types.includes(TAB_DRAG_TYPE)) return
        event.preventDefault()
        const from = row.findIndex((entry) => entry.id === id)
        if (from < 0) return
        // Dropping after its own place moves it one less, since it leaves its slot first.
        const next = moveInTabRow(row, id, from < target ? target - 1 : target)
        // dropped where it was: nothing moved, so a page tab nobody placed stays unplaced (#261 review)
        if (next.every((entry, at) => entry.id === row[at].id)) {
            if (row[from].kind === 'session') onMove(id, tabs.findIndex((tab) => tab.id === id))
            return
        }
        // a page tab nobody dragged yet stays where pages open (after the session tabs)
        const split = splitTabRow(next, new Set(pages.filter((page) => !page.slot && page.id !== id).map((page) => page.id)))
        if (row[from].kind === 'session') {
            // the session list's own index — the row's index counts the page tabs too
            onMove(id, split.sessionIds.indexOf(id))
        }
        if (split.pages.length > 0 && onArrangePages) onArrangePages(split.pages)
    }

    const startDrag = (event: React.DragEvent, id: string): void => {
        draggingRef.current = id
        // a tab that left the page while dragged never said its drag ended
        setDropIndex(null)
        event.dataTransfer.setData(TAB_DRAG_TYPE, id)
        event.dataTransfer.effectAllowed = 'move'
    }
    const endDrag = (): void => { draggingRef.current = null; setDropIndex(null) }

    return (
        <div
            ref={rowRef}
            data-testid="session-tab-bar"
            role="tablist"
            aria-label="Open sessions"
            className={`${compact ? 'h-6' : 'h-9'} shrink-0 border-b border-white/10 flex items-stretch overflow-x-auto overflow-y-hidden session-tab-bar transition-all`}
            // No scrollbar: it would take height from the row; the wheel and the active-tab reveal still scroll it.
            style={{ scrollbarWidth: 'none' }}
            onWheel={(event) => { if (event.deltaY && !event.deltaX) rowRef.current?.scrollBy({ left: event.deltaY }) }}
            onDragOver={(event) => {
                if (!event.dataTransfer.types.includes(TAB_DRAG_TYPE)) return
                event.preventDefault()
                setDropIndexState(dropIndexRef.current)
            }}
            // over the session area the place marked is there; back in the row the drop goes where it last pointed
            onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropIndexState(null) }}
            onDrop={finishDrop}
        >
            {row.map((entry, index) => {
                const dropBefore = dropIndex === index
                const dropAfter = dropIndex === row.length && index === row.length - 1
                if (entry.kind === 'page') {
                    const page = pageById.get(entry.id)
                    if (!page || !onSelectPage || !onClosePage) return null
                    return (
                        <PageTab
                            key={page.id}
                            id={page.id}
                            title={page.title}
                            browser={page.browser}
                            active={page.id === activePageId}
                            onSelect={onSelectPage}
                            onClose={onClosePage}
                            dropBefore={dropBefore}
                            dropAfter={dropAfter}
                            onDragStart={(event) => startDrag(event, page.id)}
                            onDragOver={(event) => dropAt(event, index)}
                            onDragEnd={endDrag}
                        />
                    )
                }
                const tab = tabById.get(entry.id)
                if (!tab) return null
                return (
                <SessionTab
                    key={tab.id}
                    tab={tab}
                    active={tab.id === activeId}
                    visible={visibleIds.includes(tab.id)}
                    dropBefore={dropBefore}
                    dropAfter={dropAfter}
                    onSelect={onSelect}
                    onClose={onClose}
                    renaming={renamingId === tab.id}
                    onStartRename={onRename ? () => setRenamingId(tab.id) : undefined}
                    onFinishRename={(name) => {
                        setRenamingId(null)
                        const next = name?.trim()
                        if (onRename && next && next !== tab.name) void onRename(tab.id, next)
                    }}
                    onDragStart={(event) => {
                        startDrag(event, tab.id)
                        event.dataTransfer.setData(SESSION_TAB_DRAG_TYPE, tab.id)
                        onDragTab?.(tab.id)
                    }}
                    onDragOver={(event) => dropAt(event, index)}
                    onDragEnd={endDrag}
                    onContextMenu={(event) => {
                        event.preventDefault()
                        if (menu) setMenuAt({ id: tab.id, x: event.clientX, y: event.clientY })
                    }}
                />
                )
            })}
            {/* Tabs take what they need; the rest of the row stays empty. */}
            <div className="flex-1 min-w-4" />
            {menu && menuAt && tabs.some((tab) => tab.id === menuAt.id) && (
                <SessionTabMenu
                    x={menuAt.x}
                    y={menuAt.y}
                    tabId={menuAt.id}
                    tabIds={tabs.map((tab) => tab.id)}
                    actions={menu}
                    onCloseTab={onClose}
                    onRenameTab={onRename ? (id) => setRenamingId(id) : undefined}
                    onClose={() => setMenuAt(null)}
                />
            )}
        </div>
    )
}

interface SessionTabProps {
    tab: SessionTabEntry
    active: boolean
    visible: boolean
    dropBefore: boolean
    dropAfter: boolean
    onSelect: (id: string) => void
    onClose: (id: string) => void
    onDragStart: (event: React.DragEvent) => void
    onDragOver: (event: React.DragEvent) => void
    onDragEnd: () => void
    onContextMenu: (event: React.MouseEvent) => void
    renaming: boolean
    onStartRename?: () => void
    /** the typed name, or null when the edit was cancelled */
    onFinishRename: (name: string | null) => void
}

export function TabNameInput({ name, onFinish, label = 'Session name' }: { name: string; onFinish: (name: string | null) => void; label?: string }): React.ReactElement {
    const field = useRef<HTMLInputElement>(null)
    const done = useRef(false)
    const openedAt = useRef(Date.now())
    useEffect(() => { field.current?.select() }, [])
    const finish = (value: string | null): void => {
        if (done.current) return
        done.current = true
        onFinish(value)
    }
    return (
        <input
            ref={field}
            data-session-tab-rename
            aria-label={label}
            defaultValue={name}
            className="flex-1 min-w-0 select-text bg-black/40 border border-white/20 rounded px-1 text-xs text-white outline-none focus:border-blue-400"
            onClick={(event) => event.stopPropagation()}
            onBlur={(event) => {
    // A double-click's first click shows the session, which then takes the focus (its terminal or chat box):
    // a blur this soon after opening is that, not the person leaving — the field takes the focus back.
                if (Date.now() - openedAt.current < RENAME_FOCUS_GRACE_MS) {
                    const input = event.currentTarget
                    window.setTimeout(() => input.isConnected && input.focus(), 0)
                    return
                }
                finish(event.currentTarget.value)
            }}
            onKeyDown={(event) => {
                if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
                // by keyboard: back to the terminal or Chat box, as the sidebar's rename (2436e3ba)
                if (event.key === 'Enter') { event.preventDefault(); finish(event.currentTarget.value); returnFocusToSession() }
                if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(null); returnFocusToSession() }
            }}
        />
    )
}

function SessionTab({ tab, active, visible, dropBefore, dropAfter, onSelect, onClose, onDragStart, onDragOver, onDragEnd, onContextMenu, renaming, onStartRename, onFinishRename }: SessionTabProps): React.ReactElement {
    const screenStatus = useSessionScreenStatus(tab.id)
    const status = screenStatus.enabled ? screenStatus.status : null
    const dot = status && status.state !== 'idle' && !active ? status : null
    const title = tab.title ?? tab.name
    const tooltip = `${tab.bot && title !== tab.name ? botFaceTitle(tab.bot) : title} — ${tab.workspaceName}`

    return (
        <div
            data-session-tab={tab.id}
            data-active={active ? 'true' : undefined}
            data-visible={visible ? 'true' : undefined}
            data-preview={tab.preview ? 'true' : undefined}
            role="tab"
            aria-selected={active}
            title={tab.preview
                ? `${tooltip}\nPreview tab: the next session you open takes its place. Drag it, rename it or right-click › Keep Open to keep it.`
                : tooltip}
            // while renaming, a drag in the field selects its letters instead of moving the tab
            draggable={!renaming}
            onDragStart={onDragStart}
            onDragOver={onDragOver}
            onDragEnd={onDragEnd}
            onContextMenu={onContextMenu}
            onClick={() => { if (!renaming) onSelect(tab.id) }}
            onDoubleClick={onStartRename ? (event) => { event.preventDefault(); onStartRename() } : undefined}
            // Middle click closes, as in a browser or VS Code.
            onAuxClick={(event) => { if (event.button === 1) { event.preventDefault(); onClose(tab.id) } }}
            onMouseDown={(event) => { if (event.button === 1) event.preventDefault() }}
            className={`group relative no-drag flex items-center gap-1.5 pl-3 pr-1.5 ${TAB_WIDTH} ${renaming ? '' : 'cursor-pointer select-none'} border-r border-white/10 text-xs transition-colors ${
                active
                    ? 'bg-white/10 text-white'
                    : visible
                        ? 'bg-white/[0.04] text-gray-300 hover:bg-white/[0.07]'
                        : 'text-gray-400 hover:bg-white/5 hover:text-gray-200'
            }`}
        >
            {active && <span className="absolute left-0 right-0 top-0 h-0.5 bg-blue-400" aria-hidden />}
            {dropBefore && <span className="absolute left-0 top-1 bottom-1 w-0.5 bg-blue-400" aria-hidden />}
            {dropAfter && <span className="absolute right-0 top-1 bottom-1 w-0.5 bg-blue-400" aria-hidden />}
            {dot && (
                <span
                    data-session-tab-status={dot.state}
                    className={`w-2 h-2 rounded-full shrink-0 ${SCREEN_STATUS_COLORS[dot.state as keyof typeof SCREEN_STATUS_COLORS] ?? ''}`}
                    title={screenStatusTitle(dot)}
                />
            )}
            {tab.bot && <BotFace bot={tab.bot} size={14} fallback={null} />}
            {renaming
                ? <TabNameInput name={tab.name} onFinish={onFinishRename} />
                : <span className={`truncate flex-1 min-w-0 ${tab.preview ? 'italic' : ''}`} data-session-tab-name>{title}</span>}
            {tab.remoteHost && !renaming && <RemoteHostMark host={tab.remoteHost} sessionId={tab.id} iconOnly />}
            <button
                type="button"
                data-session-tab-close={tab.id}
                aria-label={`Close tab ${tab.name}`}
                title="Close tab (the session keeps running)"
                onClick={(event) => { event.stopPropagation(); onClose(tab.id) }}
                className={`p-0.5 rounded hover:bg-white/15 text-gray-400 hover:text-white shrink-0 ${active ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 focus:opacity-100'}`}
            >
                <X size={12} />
            </button>
        </div>
    )
}
