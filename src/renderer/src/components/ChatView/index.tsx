import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { AlertTriangle, ArrowDown, Bot, Clock, CornerRightUp, Loader2, Search, Terminal as TerminalIcon, UserRound, Star } from 'lucide-react'
import type { ChatCommand, ChatForkRequest, ChatOpenMode, ChatPreferences, ChatSendOptions, ChatSendResult, ChatThread, ChatAgent, ChatTransport, ConversationSnapshot, ConversationTurn } from '../../../../shared/conversation'
import { CHAT_TURN_LIMIT, CHAT_TURN_MAX, SENT_WAIT_MS, retryWords } from '../../../../shared/conversation'
import { isMac } from '../../utils/platform'
import { Button } from '../ui'
import { RuleDialog } from './RuleDialog'
import { HiddenMessages } from './HiddenMessages'
import { groupRows, messageRows, type MessageRow } from './messageRows'
import { ChatTurn } from './ChatTurn'
import { endedOnAnswer, turnIsOver } from './workBlocks'
import { appendDraft, Composer, type ComposerHandle } from './Composer'
import { remoteHostLabel } from '../../../../shared/remoteSession'
import { cutQuote, REPLY_HEAD_MAX, REPLY_PICK_MAX, splitReply, type ReplyTo } from '../../../../shared/replyTo'
import { MessageWords } from './ReplyCard'
import { ReplyToSelection } from './ReplyToSelection'
import { ArtifactsChip, ContextChip, ModeChip, ModelChip, PlanChip, ZoomBadge } from './ComposerChips'
import { BackgroundChip } from './BackgroundTasksChip'
import { ImageLightbox } from './ChatImages'
import { ChatContextMenu, chatMenuText, type ChatMenuTarget } from './ChatContextMenu'
import { PromptCard } from './PromptCard'
import { QueuedMessages, type QueuedMessagesHandle } from './QueuedMessages'
import { useConversation } from './useConversation'
import { useElapsed } from './WorkBlock'
import { ChatActionsContext, onChatCommand, remotePictureReader, type ChatActions, type GalleryImage } from './chatContext'
import { ForkDialog, ForkNotice, type ForkProgress, type ForkTarget } from './ForkDialog'
import { groupThreadsByTurn, threadsForTurn, type ThreadGroups } from './threadGroups'
import { answerOpening, answerText, hasEarlierThreadReplies, replyForThread, replyQuote, turnsAfterFork } from './threadTurns'
import { ThreadPanel, ThreadQuote } from './ThreadPanel'
import { clearMemoHost, setMemoHost } from '../memoHosts'
import { hidesAgents, setHidesAgents, useHidesAgents } from './hideAgentsStore'
import { chatZoom, innermostAtTop, onBeforeChatZoom, scrollToHeldLine, setChatZoom, useChatZoom, type HeldLine } from './chatZoom'
import { clearThreadReveal, onOpenThreadChange, onThreadRevealRequest, openThreadOf, pendingThreadReveal, setOpenThread } from './threadSelection'
import { ChatFind } from './ChatFind'
import { useStarPick, useStars, useWantedStar, type StarPlace } from './useStars'
import { draftBackAfterStop, showHandoffNotice } from './draftHandoff'
import { apiReplyTurns, artifactLinks, chatOpenTitle, copyableUserWords, fileLineTarget, isCommandText, lastPersonTurnTs, latestTodos, resolveChatPath, onlyLeftOutTurns, replyTurnIndex, returnedPromptTurns, sendKeyName, settleReturnedDraft, stoppedPromptTurns, terminalCommand, threadPaneWaiting, turnShown, turnsFilteredOut, userTurnWords, type ChatFilter, type FilteredOut, type ReturnedDraft, type TurnFilters } from './chatLib'
import { moveFocusOutFromUnderCard } from '../../utils/sessionInputFocus'
import { useShortcutHint } from '../../utils/shortcutHints'
import './chat.css'

/**
 * The Chat view: the same session as its terminal, read from the agent's own
 * transcript — the person's messages, the answers (Markdown, tables, colored
 * code), each turn's work folded under one row, "working" while a turn runs,
 * the agent's question as a card, and a box to send the next message. The
 * terminal keeps running underneath; "Terminal" in the header goes back to it.
 *
 * Talks to the app only through `transport` (no `window.api` in this folder):
 * the Electron app passes IPC, a phone page can pass HTTP.
 */
export interface ChatViewProps {
    sessionId: string
    transport: ChatTransport
    /** `command` names what was sent when a command only the terminal can show opened it */
    onOpenTerminal: (command?: string) => void
    fontSize?: number
    preferences?: ChatPreferences
    /**
     * A touch screen (the phone page): Return breaks the line and the Send button sends, and opening a
     * chat does not take the keyboard — as ovis on a phone (Composer.tsx:274-276, docs/guide.md:963).
     */
    touch?: boolean
    phone?: boolean
    /**
     * A device paired view-only (the phone's `watch` role): the conversation is shown, and where the box
     * would be one line says why there is none — the server refuses its sends anyway (403 view_only).
     */
    readOnly?: boolean
    /**
     * Whether `transport.openFile` shows anything. A view-only phone is not given files (decision 0010): there a
     * path the chat names is plain text instead of a button that does nothing (G9).
     */
    canOpenFiles?: boolean
    /**
     * A `climanager://session/…` link the chat shows was clicked: show that session (b2020233). Absent:
     * the link stays words — the same link in the terminal already goes through the app's own handler.
     */
    onSessionLink?: (uri: string) => void
    /**
     * How many turns the chat reads first, and how many more each «Show earlier» adds. The Mac reads
     * CHAT_TURN_LIMIT; the phone a short first page (PHONE_CHAT_TURN_PAGE — fb-1110, ovis' first page).
     */
    turnPage?: number
    /** Only show replies written from this fork time onward; copied parent history stays hidden. */
    forkedAt?: number
    /** A thread uses the same chat, without a second command-bus listener or another thread panel. */
    embedded?: boolean
    /**
     * Drawn in a page's side panel — the Board's or the Map's session panel (fb-1203 cd60f1da · b943c54c): like a
     * thread's (no panel of its own, no Reply in thread, no autofocus) but a whole
     * conversation, so the thread-only empty states and «Show earlier replies» stay off.
     */
    inPanel?: boolean
    /** The message box takes a keyboard nobody has when the chat appears (default true); its own terminal's it always takes. */
    focusOnShow?: boolean
    placeholder?: string
    onOpenSessionTerminal?: (sessionId: string, command?: string) => void
    /** Rename a session from the chat — the thread panel's name (b808043e). Absent: the name is only shown. */
    onRenameSession?: (sessionId: string, name: string) => Promise<boolean>
    /** End a thread from its panel (2dad0b27) — the app asks as its own Delete does. Absent: no button. */
    onEndSession?: (sessionId: string) => void
    /**
     * This session is a reply thread (threadSessionIds — an `opened` relation with an answer anchor): no «Reply in
     * thread» under its answers and no thread chips, so a thread does not grow threads of its own (12bf830d).
     */
    isThread?: boolean
    /**
     * A thread chip under a reply opens that thread as its own session here (the phone page, phone gap ③): the
     * phone is one screen, so there is no thread pane beside the chat — Back returns to this chat. Absent: the
     * chip opens the pane on the right (the Mac).
     */
    onOpenThreadSession?: (childId: string) => void
    /** Shows the turns a thread copied (`forkedAt` goes away) — a star may be on one of them. */
    onShowCopied?: () => void
    /**
     * Drawn first in the conversation's column, scrolling with it — a thread's quoted reply (271a1e32). A function gets
     * `keepPlace`: called right before `forkedAt` changes, it holds the line being read where it is.
     */
    lead?: ReactNode | ((keepPlace: () => void) => ReactNode)
}

/** After Stop, when to look for the prompt Claude puts back in its input box (ms after the last look). */
const STOP_DRAFT_LOOKS = [400, 800, 1500]
/** A thread «Show» waits this long for the new thread to reach the list before it opens the session instead. */
const SHOW_THREAD_WAIT_MS = 4_000
/** How long a turn shown from elsewhere (Mine, a thread's reply) stays lit. */
const FOUND_LIGHT_MS = 1_600

/** A star's message is shown with what was said before it: mid-screen, or with this much above a long one. */
const STAR_ROOM_ABOVE_PX = 12

/** `~` of a remote session's host, as main writes it (RemoteFiles REMOTE_CHAT_HOME). */
const REMOTE_HOME = '/~'

/** Within this many pixels of the end, new turns keep the view pinned to the bottom. */
const STICK_PX = 80
/** "Show earlier" asks for this many more turns. */
const MORE_TURNS = 200
const CLOCK_MS = 5_000
/** The agent's clock and this one may differ by a little. */
const CLOCK_SKEW_MS = 10_000
/** The rail of sent messages shows from this many. */
const RAIL_MIN = 4
/** The rail shows the newest this many. */
const RAIL_MAX = 40
/** The rail needs this much room left of the column (ovis: 32px margin). */
const RAIL_MARGIN_PX = 32

const NAMES: Record<ChatAgent, string> = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', opencode: 'OpenCode' }

/**
 * Where each session's chat was scrolled, and how many turns it showed (ovis chatScrollMemory):
 * back to the same place, unless it was at the end. Written on every scroll — on unmount the
 * scroller is already gone.
 */
const scrollMemory = new Map<string, { top: number; pinned: boolean; limit: number; zoom: number }>()

/**
 * Each session's prompt that Stop took back from Claude's input box into the message box (682ea4de): its turn is
 * folded into one line instead of a sent bubble (f49af50a). Kept past a remount (a view switch); a send ends it.
 */
const returnedPrompts = new Map<string, ReturnedDraft>()
/** The session is gone (its Chat slot unmounted for good): drop its Stop latch. */
export function forgetReturnedPrompt(sessionId: string): void {
    returnedPrompts.delete(sessionId)
}

/** Each session's command list, for telling which sent commands open the terminal. */
const commandLists = new Map<string, Promise<ChatCommand[]>>()
function commandsFor(transport: ChatTransport, sessionId: string): Promise<ChatCommand[]> {
    let list = commandLists.get(sessionId)
    if (!list) {
        list = transport.listCommands(sessionId).then((all) => all.filter((command) => command.source !== 'notice')).catch(() => [])
        commandLists.set(sessionId, list)
    }
    return list
}

interface SentWaiting {
    id: number
    text: string
    at: number
}
let sentSequence = 0
let forkSequence = 0

/**
 * A remote session's chat (decision 0018): the agent and its files are on the host. What would act on
 * this Mac is taken away — Reply in thread (a resume here), `@` files (this Mac's folder) — reading, sending,
 * Stop and question cards stay. An attached file is copied to the host first, where its agent reads it.
 */
function remoteTransport(base: ChatTransport, host: string): ChatTransport {
    const wrapped = Object.create(base) as ChatTransport
    Object.assign(wrapped, {
        fork: undefined,
        getThreads: undefined,
        subscribeThreads: undefined,
        attachFile: (sessionId: string, file: File) =>
            base.uploadRemoteAttachment
                ? base.uploadRemoteAttachment(sessionId, file)
                : Promise.resolve({ status: 'rejected' as const, reason: 'unreadable' as const, message: `Attachments are saved on this Mac, where the agent on ${host} cannot read them.` }),
        searchFiles: async () => [],
        // a path in a remote chat is the host's: no Finder or editor here (the right-click menu keeps Copy)
        revealPath: undefined,
        openPathInEditor: undefined
    })
    return wrapped
}

