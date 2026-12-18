import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import type { BotView } from '../../../../shared/bots'
import type { TerminalSession, Workspace } from '../../../../shared/types'
import { PREVIEW_SIDEBAR_SECTIONS } from '../../../../shared/preview'
import { requestShowChecklist, useChecklists } from '../../hooks/useChecklists'
import { setSessionViewMode } from '../../hooks/useSessionViewMode'
import { botItems, botOwnSession, firstNeedsYouChecklist, needsYouCount, openItemCount, otherHomeSessions, sidebarBots, type BotSessionEntry } from '../../utils/bots'
import { SIDEBAR_BOTS_REQUEST_EVENT, takeSidebarBotsRequest } from '../../utils/sidebarViewRequest'
import { sendChatCommand } from '../ChatView/chatContext'
import { NewBotForm } from '../Bots/NewBotForm'
import { PreviewMark } from '../PreviewMark'
import { SidebarBotMenu } from './SidebarBotMenu'
import { SidebarBotRow } from './SidebarBotRow'

/** The section grows with its rows up to this share of the sidebar, then scrolls inside. */
const MAX_HEIGHT = '40%'
/** A Chat just shown mounts a moment later: its input box is asked for the keys this often, this many times. */
const CHAT_FOCUS_RETRY_MS = 100
const CHAT_FOCUS_TRIES = 30
/** How long Go to Folder marks the bot's row. */
const REVEAL_MS = 1600

function focusChatSoon(sessionId: string, tries = CHAT_FOCUS_TRIES): void {
    window.setTimeout(() => {
        if (sendChatCommand(sessionId, 'focus') || tries <= 1) return
        focusChatSoon(sessionId, tries - 1)
    }, CHAT_FOCUS_RETRY_MS)
}

interface SidebarBotsProps {
    bots: BotView[] | null
    root: string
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
    activeSessionId: string | null
    /** The sessions on screen — the active one and the split panes: a row whose session is among them is marked active. */
    onScreenSessionIds: readonly string[]
    fontSize: number
}

/**
 * The sidebar's Bots section (decision 0027, 2026-12-18): under the workspaces and above the Playground, a row per bot
 * — the row is its session (a press talks to it in Chat, opening it when asleep), its state, an amber count of what
 * waits on the person — and «+ New bot». A bot's home workspace is drawn nowhere among the folders.
 */
export function SidebarBots({ bots, root, workspaces, allWorkspaces, hiddenBots, onHideBots, openRequest, onOpenRequestDone, showWorktrees, onReload, onSelect, onRemoveSession, activeSessionId, onScreenSessionIds, fontSize }: SidebarBotsProps): React.ReactElement {
    const sectionRef = useRef<HTMLDivElement>(null)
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
    const [pending, setPending] = useState<string | null>(null)
    const pressRef = useRef(0)
    const activeRef = useRef(activeSessionId)
    activeRef.current = activeSessionId
    const pendingPress = useRef(0)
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

    const openBot = useCallback(async (name: string) => {
        if (openingRef.current === name) return
        const press = ++pressRef.current
        const activeAtPress = activeRef.current
        openingRef.current = name
        setOpening(name)
        setProblem(null)
        const result = await window.api.openBot(name)
        if (openingRef.current === name) {
            openingRef.current = null
            setOpening(null)
        }
        if (!result.ok) {
            setProblem({ name, text: result.message })
            return
        }
        if (press !== pressRef.current || activeRef.current !== activeAtPress) return
        pendingPress.current = press
        setPending(result.sessionId)
    }, [])

    useEffect(() => {
        if (!pending) return
        if (pendingPress.current !== pressRef.current) {
            setPending(null)
            return
        }
        for (const workspace of allWorkspaces) {
            const session = (workspace.sessions ?? []).find((entry) => entry.id === pending)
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
            sectionRef.current?.querySelector<HTMLElement>(`[data-sidebar-bot="${CSS.escape(name)}"]`)?.scrollIntoView({ block: 'nearest' })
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

    const menuBot = menu ? (bots ?? []).find((bot) => bot.name === menu.name) ?? null : null
    const menuOwn = menuBot ? botOwnSession(menuBot.name, allWorkspaces) : null

    return (
        <div
            ref={sectionRef}
            data-sidebar-bots
            className="border-t border-white/10 flex flex-col flex-shrink-0 overflow-y-auto"
            style={{ maxHeight: MAX_HEIGHT }}
        >
            <div className="px-4 pt-3 pb-3 flex flex-col">
                <div className="text-xs font-semibold text-gray-500 mb-2" data-sidebar-bots-heading>
                    {PREVIEW_SIDEBAR_SECTIONS.has('bots') ? <PreviewMark>BOTS</PreviewMark> : 'BOTS'}
                </div>
                <div className="space-y-0.5 mb-1">
                    {shown.map((bot) => {
                        const ownSession = botOwnSession(bot.name, allWorkspaces)?.session.id ?? null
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
