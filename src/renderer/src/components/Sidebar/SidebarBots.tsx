import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import type { BotView } from '../../../../shared/bots'
import type { TerminalSession, Workspace } from '../../../../shared/types'
import { PREVIEW_SIDEBAR_SECTIONS } from '../../../../shared/preview'
import { requestShowChecklist, useChecklists } from '../../hooks/useChecklists'
import { botItems, botRowSessions, botSessionId, firstNeedsYouChecklist, needsYouCount, openItemCount, sidebarBots } from '../../utils/bots'
import { SIDEBAR_BOTS_REQUEST_EVENT, takeSidebarBotsRequest } from '../../utils/sidebarViewRequest'
import { NewBotForm } from '../Bots/NewBotForm'
import { PreviewMark } from '../PreviewMark'
import { SidebarBotMenu } from './SidebarBotMenu'
import { SidebarBotRow, type BotSessionRowProps } from './SidebarBotRow'

const EXPANDED_KEY = 'sidebar-bots-expanded'
/** The section grows with its rows up to this share of the sidebar, then scrolls inside. */
const MAX_HEIGHT = '40%'

function readExpanded(): string[] {
    try {
        const saved: unknown = JSON.parse(localStorage.getItem(EXPANDED_KEY) ?? '[]')
        return Array.isArray(saved) ? saved.filter((name): name is string => typeof name === 'string') : []
    } catch {
        return []
    }
}

interface SidebarBotsProps {
    bots: BotView[] | null
    root: string
    /** The workspaces the sidebar lists (threads and Autocron's background sessions out). */
    workspaces: Workspace[]
    hiddenBots: readonly string[]
    /** Remove from Sidebar (`hide`), or Show to put rows back — why it was refused, or null. */
    onHideBots: (names: string[], hide: boolean) => Promise<string | null>
    /** Go to Folder on a session of a bot's home: that bot's row opens. */
    openRequest: { name: string } | null
    onOpenRequestDone: () => void
    showWorktrees: boolean
    onReload: () => void
    onSelect: (workspace: Workspace, session: TerminalSession) => void
    fontSize: number
    rowProps: BotSessionRowProps
}

/**
 * The sidebar's Bots section (decision 0027, 2026-12-18): under the workspaces and above the Playground, a row per bot
 * — its sessions under it, its state, an amber count of what waits on the person — and «+ New bot». A bot's home
 * workspace is drawn here only, not among the folders.
 */
export function SidebarBots({ bots, root, workspaces, hiddenBots, onHideBots, openRequest, onOpenRequestDone, showWorktrees, onReload, onSelect, fontSize, rowProps }: SidebarBotsProps): React.ReactElement {
    const sectionRef = useRef<HTMLDivElement>(null)
    const newButton = useRef<HTMLButtonElement>(null)
    const checklists = useChecklists()
    const items = useMemo(() => botItems(checklists), [checklists])
    const [expanded, setExpanded] = useState<string[]>(readExpanded)
    const [creating, setCreating] = useState(false)
    const [waking, setWaking] = useState<string | null>(null)
    const [menu, setMenu] = useState<{ name: string; x: number; y: number } | null>(null)
    const [focusName, setFocusName] = useState<string | null>(null)
    const [problem, setProblem] = useState<{ name: string; text: string } | null>(null)

    const shown = useMemo(() => sidebarBots(bots ?? [], hiddenBots), [bots, hiddenBots])
    const hiddenHere = (bots ?? []).filter((bot) => hiddenBots.includes(bot.name)).length
    const sessions = useMemo(() => workspaces.flatMap((workspace) => workspace.sessions ?? []), [workspaces])

    const setOpen = useCallback((name: string, open: boolean) => {
        setExpanded((current) => {
            const next = open ? [...current.filter((entry) => entry !== name), name] : current.filter((entry) => entry !== name)
            try {
                localStorage.setItem(EXPANDED_KEY, JSON.stringify(next))
            } catch {
                // private storage off: kept for this run only
            }
            return next
        })
    }, [])

    useEffect(() => {
        if (!openRequest) return
        setOpen(openRequest.name, true)
        onOpenRequestDone()
    }, [openRequest, setOpen, onOpenRequestDone])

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
    const goToSession = (id: string): void => {
        const workspace = workspaces.find((w) => (w.sessions ?? []).some((session) => session.id === id))
        const session = workspace?.sessions.find((entry) => entry.id === id)
        if (workspace && session) onSelect(workspace, session)
    }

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
                        const ownSession = botSessionId(bot.name, sessions)
                        return (
                            <SidebarBotRow
                                key={bot.name}
                                bot={bot}
                                expanded={expanded.includes(bot.name)}
                                onToggle={() => setOpen(bot.name, !expanded.includes(bot.name))}
                                sessionId={ownSession}
                                sessions={expanded.includes(bot.name) ? botRowSessions(bot, workspaces, showWorktrees) : []}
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
                                rowProps={rowProps}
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
                    sessionId={botSessionId(menuBot.name, sessions)}
                    onClose={() => setMenu(null)}
                    onWake={() => {
                        setOpen(menuBot.name, true)
                        setWaking(menuBot.name)
                    }}
                    onGoToSession={goToSession}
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