export function ChatView({ sessionId, transport: baseTransport, onOpenTerminal, fontSize = 14, preferences = {}, touch = false, phone = false, readOnly = false, canOpenFiles = true, onSessionLink, turnPage, forkedAt, embedded = false, inPanel = false, focusOnShow = true, placeholder, onOpenSessionTerminal, onRenameSession, onEndSession, isThread = false, lead, onOpenThreadSession, onShowCopied }: ChatViewProps) {
    const firstTurns = turnPage ?? CHAT_TURN_LIMIT
    const moreTurns = turnPage ?? MORE_TURNS
    // The panel beside the Board or the Map keeps its own place: the same session's Chat may be open in the main
    // view at once, and the narrow panel's scroll and page must not become where that one reopens (#262 review 1).
    const scrollKey = inPanel ? `peek:${sessionId}` : sessionId
    const [limit, setLimit] = useState(() => scrollMemory.get(scrollKey)?.limit ?? firstTurns)
    const { snapshot: sourceSnapshot, refresh } = useConversation(baseTransport, sessionId, limit)
    const remoteHost = sourceSnapshot?.remoteHost
    const transport = useMemo(() => (remoteHost ? remoteTransport(baseTransport, remoteHost) : baseTransport), [baseTransport, remoteHost])
    const snapshot = useMemo(() => {
        if (!sourceSnapshot || forkedAt === undefined) return sourceSnapshot
        const turns = turnsAfterFork(sourceSnapshot.turns, forkedAt)
        return { ...sourceSnapshot, turns, totalTurns: turns.length, truncated: false }
    }, [sourceSnapshot, forkedAt])
    /** a thread in its pane or as a session of its own; a page's side panel keeps the whole-conversation notes */
    const threadTurnsOnly = embedded || (forkedAt !== undefined && !inPanel)
    const earlierThreadReplies = sourceSnapshot !== null && forkedAt !== undefined && hasEarlierThreadReplies(sourceSnapshot, forkedAt)
    // «Copy for agent» numbers an answer among all the conversation's answers — a thread's pane too, so it counts
    // the whole file it read; nothing when part of it is not read (45127b82 review)
    const answerNumbers = useMemo(() => {
        if (!sourceSnapshot || sourceSnapshot.truncated || sourceSnapshot.turns.length < sourceSnapshot.totalTurns) return null
        const numbers = new Map<ConversationTurn, number>()
        for (const turn of sourceSnapshot.turns) if (turn.role === 'assistant') numbers.set(turn, numbers.size + 1)
        return numbers
    }, [sourceSnapshot])
    /** each turn's place in the whole file: what is folded away above a turn does not make it another row */
    const turnPlaces = useMemo(() => {
        const first = sourceSnapshot ? sourceSnapshot.totalTurns - sourceSnapshot.turns.length : 0
        return new Map(sourceSnapshot?.turns.map((turn, index) => [turn, first + index] as const))
    }, [sourceSnapshot])
    const scroller = useRef<HTMLDivElement>(null)
    const column = useRef<HTMLDivElement>(null)
    const composer = useRef<ComposerHandle>(null)
    const queuedRows = useRef<QueuedMessagesHandle>(null)
    /** the message box holds nothing: its send key sends the first queued message now (fb-1123 00c4df83) */
    const [boxEmpty, setBoxEmpty] = useState(true)
    const sendQueuedNow = useCallback((): boolean => queuedRows.current?.sendFirst() ?? false, [])
    const pinned = useRef(true)
    const limitRef = useRef(limit)
    limitRef.current = limit
    const [showJump, setShowJump] = useState(false)
    const [sent, setSent] = useState<SentWaiting[]>([])
    const [now, setNow] = useState(() => Date.now())
    const [picked, setPicked] = useState<number | null>(null)
    const [pickProblem, setPickProblem] = useState<{ signature: string; text: string } | null>(null)
    const [gallery, setGallery] = useState<{ images: GalleryImage[]; index: number } | null>(null)
    const [chatNotice, setChatNotice] = useState<string | { message: string; open: () => void } | null>(null)
    const fileRequest = useRef(0)
    useEffect(() => {
        setChatNotice(null)
        return () => { fileRequest.current++ }
    }, [sessionId, remoteHost])
    useEffect(() => {
        if (typeof chatNotice !== 'string') return
        const timer = setTimeout(() => setChatNotice(null), 8000)
        return () => clearTimeout(timer)
    }, [chatNotice])
    /** the reply the Fork dialog is open on, and where the keyboard was before it opened */
    const [forkTarget, setForkTarget] = useState<ForkTarget | null>(null)
    const [forkProgress, setForkProgress] = useState<ForkProgress | null>(null)
    const [threads, setThreads] = useState<ChatThread[]>([])
    const [threadsLoaded, setThreadsLoaded] = useState(false)
    const [selectedThreadId, setSelectedThreadId] = useState<string | null>(() => openThreadOf(sessionId))
    /** «Mine»: only the person's own messages on screen (96d478ed) — per view, off again in another session */
    const [onlyMine, setOnlyMine] = useState(false)
    /**
     * Messages another session sent and their answers, out of this chat (451d891a · 11352cec) — what Settings › Chat
     * «Messages from other sessions: Hide» does, as a chip: one choice for every chat (fb-1205 2b12a31d, hideAgentsStore).
     */
    const hideAgents = useHidesAgents()
    /** the right-click menu over the conversation (62653864) */
    const [ruleMessage, setRuleMessage] = useState<string | null>(null)
    const [chatMenu, setChatMenu] = useState<ChatMenuTarget | null>(null)
    const closeChatMenu = useCallback(() => setChatMenu(null), [])
    const replyInBox = useCallback((reply: ReplyTo) => composer.current?.replyTo(reply), [])
    /** ⌘F: the find bar over this chat (fb-1201 69b80649); its number bumps to give the box the keyboard again */
    const [find, setFind] = useState<{ open: boolean; focus: number }>({ open: false, focus: 0 })
    /** the Agents chip is in the status row — the shortcut toggles it only then (set where the row decides) */
    const agentsChipShown = useRef(false)
    const [returnedPrompt, setReturnedPrompt] = useState<ReturnedDraft | null>(() => returnedPrompts.get(sessionId) ?? null)
    useEffect(() => {
        setOnlyMine(false)
        setRuleMessage(null)
        setChatMenu(null)
        setFind({ open: false, focus: 0 })
    }, [sessionId])
    const refreshThreads = useRef<(() => void) | null>(null)
    const forkReturnFocus = useRef<HTMLElement | null>(null)
    /** chips open the thread as a session of its own (the phone) rather than in the pane beside the chat */
    const threadsAsSessions = onOpenThreadSession !== undefined
    // The pane beside the chat, its selection and the sidebar's Threads list are the Mac's. The phone (one screen)
    // passes onOpenThreadSession instead; a touch screen without it has no way to show a thread, so no chips either.
    const panelLike = embedded || inPanel
    const hint = useShortcutHint()
    /** a chip's tooltip with its key (653d44b2) — not on a phone, which has no such key */
    const chipTitle = (label: string, action: 'chatOnlyMine' | 'chatHideAgents'): string => (touch ? label : hint(label, action, false))
    const sidePanel = !panelLike && !touch && !threadsAsSessions
    const openThreadSessionRef = useRef(onOpenThreadSession)
    openThreadSessionRef.current = onOpenThreadSession
    const openThreadAsSession = useCallback((childId: string): void => openThreadSessionRef.current?.(childId), [])
    useEffect(() => {
        setThreads([])
        setThreadsLoaded(false)
        // a thread shows no chips of its own (12bf830d): nothing to read or watch
        if (panelLike || isThread || !(sidePanel || threadsAsSessions) || !transport.getThreads) return
        let alive = true
        let revision = 0
        const load = (): void => {
            const requested = ++revision
            void transport.getThreads!(sessionId).then((next) => {
                if (alive && revision === requested) {
                    writingInThread.current = Boolean(document.activeElement?.closest<HTMLTextAreaElement>('[data-testid="chat-thread-panel"] :is(textarea, input)')?.value)
                    setThreads(next)
                    setThreadsLoaded(true)
                }
            }).catch(() => undefined)
        }
        refreshThreads.current = load
        const off = transport.subscribeThreads?.(sessionId, load)
        load()
        return () => {
            alive = false
            refreshThreads.current = null
            off?.()
        }
    }, [sessionId, transport, sidePanel, threadsAsSessions, panelLike, isThread])
    const openThread = useCallback((childId: string): void => {
        setOpenThread(sessionId, childId)
        setSelectedThreadId(childId)
    }, [sessionId])
    // The sidebar's Threads list opens a panel in a view that is already on screen.
    useEffect(() => sidePanel ? onOpenThreadChange(sessionId, setSelectedThreadId) : undefined, [sessionId, sidePanel])
    const writingInThread = useRef(false)
    const closeThread = useCallback((byPerson = true): void => {
        // a reveal still waiting for this panel goes with it — it must not move the chat later
        clearThreadReveal(sessionId)
        setOpenThread(sessionId, null)
        setSelectedThreadId(null)
        // typing in a memo (it moves out of the closing card's chat, fb-1204 7d23416f): the memo keeps the keyboard
        const active = document.activeElement
        if (active instanceof HTMLElement && active.closest('[data-session-memo-panel]')) return
        if (byPerson) window.setTimeout(() => composer.current?.focus(), 0)
    }, [sessionId])
    const selectedThread = sidePanel ? threads.find((thread) => thread.childId === selectedThreadId) : undefined
    // While a thread card is open, this session's memo is drawn in the chat on the left of the card, and the card
    // holds the thread's own memo (fb-1204 7d23416f, components/memoHosts.ts).
    const chatMain = useRef<HTMLDivElement>(null)
    const threadCardOpen = selectedThread !== undefined
    useLayoutEffect(() => {
        const element = chatMain.current
        if (!threadCardOpen || !element) return
        setMemoHost(sessionId, 'main', element)
        return () => clearMemoHost(sessionId, element)
    }, [threadCardOpen, sessionId])
    /** a fork's «Show» pressed before the new thread reached the list (551ee952) */
    const [showingFork, setShowingFork] = useState<string | null>(null)
    useEffect(() => {
        if (threadsLoaded && selectedThreadId && !selectedThread) closeThread(!writingInThread.current)
    }, [threadsLoaded, selectedThreadId, selectedThread, closeThread])
    // the latest link handler without restarting the wait on every render (App passes a new one each time)
    const sessionLink = useRef(onSessionLink)
    sessionLink.current = onSessionLink
    useEffect(() => {
        if (showingFork && threads.some((thread) => thread.childId === showingFork)) {
            openThread(showingFork)
            setShowingFork(null)
        }
    }, [showingFork, threads, openThread])
    // a fork the list never shows (no answer to hang it on): the session itself, as before — armed once per Show
    useEffect(() => {
        if (!showingFork) return
        const timer = window.setTimeout(() => {
            setShowingFork(null)
            sessionLink.current?.(`climanager://session/${showingFork}`)
        }, SHOW_THREAD_WAIT_MS)
        return () => window.clearTimeout(timer)
    }, [showingFork])
    /** «Show» on a new fork: its thread panel beside this chat (551ee952), not a jump to the session. */
    const showFork = useCallback((childId: string): void => {
        if (!sidePanel || !transport.getThreads) {
            onSessionLink?.(`climanager://session/${childId}`)
            return
        }
        if (threads.some((thread) => thread.childId === childId)) {
            openThread(childId)
            return
        }
        setShowingFork(childId)
        refreshThreads.current?.()
    }, [sidePanel, transport, threads, openThread, onSessionLink])
    const zoom = useChatZoom()
    const [railRoom, setRailRoom] = useState(false)
    /** the person's last message has scrolled off the top (edf2aef3) */
    const [lastAbove, setLastAbove] = useState(false)
    const lastSaidIndex = useRef<number | null>(null)
    const measureLastSaid = useCallback((): void => {
        const element = scroller.current
        const index = lastSaidIndex.current
        const turn = index === null ? null : element?.querySelector(`[data-turn-index="${index}"]`)
        setLastAbove(Boolean(element && turn && turn.getBoundingClientRect().bottom <= element.getBoundingClientRect().top))
    }, [])

    // Opening a chat starts where it was left, or at its end.
    useEffect(() => {
        const remembered = scrollMemory.get(scrollKey)
        pinned.current = remembered?.pinned ?? true
        setLimit(remembered?.limit ?? firstTurns)
        earlierAnchor.current = null
        setSent([])
        setPicked(null)
        setGallery(null)
        setForkTarget(null)
        setSelectedThreadId(openThreadOf(sessionId))
        setReturnedPrompt(returnedPrompts.get(sessionId) ?? null)
    }, [sessionId])

    const restored = useRef<string | null>(null)
    /**
     * «Show earlier» puts turns above what is being read: the reader stays on the same line. Kept by hand —
     * Safari on iPhone has no scroll anchoring, and Chrome's would also be undone by the next pinned read.
     */
    const earlierAnchor = useRef<{ fromBottom: number; shown: number } | null>(null)
    const showEarlier = (): void => {
        const element = scroller.current
        pinned.current = false
        if (element && snapshot) earlierAnchor.current = { fromBottom: element.scrollHeight - element.scrollTop, shown: snapshot.turns.length }
        setLimit((current) => current + moreTurns)
    }
    useLayoutEffect(() => {
        const element = scroller.current
        if (!element || !snapshot) return
        const anchor = earlierAnchor.current
        if (anchor && snapshot.turns.length > anchor.shown) {
            earlierAnchor.current = null
            element.scrollTop = element.scrollHeight - anchor.fromBottom
            return
        }
        if (restored.current !== sessionId) {
            restored.current = sessionId
            const remembered = scrollMemory.get(scrollKey)
            if (remembered && !remembered.pinned) {
                const main = chatMain.current
                if (main && remembered.zoom !== chatZoom()) {
                    main.style.zoom = String(remembered.zoom)
                    element.scrollTop = remembered.top
                    const line = innermostAtTop(element)
                    main.style.zoom = ''
                    if (line) scrollToHeldLine(element, line)
                } else {
                    element.scrollTop = remembered.top
                }
                setShowJump(true)
                return
            }
        }
        if (pinned.current) element.scrollTop = element.scrollHeight
    }, [snapshot, sent, sessionId])

    // The turns before a thread's fork come in above what is being read, or leave from there: the reader stays on the
    // same line. Measured from the column's end — the thread's own turns are its tail either way.
    const columnEnd = (): number => ((column.current?.getBoundingClientRect().bottom ?? 0) - (scroller.current?.getBoundingClientRect().top ?? 0)) / chatZoom()
    const keptColumnEnd = useRef<number | null>(null)
    const keepPlace = (): void => { keptColumnEnd.current = columnEnd() }
    useLayoutEffect(() => {
        const kept = keptColumnEnd.current
        keptColumnEnd.current = null
        if (kept !== null && scroller.current) scroller.current.scrollTop += columnEnd() - kept
    }, [forkedAt])

    const onScroll = (): void => {
        const element = scroller.current
        if (!element) return
        // an unfolded document fills the view: only the very end counts, or the next read would push its head off the screen
        const stick = element.querySelector('.chat-doc[data-state="expanded"]') ? 2 : STICK_PX
        const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < stick
        pinned.current = atBottom
        setShowJump(!atBottom)
        measureLastSaid()
        scrollMemory.set(scrollKey, { top: element.scrollTop, pinned: atBottom, limit: limitRef.current, zoom: chatZoom() })
    }

    const onScrollRef = useRef(onScroll)
    onScrollRef.current = onScroll

    const heldLine = useRef<HeldLine | null>(null)
    const drawnZoom = useRef(zoom)
    useLayoutEffect(() => onBeforeChatZoom(() => {
        heldLine.current = scroller.current && !pinned.current ? innermostAtTop(scroller.current) : null
    }), [])
    useLayoutEffect(() => {
        const element = scroller.current
        if (!element || drawnZoom.current === zoom) return
        drawnZoom.current = zoom
        if (heldLine.current) scrollToHeldLine(element, heldLine.current)
        else element.scrollTop = element.scrollHeight
        heldLine.current = null
        onScrollRef.current()
    }, [zoom])

    const resetZoomKeepingFocus = (): void => {
        setChatZoom(1)
        if (composer.current) composer.current.focus()
        else scroller.current?.focus()
    }

    const jumpToEnd = (): void => {
        const element = scroller.current
        if (!element) return
        element.scrollTop = element.scrollHeight
        pinned.current = true
        setShowJump(false)
    }
    /** ⌘↑: the first turn shown — ⌘↓ is the latest (fb-1201 ffe11819, as the terminal's ⌘↑ ⌘↓) */
    const jumpToTop = (): void => {
        const element = scroller.current
        if (!element) return
        pinned.current = false
        element.scrollTop = 0
        onScroll()
    }

    /** One page, keeping one line of the last page in view (ovis pageScrollDistance). */
    const page = useCallback((direction: 1 | -1): void => {
        const element = scroller.current
        if (!element) return
        const line = parseFloat(getComputedStyle(element).lineHeight) || 20
        element.scrollTop += direction * Math.max(1, element.clientHeight - line)
        onScroll()
    }, [sessionId])

    // The app's shortcuts reach this session's chat through the bus (App → sendChatCommand).
    useEffect(
        () => {
            if (embedded) return
            const target = inPanel ? chatMain.current?.closest<HTMLElement>('[data-session-peek]') : sessionId
            if (!target) return
            return onChatCommand(target, (command) => {
                if (command === 'focus') { composer.current?.focus(); moveFocusOutFromUnderCard() }
                else if (command === 'dictation') composer.current?.toggleDictation()
                else if (command === 'find') setFind((current) => ({ open: true, focus: current.focus + 1 }))
                // the status row's chips by keyboard (653d44b2) — Agents only while its chip is there to click
                else if (command === 'onlyMine') setOnlyMine((on) => !on)
                else if (command === 'hideAgents') { if (agentsChipShown.current) setHidesAgents(!hidesAgents()) }
                else page(command === 'pageUp' ? -1 : 1)
            })
        },
        [sessionId, page, embedded, inPanel]
    )

    // The rail needs room beside the column.
    useLayoutEffect(() => {
        const element = scroller.current
        if (!element || typeof ResizeObserver === 'undefined') return
        const measure = (): void => {
            const columnWidth = column.current?.offsetWidth ?? 0
            setRailRoom((element.clientWidth - columnWidth) / 2 >= RAIL_MARGIN_PX)
        }
        measure()
        const observer = new ResizeObserver(measure)
        observer.observe(element)
        return () => observer.disconnect()
    }, [])

    const wasCatchingUp = useRef(false)
    const caughtUpAt = useRef(0)
    const waiting = snapshot?.sentFromQueue?.length
        ? [...sent, ...snapshot.sentFromQueue].sort((a, b) => a.at - b.at)
        : sent
    const waitingRef = useRef(waiting)
    waitingRef.current = waiting
    useEffect(() => {
        if (waiting.length === 0) return
        const timer = window.setInterval(() => setNow(Date.now()), 1000)
        return () => window.clearInterval(timer)
    }, [waiting.length])
    useEffect(() => {
        if (!snapshot || sent.length === 0) {
            wasCatchingUp.current = false
            caughtUpAt.current = 0
            return
        }
        if (wasCatchingUp.current && !snapshot.catchingUpWith) caughtUpAt.current = Date.now()
        wasCatchingUp.current = !!snapshot.catchingUpWith
        const resumed = caughtUpAt.current
        // a user turn with the same words, written after it was sent (a clock a few seconds off still counts)
        const written = snapshot.turns
            .filter((turn) => turn.role === 'user')
            .flatMap((turn) => turn.parts.flatMap((part) => (part.kind === 'text' ? [{ text: part.text.trim(), at: turn.ts ? Date.parse(turn.ts) : NaN }] : [])))
        const arrived = (item: SentWaiting): boolean =>
            written.some((turn) => turn.text === item.text.trim() && (!Number.isFinite(turn.at) || turn.at >= item.at - CLOCK_SKEW_MS))
        setSent((current) => {
            const next = current.filter((item) => !arrived(item) && (snapshot.catchingUpWith || now - Math.max(item.at, resumed) < SENT_WAIT_MS))
            return next.length === current.length ? current : next
        })
    }, [snapshot, sent.length, now])

    // A picked number belongs to one menu.
    const signature = snapshot?.prompt?.signature ?? null
    useEffect(() => setPicked(null), [signature])

    // A terminal-only `/` command typed off the queue (main names it, F18): show the terminal, as
    // `sendText` does for one sent at once. The one already named when this session's chat opened
    // went out before — it is only noted.
    const seenOpened = useRef<{ session: string; id: string | null } | null>(null)
    const openedId = snapshot?.sessionId === sessionId ? snapshot.terminalOpened?.id ?? null : undefined
    const openedCommand = snapshot?.terminalOpened?.command
    useEffect(() => {
        if (openedId === undefined) return
        if (seenOpened.current?.session !== sessionId) {
            seenOpened.current = { session: sessionId, id: openedId }
            return
        }
        if (openedId === null || openedId === seenOpened.current.id) return
        seenOpened.current = { session: sessionId, id: openedId }
        onOpenTerminal(openedCommand)
    }, [openedId, openedCommand, onOpenTerminal, sessionId])

    const cwd = snapshot?.cwd
    const home = snapshot?.home
    const drawsDocuments = preferences.inlineDocuments === true && canOpenFiles && Boolean(transport.openDocument)
    const snapshotAgent = snapshot?.agent ?? null
    const [wantedReply, setWantedReply] = useState<ReplyTo | null>(null)
    const remoteAttachmentUrl = useMemo(
        () => remoteHost && canOpenFiles && !phone ? remotePictureReader(transport, sessionId) : undefined,
        [remoteHost, canOpenFiles, phone, transport, sessionId, snapshot?.conversationId]
    )
    const actions = useMemo<ChatActions>(
        () => ({
            sessionId,
            transport,
            remoteHost,
            remoteAttachmentUrl,
            openPath: (target: string, mode?: ChatOpenMode) => {
                if (!canOpenFiles) return
                const { path, line } = fileLineTarget(target)
                if (remoteHost && transport.openRemoteFile) return transport.openRemoteFile(sessionId, path, line ?? undefined)
                const fetchFile = transport.fetchRemoteFile
                if (remoteHost && fetchFile) {
                    const request = ++fileRequest.current
                    const origin = document.activeElement instanceof HTMLElement ? document.activeElement : null
                    const read = async (local: boolean): Promise<void> => {
                        setChatNotice(local ? 'Checking the file…' : `Copying ${path} from ${remoteHostLabel(remoteHost)}…`)
                        try {
                            const result = await fetchFile(sessionId, path, line ?? undefined)
                            if (request !== fileRequest.current) return
                            if (result.status === 'ok') {
                                if (local) return setChatNotice(`The file is now on ${remoteHostLabel(remoteHost)}. Open the link again.`)
                                setChatNotice(null)
                                transport.openFile(sessionId, result.path, line ?? undefined, mode, path)
                            } else if (!result.localPath) {
                                setChatNotice(result.message)
                            } else if (local) {
                                setChatNotice(null)
                                if (!document.activeElement || document.activeElement === document.body) {
                                    const back = origin?.isConnected && origin.closest('.chat-view') ? origin : composer.current
                                    back?.focus({ preventScroll: true })
                                }
                                transport.openFile(sessionId, result.localPath, line ?? undefined, 'local-preview')
                            } else {
                                setChatNotice({ message: result.message, open: () => void read(true) })
                            }
                        } catch {
                            if (request === fileRequest.current) setChatNotice(`Could not copy ${path} from ${remoteHostLabel(remoteHost)}.`)
                        }
                    }
                    void read(false)
                    return
                }
                if (!remoteHost) transport.openFile(sessionId, resolveChatPath(path, cwd, home), line ?? undefined, mode)
            },
            // a touch screen has no ⌘ or ⌥ to press: its links say only what they open
            openTitle: (target: string) => (touch ? `Open ${target}` : chatOpenTitle(target, isMac)),
            canOpenPaths: canOpenFiles && (!remoteHost || Boolean(transport.openRemoteFile || transport.fetchRemoteFile)),
            openSessionLink: onSessionLink,
            documents: drawsDocuments
                ? {
                      home: remoteHost ? REMOTE_HOME : home,
                      remote: Boolean(remoteHost),
                      open: (path, request) => transport.openDocument!(sessionId, path, request, Boolean(remoteHost)),
                      onResized: () => onScrollRef.current()
                  }
                : null,
            openGallery: (images, index) => setGallery({ images, index }),
            replies: { agentName: snapshotAgent ? NAMES[snapshotAgent] : 'The agent', show: setWantedReply }
        }),
        [sessionId, transport, cwd, home, canOpenFiles, remoteHost, remoteAttachmentUrl, onSessionLink, touch, drawsDocuments, snapshotAgent]
    )

    const sendText = useCallback(
        async (text: string, options?: ChatSendOptions): Promise<ChatSendResult> => {
            // a new message ends Stop's look for the old prompt: that look would read the input box while
            // these words are being typed into it (T74 r2 — the queue lost a message)
            stopRound.current++
            if (stopLook.current !== null) window.clearTimeout(stopLook.current)
            stopLook.current = null
            // the latch stays: until the record shows this new prompt the stopped one is still the last turn, and it is
            // bound to that turn's time, so these words sent again are not hidden (stoppedPromptTurns takes over after)
            // the person's words show at once, faded, while they are typed into the terminal
            const bubble = isCommandText(text) ? null : { id: ++sentSequence, text, at: Date.now() }
            if (bubble) {
                pinned.current = true
                setSent((current) => [...current, bubble])
            }
            let result: ChatSendResult
            try {
                result = await transport.send(sessionId, text, options)
            } catch (error) {
                if (bubble) setSent((current) => current.filter((item) => item.id !== bubble.id))
                throw error
            }
            if (result.status === 'sent') lastSentText.current = text
            // refused, or waiting in the queue (shown there): not on its way
            if (bubble && result.status !== 'sent') setSent((current) => current.filter((item) => item.id !== bubble.id))
            if (result.status === 'sent' && !bubble) {
                const command = terminalCommand(text, await commandsFor(transport, sessionId))
                if (command) onOpenTerminal(command)
            }
            refresh()
            return result
        },
        [onOpenTerminal, refresh, sessionId, transport]
    )

    // which agent, and what this chat last sent, for Stop's follow-up
    const agentRef = useRef<ChatAgent | null>(null)
    agentRef.current = snapshot?.agent ?? null
    const lastSentText = useRef('')
    const stopLook = useRef<number | null>(null)
    const stopRound = useRef(0)
    // a look still pending belongs to the session it started on: leaving it (or unmounting) ends the round
    useEffect(() => () => {
        stopRound.current++
        if (stopLook.current !== null) window.clearTimeout(stopLook.current)
        stopLook.current = null
    }, [sessionId])
    const interrupt = useCallback(async (): Promise<string | null> => {
        const queuedBefore = snapshotRef.current?.queued ?? []
        try {
            const result = await transport.interrupt(sessionId)
            refresh()
            // Claude puts a prompt it had not answered back in its input box: bring it here (682ea4de)
            if (result.status === 'stopped' && agentRef.current === 'claude' && lastSentText.current) {
                const sent = lastSentText.current
                const round = ++stopRound.current
                let tries = 0
                const look = (): void => {
                    stopLook.current = null
                    if (round !== stopRound.current) return
                    void draftBackAfterStop(transport, sessionId, sent).then((outcome) => {
                        if (round !== stopRound.current) return
                        // the prompt is in the message box now, not sent: its turn leaves the chat (f49af50a r2)
                        if (outcome === 'moved') {
                            // bound to that turn: the same words sent again later (terminal, inbox) are a new turn
                            const turns = snapshotRef.current?.turns ?? []
                            const stopped = returnedPromptTurns(turns, sent)
                            const latch: ReturnedDraft = stopped ? { text: sent, ts: turns[stopped.prompt].ts } : { text: sent, ts: null, after: lastPersonTurnTs(turns) }
                            returnedPrompts.set(sessionId, latch)
                            setReturnedPrompt(latch)
                        }
                        if (outcome === 'none' && ++tries < STOP_DRAFT_LOOKS.length) stopLook.current = window.setTimeout(look, STOP_DRAFT_LOOKS[tries])
                    })
                }
                if (stopLook.current !== null) window.clearTimeout(stopLook.current)
                stopLook.current = window.setTimeout(look, STOP_DRAFT_LOOKS[0])
            }
            if (result.status === 'stopped') return null
            if (result.reason === 'not_working') {
                const now = await transport.getConversation(sessionId).catch(() => null)
                const isMessageOnItsWay = queuedBefore.length > 0 || !!now?.queued.length || !!now?.sentFromQueue?.length || waitingRef.current.length > 0
                if (now && !now.working && turnIsOver(now.turns) && !isMessageOnItsWay) return null
            }
            return result.message
        } catch (error) {
            return error instanceof Error ? error.message : String(error)
        }
    }, [refresh, sessionId, transport])

    const confirmPick = useCallback(async (): Promise<void> => {
        const prompt = snapshot?.prompt
        const option = prompt?.options.find((item) => item.number === picked)
        setPicked(null)
        setPickProblem(null)
        if (!prompt || !option) return
        const result = await transport.answerPrompt(sessionId, { signature: prompt.signature, optionIndex: option.index }).catch(() => undefined)
        if (result?.status === 'rejected') setPickProblem({ signature: prompt.signature, text: result.message })
        refresh()
    }, [picked, refresh, sessionId, snapshot?.prompt, transport])

    // stable across snapshots, so the memoized turns do not redraw for it
    const snapshotRef = useRef(snapshot)
    snapshotRef.current = snapshot
    const submitFork = useCallback((request: ChatForkRequest): void => {
        if (!transport.fork) return
        const id = ++forkSequence
        setForkProgress({ id, state: 'opening' })
        void transport.fork(sessionId, request)
            .catch((error): { status: 'rejected'; reason: 'failed'; message: string } => ({ status: 'rejected', reason: 'failed', message: error instanceof Error ? error.message : String(error) }))
            .then((result) => {
                setForkProgress((current) => (current?.id === id ? { id, state: 'done', result } : current))
                if (request.message.trim() && (result.status === 'rejected' || result.messageUnsent)) {
                    showHandoffNotice(sessionId, `${result.status === 'rejected' && result.reason === 'not_known' ? `${result.message} ` : ''}Your first message for ${result.status === 'forked' ? `«${result.name}»` : 'the thread'} is kept here until you close this.`, request.message)
                }
                refreshThreads.current?.()
            })
    }, [sessionId, transport])
    const forkFromTurn = useCallback((index: number, options: boolean): void => {
        const current = snapshotRef.current
        const turn = current?.turns[index]
        if (!current || !turn) return
        const target = { turnIndex: current.totalTurns - current.turns.length + index, turnTs: turn.ts }
        if (touch || options) {
            forkReturnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
            setForkTarget(target)
        } else submitFork({ ...target, scope: 'whole', message: '', quote: false })
    }, [submitFork, touch])
    const openFork = transport.fork && !readOnly && !panelLike && !isThread ? forkFromTurn : undefined
    // closing the dialog gives the keyboard back to where it was (the message box, its caret and draft untouched)
    const closeFork = useCallback((): void => {
        setForkTarget(null)
        const back = forkReturnFocus.current
        forkReturnFocus.current = null
        if (back?.isConnected) window.setTimeout(() => back.focus(), 0)
    }, [])
    const startFork = useCallback(
        (choice: { scope: 'whole' | 'excerpt'; message: string; quote: boolean }): void => {
            const target = forkTarget
            closeFork()
            if (target) submitFork({ ...target, ...choice })
        },
        [closeFork, forkTarget, submitFork]
    )
    const dismissFork = useCallback(() => setForkProgress(null), [])

    const agent = snapshot?.agent ?? null
    const agentName = agent ? NAMES[agent] : 'the agent'
    const prompt = snapshot?.prompt ?? null
    const turns = snapshot?.turns ?? []
    // held a moment: Claude Code 2.1.318 hides its spinner row while an answer streams in, so the
    // screen says «not working» for a second or two mid-turn — the row would blink (4359b4ee). Not once
    // the turn has written its final answer: then it is over, and the row goes at once.
    const lastTurn = turns.at(-1)
    const settled = lastTurn?.done?.noReply || (lastTurn?.role === 'assistant' && endedOnAnswer(lastTurn))
    const heldWorking = useHeldTrue(Boolean(snapshot?.working && !prompt), WORKING_HOLD_MS)
    const working = (snapshot?.working || !settled ? heldWorking : false) && !prompt
    const todos = useMemo(() => latestTodos(turns), [turns])
    const artifacts = useMemo(() => artifactLinks(turns), [turns])
    const lastUser = useMemo(() => {
        for (let index = turns.length - 1; index >= 0; index--) if (turns[index].role === 'user') return turns[index].ts
        return null
    }, [turns])
    const elapsed = useElapsed(working ? lastUser : null)
    // a multiple choice is ticked on the card, not picked by its number
    const typedAnswer =
        touch && prompt && prompt.kind === 'question' && prompt.answerable && !prompt.multi && !(prompt.steps && prompt.steps.length > 1) && prompt.options.some((option) => option.custom)
            ? async (text: string): Promise<string | null> => {
                  try {
                      const result = await transport.answerPrompt(sessionId, { signature: prompt.signature, customText: text })
                      return result.status === 'rejected' ? result.message : null
                  } catch (failure) {
                      return failure instanceof Error ? failure.message : String(failure)
                  } finally {
                      refresh()
                  }
              }
            : undefined
    const ownAnswerNumber = prompt?.answerable && !prompt.multi ? prompt.options.find((option) => option.custom)?.number ?? null : null
    const openOwnAnswer = useRef<() => boolean>(null)
    // Keep the number for this signature, but neither the card nor Enter can confirm it while blocked.
    const activePick = prompt?.answerable && !prompt.multi ? picked : null
    const promptOptions = !prompt ? null
        : !prompt.answerable ? 'terminal'
        : prompt.multi ? []
        : prompt.options.flatMap((option) => (option.number !== null && !option.custom ? [option.number] : []))

    // a latch made before the record had the stopped turn: bound by the first person's turn after it, or dropped
    useEffect(() => {
        if (!returnedPrompt || returnedPrompt.ts !== null) return
        const settled = settleReturnedDraft(turns, returnedPrompt)
        if (settled === returnedPrompt) return
        if (settled) returnedPrompts.set(sessionId, settled)
        else returnedPrompts.delete(sessionId)
        setReturnedPrompt(settled)
    }, [turns, returnedPrompt, sessionId])
    // turns left out of the chat (f49af50a r2): prompts Stop ended before an answer — from the record once another
    // prompt follows, and the last one while Stop's latch says its words went back to the message box
    const hiddenTurns = useMemo(() => {
        const hidden = agent === 'claude' ? stoppedPromptTurns(turns) : new Set<number>()
        const returned = agent === 'claude' && returnedPrompt?.ts ? returnedPromptTurns(turns, returnedPrompt.text, returnedPrompt.ts) : null
        if (returned) for (const at of [returned.prompt, ...returned.markers]) hidden.add(at)
        return hidden
    }, [agent, turns, returnedPrompt])
    // what the agent said back to another session's message: dim with it, or hidden with it (efa3932b r2)
    const apiReplies = useMemo(() => apiReplyTurns(turns), [turns])
    const rows = useMemo(() => messageRows(turns, preferences), [turns, preferences.otherSessionMessages, preferences.messageVisibility, preferences.hideRules])
    const hiddenByRule = (index: number) => rows[index]?.every(row => row.decision.action === 'hide')
    const hasOtherSessions = useMemo(() => rows.some(group => group.some(row => row.turn.via && row.decision.action !== 'hide')), [rows])
    agentsChipShown.current = hasOtherSessions
    const turnFilters = useMemo<TurnFilters>(
        () => ({ onlyMine, hideAgents, hideBySettings: false, hiddenTurns, apiReplies }),
        [onlyMine, hideAgents, hiddenTurns, apiReplies]
    )
    const filteredOut = useMemo(() => {
        if (!onlyMine && !hideAgents) return null
        const otherHidden = rows.some(group => group.some(row => row.decision.kind === 'other' && row.decision.action === 'hide'))
        return turnsFilteredOut(turns, { ...turnFilters, hideBySettings: otherHidden && !hasOtherSessions })
    }, [turns, turnFilters, hasOtherSessions, rows, onlyMine, hideAgents])
    const showFilteredTurns = (chips: readonly ChatFilter[]): void => {
        if (chips.includes('mine')) setOnlyMine(false)
        if (chips.includes('agents')) setHidesAgents(false)
    }
    const rail = useMemo(
        () =>
            turns.flatMap((turn, index) => {
                // the person's own messages: not a stopped prompt, not words the Control API typed (efa3932b)
                if (turn.role !== 'user' || turn.via || hiddenTurns.has(index) || hiddenByRule(index)) return []
                const words = splitReply(userTurnWords(turn)).words.replace(/\n\n/g, ' ')
                return words ? [{ index, words }] : []
            }),
        [turns, hiddenTurns, rows]
    )
    const lastSaid = preferences.pinLastMessage === true ? rail.at(-1) ?? null : null
    lastSaidIndex.current = lastSaid?.index ?? null
    // runs after the scroll position above is settled (useLayoutEffect, in order)
    useLayoutEffect(measureLastSaid, [measureLastSaid, snapshot, sessionId, lastSaid?.index])
    const jumpTo = (index: number) => {
        const selector = `[data-turn-index="${index}"]`
        const target = scroller.current?.querySelector<HTMLElement>(`${selector}:has([data-chat-message-words], [data-testid="chat-answer"])`)
            ?? scroller.current?.querySelector<HTMLElement>(selector)
        if (!target) return
        pinned.current = false
        target.scrollIntoView({ block: 'start' })
        return target
    }
    const [reveal, setReveal] = useState<{ index: number; as: 'turn' | 'star' | 'answer' | 'message' } | null>(null)
    const revealTurn = (index: number, as: 'turn' | 'star' | 'answer' | 'message' = 'turn'): void => setReveal({ index, as })
    useLayoutEffect(() => {
        if (!reveal) return
        setReveal(null)
        const turn = jumpTo(reveal.index)
        if (!turn) return
        turn.toggleAttribute('data-star-found', reveal.as === 'star')
        turn.toggleAttribute('data-answer-found', reveal.as === 'answer')
        turn.toggleAttribute('data-message-found', reveal.as === 'message')
        if (reveal.as !== 'turn' && scroller.current) {
            const box = scroller.current
            const room = Math.max(STAR_ROOM_ABOVE_PX, (box.clientHeight - turn.offsetHeight) / 2)
            // near either end the turn cannot reach that height: measured from where it is, it still stays in view
            box.scrollTop += (turn.getBoundingClientRect().top - box.getBoundingClientRect().top) / chatZoom() - room
        }
        turn.classList.remove('chat-turn-found')
        void turn.offsetWidth
        turn.classList.add('chat-turn-found')
        window.setTimeout(() => turn.classList.remove('chat-turn-found'), FOUND_LIGHT_MS)
        onScroll()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [reveal])
    /**
     * «Mine» (fb-1201 23e5f21f): a press on one of the person's messages shows it in the whole conversation. Not a
     * press that ends a text selection, nor one on its copy button or a link inside it.
     */
    const showMineInPlace = (event: { target: EventTarget }): void => {
        if (!onlyMine) return
        const target = event.target as HTMLElement
        const turn = target.closest<HTMLElement>('.chat-turn-user[data-turn-index]')
        if (!turn || target.closest('button, a, input, textarea, [role="button"]')) return
        if (window.getSelection()?.toString()) return
        setOnlyMine(false)
        revealTurn(Number(turn.dataset.turnIndex))
    }
    // a thread opened from the sidebar's Threads list: its parent reply, shown and lit (fb-1201 9f8c6615). The
    // phone has no Threads list and no pane (sidePanel false), a thread's own pane none either (embedded).
    const [revealAsked, setRevealAsked] = useState(0)
    useEffect(() => (sidePanel ? onThreadRevealRequest(sessionId, () => setRevealAsked((n) => n + 1)) : undefined), [sessionId, sidePanel])
    useEffect(() => {
        if (!sidePanel || !selectedThread || !sourceSnapshot) return
        if (pendingThreadReveal(sessionId) !== selectedThread.childId) return
        const reply = replyForThread(sourceSnapshot, selectedThread)
        if (reply) {
            clearThreadReveal(sessionId)
            setOnlyMine(false)
            revealTurn(sourceSnapshot.turns.indexOf(reply))
            return
        }
        // not among the turns loaded: load further back (bounded by the conversation's length), then look again
        const loaded = sourceSnapshot.turns.length
        const readable = Math.min(sourceSnapshot.totalTurns, CHAT_TURN_MAX)
        if (loaded >= readable || sourceSnapshot.truncated) {
            clearThreadReveal(sessionId)
            return
        }
        const wanted = selectedThread.turnIndex !== undefined ? sourceSnapshot.totalTurns - selectedThread.turnIndex + 1 : loaded + moreTurns
        const target = sourceSnapshot.agent === 'claude' && wanted <= loaded && readable === sourceSnapshot.totalTurns ? readable : wanted
        setLimit((current) => Math.max(current, Math.min(readable, target)))
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [selectedThread, sourceSnapshot, sessionId, sidePanel, revealAsked])
    const { marks: starMarks, press: pressStar, refAt: starRefAt, noting: starNoting, note: noteStar } = useStars({ stars: transport.stars, sessionId, source: sourceSnapshot, shown: snapshot, onError: setChatNotice })
    const starPick = useStarPick({ stars: panelLike ? undefined : transport.stars, sessionId, source: sourceSnapshot, marks: starMarks, refAt: starRefAt, view: chatMain, onError: setChatNotice })
    useWantedStar({
        stars: panelLike ? undefined : transport.stars,
        sessionId,
        source: sourceSnapshot,
        readTurns: (count) => setLimit((current) => Math.max(current, count)),
        show: (sourceIndex) => {
            const index = sourceSnapshot ? turns.indexOf(sourceSnapshot.turns[sourceIndex]) : -1
            if (index < 0 && forkedAt !== undefined && onShowCopied) {
                onShowCopied()
                return 'unfolding'
            }
            if (index < 0 || !turnShown(turns[index], index, { ...turnFilters, onlyMine: false })) return false
            setOnlyMine(false)
            revealTurn(index, 'star')
            return true
        }
    })
    useEffect(() => setWantedReply(null), [sessionId])
    useEffect(() => {
        if (!wantedReply || !sourceSnapshot) return
        const found = replyTurnIndex(sourceSnapshot.turns, wantedReply, sourceSnapshot.turns.length >= sourceSnapshot.totalTurns && !sourceSnapshot.truncated)
        const readable = Math.min(sourceSnapshot.totalTurns, CHAT_TURN_MAX)
        if (found < 0 && sourceSnapshot.turns.length < readable) {
            setLimit((current) => Math.max(current, readable))
            return
        }
        const index = found < 0 ? -1 : turns.indexOf(sourceSnapshot.turns[found])
        if (found >= 0 && index < 0 && forkedAt !== undefined && onShowCopied) {
            onShowCopied()
            return
        }
        setWantedReply(null)
        const mine = wantedReply.target === 'user'
        const kind = mine ? 'message' : 'answer'
        if (index < 0) {
            setChatNotice(`That ${kind} is not in the part of this conversation that can be shown here.`)
        } else if (!turnShown(turns[index], index, { ...turnFilters, onlyMine: false })) {
            setChatNotice(`That ${kind} is hidden here.`)
        } else {
            setOnlyMine(false)
            revealTurn(index, kind)
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [wantedReply, sourceSnapshot, forkedAt])
    const quotedReply = useMemo(() => {
        if (!selectedThread || !sourceSnapshot) return ''
        const reply = replyForThread(sourceSnapshot, selectedThread)
        if (!reply) return ''
        return replyQuote(reply)
    }, [selectedThread, sourceSnapshot])

    const canReply = !readOnly && !snapshot?.exited
    const replyToTurn = useCallback((index: number): void => {
        const turn = snapshotRef.current?.turns[index]
        if (!turn) return
        const reply = wholeReply(turn)
        if (reply) replyInBox(reply)
    }, [replyInBox])
    const readPick = (): { reply: ReplyTo; range: Range; text: string } | null => {
        const selection = window.getSelection()
        const text = selection?.toString().trim() ?? ''
        if (!canReply || !snapshot || !text || !selection || selection.rangeCount === 0) return null
        const range = selection.getRangeAt(0)
        const bodyOf = (node: Node): Element | null => {
            const element = node instanceof Element ? node : node.parentElement
            return element?.closest('[data-testid="chat-answer"], [data-chat-message-words]') ?? null
        }
        const start = bodyOf(range.startContainer)
        const end = bodyOf(range.endContainer)
        const row = start?.closest<HTMLElement>('[data-turn-index]')
        if (!row || end?.closest('[data-turn-index]') !== row || !scroller.current?.contains(row)) return null
        const turn = snapshot.turns[Number(row.dataset.turnIndex)]
        if (!turn || (turn.role === 'user' && (turn.via || start !== end))) return null
        const quote = cutQuote(text, REPLY_PICK_MAX)
        const reply: ReplyTo = turn.role === 'user'
            ? { target: 'user', at: turn.ts, quote }
            : { at: turn.end_ts ?? turn.ts, quote }
        return { reply, range, text }
    }

    return (
        <ChatActionsContext.Provider value={actions}>
            <div
                className={`chat-view${selectedThread ? ' has-thread' : ''}`}
                data-testid="chat-view"
                data-session-id={sessionId}
                data-touch={touch ? 'true' : undefined}
                data-thread-embedded={panelLike ? 'true' : undefined}
                // the find button and the session memo's toggle float over this chat's top right (chat.css, 8974e535)
                data-top-buttons={sidePanel ? 'true' : undefined}
                style={{ fontSize: `${fontSize}px` }}
                // keep click focus inside `.chat-view` (e.g. inside a ThreadPanel/SessionPeekPanel whose <aside> has tabIndex=-1)
                // so ⌘↑/⌘↓ and PageUp/PageDown reach this handler (fb-1206 d4304647)
                tabIndex={-1}
                onKeyDownCapture={(event) => {
                    if ((event.target as HTMLElement).closest('.chat-view') !== event.currentTarget) return
                    // plain PageUp/PageDown read the chat, even from the message box (its draft and caret stay)
                    if ((event.key === 'PageUp' || event.key === 'PageDown') && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
                        event.preventDefault()
                        page(event.key === 'PageUp' ? -1 : 1)
                    }
                    // ⌘↓ the latest message, ⌘↑ the first one shown (fb-1201 ffe11819) — the terminal's ⌘↑ ⌘↓. In a box
                    // with words past the caret the key is the box's own (its caret to the end or start)
                    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && (isMac ? event.metaKey && !event.ctrlKey : event.ctrlKey && !event.metaKey) && !event.altKey && !event.shiftKey) {
                        const box = event.target
                        if (box instanceof HTMLTextAreaElement || box instanceof HTMLInputElement) {
                            const rest = event.key === 'ArrowDown' ? box.value.slice(box.selectionEnd ?? box.value.length) : box.value.slice(0, box.selectionStart ?? 0)
                            if (rest.length > 0) return
                        }
                        event.preventDefault()
                        if (event.key === 'ArrowDown') jumpToEnd()
                        else jumpToTop()
                    }
                }}
                onDragOver={(event) => {
                    if (event.dataTransfer.types.includes('Files')) event.preventDefault()
                }}
                onDrop={(event) => {
                    if ((event.target as HTMLElement).closest('.chat-view') !== event.currentTarget) return
                    if (event.dataTransfer.files.length === 0) return
                    event.preventDefault()
                    composer.current?.addFiles(Array.from(event.dataTransfer.files))
                }}
            >
                <div
                    className="chat-main"
                    ref={chatMain}
                    data-prompt={prompt ? true : undefined}
                    data-chat-zoom={zoom === 1 ? undefined : zoom < 1 ? 'out' : 'in'}
                    style={zoom === 1 ? undefined : ({ '--chat-zoom': zoom } as CSSProperties)}
                >
                {railRoom && rail.length >= RAIL_MIN && (
                    <nav className="chat-rail" aria-label="Your messages" data-testid="chat-rail">
                        {rail.slice(-RAIL_MAX).map((item) => (
                            <button key={item.index} type="button" className="chat-rail-dash" data-testid="chat-rail-dash" title={item.words.slice(0, 120)} aria-label={`Go to: ${item.words.slice(0, 60)}`} onClick={() => jumpTo(item.index)} />
                        ))}
                    </nav>
                )}
                {/* a thread, or a chat with its thread open, does without it (66e5ad19) */}
                {!embedded && !selectedThread && lastSaid && lastAbove && !starPick && <PinnedLastMessage key={lastSaid.index} words={lastSaid.words} onGo={() => jumpTo(lastSaid.index)} />}
                {sidePanel && (
                    <button
                        type="button"
                        className="chat-find-open"
                        data-testid="chat-find-open"
                        data-chat-find-open={sessionId}
                        title={hint('Find in Chat', 'findInChat')}
                        aria-label="Find in Chat"
                        onClick={() => setFind((current) => ({ open: true, focus: current.focus + 1 }))}
                    >
                        <Search size={14} aria-hidden="true" />
                    </button>
                )}
                {find.open && (
                    <ChatFind
                        scroller={scroller}
                        version={`${snapshot?.turns.length ?? 0}:${snapshot?.revision ?? ''}:${onlyMine}:${hideAgents}`}
                        focusKey={find.focus}
                        partial={Boolean(snapshot && (snapshot.truncated || snapshot.totalTurns > snapshot.turns.length))}
                        onClose={() => {
                            setFind((current) => ({ open: false, focus: current.focus }))
                            // a touch screen (the phone's 🔍): focusing the message box would raise the keyboard nobody asked for
                            if (!touch) window.setTimeout(() => composer.current?.focus(), 0)
                        }}
                    />
                )}
                {starPick && (
                    <div className="chat-star-pick" data-testid="chat-star-pick" role="status">
                        <Star size={14} fill="currentColor" aria-hidden="true" />
                        <span className="chat-star-pick-words">Click the message the star should move to</span>
                        <Button className="-my-1" data-testid="chat-star-pick-cancel" onClick={starPick.cancel}>Cancel <kbd>Esc</kbd></Button>
                    </div>
                )}
                <div className="chat-scroll" ref={scroller} tabIndex={-1} onScroll={onScroll} onClick={showMineInPlace} data-star-picking={starPick ? 'true' : undefined}
                    onClickCapture={starPick ? (event) => {
                        const turn = (event.target as HTMLElement).closest<HTMLElement>('[data-turn-index]')
                        if (!turn) return
                        event.preventDefault()
                        event.stopPropagation()
                        if (turn.dataset.starPlace !== 'now') starPick.choose(Number(turn.dataset.turnIndex))
                    } : undefined}
                    data-testid="chat-scroll" data-only-mine={onlyMine ? 'true' : undefined}
                    onContextMenu={touch || starPick ? undefined : (event) => {
                        const selected = chatMenuText(event.target, event.currentTarget)
                        const bubble = (event.target as Element).closest('.chat-user-bubble')?.closest<HTMLElement>('[data-turn-index]')
                        const turn = bubble && turns[Number(bubble.dataset.turnIndex)]
                        const message = turn && transport.addHideRule && !readOnly ? splitReply(userTurnWords(turn)).words : undefined
                        const text = selected || message
                        if (!text) return
                        event.preventDefault()
                        const pick = readPick()
                        const reply = pick?.text === text ? pick.reply : !selected && turn && canReply ? wholeReply(turn) : undefined
                        setChatMenu({ x: event.clientX, y: event.clientY, text, message, bubbleOnly: !selected, reply })
                    }}>
                    <div className="chat-column" ref={column}>
                        {typeof lead === 'function' ? lead(keepPlace) : lead}
                        {snapshot === null ? (
                            <ReadingConversation />
                        ) : threadTurnsOnly && threadPaneWaiting(snapshot) !== null ? (
                            threadPaneWaiting(snapshot) === 'starting' ? (
                                <ThreadStarting earlierThreadReplies={earlierThreadReplies} onShowEarlier={showEarlier} />
                            ) : (
                            <div className="chat-empty" data-testid="chat-thread-empty">
                                No replies yet — write below.
                                {earlierThreadReplies && <button type="button" className="chat-link-button" data-testid="chat-show-earlier" onClick={showEarlier}>Show earlier replies</button>}
                            </div>
                            )
                        ) : snapshot.unavailable === 'not-found' && snapshot.agent !== null ? (
                            // a new Claude session writes its file with the first message: nothing is wrong yet
                            <NoTurnsYet missingFile onOpenTerminal={() => onOpenTerminal()} />
                        ) : snapshot.unavailable ? (
                            <Unavailable snapshot={snapshot} onOpenTerminal={() => onOpenTerminal()} />
                        ) : (
                            <Turns revealIndex={reveal?.index} rows={rows} snapshot={snapshot} places={turnPlaces} answerNumbers={answerNumbers} foldWork={preferences.foldWork !== false} onFork={openFork} starMarks={starMarks} onStar={transport.stars && !readOnly ? pressStar : undefined} starNoting={starPick ? null : starNoting} onStarNote={noteStar} starPlaces={starPick?.places} onReply={canReply ? replyToTurn : undefined} progressReports={preferences.progressReports === true} onShowEarlier={showEarlier} threads={threads} onOpenThread={isThread ? undefined : sidePanel ? openThread : threadsAsSessions && !embedded ? openThreadAsSession : undefined} threadView={threadTurnsOnly} hasEarlierThreadReplies={earlierThreadReplies} filters={turnFilters}
                                notice={filteredOut && <FilteredOutNotice result={filteredOut} onShow={showFilteredTurns} onOpenSettings={transport.openChatSettings} />} />
                        )}
                        {waiting.length > 0 && (
                            <div className="chat-sent" data-testid="chat-sent-waiting">
                                {waiting.map((item) => (
                                    <div key={item.id} className="chat-turn chat-turn-user">
                                        <div className="chat-user-bubble is-sending" data-testid="chat-sent-bubble">
                                            <MessageWords text={item.text} />
                                            {now - item.at >= CLOCK_MS && <Clock size={11} className="chat-sent-clock" aria-label="Not written yet" data-testid="chat-sent-clock" />}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                        {snapshot && (
                            <QueuedMessages
                                ref={queuedRows}
                                sendNowKey={boxEmpty && !readOnly && !prompt ? sendKeyName(preferences, touch, isMac) : null}
                                sessionId={sessionId}
                                transport={transport}
                                queued={snapshot.queued}
                                unsent={snapshot.unsent}
                                held={snapshot.queueHeld}
                                onOpenTerminal={() => onOpenTerminal()}
                                agentName={agentName}
                                onEdit={(text, from) => (composer.current ? composer.current.editText(text, from) : appendDraft(from, text))}
                                onChanged={refresh}
                            />
                        )}
                        {working && snapshot?.retry && (
                            <div className="chat-working is-retrying" data-testid="chat-retrying" role="status">
                                <AlertTriangle size={13} className="text-amber-300 shrink-0" aria-hidden="true" />
                                <span className="chat-retrying-words">{agentName} — {retryWords(snapshot.retry)}</span>
                                <span className="chat-working-hint">Esc stops</span>
                            </div>
                        )}
                        {working && !snapshot?.retry && (
                            <div className="chat-working" data-testid="chat-working">
                                <Loader2 size={13} className="animate-spin text-blue-300" aria-hidden="true" /> {agentName} is working…
                                {elapsed && (
                                    <span className="chat-working-time" data-testid="chat-working-time">
                                        {elapsed}
                                    </span>
                                )}
                                <span className="chat-working-hint">Esc stops</span>
                            </div>
                        )}
                    </div>
                </div>
                {!touch && <ReplyToSelection scroller={scroller} touch={false} hidden={chatMenu !== null || starPick !== null} read={readPick} onReply={replyInBox} />}
                <div className="chat-bottom">
                    {showJump && (
                        <button type="button" className="chat-jump" data-testid="chat-jump" onClick={jumpToEnd} aria-label="Jump to the latest message" title={touch ? 'Jump to the latest message' : `Jump to the latest message (${isMac ? '⌘↓' : 'Ctrl+↓'})`}>
                            <ArrowDown size={14} />
                        </button>
                    )}
                    {touch && <ReplyToSelection scroller={scroller} touch hidden={false} read={readPick} onReply={replyInBox} />}
                    <CatchingUp key={sessionId} host={snapshot?.catchingUpWith} />
                    <div className="chat-column">
                        {prompt && (
                            <PromptCard
                                key={prompt.agent === 'opencode' ? prompt.dialog : sessionId}
                                sessionId={sessionId}
                                prompt={prompt}
                                transport={transport}
                                onOpenTerminal={() => onOpenTerminal()}
                                onAnswered={refresh}
                                picked={activePick}
                                pickProblem={pickProblem?.signature === prompt.signature ? pickProblem.text : null}
                                onConfirmPick={() => void confirmPick()}
                                onCancelPick={() => setPicked(null)}
                                readOnly={readOnly}
                                quickApprovals={!touch && !phone}
                                customInComposer={typedAnswer !== undefined}
                                openOwnAnswer={openOwnAnswer}
                            />
                        )}
                        {(snapshot?.exited || readOnly) && <ZoomBadge zoom={zoom} onReset={resetZoomKeepingFocus} />}
                        {snapshot?.exited === 'host' ? (
                            <p className="chat-read-only" data-testid="chat-exited" data-exited="host">
                                The terminal host stopped this session's shell. Press Enter in the terminal to start a new one here.{' '}
                                <button type="button" className="chat-link-button" data-testid="chat-exited-open-terminal" onClick={() => onOpenTerminal()}>
                                    Open Terminal
                                </button>
                            </p>
                        ) : snapshot?.exited === 'resumable' ? (
                            <p className="chat-read-only" data-testid="chat-exited" data-exited="resumable">
                                The shell in this session has exited. The conversation comes back here the next time CLI Manager starts — there is no need to close the session.
                            </p>
                        ) : snapshot?.exited === 'shell' ? (
                            <p className="chat-read-only" data-testid="chat-exited" data-exited="shell">
                                The shell in this session has exited. Close it and open a new one.
                            </p>
                        ) : readOnly ? (
                            <p className="chat-read-only" data-testid="chat-read-only">
                                View only — pair this device again on the Mac with “Code — can type” to write here.
                            </p>
                        ) : (
                        <Composer
                            ref={composer}
                            sessionId={sessionId}
                            transport={transport}
                            agentName={agentName}
                            codex={agent === 'codex'}
                            openCode={agent === 'opencode'}
                            openCodeSnapshot={snapshot?.sessionId === sessionId && snapshot.agent === 'opencode' ? snapshot : undefined}
                            builtinsAtStartOnly={agent === 'agy'}
                            shortSkills={agent === 'claude'}
                            working={working}
                            draftTarget={snapshot?.sessionId === sessionId ? snapshot.draftTarget : undefined}
                            commandsKey={snapshot?.sessionId === sessionId ? snapshot.commandsKey : undefined}
                            readingConversation={snapshot?.sessionId !== sessionId}
                            promptDialog={prompt ? prompt.dialog ?? JSON.stringify([prompt.kind, prompt.question, prompt.options.map((o) => o.label)]) : null}
                            promptOptions={promptOptions}
                            pendingPick={activePick !== null}
                            onTypedAnswer={typedAnswer}
                            ownAnswer={ownAnswerNumber === null ? undefined : { number: ownAnswerNumber, ...(typedAnswer ? {} : { focus: () => openOwnAnswer.current?.() ?? false }) }}
                            onPick={setPicked}
                            onConfirmPick={() => void confirmPick()}
                            onCancelPick={() => setPicked(null)}
                            preferences={preferences}
                            touch={touch}
                            autoFocus={panelLike ? false : focusOnShow || 'from-terminal'}
                            escapeStops={!inPanel}
                            placeholder={placeholder}
                            onSend={sendText}
                            onInterrupt={interrupt}
                            onOpenTerminal={() => onOpenTerminal()}
                            onShowSession={onSessionLink ? (id) => onSessionLink(`climanager://session/${id}`) : undefined}
                            queuedCount={snapshot?.queued.length ?? 0}
                            onSendQueuedNow={sendQueuedNow}
                            onEmptyChange={setBoxEmpty}
                            suggestion={agent === 'claude' ? snapshot?.suggestion ?? null : null}
                            status={
                                <>
                                    <ZoomBadge zoom={zoom} onReset={resetZoomKeepingFocus} />
                                    <PlanChip items={todos} />
                                    <ArtifactsChip links={artifacts} onOpen={(url) => transport.openLink(url)} />
                                    <ModeChip agent={agent} meta={snapshot?.meta ?? null} />
                                    <BackgroundChip meta={snapshot?.meta ?? null} transport={transport} sessionId={sessionId} />
                                    {/* only what the person said, to read back over it (96d478ed) */}
                                    <button type="button" className="chat-chip chat-mine-toggle" data-testid="chat-only-mine" aria-pressed={onlyMine}
                                        title={chipTitle(onlyMine ? 'Show the whole conversation' : 'Show only your messages — not answers, nor messages other sessions sent', 'chatOnlyMine')} onClick={() => setOnlyMine((on) => !on)}>
                                        <UserRound size={12} aria-hidden="true" /> {onlyMine ? 'Only mine' : 'Mine'}
                                    </button>
                                    {hasOtherSessions && (
                                        <button type="button" className="chat-chip chat-mine-toggle" data-testid="chat-hide-agents" aria-pressed={hideAgents}
                                            aria-label={hideAgents ? 'Agents hidden' : 'Agents'}
                                            title={chipTitle(hideAgents ? 'Show what other sessions sent — in every chat' : 'Hide what other sessions sent, and the answers to it — in every chat', 'chatHideAgents')} onClick={() => setHidesAgents(!hideAgents)}>
                                            {/* a phone's row is narrow: the icon alone, its name read out */}
                                            <Bot size={12} aria-hidden="true" /> {!touch && (hideAgents ? 'Agents hidden' : 'Agents')}
                                        </button>
                                    )}
                                    <span className="chat-status-spacer" />
                                    <ModelChip agent={agent === 'agy' || agent === 'opencode' ? null : agent} readOnly={agent === 'agy' || agent === 'opencode'} meta={snapshot?.meta ?? null} working={working} onCommand={sendText} onOpenTerminal={() => onOpenTerminal()} />
                                    <ContextChip meta={snapshot?.meta ?? null} canCompact={!working && !prompt} onCompact={() => void sendText('/compact')} />
                                </>
                            }
                        />
                        )}
                    </div>
                </div>
                {chatMenu && <ChatContextMenu target={chatMenu} sessionId={sessionId} transport={transport} onClose={closeChatMenu} onReply={replyInBox} onHide={setRuleMessage} />}
                {ruleMessage && transport.addHideRule && <RuleDialog message={ruleMessage} rules={preferences.hideRules ?? []}
                    onClose={() => setRuleMessage(null)} onSave={transport.addHideRule} />}
                {gallery && <ImageLightbox images={gallery.images} start={gallery.index} onClose={() => setGallery(null)} />}
                {chatNotice && (
                    <div data-remote-file-notice role="status" className="absolute left-1/2 -translate-x-1/2 bottom-24 z-30 w-max max-w-[80%] flex items-center gap-2 pl-3 pr-1.5 py-1.5 rounded-md bg-[#1b1d24] border border-white/15 shadow-xl text-xs text-gray-200">
                        <span className="min-w-0 [overflow-wrap:anywhere]">{typeof chatNotice === 'string' ? chatNotice : chatNotice.message}</span>
                        {typeof chatNotice !== 'string' && <Button onClick={chatNotice.open}>Open</Button>}
                        <Button iconOnly aria-label="Dismiss" title="Dismiss" onClick={() => { fileRequest.current++; setChatNotice(null) }}>×</Button>
                    </div>
                )}
                {forkTarget && snapshot && (
                    <ForkDialog
                        agent={agent === 'codex' ? 'codex' : 'claude'}
                        wholeUnavailable={snapshot.agent === null || snapshot.unavailable ? 'The conversation file is not there yet, so the agent cannot carry it over.' : null}
                        touch={touch}
                        onCancel={closeFork}
                        onFork={startFork}
                    />
                )}
                {forkProgress && (
                    <ForkNotice
                        progress={forkProgress}
                        onShow={onSessionLink || (sidePanel && transport.getThreads) ? showFork : undefined}
                        onDismiss={dismissFork}
                    />
                )}
                </div>
                {selectedThread && (
                    <ThreadPanel thread={selectedThread} onClose={() => closeThread()}
                        onRename={onRenameSession && !readOnly ? (name) => onRenameSession(selectedThread.childId, name) : undefined}
                        onEnd={onEndSession && !readOnly ? () => onEndSession(selectedThread.childId) : undefined}
                        onOpenSession={onSessionLink ? () => onSessionLink(`climanager://session/${selectedThread.childId}`) : undefined}>
                        <ChatView key={selectedThread.childId} sessionId={selectedThread.childId} transport={transport}
                            onOpenTerminal={(command) => onOpenSessionTerminal ? onOpenSessionTerminal(selectedThread.childId, command) : onSessionLink?.(`climanager://session/${selectedThread.childId}`)}
                            fontSize={fontSize} preferences={preferences} readOnly={readOnly} canOpenFiles={canOpenFiles}
                            onSessionLink={onSessionLink} forkedAt={selectedThread.forkedAt} embedded placeholder="Reply in thread…"
                            lead={<ThreadQuote quote={quotedReply} agentName={agentName} />} />
                    </ThreadPanel>
                )}
            </div>
        </ChatActionsContext.Provider>
    )
}

/**
 * How long a thread's panel says «starting» while its agent is not seen up (2dcbc1c9). An agent whose input line is
 * drawn ends it at once (threadPaneWaiting); past this the panel falls back to the plain empty state for one whose
 * screen is not read.
 */
const THREAD_STARTING_MS = 20_000

/**
 * A thread whose session's agent is not up yet (no input line drawn, no conversation) — what a reply
 * thread looks like right after «Reply in thread», before the child agent is up. A spinner instead of «No replies
 * yet — write below», which reads as a ready, empty thread.
 */
function ThreadStarting({ earlierThreadReplies, onShowEarlier }: { earlierThreadReplies: boolean; onShowEarlier: () => void }) {
    const [settled, setSettled] = useState(false)
    useEffect(() => {
        const timer = window.setTimeout(() => setSettled(true), THREAD_STARTING_MS)
        return () => window.clearTimeout(timer)
    }, [])
    return (
        <div className="chat-empty" data-testid={settled ? 'chat-thread-empty' : 'chat-thread-starting'}>
            {settled ? (
                <>No replies yet — write below.</>
            ) : (
                <><span><Loader2 size={16} className="animate-spin" style={{ display: 'inline', verticalAlign: '-3px', marginRight: 6 }} aria-hidden="true" />Starting the session…</span>
                <p className="chat-reading-slow">The thread opens when its agent is up; you can write below meanwhile.</p></>
            )}
            {earlierThreadReplies && <button type="button" className="chat-link-button" data-testid="chat-show-earlier" onClick={onShowEarlier}>Show earlier replies</button>}
        </div>
    )
}

/** a read the Mac answers in a blink; past this the person is told why it waits (fb-1112) */
const SLOW_READ_MS = 4_000

/**
 * The first read of a conversation. A Mac busy with other work (builds, many agents) answers late; the
 * phone over a slow link later still — after SLOW_READ_MS the screen says so instead of only spinning.
 */
function ReadingConversation() {
    const [slow, setSlow] = useState(false)
    useEffect(() => {
        const timer = window.setTimeout(() => setSlow(true), SLOW_READ_MS)
        return () => window.clearTimeout(timer)
    }, [])
    return (
        <div className="chat-empty" data-testid="chat-reading">
            <Loader2 size={16} className="animate-spin" /> Reading the conversation…
            {slow && (
                <p className="chat-reading-slow" data-testid="chat-reading-slow">
                    Taking longer than usual — the Mac may be busy with other work.
                </p>
            )}
        </div>
    )
}

/** A pinned message this many lines long, or shorter, opens where it is; a longer one goes to the message (babcdbc9). */
const PINNED_OPEN_MAX_LINES = 8

/**
 * The person's last message over the chat once it scrolled away (edf2aef3). Cut to two lines; a click opens
 * the rest in place when it is short enough (babcdbc9: «the box grows to show it — past N lines, go up to it»),
 * and goes to the message when it is longer or nothing was cut.
 */
function PinnedLastMessage({ words, onGo }: { words: string; onGo: () => void }) {
    const [expanded, setExpanded] = useState(false)
    const text = useRef<HTMLSpanElement>(null)
    const press = (): void => {
        if (expanded) return setExpanded(false)
        const element = text.current
        if (!element) return onGo()
        const line = parseFloat(getComputedStyle(element).lineHeight) || 20
        const cut = element.scrollHeight > element.clientHeight + 1
        const lines = Math.round(element.scrollHeight / line)
        if (cut && lines <= PINNED_OPEN_MAX_LINES) setExpanded(true)
        else onGo()
    }
    return (
        <div className="chat-pinned-last" data-testid="chat-pinned-last" data-expanded={expanded ? 'true' : 'false'}>
            <button type="button" className="chat-pinned-last-toggle" data-testid="chat-pinned-last-toggle" title={expanded ? 'Fold it' : 'Show your last message'} aria-expanded={expanded} onClick={press}>
                <CornerRightUp size={12} aria-hidden="true" />
                <span className="chat-pinned-last-text" data-testid="chat-pinned-last-text" ref={text}>
                    {words}
                </span>
            </button>
            {expanded && (
                <button type="button" className="chat-pinned-last-go" data-testid="chat-pinned-last-go" title="Go to your last message" onClick={onGo}>
                    Go to message
                </button>
            )}
        </div>
    )
}

function wholeReply(turn: ConversationTurn): ReplyTo | undefined {
    if (turn.role === 'assistant') return { at: turn.end_ts ?? turn.ts, quote: answerOpening(answerText(turn), REPLY_HEAD_MAX) }
    if (turn.via) return
    const quote = cutQuote(copyableUserWords(turn), REPLY_HEAD_MAX)
    if (quote) return { target: 'user', at: turn.ts, quote }
}

function Turns({ revealIndex, rows, snapshot, places, answerNumbers = null, foldWork, onFork, starMarks, onStar, starNoting, onStarNote, starPlaces, onReply, progressReports, onShowEarlier, threads, onOpenThread, threadView, hasEarlierThreadReplies, filters, notice }: { revealIndex?: number; rows: MessageRow[][]; snapshot: ConversationSnapshot; places: Map<ConversationTurn, number>; answerNumbers?: Map<ConversationTurn, number> | null; foldWork: boolean; onFork?: (index: number, options: boolean) => void; starMarks: ReadonlyMap<ConversationTurn, string>; onStar?: (index: number) => void; starNoting: ConversationTurn | null; onStarNote: (text: string | null) => void; starPlaces?: ReadonlyMap<ConversationTurn, StarPlace>; onReply?: (index: number) => void; progressReports: boolean; onShowEarlier: () => void; threads: ChatThread[]; onOpenThread?: (childId: string) => void; threadView?: boolean; hasEarlierThreadReplies?: boolean; filters: TurnFilters; notice?: ReactNode }) {
    const agent = snapshot.agent ?? 'claude'
    const hidden = snapshot.totalTurns - snapshot.turns.length
    const previousGroups = useRef<ThreadGroups>(new Map())
    const completeClaude = !threadView && snapshot.agent === 'claude' && snapshot.truncated === false && hidden === 0 ? snapshot : undefined
    const threadGroups = useMemo(() => {
        const groups = groupThreadsByTurn(threads, previousGroups.current, completeClaude)
        previousGroups.current = groups
        return groups
    }, [threads, completeClaude])
    const groups = useMemo(() => groupRows(rows, filters), [rows, filters])
    const targetRows = revealIndex === undefined ? undefined : rows[revealIndex]
    const target = targetRows?.find(row => row.turn.parts.some(part => part.kind === 'text')) ?? targetRows?.[0]
    const rowKey = (row: MessageRow) => {
        const original = snapshot.turns[row.index]
        return [snapshot.sessionId, snapshot.conversationId, places.get(original), original.ts, rows[row.index].indexOf(row)].join('-')
    }
    const render = (row: MessageRow) => {
        const { index } = row
        const turn = snapshot.turns[index]
        return (
            <ChatTurn
                key={rowKey(row)}
                turn={row.turn}
                noticeReply={turn.role === 'assistant' && snapshot.turns[index - 1]?.via?.client === 'notice'}
                index={index}
                last={index === snapshot.turns.length - 1}
                working={snapshot.working}
                waiting={snapshot.prompt !== null}
                agent={agent}
                foldWork={foldWork}
                onFork={agent === 'agy' || agent === 'opencode' ? undefined : onFork}
                threads={threadsForTurn(threadGroups, turn.ts, hidden + index)}
                onOpenThread={onOpenThread}
                sessionId={snapshot.sessionId}
                sessionName={snapshot.sessionName}
                answerNumber={answerNumbers?.get(turn)}
                answerTotal={answerNumbers?.size}
                fromOtherSession={Boolean(turn.via || filters.apiReplies?.has(index))}
                dim={row.decision.action === 'dim'}
                starred={starMarks.has(turn)}
                onStar={onStar}
                onStarNote={turn === starNoting ? onStarNote : undefined}
                starPlace={starPlaces?.get(turn)}
                onReply={onReply}
                progressReports={progressReports}
            />
        )
    }
    return (
        <>
            {(threadView ? hasEarlierThreadReplies : snapshot.truncated || hidden > 0) && (
                <div className="chat-older-note" data-testid="chat-older-note">
                    {threadView ? <button type="button" className="chat-link-button" data-testid="chat-show-earlier" onClick={onShowEarlier}>Show earlier replies</button> : hidden > 0 ? (
                        <>
                            Showing the last {snapshot.turns.length} of {snapshot.totalTurns} turns.{' '}
                            <button type="button" className="chat-link-button" data-testid="chat-show-earlier" onClick={onShowEarlier}>
                                Show earlier
                            </button>
                        </>
                    ) : (
                        'Earlier turns are not shown — the conversation file is large. Scroll the terminal for them.'
                    )}
                </div>
            )}
            {(snapshot.turns.length === 0 || onlyLeftOutTurns(snapshot.turns, filters)) && <NoTurnsYet />}
            {groups.map(group => group[0].decision.action === 'hide'
                ? <HiddenMessages reveal={!!target && group.includes(target)} key={'hidden-' + rowKey(group[0])} rows={group} render={render} />
                : render(group[0]))}
            {groups.length === 0 && notice}
        </>
    )
}

const plural = (count: number, word: string): string => `${count} ${word}${count === 1 ? '' : 's'}`

/** Every turn read is hidden by a filter: says which, and turns it off — the chips here, Settings › Chat on the Mac. */
function FilteredOutNotice({ result, onShow, onOpenSettings }: { result: FilteredOut; onShow: (chips: readonly ChatFilter[]) => void; onOpenSettings?: () => void }) {
    const { hidden, hiddenByMine, on, chipsReveal } = result
    const mine = on.includes('mine')
    const others = on.includes('agents') || on.includes('settings')
    const settings = on.includes('settings')
    const chips = on.filter((filter) => filter !== 'settings')
    const showChips = chipsReveal && chips.length > 0
    const openSettings = settings && onOpenSettings
    const summary = mine
        ? others
            ? `Only your messages are shown, and what other sessions sent is hidden — nothing is left of these ${plural(hidden, 'turn')}.`
            : `Only your messages are shown — none of these ${plural(hiddenByMine, 'turn')} is yours.`
        : `${plural(hidden, 'turn')} hidden — what other sessions sent, and the answers to it.`
    return (
        <div className="chat-empty" data-testid="chat-filtered-out" data-on={on.join(' ')}>
            <p>{summary}</p>
            {settings && (
                <p className="chat-empty-note" data-testid="chat-filtered-out-settings">
                    Settings › Chat › Other sessions &amp; API is set to Hide{onOpenSettings ? '.' : ' on the Mac.'}
                </p>
            )}
            {(showChips || openSettings) && (
                <p className="chat-empty-note">
                    {showChips && (
                        <button type="button" className="chat-link-button" data-testid="chat-filtered-out-show" onClick={() => onShow(chips)}>
                            {mine ? 'Show all' : 'Show'}
                        </button>
                    )}
                    {showChips && openSettings && ' · '}
                    {openSettings && (
                        <button type="button" className="chat-link-button" data-testid="chat-filtered-out-settings-open" onClick={onOpenSettings}>
                            Open Settings
                        </button>
                    )}
                </p>
            )}
        </div>
    )
}

/**
 * Nothing said yet: the session is there and its agent waits for a first message. With `missingFile`
 * the agent's conversation file is not there yet either — what a new Claude session looks like until
 * the first message, and also what a deleted file looks like, so the terminal stays one tap away.
 */
function NoTurnsYet({ missingFile = false, onOpenTerminal }: { missingFile?: boolean; onOpenTerminal?: () => void }) {
    return (
        <div className="chat-empty" data-testid="chat-no-turns-yet" data-missing-file={missingFile ? 'true' : undefined}>
            <p>No conversation yet — write your first message below.</p>
            {missingFile && onOpenTerminal && (
                <p className="chat-empty-note">
                    Talked here before?{' '}
                    <button type="button" className="chat-link-button" onClick={onOpenTerminal}>
                        <TerminalIcon size={12} aria-hidden="true" /> Open the terminal
                    </button>
                </p>
            )}
        </div>
    )
}

function Unavailable({ snapshot, onOpenTerminal }: { snapshot: ConversationSnapshot; onOpenTerminal: () => void }) {
    const text =
        snapshot.unavailable === 'no-conversation'
            ? 'No Claude Code or Codex conversation is linked to this session yet. Start claude or codex in the terminal and the chat follows it.'
            : snapshot.unavailable === 'not-found'
              ? 'The conversation file for this session was not found. It may still be starting, or it was deleted.'
              : 'The conversation file could not be read.'
    return (
        <div className="chat-empty" data-testid="chat-unavailable" data-reason={snapshot.unavailable}>
            <p>{text}</p>
            <button type="button" className="chat-link-button" onClick={onOpenTerminal}>
                <TerminalIcon size={12} aria-hidden="true" /> Open the terminal
            </button>
        </div>
    )
}

/** Once shown, the line stays at least this long: a copy that catches up right after must not make it blink. */
const CATCHING_UP_MIN_MS = 1000

/** The turns here are behind the conversation on `host`. It lies on the edge over the message box and moves nothing. */
function CatchingUp({ host }: { host: string | undefined }) {
    const [shown, setShown] = useState<{ host: string; at: number } | null>(null)
    useEffect(() => {
        if (host) return setShown((current) => (current?.host === host ? current : { host, at: current?.at ?? Date.now() }))
        if (!shown) return
        const timer = window.setTimeout(() => setShown(null), shown.at + CATCHING_UP_MIN_MS - Date.now())
        return () => window.clearTimeout(timer)
    }, [host, shown])
    if (!shown) return null
    return (
        <div className="chat-catching-up" data-testid="chat-catching-up" role="status">
            <Loader2 size={10} className="animate-spin text-blue-300 shrink-0" aria-hidden="true" />
            <span className="truncate">Catching up with {shown.host}…</span>
        </div>
    )
}

/** How long «working» outlasts the screen's last spinner row (a streamed answer hides it for ~1.7s, recorded). */
const WORKING_HOLD_MS = 2000

/** `value`, except that a change to false waits `ms` — and is dropped when it turns true again first. */
function useHeldTrue(value: boolean, ms: number): boolean {
    const [held, setHeld] = useState(value)
    useEffect(() => {
        if (value) {
            setHeld(true)
            return
        }
        const timer = window.setTimeout(() => setHeld(false), ms)
        return () => window.clearTimeout(timer)
    }, [value, ms])
    return value || held
}
