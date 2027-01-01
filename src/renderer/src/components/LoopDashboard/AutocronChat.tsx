import { useEffect, useMemo, useRef, useState } from 'react'
import { ExternalLink, MessageSquareText } from 'lucide-react'
import { chatPreferencesOf, type ChatPreferences } from '../../../../shared/conversation'
import { chatInUse } from '../../../../shared/quickReplySource'
import { useQuickReplySource } from '../../hooks/useQuickReplySource'
import type { TerminalSession } from '../../../../shared/types'
import { ChatView } from '../ChatView'
import { electronChatTransport } from '../../utils/electronChatTransport'
import { isAgentSession } from '../../utils/agentSession'
import { useLoopPageActive } from './loopPageActive'

/**
 * Loop tab › Autocron › Chat: talk to a session a job opened without leaving the Loop tab.
 *
 * Only the Chat view comes here, never a terminal: a terminal is drawn by one view at a time
 * (TerminalManager.attachView), and the session's own view in the session area has it.
 * The Chat view reads the conversation file and types through the same path the session's Chat
 * uses, so what is sent here shows up there too. While the Loop tab is behind, nothing here is
 * drawn or polled (useLoopPageActive) — like the Board's session panel.
 */

/** How often the panel re-reads whether its session still exists (it can be closed in the sidebar). */
const SESSION_CHECK_MS = 3000

type SessionLookup =
    | { state: 'loading' }
    | { state: 'closed' }
    | { state: 'found'; session: TerminalSession }

async function findSession(sessionId: string): Promise<SessionLookup> {
    const workspaces = await window.api.getWorkspaces()
    for (const workspace of workspaces) {
        const session = workspace.sessions?.find((s) => s.id === sessionId)
        if (session) return { state: 'found', session }
    }
    return { state: 'closed' }
}

function useSession(sessionId: string): SessionLookup {
    const [lookup, setLookup] = useState<SessionLookup>({ state: 'loading' })
    const active = useLoopPageActive()
    useEffect(() => {
        if (!active) return
        let cancelled = false
        setLookup({ state: 'loading' })
        const check = () => {
            findSession(sessionId)
                .then((next) => { if (!cancelled) setLookup(next) })
                .catch(() => {})
        }
        check()
        const timer = window.setInterval(check, SESSION_CHECK_MS)
        return () => {
            cancelled = true
            window.clearInterval(timer)
        }
    }, [sessionId, active])
    return lookup
}

function useChatPreferences(): ChatPreferences | undefined {
    const [preferences, setPreferences] = useState<ChatPreferences | undefined>(undefined)
    const source = useQuickReplySource()
    useEffect(() => {
        let cancelled = false
        window.api.getSettings().then((settings) => {
            if (!cancelled) setPreferences(settings ? chatPreferencesOf(settings) : undefined)
        }).catch(() => {})
        const unsubscribe = window.api.onSettingsChanged?.(({ settings }) => setPreferences(chatPreferencesOf(settings)))
        return () => {
            cancelled = true
            unsubscribe?.()
        }
    }, [])
    return useMemo(() => chatInUse(preferences, source?.list), [preferences, source])
}

function Notice({ text, onOpenInMain }: { text: string; onOpenInMain?: () => void }) {
    return (
        <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center px-6" data-testid="autocron-chat-notice">
            <MessageSquareText size={32} className="text-purple-400/40" />
            <p className="text-xs text-gray-400 max-w-xs">{text}</p>
            {onOpenInMain && (
                <button className="flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-white/10 text-xs text-gray-300 hover:text-white" onClick={onOpenInMain}>
                    <ExternalLink size={12} /> Go to session
                </button>
            )}
        </div>
    )
}

