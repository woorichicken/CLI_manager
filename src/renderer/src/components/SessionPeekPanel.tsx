import React, { useEffect, useState } from 'react'
import type { ChatPreferences } from '../../../shared/conversation'
import type { SessionScreenState, TerminalSession } from '../../../shared/types'
import { ChatView } from './ChatView'
import { ThreadPanel } from './ChatView/ThreadPanel'
import { electronChatTransport } from '../utils/electronChatTransport'
import { isAgentSession } from '../utils/agentSession'
import { peekPanelStatus, shellTailLines } from '../utils/sessionPeek'

/**
 * A session beside the Board or the Map (fb-1203 cd60f1da · b943c54c): clicking a card or a pill opens it here instead
 * of leaving the page. The same card as Chat's reply-thread panel — resize, ✕, Esc — with «Go to session» for the old
 * move. An agent session shows its Chat, which can send too; a shell shows its last lines and nothing more: a terminal
 * here would resize the session's pty while its own view is hidden (Terminal Rendering Invariant 2).
 */

/** How often a shell's last lines are read again while the panel shows them. */
const SHELL_TAIL_REFRESH_MS = 3000

interface SessionPeekPanelProps {
    session: TerminalSession
    state: SessionScreenState
    /** the page is in front — a page behind reads nothing */
    active: boolean
    fontSize?: number
    preferences?: ChatPreferences
    onClose: () => void
    onGoToSession: (id: string) => void
    onRename?: (id: string, name: string) => Promise<boolean>
    onSessionLink?: (uri: string) => void
}

export function SessionPeekPanel({ session, state, active, fontSize, preferences, onClose, onGoToSession, onRename, onSessionLink }: SessionPeekPanelProps): React.ReactElement {
    const agent = isAgentSession(session)
    return (
        <ThreadPanel
            session
            thread={{ childId: session.id, name: session.name, status: peekPanelStatus(state) }}
            onClose={onClose}
            onOpenSession={() => onGoToSession(session.id)}
            onRename={onRename ? (name) => onRename(session.id, name) : undefined}
        >
            {agent ? (
                <ChatView
                    key={session.id}
                    sessionId={session.id}
                    transport={electronChatTransport}
                    fontSize={fontSize}
                    preferences={preferences}
                    inPanel
                    onSessionLink={onSessionLink}
                    // what only the terminal can show (a picker, /config): go to the session, where it is
                    onOpenTerminal={() => onGoToSession(session.id)}
                />
            ) : (
                <ShellTail key={session.id} sessionId={session.id} active={active} />
            )}
        </ThreadPanel>
    )
}

/** A shell's last lines, masked as a feedback report masks them (secrets, the home folder), read again every few seconds. */
function ShellTail({ sessionId, active }: { sessionId: string; active: boolean }): React.ReactElement {
    const [lines, setLines] = useState<string[] | null>(null)
    useEffect(() => {
        if (!active) return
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
    }, [sessionId, active])
    return (
        <div className="session-peek-tail" data-session-peek-tail={sessionId}>
            <div className="session-peek-tail-note">No chat for this session — its last lines. Go to session to type in it.</div>
            {lines === null ? 'Reading…' : lines.length === 0 ? 'Nothing printed yet.' : lines.join('\n')}
        </div>
    )
}
