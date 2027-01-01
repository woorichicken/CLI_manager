import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Plus, Settings2 } from 'lucide-react'
import type { BotView } from '../../../../shared/bots'
import { remoteBotKey, type RemoteBotHost } from '../../../../shared/remoteBots'
import { reloadRemoteBots } from '../../hooks/useRemoteBots'
import type { TerminalSession, Workspace } from '../../../../shared/types'
import { useBotsView } from '../../hooks/useBotsView'
import { isAgentSession } from '../../utils/agentSession'
import type { LeadEntry } from '../../utils/sidebarLeads'
import { requestShowChecklist, useChecklists } from '../../hooks/useChecklists'
import { useRemoteBotItems } from '../../hooks/useRemoteBotItems'
import { botItemsOf, type BotItemsPart, type BotItemView } from '../../../../shared/botItems'
import { setSessionViewMode } from '../../hooks/useSessionViewMode'
import { botItems, botOwnSession, isBotListed, needsYouCount, openItemCount, unreadCount, unreadOf, otherHomeSessions, remoteBotState, sidebarBots, type BotSessionEntry } from '../../utils/bots'
import { forgetRefusal, refusedLately, sayOfBot, useWakeDrafts } from '../../utils/wakeDrafts'
import { SIDEBAR_BOTS_REQUEST_EVENT, takeSidebarBotsRequest } from '../../utils/sidebarViewRequest'
import { sendChatCommand } from '../ChatView/chatContext'
import { BOTS_TAB_ID, requestAppPageTab } from '../../hooks/usePluginTabs'
import { requestBotsPage } from '../../utils/botsPageRequest'
import { noteScreenChoice, screenChoiceCount } from '../../utils/screenChoice'
import { NewBotForm } from '../Bots/NewBotForm'
import { BotsScope, SidebarLeads } from './SidebarLeads'
import { SidebarBotItems, type BotAnswer } from './SidebarBotItems'
import { SidebarBotMenu } from './SidebarBotMenu'
import { SidebarBotRow } from './SidebarBotRow'
import { SidebarRemoteBotRow } from './SidebarRemoteBotRow'
import { SidebarRemoteBotMenu } from './SidebarRemoteBotMenu'
import { useBotsSectionHeight } from './useBotsSectionHeight'
import { useFocusedRow } from './useFocusedRow'

/** A Chat just shown mounts a moment later: its input box is asked for the keys this often, this many times. */
const CHAT_FOCUS_RETRY_MS = 100
const CHAT_FOCUS_TRIES = 30
/** How long Go to Folder marks the bot's row. */
const REVEAL_MS = 1600
/** The list closes on a pointerdown outside it; a press on the count that closed it that way does not open it again. */
const TOGGLE_GUARD_MS = 100

/** The items list on screen: a bot of this Mac by name, or one on another Mac by host. */
type ItemsTarget = { key: string; anchor: DOMRect; name: string; host?: RemoteBotHost; /** the pressed count's part; none from the menu's Items… */ part?: BotItemsPart }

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
    leads: LeadEntry[]
    onSessionContextMenu: (event: React.MouseEvent, workspaceId: string, sessionId: string) => void
    bots: BotView[] | null
    root: string
    /** The bots of the Remote hosts that run CLI Manager (decision 0027, 2026-12-19): rows under this Mac's. */
    remoteHosts: readonly RemoteBotHost[]
    /** The workspaces the sidebar lists (threads and Autocron's background sessions out): the menu's count of a home's other sessions. */
    workspaces: Workspace[]
    /** Every workspace with every session: a bot's own session is found here even when it is hidden or a reply thread. */
    allWorkspaces: Workspace[]
    hiddenBots: readonly string[]
    showAsleepBots: boolean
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
 * — the row is its session (a press talks to it in Chat, opening it when asleep), its state, how many questions
 * wait on the person and how much it has to do — and «+ New bot». A bot's home workspace is drawn nowhere among the folders.
 */
