import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MessageSquareText, SquareTerminal } from 'lucide-react'
import type { ChatPreferences } from '../../../shared/conversation'
import type { SessionScreenState, TerminalSession } from '../../../shared/types'
import type { StyledLine, StyledRun } from '../../../shared/terminalStyle'
import { sameFront, type ShellFront } from '../../../shared/shellLine'
import { ShellLineInput } from './ShellLineInput'
import { ChatView } from './ChatView'
import { ThreadPanel } from './ChatView/ThreadPanel'
import { electronChatTransport } from '../utils/electronChatTransport'
import { isAgentSession } from '../utils/agentSession'
import { showSessionTerminal } from '../utils/showSessionTerminal'
import { lastActivityWords, peekPanelStatus, shellTailLines } from '../utils/sessionPeek'
import { AGO_REFRESH_MS } from '../hooks/useBoardPeeks'
import { RemoteHostMark } from './RemoteHostMark'
import { botSessionTitle } from '../../../shared/bots'
import { useBotFaceOf } from '../hooks/useBotFaces'

/**
 * A session beside the Board or the Map (fb-1203 cd60f1da · b943c54c): clicking a card or a pill opens it here instead
 * of leaving the page. The same card as Chat's reply-thread panel — resize, ✕, Esc — with «Go to session» for the old
 * move. An agent session shows its Chat, which can send too; a shell shows a copy of its last lines, colours kept,
 * drawn as text, over a box that types one line (855de93e): a terminal view here would resize the session's pty while
 * its own view is hidden (Terminal Rendering Invariant 2).
 */

/** How often a shell's last lines are read again while the panel shows them. */
const SHELL_TAIL_REFRESH_MS = 3000
/** After a line is sent its output is read soon, then often for a while. */
const SHELL_ECHO_MS = 120
const SHELL_BUSY_REFRESH_MS = 500
const SHELL_BUSY_FOR_MS = 10_000
/** How near the bottom still counts as reading the newest line. */
const STICK_TO_BOTTOM_PX = 24
/** Faint text (SGR 2), as xterm.js draws it. */
const DIM_OPACITY = 0.5

interface SessionPeekPanelProps {
    fill?: boolean
    session: TerminalSession
    state: SessionScreenState
    /** the session's shell has exited (the page's peek): the header says Exited, not the last state */
    exited?: boolean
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

export function SessionPeekPanel({ fill, session, state, exited = false, forkedAt, lastOutputAt, fontSize, preferences, onClose, onGoToSession, onRename, onSessionLink }: SessionPeekPanelProps): React.ReactElement {
    const agent = isAgentSession(session)
    const bot = useBotFaceOf(session)
    return (
        <ThreadPanel
            session
            fill={fill}
            thread={{ childId: session.id, name: botSessionTitle(session.name, bot), status: peekPanelStatus(state, exited) }}
            onClose={onClose}
            onOpenSession={() => onGoToSession(session.id)}
            onRename={onRename ? (name) => onRename(session.id, name) : undefined}
            icon={agent
                ? <MessageSquareText size={15} aria-hidden="true" data-session-peek-icon="chat" />
                : <SquareTerminal size={15} aria-hidden="true" data-session-peek-icon="terminal" />}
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
                <ShellPanel key={session.id} sessionId={session.id} />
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
 * A shell's last lines as its terminal drew them — colours and marks kept — masked in main as a feedback report is
 * masked, read again every few seconds. Text only, never a terminal on the pty. Drawn only while its page is in front
 * (the page unmounts it behind), so the reading stops with it. Kept at the bottom, where the newest line is, unless
 * the person scrolled up to read.
 */
function ShellPanel({ sessionId }: { sessionId: string }): React.ReactElement {
    const [lines, setLines] = useState<StyledLine[] | null>(null)
    const [front, setFront] = useState<ShellFront | null>(null)
    const atBottom = useRef(true)
    const busyUntil = useRef(0)
    const readSoon = useRef<() => void>(() => undefined)
    useEffect(() => {
        let gone = false
        let timer = 0
        // one read at a time: the next is timed from this one's answer, so a slow read never lands over a newer one
        let reading = false
        let again = false
        const plan = (ms: number): void => {
            window.clearTimeout(timer)
            timer = window.setTimeout(read, ms)
        }
        const read = (): void => {
            if (reading) {
                again = true
                return
            }
            reading = true
            void window.api.shellPeek(sessionId).then(
                (peek) => {
                    if (gone) return
                    setLines(shellTailLines(peek.lines))
                    setFront((old) => (peek.front && old && sameFront(old, peek.front) ? old : peek.front ?? null))
                },
                () => { if (!gone) setLines([]) }
            ).finally(() => {
                reading = false
                if (gone) return
                plan(again ? 0 : Date.now() < busyUntil.current ? SHELL_BUSY_REFRESH_MS : SHELL_TAIL_REFRESH_MS)
                again = false
            })
        }
        readSoon.current = () => {
            busyUntil.current = Date.now() + SHELL_BUSY_FOR_MS
            plan(SHELL_ECHO_MS)
        }
        read()
        return () => {
            gone = true
            window.clearTimeout(timer)
        }
    }, [sessionId])
    const typed = useCallback((): void => {
        // the answer to a line is at the bottom, whatever was being read above
        atBottom.current = true
        readSoon.current()
    }, [])
    return (
        <div className="session-peek-shell">
            <ShellTail sessionId={sessionId} lines={lines} atBottom={atBottom} />
            <ShellLineInput sessionId={sessionId} front={front} onTyped={typed} />
        </div>
    )
}

function ShellTail({ sessionId, lines, atBottom }: { sessionId: string; lines: StyledLine[] | null; atBottom: React.MutableRefObject<boolean> }): React.ReactElement {
    const box = useRef<HTMLDivElement>(null)
    useLayoutEffect(() => {
        const element = box.current
        if (element && atBottom.current) element.scrollTop = element.scrollHeight
    }, [lines])
    const onScroll = (): void => {
        const element = box.current
        if (element) atBottom.current = element.scrollHeight - element.scrollTop - element.clientHeight < STICK_TO_BOTTOM_PX
    }
    return (
        <div
            ref={box}
            className="session-peek-tail"
            data-session-peek-tail={sessionId}
            role="log"
            aria-label="Terminal output"
            onScroll={onScroll}
        >
            {lines === null
                ? <div className="session-peek-tail-note">Reading…</div>
                : lines.length === 0
                    ? <div className="session-peek-tail-note">Nothing printed yet.</div>
                    : lines.map((line, i) => <TailLine key={i} line={line} />)}
        </div>
    )
}

function TailLine({ line }: { line: StyledLine }): React.ReactElement {
    return <div className="session-peek-tail-line">{line.length === 0 ? '\u00a0' : line.map((run, i) => <TailRun key={i} run={run} />)}</div>
}

function TailRun({ run }: { run: StyledRun }): React.ReactElement {
    const plain = !run.fg && !run.bg && !run.bold && !run.italic && !run.dim && !run.underline && !run.strike
    if (plain) return <>{run.text}</>
    const decoration = [run.underline ? 'underline' : '', run.strike ? 'line-through' : ''].filter(Boolean).join(' ')
    return (
        <span
            style={{
                color: run.fg,
                backgroundColor: run.bg,
                fontWeight: run.bold ? 700 : undefined,
                fontStyle: run.italic ? 'italic' : undefined,
                opacity: run.dim ? DIM_OPACITY : undefined,
                textDecoration: decoration || undefined
            }}
        >
            {run.text}
        </span>
    )
}
