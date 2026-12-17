import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Bot, Plus, X } from 'lucide-react'
import type { SessionScreenState, TerminalSession, Workspace } from '../../../../shared/types'
import type { ChatPreferences } from '../../../../shared/conversation'
import { useChecklists } from '../../hooks/useChecklists'
import { useAllSessionScreenStatuses } from '../../hooks/useSessionScreenStatus'
import { useBots } from '../../hooks/useBots'
import { usePageTabFocus } from '../../hooks/usePageTabFocus'
import { usePageTabEscape } from '../../hooks/usePageTabEscape'
import { botItems, botSessionId, botState, needsYouRows, openItemCount, upNext } from '../../utils/bots'
import { SessionPeekPanel } from '../SessionPeekPanel'
import { BotNeedsYou } from './BotNeedsYou'
import { BotCard, type BotCardModel } from './BotCard'
import { NewBotForm } from './NewBotForm'

const CARD_MIN_WIDTH_PX = 260

interface BotsPageProps {
    /** In front of the sessions; behind, it stays mounted and reads nothing. */
    active: boolean
    workspaces: Workspace[]
    /** Shows a session (the tab goes to the back) — Open session, ⌘ Click or Enter on a bot's session. */
    onShowSession: (id: string) => void
    onClose: () => void
    onBack: () => void
    fontSize?: number
    chatPreferences?: ChatPreferences
    onRenameSession?: (id: string, name: string) => Promise<boolean>
    onSessionLink?: (uri: string) => void
    /** The session the panel beside the tab shows — ⌘W ends that session while the panel is open (as the Board). */
    onPeekChange?: (sessionId: string | null) => void
}

/**
 * The Bots tab (decision 0027): what every bot asks the person (Needs you), then a card per bot — its session and
 * state, its open items and what comes next, and a way to it or to wake it. A page tab like the Board's: it covers
 * the session area, the terminals stay underneath at their size, and nothing is saved.
 *
 * Items come from the checklists main already sends every window; the bots folder is listed only while the tab is in
 * front; states come from main's status poller, which runs while this tab is open.
 */
