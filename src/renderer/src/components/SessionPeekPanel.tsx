import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { ChatPreferences } from '../../../shared/conversation'
import type { SessionScreenState, TerminalSession } from '../../../shared/types'
import { ChatView } from './ChatView'
import { ThreadPanel } from './ChatView/ThreadPanel'
import { electronChatTransport } from '../utils/electronChatTransport'
import { isAgentSession } from '../utils/agentSession'
import { showSessionTerminal } from '../utils/showSessionTerminal'
import { lastActivityWords, peekPanelStatus, shellTailLines } from '../utils/sessionPeek'
import { AGO_REFRESH_MS } from '../hooks/useBoardPeeks'
import { RemoteHostMark } from './RemoteHostMark'

/**
 * A session beside the Board or the Map (fb-1203 cd60f1da · b943c54c): clicking a card or a pill opens it here instead
 * of leaving the page. The same card as Chat's reply-thread panel — resize, ✕, Esc — with «Go to session» for the old
 * move. An agent session shows its Chat, which can send too; a shell shows its last lines and nothing more: a terminal
 * here would resize the session's pty while its own view is hidden (Terminal Rendering Invariant 2).
 */

/** How often a shell's last lines are read again while the panel shows them. */
const SHELL_TAIL_REFRESH_MS = 3000
/** How near the bottom still counts as reading the newest line. */
const STICK_TO_BOTTOM_PX = 24

interface SessionPeekPanelProps {
    session: TerminalSession
    state: SessionScreenState
    /**
     * A reply thread's fork time (its `opened` relation's `at`): its Chat shows only what came after the fork, as the
     * thread panel does — the forked conversation copies the parent's (#262 review 10). The Map can reach threads.
     */
    forkedAt?: number
    /**
     * When the session last printed (its peek's `lastOutputAt`), from the page's own peeks — the Board reads every
     * card's, the Map the hovered pill's and the panel's — so the panel asks main for nothing more (#295 review 2).
     */
    lastOutputAt?: number
    fontSize?: number
    preferences?: ChatPreferences
    onClose: () => void
    onGoToSession: (id: string) => void
    onRename?: (id: string, name: string) => Promise<boolean>
    onSessionLink?: (uri: string) => void
}

export function SessionPeekPanel({ session, state, forkedAt, lastOutputAt, fontSize, preferences, onClose, onGoToSession, onRename, onSessionLink }: SessionPeekPanelProps): React.ReactElement {
    const agent = isAgentSession(session)
    return (
        <ThreadPanel
            session
            thread={{ childId: session.id, name: session.name, status: peekPanelStatus(state) }}
            onClose={onClose}
            onOpenSession={() => onGoToSession(session.id)}
            onRename={onRename ? (name) => onRename(session.id, name) : undefined}
            // where it runs, as its sidebar row says (fb-1205 2081d033)
            titleExtra={session.remote ? <RemoteHostMark host={session.remote.host} sessionId={session.id} cwd={session.remote.cwd} compact /> : undefined}
            statusExtra={<LastActivity sessionId={session.id} lastOutputAt={lastOutputAt} />}
        >
            {agent ? (
                <ChatView
                    key={session.id}
                    sessionId={session.id}
                    transport={electronChatTransport}
                    fontSize={fontSize}
                    preferences={preferences}
                    inPanel
                    forkedAt={forkedAt}
                    isThread={forkedAt !== undefined}
                    onSessionLink={onSessionLink}
                    // what only the terminal can show (a picker, /config): its terminal, with Back to Chat, on screen —
                    // as the session's own Chat does (#262 review 3)
                    onOpenTerminal={(command) => {
                        showSessionTerminal(session.id, command)
                        onGoToSession(session.id)
                    }}
                />
            ) : (
                <ShellTail key={session.id} sessionId={session.id} />
            )}
        </ThreadPanel>
    )
}

/**
 * «· 12m ago» after the status words (fb-1205 ddb24d92): when the session last printed — the Board card's time, from
 * the page's peeks. A shell too: it has no turn foot to say when.
 */
function LastActivity({ sessionId, lastOutputAt }: { sessionId: string; lastOutputAt: number | undefined }): React.ReactElement | null {
    // a quiet session's peek brings nothing new and does not render: its «2m ago» needs this clock
    const [, setClock] = useState(0)
    useEffect(() => {
        const timer = window.setInterval(() => setClock(tick => tick + 1), AGO_REFRESH_MS)
        return () => window.clearInterval(timer)
    }, [])
    const words = lastActivityWords(lastOutputAt, Date.now())
    if (!words || lastOutputAt === undefined) return null
    return (
        <span data-session-peek-activity={sessionId} title={`Last output ${new Date(lastOutputAt).toLocaleString()}`}>
            <span aria-hidden="true">· </span>{words}
        </span>
    )
}

/**
 * A shell's last lines, masked as a feedback report masks them (secrets, the home folder), read again every few seconds.
 * Drawn only while its page is in front (the page unmounts it behind), so the reading stops with it. Kept at the bottom,
 * where the newest line is, unless the person scrolled up to read (#262 review 7).
 */
function ShellTail({ sessionId }: { sessionId: string }): React.ReactElement {
    const [lines, setLines] = useState<string[] | null>(null)
    const box = useRef<HTMLDivElement>(null)
    const atBottom = useRef(true)
    useEffect(() => {
        let gone = false
        const read = (): void => {
            void window.api.feedbackTerminalContext(sessionId).then(
                (context) => { if (!gone) setLines(shellTailLines(context.terminal?.recentLines ?? [])) },
                () => { if (!gone) setLines([]) }
            )
        }
        read()
        const timer = window.setInterval(read, SHELL_TAIL_REFRESH_MS)
        return () => {
            gone = true
            window.clearInterval(timer)
        }
    }, [sessionId])
    useLayoutEffect(() => {
        const element = box.current
        if (element && atBottom.current) element.scrollTop = element.scrollHeight
    }, [lines])
    const onScroll = (): void => {
        const element = box.current
        if (element) atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < STICK_TO_BOTTOM_PX
    }
    return (
        <div ref={box} className="session-peek-tail" data-session-peek-tail={sessionId} onScroll={onScroll}>
            <div className="session-peek-tail-note">No chat for this session — its last lines. Go to session to type in it.</div>
            {lines === null ? 'Reading…' : lines.length === 0 ? 'Nothing printed yet.' : lines.join('\n')}
        </div>
    )
}
