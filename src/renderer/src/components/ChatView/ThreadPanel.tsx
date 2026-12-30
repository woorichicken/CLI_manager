import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { ExternalLink, MessageSquareText, MessagesSquare, Trash2, X } from 'lucide-react'
import type { ChatThread } from '../../../../shared/conversation'
import { threadDisplayName } from './threadTurns'
import { clearMemoHost, setMemoHost } from '../memoHosts'
import { Button, Input } from '../ui'
import type { PanelStatus } from '../../utils/sessionPeek'

const STATUS_WORDS: Record<PanelStatus, string> = { working: 'Working', waiting: 'Waiting for you', idle: 'Idle', exited: 'Exited' }

/** The panel's width the person dragged to (fb-1117 9a135707); absent: the default clamp in chat.css. */
export const THREAD_PANEL_WIDTH_KEY = 'chat-thread-panel-width'
/** The session panel beside the Board or the Map keeps its own width (#262 review 9): its page is not a chat. */
export const SESSION_PANEL_WIDTH_KEY = 'session-peek-panel-width'
export const THREAD_PANEL_MIN_WIDTH = 300
export const THREAD_PANEL_MAX_WIDTH = 960
/** What the chat beside it keeps at least; chat.css clamps the saved width to this too, when the window narrows. */
export const THREAD_PANEL_MAIN_MIN_WIDTH = 360
const KEY_STEP = 24

function savedWidth(key: string): number | null {
    try {
        const value = Number(window.localStorage.getItem(key))
        return Number.isFinite(value) && value >= THREAD_PANEL_MIN_WIDTH ? Math.min(value, THREAD_PANEL_MAX_WIDTH) : null
    } catch {
        return null
    }
}

function saveWidthAt(key: string, width: number | null): void {
    try {
        if (width === null) window.localStorage.removeItem(key)
        else window.localStorage.setItem(key, String(Math.round(width)))
    } catch {
        // a blocked storage only loses the width for the next panel
    }
}

/** The gap left of the panel plus its right margin, side by side (chat.css `.chat-view.has-thread`, bda9e39b). */
const THREAD_PANEL_GAP_PX = 18

/** The widest the panel may be in a chat view this wide. */
function widestFor(viewWidth: number): number {
    return Math.max(THREAD_PANEL_MIN_WIDTH, Math.min(THREAD_PANEL_MAX_WIDTH, viewWidth - THREAD_PANEL_MAIN_MIN_WIDTH - THREAD_PANEL_GAP_PX))
}

/**
 * The thread's name; a click edits it in place (b808043e) — Enter or leaving the field saves, Escape keeps
 * the old one. Until the thread list catches up the saved name stays on screen. The head shows it without the
 * « · thread» tail (8d1fe130) — the full name is in the tooltip, and editing starts from the full name, so a save
 * never drops the tail unseen.
 */
function ThreadName({ name, onRename }: { name: string; onRename?: (name: string) => Promise<boolean> }) {
    const [editing, setEditing] = useState(false)
    const [draft, setDraft] = useState(name)
    const [saved, setSaved] = useState<string | null>(null)
    const field = useRef<HTMLInputElement>(null)
    // Enter or Escape unmounts the focused field, and its blur must not save a second time
    const finished = useRef(false)
    useEffect(() => setSaved(null), [name])
    useLayoutEffect(() => {
        if (editing) field.current?.select()
    }, [editing])
    const full = saved ?? name
    const shown = threadDisplayName(full)
    if (!onRename) return <span className="chat-thread-panel-name" title={full}>{shown}</span>
    if (!editing) {
        return (
            <button type="button" className="chat-thread-panel-name" data-testid="chat-thread-rename" title={`${full} — click to rename`}
                onClick={() => { finished.current = false; setDraft(full); setEditing(true) }}>
                {shown}
            </button>
        )
    }
    const finish = (save: boolean): void => {
        if (finished.current) return
        finished.current = true
        setEditing(false)
        const next = draft.trim()
        if (!save || !next || next === full) return
        setSaved(next)
        void onRename(next).then((ok) => { if (!ok) setSaved(null) }, () => setSaved(null))
    }
    return (
        <Input ref={field} className="-my-[3px]" data-testid="chat-thread-rename-input" aria-label="Thread name" value={draft}
            onChange={(event) => setDraft(event.target.value)}
            onBlur={() => finish(true)}
            onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                if (event.key === 'Enter') { event.preventDefault(); finish(true) }
                if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false) }
            }} />
    )
}