export function SidebarBots({ leads = [], onSessionContextMenu, bots, root, remoteHosts, workspaces, allWorkspaces, hiddenBots, showAsleepBots, onHideBots, openRequest, onOpenRequestDone, showWorktrees, onReload, onSelect, onRemoveSession, onScreenSessionIds, fontSize }: SidebarBotsProps): React.ReactElement {
    const { view, select } = useBotsView('sidebar-bots-view')
    const sectionRef = useRef<HTMLDivElement>(null)
    const contentRef = useRef<HTMLDivElement>(null)
    const sizing = useBotsSectionHeight(sectionRef, contentRef)
    const rowsRef = useRef<HTMLDivElement>(null)
    const { focusedRow, expectFocus } = useFocusedRow(rowsRef)
    const [isPointerOver, setPointerOver] = useState(false)
    const listedKeys = useRef<readonly string[]>([])
    const newButton = useRef<HTMLButtonElement>(null)
    const checklists = useChecklists()
    const items = useMemo(() => botItems(checklists), [checklists])
    const [creating, setCreating] = useState(false)
    const [waking, setWaking] = useState<string | null>(null)
    const [menu, setMenu] = useState<{ name: string; x: number; y: number } | null>(null)
    /** Another Mac's bot row's menu: its key `<host id>/<name>`. */
    const [remoteMenu, setRemoteMenu] = useState<{ key: string; x: number; y: number } | null>(null)
    const [focusName, setFocusName] = useState<string | null>(null)
    const [opening, setOpening] = useState<string | null>(null)
    const openingRef = useRef<{ key: string; follow: boolean; choice: number } | null>(null)
    const [pending, setPending] = useState<{ sessionId: string; choice: number } | null>(null)
    const [revealed, setRevealed] = useState<string | null>(null)
    const revealTimer = useRef<number | null>(null)
    const [itemsFor, setItemsFor] = useState<ItemsTarget | null>(null)
    const wakes = useWakeDrafts()
    const [keptUntilAwake, setKeptUntilAwake] = useState<readonly string[]>([])
    const keepUntilAwake = useCallback((key: string) => setKeptUntilAwake((kept) => (kept.includes(key) ? kept : [...kept, key])), [])
    const itemsClosed = useRef<{ key: string; part?: BotItemsPart; at: number; byPointer: boolean } | null>(null)
    const lastPointerDown = useRef(0)
    // registered before the list's own outside-press listener, so a close it makes can tell it came from a press
    useEffect(() => {
        const note = (): void => { lastPointerDown.current = Date.now() }
        window.addEventListener('pointerdown', note, true)
        return () => window.removeEventListener('pointerdown', note, true)
    }, [])
    const remoteItems = useRemoteBotItems(itemsFor?.host ? { hostId: itemsFor.host.hostId, name: itemsFor.name } : null)

    const shown = useMemo(() => sidebarBots(bots ?? [], hiddenBots), [bots, hiddenBots])
    const questions = shown.reduce((sum, bot) => sum + unreadCount(items, bot.name), 0)
        + remoteHosts.reduce((sum, host) => sum + host.bots.reduce((n, bot) =>
            hiddenBots.includes(remoteBotKey(host.hostId, bot.name)) ? n : n + unreadOf(bot), 0), 0)
    const hiddenHere = (bots ?? []).filter((bot) => hiddenBots.includes(bot.name)).length
        + remoteHosts.reduce((count, host) => count + host.bots.filter((bot) => hiddenBots.includes(remoteBotKey(host.hostId, bot.name))).length, 0)

    const isHeld = (key: string): boolean => {
        const wake = wakes.get(key)
        return key === focusedRow || key === opening || key === waking || key === revealed
            || key === menu?.name || key === remoteMenu?.key || key === itemsFor?.key || keptUntilAwake.includes(key)
            || key === focusName || (isPointerOver && listedKeys.current.includes(key))
            || Boolean(wake?.status.waking || refusedLately(wake?.status.message))
    }
    const ownRows = shown.map((bot) => ({ key: bot.name, bot, sessionId: botOwnSession(bot, allWorkspaces)?.session.id ?? null }))
    const remoteRows = remoteHosts.flatMap((host) => host.bots.filter((bot) => !hiddenBots.includes(remoteBotKey(host.hostId, bot.name))).map((bot) => {
        const sessionId = bot.sessionId && findSession(allWorkspaces, bot.sessionId)?.session.remote?.host === host.host ? bot.sessionId : null
        return { key: remoteBotKey(host.hostId, bot.name), host, bot, sessionId, state: remoteBotState(bot, sessionId) }
    }))
    const listedOwn = ownRows.filter(({ key, sessionId }) => isBotListed({ isAsleep: sessionId === null, needsYou: needsYouCount(items, key), isHeld: isHeld(key) }, showAsleepBots))
    const listedRemote = remoteRows.filter(({ key, bot, state }) => isBotListed({ isAsleep: state === 'asleep', needsYou: bot.needsYou, isHeld: isHeld(key) }, showAsleepBots))
    const areAllAsleep = bots !== null && ownRows.length + remoteRows.length > 0 && listedOwn.length + listedRemote.length === 0
    const asleepKeys = [...ownRows.filter(({ sessionId }) => sessionId === null), ...remoteRows.filter(({ state }) => state === 'asleep')].map(({ key }) => key).join('\n')
    useEffect(() => {
        const asleep = asleepKeys.split('\n')
        setKeptUntilAwake((kept) => (kept.every((key) => asleep.includes(key)) ? kept : kept.filter((key) => asleep.includes(key))))
    }, [asleepKeys, keptUntilAwake])
    useEffect(() => { listedKeys.current = [...listedOwn, ...listedRemote].map(({ key }) => key) })
    useEffect(() => {
        const section = sectionRef.current!
        const enter = (): void => setPointerOver(true)
        const leave = (): void => setPointerOver(false)
        section.addEventListener('mouseenter', enter)
        section.addEventListener('mouseleave', leave)
        return () => {
            section.removeEventListener('mouseenter', enter)
            section.removeEventListener('mouseleave', leave)
        }
    }, [])

    // the session on screen in Chat, the keys in its input box — even one the person last left on the terminal
    const talkIn = useCallback((entry: BotSessionEntry) => {
        setSessionViewMode(entry.session.id, 'chat')
        onSelect(entry.workspace, entry.session)
        focusChatSoon(entry.session.id)
    }, [onSelect])

    // `key` is the row: a bot's name here, `<host id>/<name>` for one on another Mac (the same name can be both)
    const openRow = useCallback(async (key: string, open: () => Promise<{ ok: true; sessionId: string } | { ok: false; message: string }>) => {
        noteScreenChoice()
        forgetRefusal(key)
        if (openingRef.current?.key === key) {
            openingRef.current.follow = true
            openingRef.current.choice = screenChoiceCount()
            return
        }
        const request = { key, follow: true, choice: screenChoiceCount() }
        openingRef.current = request
        setOpening(key)
        const result = await open()
        if (openingRef.current !== request) return
        openingRef.current = null
        setOpening(null)
        const { choice } = request
        if (result.ok) keepUntilAwake(key)
        if (!result.ok) sayOfBot(key, { text: result.message, bad: true })
        else if (request.follow && screenChoiceCount() === choice) setPending({ sessionId: result.sessionId, choice })
    }, [keepUntilAwake])
    const openBot = useCallback((name: string) => openRow(name, () => window.api.openBot(name)), [openRow])
    // a bot on another Mac: its session here is slice 3b's — shown already, or opened there and waited for by main
    const openRemoteBot = useCallback((host: RemoteBotHost, name: string, sessionId: string | null) => {
        const here = sessionId ? findSession(allWorkspaces, sessionId) : null
        if (here) {
            noteScreenChoice()
            forgetRefusal(remoteBotKey(host.hostId, name))
            talkIn(here)
            return
        }
        void openRow(remoteBotKey(host.hostId, name), async () => {
            const result = await window.api.openRemoteBot(host.hostId, name)
            reloadRemoteBots()
            return result
        })
    }, [allWorkspaces, openRow, talkIn])

    const toggleItems = useCallback((target: ItemsTarget, pressedAt: number | null = null) => {
        const closed = itemsClosed.current
        itemsClosed.current = null
        if (closed?.byPointer && pressedAt !== null && closed.key === target.key && closed.part === target.part && pressedAt >= closed.at && pressedAt - closed.at < TOGGLE_GUARD_MS) return
        // beside the sidebar, not over its edge: the row's right is the section's inner padding
        const right = Math.max(target.anchor.right, sectionRef.current?.getBoundingClientRect().right ?? 0)
        const anchor = new DOMRect(target.anchor.x, target.anchor.y, right - target.anchor.x, target.anchor.height)
        setItemsFor((current) => (current?.key === target.key && current.part === target.part ? null : { ...target, anchor }))
    }, [])
    const itemsKey = itemsFor?.key
    const closeItems = useCallback(() => {
        if (itemsKey) expectFocus(itemsKey)
        setItemsFor((current) => {
            if (!current) return null
            const at = Date.now()
            itemsClosed.current = { key: current.key, part: current.part, at, byPointer: at - lastPointerDown.current < TOGGLE_GUARD_MS }
            const selector = current.host ? `[data-sidebar-remote-bot="${CSS.escape(current.key)}"]` : `[data-sidebar-bot="${CSS.escape(current.key)}"]`
            window.requestAnimationFrame(() => {
                const at = sectionRef.current
                // the other count was pressed: its list has the keys already
                if (document.querySelector('[data-bot-items]')) return
                const find = (within: string): HTMLElement | null | undefined => at?.querySelector<HTMLElement>(`${selector} ${within}`)
                // answered, the amber count may be gone
                ;(find(`[data-sidebar-bot-items-button="${current.part}"]`) ?? find('[data-sidebar-bot-items-button]') ?? find('[data-sidebar-bot-row]'))?.focus()
            })
            return null
        })
    }, [itemsKey, expectFocus])
    const answerItem: BotAnswer = useCallback(async (item, text, keepsBox) => {
        const target = itemsFor
        if (!target?.host) return window.api.answerChecklistItem(item.checklistId, item.itemId, text, item.ask?.id ?? undefined)
        const result = await window.api.answerRemoteBotItem(target.host.hostId, target.name, item.checklistId, item.itemId, text, item.ask?.id ?? null)
        // answered there, or maybe: what that Mac now says decides — the count too
        if (result.ok || result.unknown) {
            void remoteItems.reload()
            reloadRemoteBots()
        } else if (result.refused) {
            // the new question comes with that reason only, not with «could not reach». One answered elsewhere waits:
            // its box would go with the reason in it
            void remoteItems.reload((list) => keepsBox(list.items))
        }
        return result
    }, [itemsFor, remoteItems])
    const markRemoteRead = useCallback(async (hostId: string, item: BotItemView, read: boolean) => {
        const result = await window.api.markRemoteBotQuestionRead(hostId, item.checklistId, item.itemId, read, item.ask?.id ?? null)
        reloadRemoteBots()
        // also when it was refused or no answer came: what that Mac says now is what counts
        const shown = remoteItems.reload()
        if (result.ok) await shown
        return result
    }, [remoteItems])
    const rowAnchor = (selector: string): DOMRect | null => sectionRef.current?.querySelector<HTMLElement>(`${selector} [data-sidebar-bot-row]`)?.getBoundingClientRect() ?? null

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
        select('bots')
        const name = openRequest.name
        onOpenRequestDone()
        setRevealed(name)
        window.requestAnimationFrame(() => {
            sectionRef.current?.querySelector<HTMLElement>(`[data-sidebar-bot="${CSS.escape(name)}"], [data-sidebar-remote-bot="${CSS.escape(name)}"]`)?.scrollIntoView({ block: 'nearest' })
        })
        if (revealTimer.current !== null) window.clearTimeout(revealTimer.current)
        revealTimer.current = window.setTimeout(() => setRevealed((current) => (current === name ? null : current)), REVEAL_MS)
    }, [openRequest, onOpenRequestDone, select])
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
            if (!takeSidebarBotsRequest()) return
            select('bots')
            sectionRef.current?.scrollIntoView({ block: 'nearest' })
            contentRef.current?.scrollTo(0, 0)
        }
        reveal()
        window.addEventListener(SIDEBAR_BOTS_REQUEST_EVENT, reveal)
        return () => window.removeEventListener(SIDEBAR_BOTS_REQUEST_EVENT, reveal)
    }, [select])

    // a bot just made: its row takes the keys once the list has it
    useEffect(() => {
        if (!focusName || !shown.some((bot) => bot.name === focusName)) return
        const row = sectionRef.current?.querySelector<HTMLElement>(`[data-sidebar-bot="${CSS.escape(focusName)}"] [data-sidebar-bot-row]`)
        row?.focus()
        row?.scrollIntoView({ block: 'nearest' })
        keepUntilAwake(focusName)
        setFocusName(null)
    }, [focusName, shown, keepUntilAwake])

    const menuBot = menu ? (bots ?? []).find((bot) => bot.name === menu.name) ?? null : null
    const remoteMenuTarget = useMemo(() => {
        if (!remoteMenu) return null
        for (const host of remoteHosts) {
            const bot = host.bots.find((entry) => remoteBotKey(host.hostId, entry.name) === remoteMenu.key)
            if (!bot) continue
            const here = bot.sessionId && findSession(allWorkspaces, bot.sessionId)?.session.remote?.host === host.host ? bot.sessionId : null
            return { host, bot, here }
        }
        return null
    }, [remoteMenu, remoteHosts, allWorkspaces])
    const menuOwn = menuBot ? botOwnSession(menuBot, allWorkspaces) : null

    return (
        <div
            ref={sectionRef}
            data-sidebar-bots
            data-resized={sizing.resized ? 'true' : undefined}
            data-dragging={sizing.dragging ? 'true' : undefined}
            className="border-t border-white/10 relative flex flex-col"
            style={sizing.style}
        >
            <div
                data-sidebar-bots-resize
                {...sizing.handleProps}
                aria-label="Resize the Bots section"
                tabIndex={0}
                title="Drag to resize · double-click to reset"
                className={`absolute -top-0.5 left-0 right-0 h-1.5 cursor-row-resize z-50 outline-none transition-colors hover:bg-blue-500/50 focus-visible:bg-blue-500/50 ${sizing.dragging ? 'bg-blue-500/50' : ''}`}
                style={{ touchAction: 'none' }}
            />
            <div ref={contentRef} data-sidebar-bots-scroll className="flex-1 min-h-0 overflow-y-auto [scrollbar-gutter:stable]">
            <div className="px-4 pt-3 pb-3 flex flex-col">
                <div className="-mx-4 [container-type:inline-size]">
                <div className="flex flex-wrap items-center gap-1 mb-2 pl-4 pr-5 [@container(max-width:94px)]:px-0" data-sidebar-bots-heading>
                    <BotsScope view={view} leads={leads} questions={questions} select={(next, event) => {
                        if (view === next) return
                        if (openingRef.current) openingRef.current.follow = false
                        setPending(null)
                        setMenu(null)
                        setRemoteMenu(null)
                        setItemsFor(null)
                        select(next, event)
                    }} />
                    {view !== 'bots' ? <span className="ml-auto h-[13px] w-[19px] shrink-0" /> : <button
                        type="button"
                        data-sidebar-bots-settings
                        title="Bot settings"
                        aria-label="Bot settings"
                        onClick={() => requestAppPageTab(BOTS_TAB_ID, 'Bots')}
                        className="ml-auto shrink-0 p-[3px] -my-[3px] rounded text-gray-500 hover:text-gray-200 hover:bg-white/10"
                    >
                        <Settings2 size={13} aria-hidden="true" />
                    </button>}
                </div>
                </div>
                {view === 'leads' && (
                    <SidebarLeads leads={leads} onScreen={onScreenSessionIds} onMenu={onSessionContextMenu} fontSize={fontSize}
                        onOpen={entry => {
                            noteScreenChoice()
                            if (isAgentSession(entry.session)) talkIn(entry)
                            else onSelect(entry.workspace, entry.session)
                        }} />
                )}
                <div ref={rowsRef} className="space-y-0.5 mb-1" hidden={view !== 'bots'}>
                    {listedOwn.map(({ bot, sessionId }) => {
                        return (
                            <SidebarBotRow
                                key={bot.name}
                                bot={bot}
                                sessionId={sessionId}
                                active={sessionId !== null && onScreenSessionIds.includes(sessionId)}
                                onWoken={() => keepUntilAwake(bot.name)}
                                opening={opening === bot.name}
                                revealed={revealed === bot.name}
                                onOpen={() => void openBot(bot.name)}
                                needsYou={needsYouCount(items, bot.name)}
                                unread={unreadCount(items, bot.name)}
                                openItems={openItemCount(items, bot.name)}
                                itemsOpen={itemsFor?.key === bot.name && (itemsFor.part ?? true)}
                                onItems={(part, anchor, pressedAt) => toggleItems({ key: bot.name, anchor, name: bot.name, part }, pressedAt)}
                                onSettings={() => requestBotsPage({ name: bot.name })}
                                onContextMenu={(event) => {
                                    event.preventDefault()
                                    event.stopPropagation()
                                    setRemoteMenu(null)
                                    setMenu({ name: bot.name, x: event.clientX, y: event.clientY })
                                }}
                                waking={waking === bot.name}
                                onWakeDone={() => setWaking(null)}
                                fontSize={fontSize}
                            />
                        )
                    })}
                    {listedRemote.map(({ key, host, bot, sessionId: here, state }) => {
                        return (
                            <SidebarRemoteBotRow
                                key={key}
                                host={host}
                                bot={bot}
                                sessionId={here}
                                state={state}
                                onWoken={() => keepUntilAwake(key)}
                                active={here !== null && onScreenSessionIds.includes(here)}
                                opening={opening === key}
                                revealed={revealed === key}
                                onOpen={() => openRemoteBot(host, bot.name, here)}
                                itemsOpen={itemsFor?.key === key && (itemsFor.part ?? true)}
                                onItems={(part, anchor, pressedAt) => toggleItems({ key, anchor, name: bot.name, host, part }, pressedAt)}
                                onSettings={() => requestBotsPage({ name: bot.name, hostId: host.hostId })}
                                fontSize={fontSize}
                                onContextMenu={(event) => {
                                    event.preventDefault()
                                    event.stopPropagation()
                                    setMenu(null)
                                    setRemoteMenu({ key, x: event.clientX, y: event.clientY })
                                }}
                                waking={waking === key}
                                onWakeDone={() => setWaking(null)}
                            />
                        )
                    })}
                    {areAllAsleep && (
                        <p className="px-2 py-1 text-ds-meta text-gray-500" data-sidebar-bots-all-asleep>
                            <span className="block text-gray-400">All bots here are asleep.</span>{' '}
                            <span className="block">Settings › Sidebar › Show bots that are asleep</span>
                        </p>
                    )}
                    {remoteHosts.some((host) => host.apiOff) && (
                        <p className="px-2 text-ds-meta text-gray-500" data-sidebar-remote-bots-api-off>
                            Bots on other Macs are not read while this Mac&apos;s Control API is off.
                        </p>
                    )}
                    {remoteHosts.filter((host) => !host.apiOff && host.problem && host.bots.length > 0).map((host) => (
                        <p key={`problem-${host.hostId}`} className="px-2 text-ds-meta text-gray-500 truncate" title={host.problem ?? undefined} data-sidebar-remote-bots-problem={host.hostId}>
                            {host.hostName}: {host.bots.some((bot) => bot.copy) ? 'known from copies here' : 'last list shown'} — {host.problem}
                        </p>
                    ))}
                    {hiddenHere > 0 && (
                        <div className="flex items-center gap-1.5 px-2 py-1 text-ds-meta text-gray-500" data-sidebar-bots-hidden={hiddenHere}>
                            <span>{hiddenHere} removed —</span>
                            <button type="button" data-sidebar-bots-show className="text-gray-300 hover:text-white underline-offset-2 hover:underline" onClick={() => void onHideBots([...hiddenBots], false)}>
                                Show
                            </button>
                        </div>
                    )}
                </div>
                <div hidden={view !== 'bots'}>
                {creating ? (
                    <NewBotForm
                        root={root}
                        taken={(bots ?? []).map((bot) => bot.name)}
                        onDone={(made) => {
                            setCreating(false)
                            if (made) {
                                select('bots')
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
                        className="w-full flex items-center gap-2 p-2 rounded hover:bg-white/5 text-ds-label transition-colors flex-shrink-0"
                    >
                        <Plus size={16} />
                        <span>New bot</span>
                    </button>
                )}
                </div>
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
                    onShowItems={() => {
                        const anchor = rowAnchor(`[data-sidebar-bot="${CSS.escape(menuBot.name)}"]`)
                        if (anchor) toggleItems({ key: menuBot.name, anchor, name: menuBot.name })
                    }}
                    onEndSession={() => {
                        if (menuOwn) onRemoveSession(menuOwn.workspace.id, menuOwn.session.id)
                    }}
                    onReload={onReload}
                    onRemoveFromSidebar={() => {
                        const name = menuBot.name
                        void onHideBots([name], true).then((text) => text && sayOfBot(name, { text, bad: true }))
                    }}
                />
            )}
            {remoteMenu && remoteMenuTarget && (
                <SidebarRemoteBotMenu
                    x={remoteMenu.x}
                    y={remoteMenu.y}
                    host={remoteMenuTarget.host}
                    bot={remoteMenuTarget.bot}
                    sessionId={remoteMenuTarget.here}
                    onClose={() => setRemoteMenu(null)}
                    onShowItems={() => {
                        const { host, bot } = remoteMenuTarget
                        const anchor = rowAnchor(`[data-sidebar-remote-bot="${CSS.escape(remoteMenu.key)}"]`)
                        if (anchor) toggleItems({ key: remoteMenu.key, anchor, name: bot.name, host })
                    }}
                    onWake={() => setWaking(remoteMenu.key)}
                    onGoToSession={() => openRemoteBot(remoteMenuTarget.host, remoteMenuTarget.bot.name, remoteMenuTarget.here)}
                    onRemoveFromSidebar={() => {
                        const key = remoteMenu.key
                        void onHideBots([key], true).then((text) => text && sayOfBot(key, { text, bad: true }))
                    }}
                />
            )}
            {itemsFor && (
                <SidebarBotItems
                    key={`${itemsFor.key} ${itemsFor.part ?? ''}`}
                    anchor={itemsFor.anchor}
                    openedAt={itemsFor.part}
                    bot={itemsFor.name}
                    host={itemsFor.host ? { hostId: itemsFor.host.hostId, host: itemsFor.host.host, hostName: itemsFor.host.hostName } : undefined}
                    items={itemsFor.host ? remoteItems.list?.items ?? (remoteItems.list?.problem ? [] : null) : botItemsOf(checklists, itemsFor.name)}
                    problem={itemsFor.host ? remoteItems.list?.problem ?? null : null}
                    onAnswer={answerItem}
                    onRead={itemsFor.host ? (item, read) => markRemoteRead(itemsFor.host!.hostId, item, read) : undefined}
                    onOpenChecklist={itemsFor.host ? undefined : (checklistId) => {
                        closeItems()
                        requestShowChecklist(checklistId)
                    }}
                    onClose={closeItems}
                />
            )}
        </div>
    )
}
