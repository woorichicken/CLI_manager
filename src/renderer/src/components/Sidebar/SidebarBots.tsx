import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import type { BotView } from '../../../../shared/bots'
import { remoteBotKey, type RemoteBotHost } from '../../../../shared/remoteBots'
import { reloadRemoteBots } from '../../hooks/useRemoteBots'
import type { TerminalSession, Workspace } from '../../../../shared/types'
import { PREVIEW_SIDEBAR_SECTIONS } from '../../../../shared/preview'
import { requestShowChecklist, useChecklists } from '../../hooks/useChecklists'
import { setSessionViewMode } from '../../hooks/useSessionViewMode'
import { botItems, botOwnSession, firstNeedsYouChecklist, needsYouCount, openItemCount, otherHomeSessions, sidebarBots, type BotSessionEntry } from '../../utils/bots'
import { SIDEBAR_BOTS_REQUEST_EVENT, takeSidebarBotsRequest } from '../../utils/sidebarViewRequest'
import { sendChatCommand } from '../ChatView/chatContext'
import { noteScreenChoice, screenChoiceCount } from '../../utils/screenChoice'
import { NewBotForm } from '../Bots/NewBotForm'
import { PreviewMark } from '../PreviewMark'
import { SidebarBotMenu } from './SidebarBotMenu'
import { SidebarBotRow } from './SidebarBotRow'
import { SidebarRemoteBotRow } from './SidebarRemoteBotRow'

/** Until dragged the section grows with its rows up to this share of the sidebar, then scrolls inside. */
const MAX_HEIGHT = '40%'
/** Dragged by its top edge (report b72e10db): up to this share of the sidebar, down to its heading and one row. */
const DRAGGED_MAX_SHARE = 0.7
export const BOTS_HEIGHT_KEY = 'sidebar-bots-height'
const KEY_STEP = 16
const ROW_FALLBACK_PX = 36

function savedHeight(): number | null {
    try {
        const value = Number(window.localStorage.getItem(BOTS_HEIGHT_KEY))
        return Number.isFinite(value) && value > 0 ? value : null
    } catch {
        return null
    }
}

function saveHeight(height: number | null): void {
    try {
        if (height === null) window.localStorage.removeItem(BOTS_HEIGHT_KEY)
        else window.localStorage.setItem(BOTS_HEIGHT_KEY, String(Math.round(height)))
    } catch {
        // a blocked storage only loses the height for the next start
    }
}
/** A Chat just shown mounts a moment later: its input box is asked for the keys this often, this many times. */
const CHAT_FOCUS_RETRY_MS = 100
const CHAT_FOCUS_TRIES = 30
/** How long Go to Folder marks the bot's row. */
const REVEAL_MS = 1600

function findSession(workspaces: Workspace[], sessionId: string): BotSessionEntry | null {
    for (const workspace of workspaces) {
        const session = (workspace.sessions ?? []).find((entry) => entry.id === sessionId)
        if (session) return { workspace, session }
    }
    return null
}

function focusChatSoon(sessionId: string, tries = CHAT_FOCUS_TRIES): void {
    window.setTimeout(() => {
        if (sendChatCommand(sessionId, 'focus') || tries <= 1) return
        focusChatSoon(sessionId, tries - 1)
    }, CHAT_FOCUS_RETRY_MS)
}

interface SidebarBotsProps {
    bots: BotView[] | null
    root: string
    /** The bots of the Remote hosts that run CLI Manager (decision 0027, 2026-12-19): rows under this Mac's. */
    remoteHosts: readonly RemoteBotHost[]
    /** The workspaces the sidebar lists (threads and Autocron's background sessions out): the menu's count of a home's other sessions. */
    workspaces: Workspace[]
    /** Every workspace with every session: a bot's own session is found here even when it is hidden or a reply thread. */
    allWorkspaces: Workspace[]
    hiddenBots: readonly string[]
    /** Remove from Sidebar (`hide`), or Show to put rows back — why it was refused, or null. */
    onHideBots: (names: string[], hide: boolean) => Promise<string | null>
    /** Go to Folder on a session of a bot's home: that bot's row opens. */
    openRequest: { name: string } | null
    onOpenRequestDone: () => void
    showWorktrees: boolean
    onReload: () => void
    onSelect: (workspace: Workspace, session: TerminalSession) => void
    /** The sidebar's Delete (asks first while something runs) — the menu's End session. */
    onRemoveSession: (workspaceId: string, sessionId: string) => void
    /** The sessions on screen — the active one and the split panes: a row whose session is among them is marked active. */
    onScreenSessionIds: readonly string[]
    fontSize: number
}