/**
 * The reply a thread hangs on, as a message like the chat's own (c04532a6). It is the thread conversation's first
 * item, so it scrolls away with the replies (271a1e32) — the child ChatView draws it at the top of its column.
 */
export function ThreadQuote({ quote, agentName }: { quote: string; agentName: string }) {
    return (
        <div className="chat-thread-quote" data-testid="chat-thread-quote">
            {quote && <blockquote className="chat-thread-quote-text">{quote}</blockquote>}
            <div className="chat-thread-quote-label">Replying to {agentName}</div>
        </div>
    )
}

/**
 * A shell around a child ChatView: keeping it as children avoids a recursive view import. The Board's and the Map's
 * session panel (fb-1203 cd60f1da · b943c54c) is the same shell with `session` set: its button says «Go to session».
 */
export function ThreadPanel({ thread, onClose, onOpenSession, onRename, onEnd, session = false, fill = false, icon, titleExtra, statusExtra, children }: {
    thread: Pick<ChatThread, 'childId' | 'name'> & { status: PanelStatus }
    onClose: () => void
    onOpenSession?: () => void
    onRename?: (name: string) => Promise<boolean>
    /** Ends the thread's session, as the sidebar's Delete does (2dad0b27). Absent: no button. */
    onEnd?: () => void
    /** a whole session beside a page tab, not a reply thread */
    session?: boolean
    fill?: boolean
    /** In place of the speech bubble before the name — a shell's panel draws a terminal. */
    icon?: ReactNode
    /**
     * Drawn after the name — the session panel's host mark for a remote session (fb-1205 2081d033). A slot, not an
     * import: this file is in the phone's bundle too.
     */
    titleExtra?: ReactNode
    /** Drawn after the status words — the session panel's last activity (fb-1205 ddb24d92). */
    statusExtra?: ReactNode
    children: ReactNode
}) {
    const panel = useRef<HTMLElement>(null)
    const widthKey = session ? SESSION_PANEL_WIDTH_KEY : THREAD_PANEL_WIDTH_KEY
    const [width, setWidth] = useState<number | null>(() => fill ? null : savedWidth(widthKey))
    const saveWidth = (next: number | null): void => saveWidthAt(widthKey, next)
    const [dragging, setDragging] = useState(false)
    useLayoutEffect(() => {
        if (!fill) panel.current?.focus({ preventScroll: true })
    }, [thread.childId, fill])
    // A thread is a session of its own: its memo comes into the card while the card is open (fb-1204 7d23416f), and a
    // session beside the Board or the Map brings its memo into the panel (fb-1206 d8a0006b · 770ed2c3).
    useLayoutEffect(() => {
        const element = panel.current
        if (!element) return
        setMemoHost(thread.childId, session ? 'peek' : 'thread', element)
        return () => clearMemoHost(thread.childId, element)
    }, [thread.childId, session])
    const limits = (): { min: number; max: number } => {
        const view = panel.current?.parentElement?.getBoundingClientRect().width ?? 0
        return { min: THREAD_PANEL_MIN_WIDTH, max: widestFor(view) }
    }
    const resize = (next: number): number => {
        const { min, max } = limits()
        const clamped = Math.round(Math.max(min, Math.min(max, next)))
        setWidth(clamped)
        return clamped
    }
    const currentWidth = (): number => width ?? panel.current?.getBoundingClientRect().width ?? THREAD_PANEL_MIN_WIDTH
    // drag the panel's left edge: the panel's right edge stays where it is
    const startDrag = (event: ReactPointerEvent<HTMLDivElement>): void => {
        if (event.button !== 0 || !panel.current) return
        event.preventDefault()
        const right = panel.current.getBoundingClientRect().right
        const handle = event.currentTarget
        handle.setPointerCapture(event.pointerId)
        setDragging(true)
        let last = currentWidth()
        const move = (moved: PointerEvent): void => { last = resize(right - moved.clientX) }
        const end = (): void => {
            handle.removeEventListener('pointermove', move)
            handle.removeEventListener('pointerup', end)
            handle.removeEventListener('pointercancel', end)
            setDragging(false)
            saveWidth(last)
        }
        handle.addEventListener('pointermove', move)
        handle.addEventListener('pointerup', end)
        handle.addEventListener('pointercancel', end)
    }
    const resetWidth = (): void => {
        setWidth(null)
        saveWidth(null)
    }
    const resizeByKey = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
        const step = event.key === 'ArrowLeft' ? KEY_STEP : event.key === 'ArrowRight' ? -KEY_STEP : 0
        if (event.key === 'Home' || event.key === 'End') {
            event.preventDefault()
            event.stopPropagation()
            saveWidth(resize(event.key === 'Home' ? limits().max : limits().min))
            return
        }
        if (!step) return
        event.preventDefault()
        event.stopPropagation()
        saveWidth(resize(currentWidth() + step))
    }
    const style = width === null ? undefined : ({ '--chat-thread-panel-width': `${width}px` } as CSSProperties)
    return (
        <aside
            ref={panel}
            className="chat-thread-panel"
            data-testid="chat-thread-panel"
            data-session-id={thread.childId}
            data-fill={fill || undefined}
            data-session-peek={session ? thread.childId : undefined}
            data-memo-host={thread.childId}
            data-resized={width === null ? undefined : 'true'}
            data-dragging={dragging ? 'true' : undefined}
            style={style}
            aria-label={`${session ? 'Session' : 'Thread'}: ${thread.name}`}
            tabIndex={-1}
            onKeyDown={(event) => {
                if (event.key !== 'Escape' || event.defaultPrevented || event.nativeEvent.isComposing) return
                event.preventDefault()
                event.stopPropagation()
                onClose()
            }}
        >
            {!fill && <div
                className="chat-thread-panel-resize"
                data-testid="chat-thread-panel-resize"
                role="separator"
                aria-orientation="vertical"
                aria-label={session ? 'Resize session panel' : 'Resize thread panel'}
                aria-valuemin={THREAD_PANEL_MIN_WIDTH}
                aria-valuemax={THREAD_PANEL_MAX_WIDTH}
                aria-valuenow={width ?? undefined}
                tabIndex={0}
                title="Drag to resize · double-click to reset"
                onPointerDown={startDrag}
                onDoubleClick={resetWidth}
                onKeyDown={resizeByKey}
            />}
            <header className="chat-thread-panel-header">
                <div className="chat-thread-panel-title">
                    {icon ?? (session ? <MessageSquareText size={15} aria-hidden="true" /> : <MessagesSquare size={15} aria-hidden="true" />)}
                    <ThreadName name={thread.name} onRename={onRename} />
                    {titleExtra}
                </div>
                <div className="chat-thread-panel-actions">
                    {session && <div data-peek-memo className="flex empty:hidden" />}
                    {onOpenSession && <Button data-testid="chat-thread-open-session" onClick={onOpenSession} title={session ? 'Go to the session (this tab goes behind)' : 'Open as session'}>
                        <ExternalLink aria-hidden="true" /> {session ? 'Go to session' : 'Open as session'}
                    </Button>}
                    {onEnd && <Button variant="danger" data-testid="chat-thread-end" title="End the thread's session — asks first while its agent runs" onClick={onEnd}>
                        <Trash2 aria-hidden="true" /> End thread
                    </Button>}
                    {!fill && <Button iconOnly className="absolute right-2 top-2" data-testid="chat-thread-panel-close" title={session ? 'Close (Esc)' : 'Close the panel (Esc) — the thread stays'} aria-label={session ? 'Close session panel' : 'Close thread'} onClick={onClose}>
                        <X aria-hidden="true" />
                    </Button>}
                </div>
                <div className="chat-thread-panel-status">
                    <span className="chat-thread-status-dot" data-testid="chat-thread-status-dot" data-status={thread.status} aria-hidden="true" />
                    <span>{STATUS_WORDS[thread.status]}</span>
                    {statusExtra}
                </div>
            </header>
            <div className="chat-thread-body">{children}</div>
        </aside>
    )
}
