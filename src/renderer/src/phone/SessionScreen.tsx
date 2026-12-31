import { PHONE_CHAT_TURN_PAGE, type ChatPreferences } from '../../../shared/conversation'
import { PhoneEndSheet } from './PhoneEndSheet'
import { PhoneHostTag } from './SessionRow'
import { carryDraft } from '../components/ChatView/draftHandoff'
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Bell, CircleStop, MessageSquareText, PanelLeft, MoreHorizontal, Network, Search, StickyNote, TerminalSquare, X } from 'lucide-react'
import { sendChatCommand } from '../components/ChatView/chatContext'
import type { PhoneRole, PhoneSession, PhoneSessionState } from '../../../shared/phone'
import { ChatView } from '../components/ChatView'
import { createPhoneChatTransport } from './phoneChatTransport'
import { PhoneDocPanel } from './PhoneDocPanel'
import { PhoneFilePanel, type PhoneFileTarget } from './PhoneFilePanel'
import { PhoneMemoPanel } from './PhoneMemoPanel'
import { isMemoEntry, useSessionMemoEntry } from './usePhoneMemoEntry'
import { PhoneRelatedSheet } from './PhoneRelatedSheet'
import { PhoneRenameBar } from './PhoneRenameBar'
import { PhoneTerminal } from './PhoneTerminal'

/**
 * One session on the phone: a header with «Chat | Terminal» (agents only; Chat first)
 * and the view under it. Chat is the desktop Chat view itself, handed the phone's
 * transport. The terminal is the Mac's own, at the Mac's size.
 */

export type SessionLens = 'chat' | 'terminal'

/** Long enough for a Back to land; a page in the frame can take that Back for its own, and then no popstate comes here. */
const BACK_SETTLES_MS = 300

export function afterHistoryBack(then: () => void): void {
    let done = false
    const once = (): void => {
        if (done) return
        done = true
        window.removeEventListener('popstate', once)
        then()
    }
    window.addEventListener('popstate', once)
    window.setTimeout(once, BACK_SETTLES_MS)
}

/** An HTML page opens as itself (decision 0011). A line asked for is a place in its source: the code view. */
export const opensAsDocument = (target: PhoneFileTarget): boolean => target.line === undefined && /\.html?$/i.test(target.path)

/** a finger, not a mouse: the chat's Return breaks the line and opening it leaves the keyboard down */
const COARSE_POINTER = typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches

export function SessionScreen({
    session,
    lens,
    role,
    onEnded,
    onLens,
    onMenu,
    showMenuButton,
    menuBadge = 0,
    inboxWaiting = 0,
    offline = false,
    fallbackBanner = null,
    refreshing = false,
    chatPreferences,
    onSessionLink,
    stateOf,
    onOpenSession,
    relatedOpen = false,
    onOpenRelated,
    onCloseRelated,
    onOpenThread
}: {
    session: PhoneSession
    lens: SessionLens
    role: PhoneRole
    onEnded: (id: string) => void
    onLens: (lens: SessionLens) => void
    onMenu: () => void
    showMenuButton: boolean
    /** other sessions waiting for an answer — shown on ☰ while the list is out of sight */
    menuBadge?: number
    /** unread requests in the inbox: marked on the same button, apart from its number */
    inboxWaiting?: number
    /** the Mac stopped answering: said in the header, its height unchanged (ovis headerConnection.ts) */
    offline?: boolean
    fallbackBanner?: ReactNode
    /** back on the page after a while away: being read again (e05bf978) */
    refreshing?: boolean
    /** this phone's own chat settings (phoneChatSettings.ts) with the Mac's quick replies */
    chatPreferences?: ChatPreferences
    /** a `climanager://session/…` link in the chat: open that session here (b2020233) */
    onSessionLink?: (uri: string) => void
    /** the list's state of another session, for the Related sheet's dots */
    stateOf?: (id: string) => PhoneSessionState | undefined
    /** show another session by its id (the Related sheet's rows) */
    onOpenSession?: (id: string) => void
    /** the Related sheet: its history entry is PhoneApp's, beside the panels a wide screen can open over it */
    relatedOpen?: boolean
    onOpenRelated?: () => void
    onCloseRelated?: () => void
    /** a thread chip under a reply: that thread's Chat, pushed on history so Back is this chat again (phone gap ③) */
    onOpenThread?: (childId: string) => void
}) {
    const [file, setFile] = useState<PhoneFileTarget | null>(null)
    // the phone's Back closes the panel. The entry holds the same address: a file's path stays out of the
    // browser's history, and PhoneApp, which reads its route from the address, sees nothing change.
    const opening = useRef(false)
    const openFile = useCallback((sessionId: string, path: string, line?: number, remote?: boolean) => {
        if (opening.current) return
        opening.current = true
        if (isMemoEntry(window.history.state)) window.history.replaceState(null, '', window.location.href)
        else window.history.pushState(window.history.state, '', window.location.href)
        setFile({ sessionId, path, line, remoteHost: remote ? session.host || 'another Mac' : undefined })
    }, [session.host])
    const closeFile = useCallback(() => window.history.back(), [])
    // a page in the frame can add history of its own, and Back would walk through that first: this closes at once
    const closeDocument = useCallback(() => {
        setFile(null)
        window.history.back()
    }, [])
    const fileOpen = file !== null
    useEffect(() => {
        if (!fileOpen) {
            opening.current = false
            return
        }
        const pop = (): void => setFile(null)
        window.addEventListener('popstate', pop)
        return () => window.removeEventListener('popstate', pop)
    }, [fileOpen])
    // an alert or a session link moved the page on: this session's file does not come back with it
    useEffect(() => setFile(null), [session.id])
    const { memoOpen, openMemo, closeMemo } = useSessionMemoEntry(session.id)
    const [moreOpen, setMoreOpen] = useState(false)
    const moreRoot = useRef<HTMLDivElement>(null)
    useEffect(() => {
        if (!moreOpen) return
        const close = (event: PointerEvent): void => {
            if (!moreRoot.current?.contains(event.target as Node)) setMoreOpen(false)
        }
        document.addEventListener('pointerdown', close)
        return () => document.removeEventListener('pointerdown', close)
    }, [moreOpen])
    const [endingId, setEndingId] = useState<string | null>(null)
    const cancelEnd = useCallback(() => setEndingId(null), [])
    useEffect(() => {
        setMoreOpen(false)
        setEndingId(null)
    }, [session.id])
    // the Related sheet (Map › Around › List on the Mac): PhoneApp keeps its history entry, so Back closes it
    const closeRelated = onCloseRelated ?? (() => undefined)
    // renaming (0a4bdfff, drive devices): the name the Mac kept shows until the list brings it
    const [renaming, setRenaming] = useState(false)
    const [keptName, setKeptName] = useState<string | null>(null)
    useEffect(() => {
        setRenaming(false)
        setKeptName(null)
    }, [session.id])
    useEffect(() => {
        if (keptName !== null && session.name === keptName) setKeptName(null)
    }, [session.name, keptName])
    const shownName = keptName ?? session.name
    // The chat sent a command only the terminal shows (`/config`, a bare `/model`): the terminal opens with
    // the Mac's «Back to Chat» bar on top (SessionChatSlot), so the switch says why it happened.
    const [peek, setPeek] = useState<string | null>(null)
    useEffect(() => setPeek(null), [session.id])
    const transport = useMemo(() => createPhoneChatTransport(undefined, openFile), [openFile])
    const chatAvailable = session.agent !== null
    const view: SessionLens = chatAvailable ? lens : 'terminal'
    // back on the chat by any way (a tab, an alert): the bar's reason is over
    useEffect(() => {
        if (view === 'chat') setPeek(null)
    }, [view])
    // the tabs carry what was being written (4b9cb0c2); a view-only phone moves nothing
    const switchLens = (next: SessionLens): void => {
        if (role === 'drive' && chatAvailable) carryDraft(transport, session.id, view, next)
        if (closeMemo()) afterHistoryBack(() => onLens(next))
        else onLens(next)
    }

    return (
        <div className="phone-session" data-testid="phone-session" data-session-id={session.id} data-lens={view}>
            <header className="phone-header">
                {showMenuButton && (
                    <button type="button" className="phone-icon-button phone-menu-button" aria-label={inboxWaiting > 0 ? `Sessions — ${inboxWaiting} in the inbox` : 'Sessions'} data-testid="phone-menu-button" onClick={onMenu}>
                        <PanelLeft size={20} />
                        {menuBadge > 0 && (
                            <span className="phone-menu-badge" data-testid="phone-menu-badge" aria-label={`${menuBadge} waiting`}>
                                {menuBadge}
                            </span>
                        )}
                        {inboxWaiting > 0 && (
                            <span className="phone-menu-inbox" data-testid="phone-menu-inbox" title={`${inboxWaiting} in the inbox`}>
                                <Bell size={10} strokeWidth={2.75} aria-hidden="true" />
                            </span>
                        )}
                    </button>
                )}
                <span className="phone-header-title">
                    <span className="phone-header-name" data-testid="phone-session-title">
                        {role === 'drive' ? (
                            <button type="button" className="phone-title-button" title="Rename this session" data-testid="phone-session-rename" onClick={() => setRenaming(true)}>
                                {shownName}
                            </button>
                        ) : (
                            shownName
                        )}
                    </span>
                    <HeaderStatusLine session={session} />
                </span>
                <div className="phone-alerts phone-session-more" ref={moreRoot}>
                    <button
                        type="button"
                        className="phone-icon-button"
                        aria-label="More"
                        aria-expanded={moreOpen}
                        data-testid="phone-session-more"
                        onClick={() => setMoreOpen((open) => !open)}
                    >
                        <MoreHorizontal size={18} />
                        {session.memoPages !== undefined && <span className="phone-session-more-dot" aria-hidden="true" />}
                    </button>
                    {moreOpen && (
                        <div className="phone-menu" role="menu" data-testid="phone-session-more-menu" onClick={() => setMoreOpen(false)}>
                            {/* a device that may type gets it always, so an empty session's first memo can be written here */}
                            {(role === 'drive' || session.memoPages !== undefined) && (
                                <button
                                    type="button"
                                    role="menuitem"
                                    className="phone-menu-item phone-memo-button"
                                    data-has-memo={session.memoPages !== undefined ? 'true' : 'false'}
                                    aria-label={session.memoPages === undefined ? 'Memo' : `Memo, ${session.memoPages} ${session.memoPages === 1 ? 'page' : 'pages'}`}
                                    aria-pressed={memoOpen}
                                    data-testid="phone-memo-button"
                                    onClick={() => (memoOpen ? closeMemo() : openMemo())}
                                >
                                    <StickyNote size={16} aria-hidden="true" /> Memo
                                    {session.memoPages !== undefined && <span className="phone-menu-item-count">{session.memoPages}</span>}
                                </button>
                            )}
                            {view === 'chat' && (
                                // the phone's ⌘F (phone-gap-1202): the chat's own find bar, through the bus the Mac's shortcut uses
                                <button type="button" role="menuitem" className="phone-menu-item" aria-label="Find in this chat" data-testid="phone-chat-find" onClick={() => sendChatCommand(session.id, 'find')}>
                                    <Search size={16} aria-hidden="true" /> Find in chat
                                </button>
                            )}
                            <button
                                type="button"
                                role="menuitem"
                                className="phone-menu-item phone-related-button"
                                aria-label="Related sessions"
                                aria-pressed={relatedOpen}
                                data-testid="phone-related-button"
                                onClick={onOpenRelated}
                            >
                                <Network size={16} aria-hidden="true" /> Related sessions
                            </button>
                            {role === 'drive' && (
                                <button type="button" role="menuitem" className="phone-menu-item is-danger" data-testid="phone-session-end" onClick={() => setEndingId(session.id)}>
                                    <CircleStop size={16} aria-hidden="true" /> End session
                                </button>
                            )}
                        </div>
                    )}
                </div>
                {chatAvailable && (
                    <div className="phone-seg phone-lens" role="group" aria-label="Chat or terminal">
                        {/* icons only, as the Mac header (d5efaf86): the room goes to the name and finger-sized buttons */}
                        <button type="button" aria-label="Chat" title="Chat" aria-pressed={view === 'chat'} data-testid="phone-lens-chat" onClick={() => switchLens('chat')}>
                            <MessageSquareText size={17} />
                        </button>
                        <button type="button" aria-label="Terminal" title="Terminal" aria-pressed={view === 'terminal'} data-testid="phone-lens-terminal" onClick={() => switchLens('terminal')}>
                            <TerminalSquare size={17} />
                        </button>
                    </div>
                )}
            </header>
            {fallbackBanner}
            {offline && !fallbackBanner && (
                <div className="phone-offline phone-session-offline" role="status" data-testid="phone-header-offline">
                    Reconnecting to the Mac…
                </div>
            )}
            <div className="phone-session-body">
                {!offline && refreshing && (
                    <div className="phone-refreshing phone-session-refreshing" role="status" data-testid="phone-header-refreshing">
                        <span className="phone-spinner" aria-hidden="true" /> Refreshing…
                    </div>
                )}
                {memoOpen && <PhoneMemoPanel sessionId={session.id} name={shownName} canWrite={role === 'drive'} onClose={closeMemo} />}
                {renaming && (
                    <PhoneRenameBar
                        sessionId={session.id}
                        name={shownName}
                        onCancel={() => setRenaming(false)}
                        onDone={(kept) => {
                            setKeptName(kept)
                            setRenaming(false)
                        }}
                    />
                )}
                {view === 'chat' ? (
                    <ChatView
                        // one Chat per session: the phone reuses this screen for every session, and a view carried
                        // over would restore the next session's scroll against the last one's turns (Back to a
                        // thread's parent landed at the top — T263)
                        key={session.id}
                        sessionId={session.id}
                        transport={transport}
                        fontSize={15}
                        phone
                        touch={COARSE_POINTER}
                        preferences={chatPreferences}
                        readOnly={role === 'watch'}
                        canOpenFiles={role === 'drive'}
                        onSessionLink={onSessionLink}
                        onOpenTerminal={(command) => {
                            setPeek(command ?? null)
                            onLens('terminal')
                        }}
                        turnPage={PHONE_CHAT_TURN_PAGE}
                        isThread={session.thread === true && !session.putAway}
                        onOpenThreadSession={onOpenThread}
                    />
                ) : (
                    <>
                        {peek && chatAvailable && (
                            <div className="chat-peek-bar" role="status" data-testid="chat-peek-bar">
                                <span className="chat-peek-text">
                                    Opened for <code>{peek}</code>
                                </span>
                                {/* as the Mac's bar: back to the chat, nothing carried (the terminal was opened for a command) */}
                                <button type="button" data-testid="chat-peek-back" onClick={() => onLens('chat')}>
                                    <MessageSquareText size={12} aria-hidden="true" /> Back to Chat
                                </button>
                                <button type="button" data-testid="chat-peek-keep" aria-label="Keep Terminal" onClick={() => setPeek(null)}>
                                    <X size={12} aria-hidden="true" /> Keep Terminal
                                </button>
                            </div>
                        )}
                        {/* keyed: another session's terminal must not inherit this one's Type, Ctrl or line */}
                        <PhoneTerminal key={session.id} sessionId={session.id} deviceRole={role} />
                    </>
                )}
            </div>
            {role === 'drive' && endingId === session.id && (
                <PhoneEndSheet session={{ ...session, name: shownName }} onCancel={cancelEnd} onEnded={onEnded} />
            )}
            {relatedOpen && (
                <PhoneRelatedSheet
                    key={session.id}
                    sessionId={session.id}
                    name={shownName}
                    stateOf={stateOf ?? (() => undefined)}
                    onClose={closeRelated}
                    onOpen={(id) => {
                        // after Back has landed: moving first, Back would undo the move
                        afterHistoryBack(() => onOpenSession?.(id))
                        closeRelated()
                    }}
                />
            )}
            {file && file.sessionId === session.id && !opensAsDocument(file) && <PhoneFilePanel key={`${file.path}:${file.line ?? ''}`} target={file} onClose={closeFile} />}
            {file && file.sessionId === session.id && opensAsDocument(file) && (
                <PhoneDocPanel
                    key={file.path}
                    target={file}
                    onClose={closeDocument}
                    // the panel it replaces cannot be gone back to: the entry already there stands for this one
                    onOpenFile={(sessionId, path) => setFile({ sessionId, path })}
                    onOpenChat={(id) => {
                        // after Back has landed: moving first, Back would undo the move
                        afterHistoryBack(() => {
                            if (id === session.id) onLens('chat')
                            else onSessionLink?.(`climanager://session/${id}`)
                        })
                        closeDocument()
                    }}
                />
            )}
        </div>
    )
}

const HEADER_STATE_WORDS: Partial<Record<PhoneSessionState, string>> = {
    idle: 'Idle',
    waiting: 'Needs you',
    working: 'Working…',
    done: 'Finished',
    error: 'Turn failed',
    stopped: 'Not running',
    exited: 'Exited'
}

export function HeaderStatusLine({ session }: { session: PhoneSession }) {
    const words = HEADER_STATE_WORDS[session.state]
    return (
        <span className="phone-header-sub" data-testid="phone-header-status" data-state={session.state}>
            <span className={`phone-dot phone-dot-${session.state}`} aria-hidden="true" />
            {words && <span className={`phone-header-state phone-header-state-${session.state}`}>{words}</span>}
            {session.host && <PhoneHostTag host={session.host} state={session.hostState} />}
        </span>
    )
}
