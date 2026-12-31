import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { Bot, MessageSquareText, Pin, TerminalSquare } from 'lucide-react'
import type { PhoneSession } from '../../../shared/phone'
import { SESSION_ROLE_ICONS } from '../components/Sidebar/SessionRoleIcon'
import { createLongPress } from './longPress'
import { PhoneRenameBar } from './PhoneRenameBar'
import { PhoneBotFace } from './PhoneBotFace'

/**
 * One session in the phone's list. A tap opens it; a press held on it (or a right-click on a wide
 * screen) renames it in place — the Mac sidebar's ⋯ → Rename, on a phone (ebf8dec6). Only for a
 * device that may type: a view-only phone's press does nothing. No delete, on purpose.
 */

const STATE_TEXT: Partial<Record<PhoneSession['state'], string>> = {
    working: 'Working…',
    error: 'Turn failed',
    // the Mac sidebar's green dot says the same
    done: 'Finished — not viewed yet',
    stopped: 'Not running',
    exited: 'Exited'
}

/**
 * The finger that held a row lifts over the editor that replaced it: the browser's tap after it
 * (touchend → mousedown → click) would take the focus off the name box or hit ✓/✕. Cancel that
 * lift's touchend (no mouse events follow it), and eat a mousedown/click that comes anyway — until
 * a moment after the lift, however long the finger was held.
 */
const AFTER_LIFT_MS = 600
const AT_MOST_MS = 15_000

function swallowPressEnd(): void {
    let timer = 0
    const block = (event: Event): void => {
        event.preventDefault()
        event.stopPropagation()
        if (event.type === 'click') done()
    }
    const lifted = (event: Event): void => {
        if (event.type === 'touchend' && event.cancelable) event.preventDefault()
        window.clearTimeout(timer)
        timer = window.setTimeout(done, AFTER_LIFT_MS)
    }
    const done = (): void => {
        window.clearTimeout(timer)
        document.removeEventListener('touchend', lifted, true)
        document.removeEventListener('pointerup', lifted, true)
        document.removeEventListener('mousedown', block, true)
        document.removeEventListener('click', block, true)
    }
    document.addEventListener('touchend', lifted, { capture: true, passive: false })
    document.addEventListener('pointerup', lifted, true)
    document.addEventListener('mousedown', block, true)
    document.addEventListener('click', block, true)
    timer = window.setTimeout(done, AT_MOST_MS)
}

/**
 * The icon in the row's slot, as the Mac sidebar row draws it (59886f9c): the session's role (decision
 * 0015 — a lead's mark since the crown went, decision 0020), its template's logo, the robot of an
 * AI-driven session — and otherwise the phone's own mark of where a tap opens it (Chat or Terminal).
 */
export function RowIcon({ session, logo }: { session: PhoneSession; logo?: string }) {
    if (session.icon === 'role' && session.workRole && SESSION_ROLE_ICONS[session.workRole]) {
        // the phone page has its own CSS, not the Mac's Tailwind colours: phone.css colours each role
        const Icon = SESSION_ROLE_ICONS[session.workRole]
        return <Icon size={14} className={`phone-row-icon phone-row-role-${session.workRole}`} data-row-icon="role" data-work-role={session.workRole} />
    }
    if (session.icon === 'logo' && logo) return <img src={logo} alt="" draggable={false} className="phone-row-icon phone-row-logo" data-row-icon="logo" />
    if (session.icon === 'ai') return <Bot size={14} className="phone-row-icon phone-row-icon-ai" data-row-icon="ai" />
    return session.agent ? <MessageSquareText size={14} className="phone-row-icon" data-row-icon="chat" /> : <TerminalSquare size={14} className="phone-row-icon" data-row-icon="terminal" />
}