export function BotsPage({ active, workspaces, onShowSession, onClose, onBack, fontSize, chatPreferences, onRenameSession, onSessionLink, onPeekChange }: BotsPageProps): React.ReactElement {
    const root = useRef<HTMLDivElement>(null)
    const checklists = useChecklists()
    const { bots, root: botsRoot, reload } = useBots(active)
    const { statuses } = useAllSessionScreenStatuses(active)
    const [creating, setCreating] = useState(false)
    const newButton = useRef<HTMLButtonElement>(null)

    const sessions = useMemo(() => workspaces.flatMap((workspace) => workspace.sessions ?? []), [workspaces])
    const sessionById = useMemo(() => new Map<string, TerminalSession>(sessions.map((session) => [session.id, session])), [sessions])
    const stateOf = useCallback((id: string): SessionScreenState | undefined => statuses.get(id)?.state, [statuses])

    const items = useMemo(() => botItems(checklists), [checklists])
    const needs = useMemo(() => needsYouRows(checklists), [checklists])
    const cards = useMemo<BotCardModel[]>(() => (bots ?? []).map((bot) => {
        const sessionId = botSessionId(bot.name, sessions)
        return {
            name: bot.name,
            home: bot.home,
            sessionId,
            sessionName: sessionId ? sessionById.get(sessionId)?.name ?? null : null,
            state: botState(sessionId, stateOf),
            openItems: openItemCount(items, bot.name),
            needsYou: items.filter((item) => item.bot === bot.name && item.state === 'needs_you').length,
            upNext: upNext(items, bot.name),
            memory: bot.memory ?? null
        }
    }), [bots, sessions, sessionById, stateOf, items])

    // A click on a bot's session opens it beside the tab, ⌘ Click or Enter goes there — the Board's rule (pressAction).
    const [peekId, setPeekId] = useState<string | null>(null)
    const showRef = useRef(onShowSession)
    showRef.current = onShowSession
    const onSession = useCallback((id: string, go: boolean) => {
        if (go) {
            setPeekId(null)
            showRef.current(id)
        } else {
            setPeekId(id)
        }
    }, [])
    const peekSession = peekId ? sessionById.get(peekId) ?? null : null
    const closePeek = useCallback(() => {
        setPeekId((current) => {
            if (current) {
                const id = CSS.escape(current)
                window.requestAnimationFrame(() => {
                    const opener = root.current?.querySelector<HTMLElement>(`[data-bot-card-session="${id}"] [data-bot-card-session-name]`)
                    ;(opener ?? root.current)?.focus()
                })
            }
            return null
        })
    }, [])
    useEffect(() => {
        if (peekId && !peekSession) closePeek()
    }, [peekId, peekSession, closePeek])
    useEffect(() => {
        if (!active) setPeekId(null)
    }, [active])
    const peekRef = useRef(onPeekChange)
    peekRef.current = onPeekChange
    const shownPeekId = active && peekSession ? peekSession.id : null
    useEffect(() => {
        peekRef.current?.(shownPeekId)
    }, [shownPeekId])
    useEffect(() => () => peekRef.current?.(null), [])

    usePageTabFocus(root, active)
    // Esc on the page: the panel first, then back to the session tab (a layer open elsewhere keeps its Esc)
    usePageTabEscape(root, active, () => (peekId ? closePeek() : onBack()))

    return (
        <div
            ref={root}
            tabIndex={-1}
            data-bots-page
            data-active={active ? 'true' : undefined}
            data-bots-peek={peekId ?? undefined}
            aria-hidden={!active}
            className={`absolute inset-0 z-[60] flex flex-col overflow-hidden bg-[#121216] outline-none ${active ? '' : 'invisible pointer-events-none'}`}
        >
            <div className="h-8 px-2 gap-1 flex items-center border-b border-white/10 bg-black/30 shrink-0">
                <div className="flex items-center gap-1.5 min-w-0 flex-1 text-xs">
                    <Bot size={12} className="shrink-0 text-blue-300" />
                    <span className="truncate text-gray-200">Bots</span>
                    {bots && <span className="text-gray-500" data-bots-count>{bots.length}</span>}
                </div>
                <button
                    type="button"
                    ref={newButton}
                    data-bots-new
                    onClick={() => setCreating(true)}
                    disabled={creating}
                    className="h-6 px-2 flex items-center gap-1 rounded text-xs text-gray-300 hover:bg-white/10 disabled:opacity-40"
                >
                    <Plus size={12} /> New bot…
                </button>
                <button onClick={onClose} className="p-1 hover:bg-white/10 rounded transition-colors" title="Close tab" aria-label="Close tab">
                    <X size={12} className="text-gray-400" />
                </button>
            </div>
            <div className="flex-1 min-h-0 session-peek-row">
                <div className="flex-1 min-w-0 min-h-0 overflow-y-auto" data-bots-scroll>
                    <div className="mx-auto max-w-[1100px] p-4 space-y-4">
                        {creating && (
                            <NewBotForm
                                root={botsRoot}
                                taken={(bots ?? []).map((bot) => bot.name)}
                                onDone={(made) => {
                                    setCreating(false)
                                    if (made) reload()
                                    window.requestAnimationFrame(() => newButton.current?.focus())
                                }}
                            />
                        )}
                        <BotNeedsYou rows={needs} />
                        {bots !== null && bots.length === 0 && !creating && (
                            <div data-bots-empty className="p-3 bg-blue-500/10 border border-blue-500/20 rounded">
                                <p className="text-xs text-blue-200">
                                    <strong>Tip:</strong> A bot is a folder with a SOUL.md that says who it is. Give it work as checklist items; it asks you here when it needs you. New bot… makes one in {botsRoot || 'the bots folder'}.
                                </p>
                            </div>
                        )}
                        {cards.length > 0 && (
                            <section data-bots-cards className="grid gap-3" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(min(${CARD_MIN_WIDTH_PX}px, 100%), 1fr))` }}>
                                {cards.map((card) => <BotCard key={card.name} bot={card} onSession={onSession} onReload={reload} />)}
                            </section>
                        )}
                    </div>
                </div>
                {peekSession && active && (
                    <SessionPeekPanel
                        session={peekSession}
                        state={stateOf(peekSession.id) ?? 'idle'}
                        fontSize={fontSize}
                        preferences={chatPreferences}
                        onClose={closePeek}
                        onGoToSession={(id) => onSession(id, true)}
                        onRename={onRenameSession}
                        onSessionLink={onSessionLink}
                    />
                )}
            </div>
        </div>
    )
}