/** The ids of every open session, re-read every SESSION_CHECK_MS; null until the first read. */
export function useOpenSessionIds(): Set<string> | null {
    const [ids, setIds] = useState<Set<string> | null>(null)
    const active = useLoopPageActive()
    useEffect(() => {
        if (!active) return
        let cancelled = false
        const check = () => {
            window.api.getWorkspaces()
                .then((workspaces) => {
                    if (cancelled) return
                    const next = new Set(workspaces.flatMap((w) => (w.sessions ?? []).map((s) => s.id)))
                    // keep the same Set while nothing changed, so the panel does not re-render every tick
                    setIds((prev) => (prev && prev.size === next.size && [...next].every((id) => prev.has(id)) ? prev : next))
                })
                .catch(() => {})
        }
        check()
        const timer = window.setInterval(check, SESSION_CHECK_MS)
        return () => {
            cancelled = true
            window.clearInterval(timer)
        }
    }, [active])
    return ids
}

/** Shows a session (the Loop tab goes behind it); with `terminal`, on its terminal showing that command. */
export type OpenInMain = (sessionId: string, terminal?: { command?: string }) => void

export function AutocronChat({ sessionId, onOpenInMain }: { sessionId: string | null; onOpenInMain: OpenInMain }) {
    const active = useLoopPageActive()
    const shown = useRef({ sessionId, focusOnShow: true })
    const heldBack = useRef(false)
    if (document.activeElement !== document.body) heldBack.current = false
    if (shown.current.sessionId !== sessionId) {
        const writing = document.activeElement?.closest<HTMLTextAreaElement>('[data-testid="autocron-chat"] :is(textarea, input)')?.value
        heldBack.current ||= Boolean(writing)
        shown.current = { sessionId, focusOnShow: !heldBack.current }
    }
    if (!active) {
        heldBack.current = false
        shown.current.focusOnShow = true
    }
    if (!sessionId) return <Notice text="No session to talk to yet — run the job, then pick a run's «Talk here»." />
    // keyed so a different run starts a fresh lookup and a fresh Chat view
    return <SessionChat key={sessionId} sessionId={sessionId} focusOnShow={shown.current.focusOnShow} onOpenInMain={onOpenInMain} />
}

function SessionChat({ sessionId, focusOnShow, onOpenInMain }: { sessionId: string; focusOnShow: boolean; onOpenInMain: OpenInMain }) {
    const lookup = useSession(sessionId)
    const preferences = useChatPreferences()
    const active = useLoopPageActive()

    // behind the sessions: no Chat view (it reads the conversation and listens for changes) — back in front, a fresh one
    if (!active) return null
    if (lookup.state === 'loading') return <Notice text="Looking for the session…" />
    if (lookup.state === 'closed') return <Notice text="This session was closed." />
    if (!isAgentSession(lookup.session)) {
        return <Notice text="Chat isn't available for this session." onOpenInMain={() => onOpenInMain(sessionId)} />
    }

    return (
        <div className="flex flex-col flex-1 min-h-0" data-testid="autocron-chat" data-session-id={sessionId}>
            <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-white/5 shrink-0">
                <span className="text-xs text-gray-300 truncate" data-testid="autocron-chat-name">{lookup.session.name}</span>
                <button className="flex items-center gap-1 text-xs text-purple-300 hover:text-purple-200 shrink-0" onClick={() => onOpenInMain(sessionId)} data-testid="autocron-chat-open-main">
                    <ExternalLink size={11} /> Go to session
                </button>
            </div>
            {/* .chat-view is absolutely positioned (it sits over a terminal in the session area), so it
                needs a positioned box to fill */}
            <div className="relative flex-1 min-h-0 autocron-chat-box">
                <ChatView
                    sessionId={sessionId}
                    focusOnShow={focusOnShow}
                    transport={electronChatTransport}
                    preferences={preferences}
                    // a command only the terminal can show (/config, a bare /model): that session comes in front
                    // on its terminal — the tab has none of its own (see the note at the top)
                    onOpenTerminal={(command) => onOpenInMain(sessionId, { command })}
                    // the same from a thread's child conversation: its own terminal
                    onOpenSessionTerminal={(childId, command) => onOpenInMain(childId, { command })}
                />
            </div>
        </div>
    )
}