/**
 * The sidebar's Bots section (decision 0027, 2026-12-18): under the workspaces and above the Playground, a row per bot
 * — the row is its session (a press talks to it in Chat, opening it when asleep), its state, an amber count of what
 * waits on the person — and «+ New bot». A bot's home workspace is drawn nowhere among the folders.
 */
export function SidebarBots({ bots, root, remoteHosts, workspaces, allWorkspaces, hiddenBots, onHideBots, openRequest, onOpenRequestDone, showWorktrees, onReload, onSelect, onRemoveSession, onScreenSessionIds, fontSize }: SidebarBotsProps): React.ReactElement {
    const sectionRef = useRef<HTMLDivElement>(null)
    const contentRef = useRef<HTMLDivElement>(null)
    const [height, setHeight] = useState<number | null>(savedHeight)
    const [dragging, setDragging] = useState(false)
    const newButton = useRef<HTMLButtonElement>(null)
    const checklists = useChecklists()
    const items = useMemo(() => botItems(checklists), [checklists])
    const [creating, setCreating] = useState(false)
    const [waking, setWaking] = useState<string | null>(null)
    const [menu, setMenu] = useState<{ name: string; x: number; y: number } | null>(null)
    const [focusName, setFocusName] = useState<string | null>(null)
    const [problem, setProblem] = useState<{ name: string; text: string } | null>(null)
    const [opening, setOpening] = useState<string | null>(null)
    const openingRef = useRef<string | null>(null)
    const [pending, setPending] = useState<{ sessionId: string; choice: number } | null>(null)
    const [revealed, setRevealed] = useState<string | null>(null)
    const revealTimer = useRef<number | null>(null)

    const shown = useMemo(() => sidebarBots(bots ?? [], hiddenBots), [bots, hiddenBots])
    const hiddenHere = (bots ?? []).filter((bot) => hiddenBots.includes(bot.name)).length

    // the session on screen in Chat, the keys in its input box — even one the person last left on the terminal
    const talkIn = useCallback((entry: BotSessionEntry) => {
        setSessionViewMode(entry.session.id, 'chat')
        onSelect(entry.workspace, entry.session)
        focusChatSoon(entry.session.id)
    }, [onSelect])

    // `key` is the row: a bot's name here, `<host id>/<name>` for one on another Mac (the same name can be both)
    const openRow = useCallback(async (key: string, open: () => Promise<{ ok: true; sessionId: string } | { ok: false; message: string }>) => {
        if (openingRef.current === key) return
        noteScreenChoice()
        const choice = screenChoiceCount()
        openingRef.current = key
        setOpening(key)
        setProblem(null)
        const result = await open()
        if (openingRef.current === key) {
            openingRef.current = null
            setOpening(null)
        }
        if (screenChoiceCount() !== choice) return
        if (!result.ok) setProblem({ name: key, text: result.message })
        else setPending({ sessionId: result.sessionId, choice })
    }, [])
    const openBot = useCallback((name: string) => openRow(name, () => window.api.openBot(name)), [openRow])
    // a bot on another Mac: its session here is slice 3b's — shown already, or opened there and waited for by main
    const openRemoteBot = useCallback((host: RemoteBotHost, name: string, sessionId: string | null) => {
        const here = sessionId ? findSession(allWorkspaces, sessionId) : null
        if (here) {
            noteScreenChoice()
            setProblem(null)
            talkIn(here)
            return
        }
        void openRow(remoteBotKey(host.hostId, name), async () => {
            const result = await window.api.openRemoteBot(host.hostId, name)
            reloadRemoteBots()
            return result
        })
    }, [allWorkspaces, openRow, talkIn])

    useEffect(() => {
        if (!pending) return
        if (screenChoiceCount() !== pending.choice) {
            setPending(null)
            return
        }
        for (const workspace of allWorkspaces) {
            const session = (workspace.sessions ?? []).find((entry) => entry.id === pending.sessionId)
            if (!session) continue
            setPending(null)
            talkIn({ workspace, session })
            return
        }
    }, [pending, allWorkspaces, talkIn])

    // Go to Folder on a bot's session: its row comes into view, marked for a moment
    useEffect(() => {
        if (!openRequest) return
        const name = openRequest.name
        onOpenRequestDone()
        setRevealed(name)
        window.requestAnimationFrame(() => {
            sectionRef.current?.querySelector<HTMLElement>(`[data-sidebar-bot="${CSS.escape(name)}"], [data-sidebar-remote-bot="${CSS.escape(name)}"]`)?.scrollIntoView({ block: 'nearest' })
        })
        if (revealTimer.current !== null) window.clearTimeout(revealTimer.current)
        revealTimer.current = window.setTimeout(() => setRevealed((current) => (current === name ? null : current)), REVEAL_MS)
    }, [openRequest, onOpenRequestDone])
    useEffect(() => () => {
        if (revealTimer.current !== null) window.clearTimeout(revealTimer.current)
    }, [])

    // the form opens at the section's foot: bring it into view, Create and Cancel with it
    useEffect(() => {
        if (!creating) return
        sectionRef.current?.querySelector<HTMLElement>('[data-bots-new-create]')?.closest('form')?.scrollIntoView({ block: 'nearest' })
    }, [creating])

    // What's new «Show me» / Settings › Guide: the section scrolls into view
    useEffect(() => {
        const reveal = (): void => {
            if (takeSidebarBotsRequest()) sectionRef.current?.scrollIntoView({ block: 'nearest' })
        }
        reveal()
        window.addEventListener(SIDEBAR_BOTS_REQUEST_EVENT, reveal)
        return () => window.removeEventListener(SIDEBAR_BOTS_REQUEST_EVENT, reveal)
    }, [])

    // a bot just made: its row takes the keys once the list has it
    useEffect(() => {
        if (!focusName || !shown.some((bot) => bot.name === focusName)) return
        const row = sectionRef.current?.querySelector<HTMLElement>(`[data-sidebar-bot="${CSS.escape(focusName)}"] [data-sidebar-bot-row]`)
        row?.focus()
        row?.scrollIntoView({ block: 'nearest' })
        setFocusName(null)
    }, [focusName, shown])

    const limits = (): { min: number; max: number } => {
        const content = contentRef.current
        const heading = content?.querySelector<HTMLElement>('[data-sidebar-bots-heading]')
        const row = content?.querySelector<HTMLElement>('[data-sidebar-bot-row], [data-sidebar-bots-new]')
        const pad = content ? Number.parseFloat(getComputedStyle(content.firstElementChild ?? content).paddingTop) || 0 : 0
        const headingSpace = heading ? heading.getBoundingClientRect().height + (Number.parseFloat(getComputedStyle(heading).marginBottom) || 0) : 0
        const min = Math.ceil(2 * pad + headingSpace + (row?.getBoundingClientRect().height ?? ROW_FALLBACK_PX) + 1)
        const sidebar = sectionRef.current?.parentElement?.clientHeight ?? 0
        return { min, max: Math.max(min, Math.floor(sidebar * DRAGGED_MAX_SHARE)) }
    }
    const resizeTo = (next: number): number => {
        const { min, max } = limits()
        const clamped = Math.round(Math.max(min, Math.min(max, next)))
        setHeight(clamped)
        return clamped
    }
    const shownHeight = (): number => sectionRef.current?.getBoundingClientRect().height ?? 0
    const startDrag = (event: React.PointerEvent<HTMLDivElement>): void => {
        if (event.button !== 0) return
        event.preventDefault()
        const handle = event.currentTarget
        const startY = event.clientY
        const startHeight = shownHeight()
        handle.setPointerCapture(event.pointerId)
        setDragging(true)
        let last: number | null = null
        const move = (moved: PointerEvent): void => { last = resizeTo(startHeight + startY - moved.clientY) }
        const end = (): void => {
            handle.removeEventListener('pointermove', move)
            handle.removeEventListener('pointerup', end)
            handle.removeEventListener('pointercancel', end)
            setDragging(false)
            if (last !== null) saveHeight(last)
        }
        handle.addEventListener('pointermove', move)
        handle.addEventListener('pointerup', end)
        handle.addEventListener('pointercancel', end)
    }
    const resetHeight = (): void => {
        setHeight(null)
        saveHeight(null)
    }
    const resizeByKey = (event: React.KeyboardEvent<HTMLDivElement>): void => {
        const step = event.key === 'ArrowUp' ? KEY_STEP : event.key === 'ArrowDown' ? -KEY_STEP : 0
        let next: number | null = null
        if (event.key === 'Home') next = limits().max
        else if (event.key === 'End') next = limits().min
        else if (step) next = shownHeight() + step
        if (next === null) return
        event.preventDefault()
        event.stopPropagation()
        saveHeight(resizeTo(next))
    }

    const menuBot = menu ? (bots ?? []).find((bot) => bot.name === menu.name) ?? null : null
    const menuOwn = menuBot ? botOwnSession(menuBot, allWorkspaces) : null

    return (
        <div
            ref={sectionRef}
            data-sidebar-bots
            data-resized={height === null ? undefined : 'true'}
            data-dragging={dragging ? 'true' : undefined}
            className="border-t border-white/10 relative flex flex-col flex-shrink-0"
            style={height === null ? { maxHeight: MAX_HEIGHT } : { height, maxHeight: `${DRAGGED_MAX_SHARE * 100}%` }}
        >
            <div
                data-sidebar-bots-resize
                role="separator"
                aria-orientation="horizontal"
                aria-label="Resize the Bots section"
                aria-valuenow={height ?? undefined}
                tabIndex={0}
                title="Drag to resize · double-click to reset"
                onPointerDown={startDrag}
                onDoubleClick={resetHeight}
                onKeyDown={resizeByKey}
                className={`absolute -top-0.5 left-0 right-0 h-1.5 cursor-row-resize z-50 outline-none transition-colors hover:bg-blue-500/50 focus-visible:bg-blue-500/50 ${dragging ? 'bg-blue-500/50' : ''}`}
                style={{ touchAction: 'none' }}
            />
            <div ref={contentRef} data-sidebar-bots-scroll className="flex-1 min-h-0 overflow-y-auto">
            <div className="px-4 pt-3 pb-3 flex flex-col">
                <div className="text-xs font-semibold text-gray-500 mb-2" data-sidebar-bots-heading>
                    {PREVIEW_SIDEBAR_SECTIONS.has('bots') ? <PreviewMark>BOTS</PreviewMark> : 'BOTS'}
                </div>
                <div className="space-y-0.5 mb-1">
                    {shown.map((bot) => {
                        const ownSession = botOwnSession(bot, allWorkspaces)?.session.id ?? null
                        return (
                            <SidebarBotRow
                                key={bot.name}
                                bot={bot}
                                sessionId={ownSession}
                                active={ownSession !== null && onScreenSessionIds.includes(ownSession)}
                                opening={opening === bot.name}
                                revealed={revealed === bot.name}
                                onOpen={() => void openBot(bot.name)}
                                problem={problem?.name === bot.name ? problem.text : null}
                                needsYou={needsYouCount(items, bot.name)}
                                onNeedsYou={() => {
                                    const id = firstNeedsYouChecklist(checklists, bot.name)
                                    if (id) requestShowChecklist(id)
                                }}
                                onContextMenu={(event) => {
                                    event.preventDefault()
                                    event.stopPropagation()
                                    setMenu({ name: bot.name, x: event.clientX, y: event.clientY })
                                }}
                                waking={waking === bot.name}
                                onWakeDone={() => setWaking(null)}
                                fontSize={fontSize}
                            />
                        )
                    })}
                    {remoteHosts.flatMap((host) => host.bots.map((bot) => {
                        const key = remoteBotKey(host.hostId, bot.name)
                        const here = bot.sessionId && findSession(allWorkspaces, bot.sessionId)?.session.remote?.host === host.host ? bot.sessionId : null
                        return (
                            <SidebarRemoteBotRow
                                key={key}
                                host={host}
                                bot={bot}
                                sessionId={here}
                                active={here !== null && onScreenSessionIds.includes(here)}
                                opening={opening === key}
                                revealed={revealed === key}
                                onOpen={() => openRemoteBot(host, bot.name, here)}
                                problem={problem?.name === key ? problem.text : null}
                                fontSize={fontSize}
                            />
                        )
                    }))}
                    {remoteHosts.some((host) => host.apiOff) && (
                        <p className="px-2 text-[10.5px] text-gray-500" data-sidebar-remote-bots-api-off>
                            Bots on other Macs are not read while this Mac&apos;s Control API is off.
                        </p>
                    )}
                    {remoteHosts.filter((host) => !host.apiOff && host.problem && host.bots.length > 0).map((host) => (
                        <p key={`problem-${host.hostId}`} className="px-2 text-[10.5px] text-gray-500 truncate" title={host.problem ?? undefined} data-sidebar-remote-bots-problem={host.hostId}>
                            {host.hostName}: last list shown — {host.problem}
                        </p>
                    ))}
                    {hiddenHere > 0 && (
                        <div className="flex items-center gap-1.5 px-2 py-1 text-[11px] text-gray-500" data-sidebar-bots-hidden={hiddenHere}>
                            <span>{hiddenHere} hidden —</span>
                            <button type="button" data-sidebar-bots-show className="text-gray-300 hover:text-white underline-offset-2 hover:underline" onClick={() => void onHideBots([...hiddenBots], false)}>
                                Show
                            </button>
                        </div>
                    )}
                </div>
                {creating ? (
                    <NewBotForm
                        root={root}
                        taken={(bots ?? []).map((bot) => bot.name)}
                        onDone={(made) => {
                            setCreating(false)
                            if (made) {
                                setFocusName(made)
                                onReload()
                            } else {
                                window.requestAnimationFrame(() => newButton.current?.focus())
                            }
                        }}
                    />
                ) : (
                    <button
                        ref={newButton}
                        type="button"
                        data-sidebar-bots-new
                        onClick={() => setCreating(true)}
                        className="w-full flex items-center gap-2 p-2 rounded hover:bg-white/5 text-sm transition-colors flex-shrink-0"
                    >
                        <Plus size={16} />
                        <span>New bot</span>
                    </button>
                )}
            </div>
            </div>
            {menu && menuBot && (
                <SidebarBotMenu
                    x={menu.x}
                    y={menu.y}
                    bot={menuBot}
                    openItems={openItemCount(items, menuBot.name)}
                    needsYou={needsYouCount(items, menuBot.name)}
                    sessionId={menuOwn?.session.id ?? null}
                    otherSessions={otherHomeSessions(menuBot, workspaces, showWorktrees).length}
                    onClose={() => setMenu(null)}
                    onWake={() => setWaking(menuBot.name)}
                    onEndSession={() => {
                        if (menuOwn) onRemoveSession(menuOwn.workspace.id, menuOwn.session.id)
                    }}
                    onReload={onReload}
                    onRemoveFromSidebar={() => {
                        const name = menuBot.name
                        setProblem(null)
                        void onHideBots([name], true).then((text) => setProblem(text ? { name, text } : null))
                    }}
                />
            )}
        </div>
    )
}