export function SessionRow({
    session,
    logo,
    active,
    renaming,
    canRename,
    onOpen,
    onRename,
    onRenamed,
    onCancelRename,
    badge,
    testId = 'phone-session-row'
}: {
    session: PhoneSession
    /** the template logo for `session.icon === 'logo'` (the response's `templateLogos`) */
    logo?: string
    active: boolean
    renaming: boolean
    canRename: boolean
    onOpen: (session: PhoneSession) => void
    onRename: (session: PhoneSession) => void
    onRenamed: (session: PhoneSession, kept: string) => void
    onCancelRename: () => void
    badge?: ReactNode
    testId?: string
}) {
    const actions = useRef({ session, canRename, onRename })
    actions.current = { session, canRename, onRename }
    const press = useMemo(
        () =>
            createLongPress(() => {
                const { session: current, canRename: may, onRename: rename } = actions.current
                if (!may) return
                swallowPressEnd()
                try {
                    navigator.vibrate?.(10)
                } catch {
                    // no vibration here: the editor opening says it
                }
                rename(current)
            }),
        []
    )
    useEffect(() => () => press.cancel(), [press])

    if (renaming) {
        return (
            <div className="phone-row-rename" data-testid="phone-row-rename" data-session-id={session.id}>
                <PhoneRenameBar
                    inline
                    sessionId={session.id}
                    name={session.name}
                    onCancel={onCancelRename}
                    onDone={(kept) => onRenamed(session, kept)}
                />
            </div>
        )
    }

    const stateText = STATE_TEXT[session.state]
    return (
        <button
            type="button"
            className="phone-row"
            data-testid={testId}
            data-acts="open"
            data-session-id={session.id}
            data-state={session.state}
            aria-current={active ? 'true' : undefined}
            onPointerDown={(event) => {
                if (event.button === 0) press.down(event.clientX, event.clientY)
            }}
            onPointerMove={(event) => press.move(event.clientX, event.clientY)}
            onPointerUp={() => press.up()}
            onPointerCancel={() => press.cancel()}
            onPointerLeave={() => press.up()}
            onContextMenu={(event) => {
                // the browser's own menu (and text selection) on a held finger; a right-click on a wide screen renames
                event.preventDefault()
                if (!canRename) return
                press.cancel()
                // a held finger (Android raises this for a long press) still has its lift to come; a mouse's is over
                if ((event.nativeEvent as PointerEvent).pointerType === 'touch') swallowPressEnd()
                onRename(session)
            }}
            onClick={() => {
                if (!press.takeClick()) return
                onOpen(session)
            }}
        >
            <span className={`phone-dot phone-dot-${session.state}`} aria-hidden="true" {...(session.state === 'done' ? { title: 'Finished — not viewed yet' } : {})} />
            <PhoneBotFace bot={session.bot} fallback={<RowIcon session={session} logo={logo} />} />
            <span className="phone-row-text">
                <span className="phone-row-name-line">
                    <span className="phone-row-name">
                        {session.pinned && <Pin size={11} className="phone-row-pin" />}
                        {session.name}
                    </span>
                    {badge}
                </span>
                <span className="phone-row-meta">
                    {session.host && <PhoneHostTag host={session.host} state={session.hostState} />}
                    <span className="phone-row-workspace" data-testid="phone-row-workspace">{session.workspaceName}</span>
                    {stateText && <span className="phone-row-sub"> · {stateText}</span>}
                </span>
                {session.state === 'waiting' && <span className="phone-row-question" data-testid="phone-row-question">{session.question ?? 'Waiting for you'}</span>}
                {session.state === 'working' && session.retry && (
                    <span className="phone-row-question phone-row-error" data-testid="phone-row-retry">{session.retry}</span>
                )}
                {session.state === 'error' && session.error && (
                    <span className="phone-row-question phone-row-error" data-testid="phone-row-error">{session.error.replace(/^API Error:\s*/, '')}</span>
                )}
            </span>
        </button>
    )
}

const HOST_STATE_WORDS: Record<string, string> = {
    connected: 'connected',
    connecting: 'connecting',
    waiting: 'waiting — reconnecting, it keeps running there',
    failing: 'cannot connect'
}

/** The machine a remote session runs on (decision 0018), as the Mac's row marks it — its colour is the connection. */
export function PhoneHostTag({ host, state }: { host: string; state?: string }) {
    return (
        <span
            className={`phone-host-tag phone-host-${state ?? 'connected'}`}
            data-testid="phone-host-tag"
            data-remote-state={state ?? 'unknown'}
            title={`Runs on ${host}${state ? ` · ${HOST_STATE_WORDS[state] ?? state}` : ''}`}
        >
            {host}
        </span>
    )
}
