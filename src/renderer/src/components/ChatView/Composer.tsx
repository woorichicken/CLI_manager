import { Fragment, forwardRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type KeyboardEvent, type ReactNode } from 'react'
import { AlertTriangle, ArrowUp, Bot, FileText, Loader2, Plus, Puzzle, Server, Square, SquareTerminal, X } from 'lucide-react'
import type { ChatCommand, ChatPreferences, ChatSendOptions, ChatSendResult, ChatTransport, ConversationSnapshot, SessionMention } from '../../../../shared/conversation'
import { coveredSubmission, recordedQuestion, type CoveredSubmission } from './openCodeSubmission'
import { InputBusyNote } from './InputBusyNote'
import { ComposerSuggestion } from './ComposerSuggestion'
import { DRAFT_TARGET_CHANGED, DEFAULT_QUICK_REPLIES, MAX_CHAT_TEXT_LENGTH, quickReplyColorOf } from '../../../../shared/conversation'
import { joinMessages, splitReply, withQuotes, type Quotes, type ReplyTo } from '../../../../shared/replyTo'
import { activeTrigger, composerPieces, fileMention, mayNameCommand, isComposerEmpty, rankCommands, replyMessage, sendsQueuedNow, skillTriggerFor } from './chatLib'
import { CommentCard, ReplyCard } from './ReplyCard'
import { QuickReplyRow } from './QuickReplyRow'
import { appendDraft, onDraftReplaced, readAnswerDialog, readDraft, readDraftTarget, replaceDraft, returnToDraft, saveDraft } from './draftStore'
import { readAttachments, updateAttachments, useAttachments, type Attachment } from './attachmentStore'
import { noteRefused } from './draftHandoff'
import { DictationButton } from './DictationButton'
import { useChatZoom } from './chatZoom'
import { useDictation } from './useDictation'
import { mentionNameFor, sessionMentionText } from '../../utils/sessionMentions'
import { macMentionTrigger, macMenuQuery, readMacMention } from '../../../../shared/macMention'
import { MacMentionNote, useChatMacs } from './MacMentionNote'
import { isMacChoice, isPluginChoice, macChoices, menuGroupOf, pluginChoices, type MenuChoice } from './pluginChoices'
import type { PluginMentionGroup } from '../../../../shared/plugins'

export { appendDraft } from './draftStore'

/** Per session, the texts its plugin-menu picks put in the box: they read blue while they stand word for word (both boxes of a session share them). */
const pluginPicks = new Map<string, string[]>()
const NO_PICKS: readonly string[] = []

/** How often each `/` command was picked, so the menu offers the usual ones first (ovis `ovis:slash-usage`). */
const USAGE_KEY = 'chat-command-usage'
function readUsage(): Record<string, number> {
    try {
        const parsed = JSON.parse(localStorage.getItem(USAGE_KEY) ?? '{}') as unknown
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as Record<string, number>) : {}
    } catch {
        return {}
    }
}
function bumpUsage(name: string): void {
    const usage = readUsage()
    usage[name] = (usage[name] ?? 0) + 1
    try {
        localStorage.setItem(USAGE_KEY, JSON.stringify(usage))
    } catch {
        // not kept: the order just does not learn
    }
}

/** After the terminal's own focus-on-show (TerminalView) has run. */
const FOCUS_DELAY_MS = 150
/** Taller than this, the box scrolls instead of growing. */
const MAX_ROWS = 10
const MAX_WINDOW_SHARE_ZOOMED = 0.4
/** Wait this long after a keystroke before asking for files. */
const FILE_SEARCH_DELAY_MS = 120
/** While the `/` menu shows a notice row (a remote host's skills not read yet), how often it asks again. */
const COMMAND_NOTICE_RETRY_MS = 2_000
/** A picture bigger than this gets no thumbnail on its tile. */
const MAX_PREVIEW_BYTES = 8 * 1024 * 1024
/** The "characters left" hint shows past this share of the limit. */
const NEAR_LIMIT = 0.9

let attachmentSequence = 0

const RELATION_LABEL: Record<NonNullable<SessionMention['relation']>, string> = {
    below: 'Below',
    beside: 'Beside',
    above: 'Above',
    also: 'Related'
}

const SOURCE_LABEL: Record<ChatCommand['source'], string> = {
    builtin: 'built-in',
    skill: 'skill',
    command: 'command',
    project: 'project',
    prompt: 'prompt',
    notice: ''
}

/** A row that is no command: the line the menu shows about the list (a remote host's skills could not be read). */
const isNotice = (command: ChatCommand): boolean => command.source === 'notice'

/** A `@` menu row for a session, not a command (a ChatCommand has no `workspace`). */
function isSessionMention(choice: MenuChoice): choice is SessionMention {
    return typeof choice !== 'string' && 'workspace' in choice
}
function isCommandChoice(choice: MenuChoice): choice is ChatCommand {
    return typeof choice !== 'string' && !isSessionMention(choice) && !isPluginChoice(choice) && !isMacChoice(choice)
}

function menuChoiceKey(choice: MenuChoice): string {
    if (isSessionMention(choice)) return `session:${choice.id}`
    if (isMacChoice(choice)) return `mac:${choice.mac.id}`
    if (isPluginChoice(choice)) return `plugin:${choice.plugin}:${choice.item.id}`
    if (isCommandChoice(choice)) return `${choice.trigger ?? '/'}${choice.name}`
    return choice as string
}

const quotesUnder = (since: Quotes, back: Quotes): Quotes => ({ reply: since.reply ?? back.reply, comment: since.comment ?? back.comment })

export interface ComposerHandle {
    focus(): void
    addFiles(files: File[]): void
    /**
     * puts text in the box (a queued message taken back to edit): into an empty box, or after the
     * draft. `forSession`: the session it was taken from — when the box shows another one now, the
     * text goes to that session's saved draft instead (round2 N01).
     */
    editText(text: string, forSession?: string): void
    /** the next message replies to this answer; the words already in the box stay */
    replyTo(reply: ReplyTo): void
    /** the mic: starts listening into the box, or stops (⌘⇧D) — nothing where dictation is unavailable */
    toggleDictation(): void
}

export interface ComposerProps {
    sessionId: string
    transport: ChatTransport
    agentName: string
    codex: boolean
    openCode?: boolean
    openCodeSnapshot?: ConversationSnapshot
    /** built-in `/` commands only opening the message (Antigravity CLI) — after a space or on a later line, skills only */
    builtinsAtStartOnly?: boolean
    /** a skill runs only from a short message (Claude Code, `SKILL_LINES_MAX`) */
    shortSkills?: boolean
    working: boolean
    /** a question card is on screen: its option numbers can be typed here */
    promptOptions: number[] | 'terminal' | null
    promptDialog?: string | null
    readingConversation?: boolean
    draftTarget?: string
    /** ConversationSnapshot.commandsKey: another value, another list */
    commandsKey?: string
    /** a number was typed for the card and waits for Enter (confirm) or Esc */
    pendingPick: boolean
    /** on a phone, words typed while a question is up go to the card's own «type your answer» (mobile-ux-1217 M3): the reason it refused, or null */
    onTypedAnswer?: (text: string) => Promise<string | null>
    ownAnswer?: { number: number; focus?: () => boolean }
    onPick(number: number): void
    onConfirmPick(): void
    onCancelPick(): void
    preferences: ChatPreferences
    /** a touch screen: Return is a new line (Send sends) and opening the chat leaves the keyboard down */
    touch?: boolean
    /** Embedded thread views leave initial focus to their enclosing panel. `from-terminal`: only the keyboard of the terminal under it. */
    autoFocus?: boolean | 'from-terminal'
    /**
     * Esc while the agent works stops it (default). Off in the panel beside the Board or the Map: there Esc closes the
     * panel and Stop is its button only — a glance at another session must not interrupt it (#262 review 2).
     */
    escapeStops?: boolean
    placeholder?: string
    onSend(text: string, options?: ChatSendOptions): Promise<ChatSendResult>
    onInterrupt(): Promise<string | null>
    /** a refusal that the terminal explains (no_input_line) offers it */
    onOpenTerminal?: () => void
    /** «Show» after a message opened a session on a Mac */
    onShowSession?: (sessionId: string) => void
    /** the row under the box (model, context, plan) */
    status?: ReactNode
    /** Claude's dim next-prompt suggestion (ConversationSnapshot.suggestion): shown while the box is empty */
    suggestion?: string | null
    /** messages waiting for the turn to end (QueuedMessages): the send key in the empty box sends the first now */
    queuedCount?: number
    /** sends the first waiting message now, as its Send now button does; false when none could go */
    onSendQueuedNow?: () => boolean
    /** the box went empty or got words or files: the queued row says what the send key does there */
    onEmptyChange?: (empty: boolean) => void
}

/**
 * Several lines, Enter sends, Shift+Enter breaks the line (or ⌘/Ctrl+Enter sends, by Settings).
 * Sending types into the session's own terminal through main (the Control API's typing path).
 * Main refuses while a question is on screen or the terminal's input line already holds text,
 * and queues it while the agent works — the note above the box says which happened.
 *
 * Also: `/` command and `@` file completion, files attached by ＋ / paste / drop (sent as `@path`),
 * Stop (and Esc) while the agent works, one-tap replies, the length limit, and the card's numbers.
 */
export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(
    { sessionId, transport, agentName, codex, openCode = false, openCodeSnapshot, builtinsAtStartOnly = false, shortSkills = false, working, promptOptions, promptDialog, readingConversation, draftTarget, commandsKey, pendingPick, onTypedAnswer, ownAnswer, onPick, onConfirmPick, onCancelPick, preferences, touch = false, autoFocus = true, escapeStops = true, placeholder: messagePlaceholder, onSend, onInterrupt, onOpenTerminal, onShowSession, status, suggestion = null, queuedCount = 0, onSendQueuedNow, onEmptyChange },
    ref
) {
    const [text, setText] = useState(() => splitReply(readDraft(sessionId)).words)
    const [quotes, setQuotes] = useState<Quotes>(() => splitReply(readDraft(sessionId)))
    const { reply, comment } = quotes
    const quotesRef = useRef(quotes)
    const showQuotes = useCallback(({ reply, comment }: Quotes): void => {
        quotesRef.current = { reply, comment }
        setQuotes(quotesRef.current)
    }, [])
    const [caret, setCaret] = useState(0)
    /** messages on their way into the terminal */
    const [sending, setSending] = useState(0)
    /**
     * the quick reply on its way (b17fa869). A busy Mac or a slow link takes seconds to answer, and
     * the chip stays under the thumb: a second tap sent the same reply twice. The ref stops a tap in
     * the same frame, the state shows which chip is going.
     */
    const [quickInFlight, setQuickInFlight] = useState<string | null>(null)
    const quickInFlightRef = useRef<string | null>(null)
    /** when the box last sent, and when an IME composition last ended: the send key right after is not «send now» */
    const lastBoxSendAt = useRef(0)
    const compositionEndAt = useRef(0)
    const terminalDialog = promptOptions === 'terminal' ? promptDialog ?? null : undefined
    const [notice, setNotice] = useState<{ tone: 'info' | 'error'; text: string; queued?: true; terminalOnly?: true; openTerminal?: true; showSession?: string; covered?: CoveredSubmission } | null>(null)
    useEffect(() => {
        setNotice(current => current?.terminalOnly ? null : current)
    }, [terminalDialog])
    useEffect(() => {
        if (notice?.covered && openCodeSnapshot && recordedQuestion(notice.covered, openCodeSnapshot)) {
            setNotice(current => current === notice ? null : current)
        }
    }, [notice, openCodeSnapshot])
    const queueSeen = useRef(false)
    useEffect(() => {
        if (!notice?.queued) return
        if (!working || (queuedCount === 0 && queueSeen.current)) setNotice(null)
        else if (queuedCount > 0) queueSeen.current = true
    }, [notice, queuedCount, working])
    /** a send refused for text left in the terminal's input box, which main can clear (C-1) */
    const [busyDraft, setBusyDraft] = useState<string | null>(null)
    const attachments = useAttachments(sessionId)
    const [commands, setCommands] = useState<ChatCommand[] | null>(null)
    const [commandNotice, setCommandNotice] = useState<string | null>(null)
    // bumped to ask for the list again while it keeps the old one on screen (a notice row: the host may answer now)
    const [commandsAsk, setCommandsAsk] = useState(0)
    const commandsAskedRef = useRef(0)
    const [files, setFiles] = useState<string[]>([])
    // the sessions found for one `@` query: kept with it, so rows for an older query are never offered for a newer one
    const [sessionMentions, setSessionMentions] = useState<{ query: string; rows: SessionMention[] }>({ query: '', rows: [] })
    const [pluginMentions, setPluginMentions] = useState<{ char: string; query: string; groups: PluginMentionGroup[] }>({ char: '@', query: '', groups: [] })
    const [pluginChars, setPluginChars] = useState<string[]>([])
    const [menuPick, setMenuPick] = useState<{ scope: string; key: string } | null>(null)
    const [menuDismissed, setMenuDismissed] = useState(false)
    const [dragging, setDragging] = useState(false)
    const box = useRef<HTMLTextAreaElement>(null)
    const backdrop = useRef<HTMLDivElement>(null)
    const picker = useRef<HTMLInputElement>(null)
    const retryAnswer = useRef<{ dialog: string; target?: string; words: string } | null>(null)
    const [waiting, setWaiting] = useState<{ session: string; message: string; typed: string; until: number } | null>(null)
    const retryHere = useRef<{ target: string | null; message: string } | null>(null)
    const shownSession = useRef(sessionId)
    shownSession.current = sessionId
    const gone = useRef(false)
    useEffect(() => {
        gone.current = false
        return () => {
            gone.current = true
        }
    }, [])
    const textRef = useRef(text)
    textRef.current = text

    useEffect(() => {
        retryAnswer.current = null
        setWaiting(null)
        retryHere.current = null
        const draft = splitReply(readDraft(sessionId))
        setText(draft.words)
        showQuotes(draft)
        setNotice(null)
        setBusyDraft(null)
        setCommands(null)
        setCommandNotice(null)
        // The terminal under the chat may still hold focus: keys would go to it unseen.
        // Take focus only from it (or from nothing), never from another input.
        // A touch screen: focus raises the soft keyboard over the chat the user came to read — leave it.
        if (touch || !autoFocus) return
        const field = box.current
        let hadKeyboard = false
        const onFocus = (): void => {
            hadKeyboard = true
        }
        field?.addEventListener('focus', onFocus, { once: true })
        const timer = window.setTimeout(() => {
            const active = document.activeElement
            const selection = document.getSelection()
            if (selection && !selection.isCollapsed && box.current?.closest('.chat-view')?.contains(selection.anchorNode)) return
            const terminal = active?.closest?.(`[data-session-id="${CSS.escape(sessionId)}"]`)
            const lost = !active || active === document.body
            // given it already and gone from here since: moved on, not left over
            if ((lost && autoFocus === true && !hadKeyboard) || (terminal && active?.closest('.xterm'))) box.current?.focus()
        }, FOCUS_DELAY_MS)
        return () => {
            window.clearTimeout(timer)
            field?.removeEventListener('focus', onFocus)
        }
    }, [sessionId])

    // The view switch moved text in or out while this box was there (4b9cb0c2), or the same session's other box (the
    // main Chat and the panel beside the Board or the Map) changed it. One function, so this box's own saves skip it.
    // The caret goes to the end and no `/`·`@` menu opens from text this box did not type: a hidden box with an old
    // caret would read the other box's keys as a command and ask main for its list at every key (#262 review 2, N1).
    const [hearDraft] = useState(() => (next: string) => {
        retryAnswer.current = null
        setWaiting(null)
        retryHere.current = null
        const { words, ...quoted } = splitReply(next)
        showQuotes(quoted)
        setText(words)
        textRef.current = words
        setCaret(words.length)
        setMenuDismissed(true)
        setMenuPick(null)
    })
    useEffect(() => onDraftReplaced(sessionId, hearDraft), [sessionId, hearDraft])

    const zoom = useChatZoom()
    useLayoutEffect(() => {
        const element = box.current
        if (!element) return
        element.style.height = 'auto'
        const line = parseFloat(getComputedStyle(element).lineHeight) || 18
        const rows = line * MAX_ROWS + 16
        const max = zoom > 1 ? Math.min(rows, (window.innerHeight * MAX_WINDOW_SHARE_ZOOMED) / zoom) : rows
        element.style.height = `${Math.min(element.scrollHeight, max)}px`
        // a scroll bar only once it stops growing (a fraction of a pixel would show one on every line)
        element.style.overflowY = element.scrollHeight > max ? 'auto' : 'hidden'
    }, [text, zoom])

    const pendingCaret = useRef<{ text: string; caret: number } | null>(null)
    const [caretRequest, setCaretRequest] = useState(0)
    useLayoutEffect(() => {
        const pending = pendingCaret.current
        pendingCaret.current = null
        const element = box.current
        if (!pending || !element || element.value !== pending.text.replace(/\r\n?/g, '\n')) return
        element.focus()
        element.setSelectionRange(pending.caret, pending.caret)
    }, [caretRequest])

    const setDraft = useCallback(
        (next: string, nextCaret?: number, dialog?: string | null) => {
            retryAnswer.current = null
            setWaiting(null)
            setText(next)
            textRef.current = next
            const quoting = quotesRef.current.reply || quotesRef.current.comment
            saveDraft(sessionId, withQuotes(quotesRef.current, next), hearDraft, draftTarget, quoting ? null : dialog)
            setMenuDismissed(false)
            if (nextCaret !== undefined) {
                setMenuPick(null)
                setCaret(nextCaret)
                pendingCaret.current = { text: next, caret: nextCaret }
                setCaretRequest((count) => count + 1)
            }
        },
        [sessionId, draftTarget]
    )
    /** The box as a message saved or taken back holds it: its quotes and its words, the caret after them. */
    const setMessage = useCallback((message: string): void => {
        const { words, ...quoted } = splitReply(message)
        showQuotes(quoted)
        setDraft(words, words.length)
    }, [setDraft, showQuotes])
    const boxMessage = (): string => withQuotes(quotesRef.current, textRef.current)

    // ---- dictation (the mic, macOS) ------------------------------------------------------------
    const dictatedDialog = useRef<string | null>(null)
    const readBox = useCallback(() => {
        dictatedDialog.current = promptDialog ?? null
        const element = box.current
        const shown = element?.value ?? textRef.current
        return { text: shown, start: element?.selectionStart ?? shown.length, end: element?.selectionEnd ?? shown.length }
    }, [promptDialog])
    const dictation = useDictation({
        dictation: transport.dictation,
        sessionId,
        agent: codex ? 'codex' : 'claude',
        locale: preferences?.dictationLocale,
        readBox,
        write: (words, caret) => setDraft(words, caret, dictatedDialog.current),
        onError: (message) => setNotice({ tone: 'error', text: message })
    })
    // dictated words wiped out of the box without sending — the dictation log's `edited-away`
    const boxEmptied = dictation.boxEmptied
    useEffect(() => {
        if (text.trim() === '') boxEmptied()
    }, [text, boxEmptied])

    // ---- attachments -----------------------------------------------------------------------
    const addFiles = useCallback(
        (picked: File[]) => {
            if (picked.length === 0) return
            const added = picked.map<{ item: Attachment; file: File }>((file) => ({
                file,
                item: {
                    id: ++attachmentSequence,
                    name: file.name || 'pasted image',
                    size: file.size,
                    previewUrl: null,
                    draftTarget,
                    state: 'attaching'
                }
            }))
            updateAttachments(sessionId, (current) => [...current, ...added.map(({ item }) => item)])
            for (const { item, file } of added) {
                // a thumbnail as a data: URL — the app's page allows no blob: pictures (CSP img-src 'self' data:)
                if (file.type.startsWith('image/') && file.size <= MAX_PREVIEW_BYTES) {
                    const reader = new FileReader()
                    reader.onload = () => {
                        const url = typeof reader.result === 'string' ? reader.result : null
                        if (url) updateAttachments(sessionId, (current) => current.map((entry) => (entry.id === item.id ? { ...entry, previewUrl: url } : entry)))
                    }
                    reader.readAsDataURL(file)
                }
                void transport
                    .attachFile(sessionId, file)
                    .catch((error: unknown) => ({ status: 'rejected' as const, reason: 'unreadable' as const, message: error instanceof Error ? error.message : String(error) }))
                    .then((result) => {
                        updateAttachments(sessionId, (current) =>
                            current.map((entry) =>
                                entry.id !== item.id
                                    ? entry
                                    : result.status === 'attached'
                                      ? { ...entry, state: 'ready', path: result.path }
                                      : { ...entry, state: 'error', error: result.message }
                            )
                        )
                    })
            }
            box.current?.focus()
        },
        [sessionId, transport, draftTarget]
    )

    const removeQuote = (kind: keyof Quotes): void => {
        showQuotes({ ...quotesRef.current, [kind]: null })
        setDraft(textRef.current)
        if (!touch) box.current?.focus()
    }

    const removeAttachment = (id: number): void => {
        updateAttachments(sessionId, (current) =>
            current.filter((item) => {
                return item.id !== id
            })
        )
        if (!touch) box.current?.focus()
    }

    useImperativeHandle(
        ref,
        () => ({
            focus: () => box.current?.focus(),
            addFiles,
            editText: (incoming: string, forSession?: string) => {
                if (forSession !== undefined && forSession !== sessionId) {
                    appendDraft(forSession, incoming)
                    return
                }
                setMessage(joinMessages(boxMessage(), incoming))
            },
            replyTo: (next: ReplyTo) => {
                showQuotes({ ...quotesRef.current, reply: next })
                setNotice(null)
                setDraft(textRef.current, textRef.current.length)
                box.current?.focus()
            },
            toggleDictation: () => {
                if (!dictation.available) return
                box.current?.focus()
                dictation.toggle()
            }
        }),
        [addFiles, setDraft, setMessage, showQuotes, sessionId, dictation]
    )

    // ---- completion menu -------------------------------------------------------------------
    useEffect(() => {
        if (!transport.listPluginTriggers) return
        let live = true
        const load = (): void => {
            void transport
                .listPluginTriggers!()
                .then((chars) => live && setPluginChars((old) => (old.join('') === chars.join('') ? old : chars)))
                .catch(() => live && setPluginChars([]))
        }
        load()
        const stop = transport.onPluginTriggersChanged?.(load)
        return () => {
            live = false
            stop?.()
        }
    }, [transport])
    // `&Mini …` (63b0b7c9): opening the message only — after other words the symbol is a plugin's, or just a character
    const macSymbol = transport.openOnMac ? macMentionTrigger(preferences.macMention) : null
    const readMacs = useChatMacs(transport, macSymbol !== null && text.trimStart().startsWith(macSymbol))
    const macs = readMacs ?? []
    const macMention = readMacMention(text, macSymbol, macs)
    const [sendHere, setSendHere] = useState(false)
    const mentionsMac = macMention?.kind === 'mac'
    useEffect(() => { if (!mentionsMac) setSendHere(false) }, [mentionsMac, sessionId])
    const macTarget = macMention?.kind === 'mac' && !sendHere ? macMention : null
    const macMenu = menuDismissed ? null : macMenuQuery(text, caret, macSymbol)
    const trigger = menuDismissed
        ? null
        : activeTrigger(text, caret, codex, builtinsAtStartOnly, pluginChars) ??
          (macMenu && macs.length > 0 ? { kind: 'plugin' as const, char: macSymbol!, query: macMenu.query, start: macMenu.start } : null)
    // the menu needs the list, and so does telling which words in the draft are commands
    // once each: a list saved with the same phrase twice draws one chip (the chip is keyed by its text)
    const quickReplies = [...new Set((preferences.quickReplies ?? DEFAULT_QUICK_REPLIES).filter((reply) => reply.trim()))]
    // a reply that names a skill is typed the way this agent runs it (e624ef79): the chip shows that too
    const quickNamesSkill = preferences.showQuickReplies === true && quickReplies.some(mayNameCommand)
    const wantsCommands = trigger?.kind === 'slash' || mayNameCommand(text) || quickNamesSkill
    useEffect(() => {
        setCommands(null)
        setCommandNotice(null)
    }, [commandsKey])
    useEffect(() => {
        if (!wantsCommands || (commands !== null && commandsAskedRef.current === commandsAsk)) return
        commandsAskedRef.current = commandsAsk
        let live = true
        void transport
            .listCommands(sessionId)
            .then((list) => {
                if (!live) return
                setCommands(list.filter((command) => !isNotice(command)))
                setCommandNotice(list.find(isNotice)?.description ?? null)
            })
            .catch(() => live && setCommands([]))
        return () => {
            live = false
        }
    }, [wantsCommands, commands, commandsAsk, commandsKey, sessionId, transport])
    // A notice row (a remote host not connected, not answering, or still being read) is not the last word: while the
    // `/` menu is open, ask again now and then — main answers it without an ssh, or from the read it started.
    const slashMenuOpen = trigger?.kind === 'slash'
    useEffect(() => {
        if (!slashMenuOpen || !commandNotice) return
        const timer = setTimeout(() => setCommandsAsk((n) => n + 1), COMMAND_NOTICE_RETRY_MS)
        return () => clearTimeout(timer)
    }, [slashMenuOpen, commandNotice, commands])

    const fileQuery = trigger?.kind === 'file' ? trigger.query : null
    useEffect(() => {
        if (fileQuery === null) return
        const ended = new AbortController()
        const timer = window.setTimeout(() => {
            void transport
                .searchFiles(sessionId, fileQuery, ended.signal)
                .then((found) => !ended.signal.aborted && setFiles(found))
                .catch(() => !ended.signal.aborted && setFiles([]))
        }, FILE_SEARCH_DELAY_MS)
        return () => {
            ended.abort()
            window.clearTimeout(timer)
        }
    }, [fileQuery, sessionId, transport])

    // sessions to name come first in the `@` menu (89755e23); a transport that does not know them offers files only
    useEffect(() => {
        if (fileQuery === null || !transport.listSessionMentions) return
        let live = true
        void transport
            .listSessionMentions(sessionId, fileQuery)
            .then((found) => live && setSessionMentions({ query: fileQuery, rows: found }))
            .catch(() => live && setSessionMentions({ query: fileQuery, rows: [] }))
        return () => {
            live = false
        }
    }, [fileQuery, sessionId, transport])

    // plugins' groups (decision 0016): asked after a short pause, each plugin cut off by main if it is slow
    const pluginChar = trigger?.kind === 'plugin' ? trigger.char : trigger?.kind === 'file' ? '@' : null
    const pluginQuery = trigger?.kind === 'plugin' || trigger?.kind === 'file' ? trigger.query : null
    useEffect(() => {
        if (pluginChar === null || pluginQuery === null || !transport.listPluginMentions) return
        let live = true
        const timer = window.setTimeout(() => {
            void transport
                .listPluginMentions!(sessionId, pluginQuery, pluginChar)
                .then((groups) => live && setPluginMentions({ char: pluginChar, query: pluginQuery, groups }))
                .catch(() => live && setPluginMentions({ char: pluginChar, query: pluginQuery, groups: [] }))
        }, FILE_SEARCH_DELAY_MS)
        return () => {
            live = false
            window.clearTimeout(timer)
        }
    }, [pluginChar, pluginQuery, sessionId, transport])

    const usage = useMemo(readUsage, [trigger?.kind])
    const commandChoices = trigger?.kind === 'slash' && commands ? rankCommands(commands, trigger, usage, openCode) : []
    const shownSessions = trigger?.kind === 'file' && sessionMentions.query === trigger.query ? sessionMentions.rows : []
    const shownPlugins = pluginChar !== null && pluginMentions.char === pluginChar && pluginMentions.query === pluginQuery ? pluginChoices(pluginMentions.groups) : []
    const shownMacs = macMenu && trigger?.kind === 'plugin' && trigger.char === macSymbol ? macChoices(macs, macMenu.query, macSymbol) : []
    const choices: MenuChoice[] =
        trigger?.kind === 'slash' ? commandChoices : trigger?.kind === 'file' ? [...shownSessions, ...shownPlugins, ...files] : trigger?.kind === 'plugin' ? [...shownMacs, ...shownPlugins] : []
    // Only the command reads light blue, wherever it stands (85259f8e · 1fcd9008 · e833d0b9), and a session picked
    // with `@` (a9ed0f1c). A textarea has one colour, so its words go transparent and a copy underneath paints them.
    const pluginPicked = pluginPicks.get(sessionId) ?? NO_PICKS
    const macTyped = macTarget?.typed
    const picked = useMemo(() => (macTyped ? [...pluginPicked, macTyped] : pluginPicked), [pluginPicked, macTyped])
    const pieces = useMemo(
        () => composerPieces(text, { commands: commands && wantsCommands ? commands : null, codex, builtinsAtStartOnly, sessionName: mentionNameFor, picked }),
        [text, commands, wantsCommands, codex, builtinsAtStartOnly, picked]
    )
    // a pick edited or sent away is forgotten: typing the same words again later does not paint them
    useEffect(() => {
        const was = pluginPicks.get(sessionId)
        if (!was) return
        const kept = was.filter((pick) => text.includes(pick))
        if (kept.length === was.length) return
        if (kept.length > 0) pluginPicks.set(sessionId, kept)
        else pluginPicks.delete(sessionId)
    }, [text, sessionId])
    const painted = pieces.some((piece) => piece.kind !== null)
    useLayoutEffect(() => {
        if (backdrop.current && box.current) backdrop.current.scrollTop = box.current.scrollTop
    })
    const menuOpen = trigger !== null && choices.length > 0
    // `$` lists the host's skills only: while they are read, or cannot be, there is no row to say it above
    const noticeAlone = !menuOpen && trigger?.kind === 'slash' && trigger.prefix === '$' && commandNotice !== null
    const menuScope = trigger ? `${trigger.kind}:${trigger.query}` : ''
    const pickedAt = menuPick && menuPick.scope === menuScope ? choices.findIndex((choice) => menuChoiceKey(choice) === menuPick.key) : -1
    const selected = Math.max(0, pickedAt)
    const highlight = (choice: MenuChoice | undefined): void => {
        if (choice !== undefined) setMenuPick({ scope: menuScope, key: menuChoiceKey(choice) })
    }
    useEffect(() => {
        if (menuOpen) document.getElementById(`chat-menu-${sessionId}-${selected}`)?.scrollIntoView({ block: 'nearest' })
    }, [menuOpen, selected, sessionId])

    const choose = (choice: MenuChoice): void => {
        if (!trigger) return
        const caretAt = Math.min(caret, text.length)
        const inserted =
            typeof choice === 'string'
                ? `${fileMention(choice)} `
                : isSessionMention(choice)
                  ? `${sessionMentionText(choice)} `
                  : isMacChoice(choice)
                    ? `${choice.trigger}${choice.mac.name} `
                  : isPluginChoice(choice)
                    ? `${choice.item.text} `
                    : `${choice.trigger ?? '/'}${choice.name} `
        if (isCommandChoice(choice)) bumpUsage(choice.name)
        if (isPluginChoice(choice) && choice.item.text) {
            const before = (pluginPicks.get(sessionId) ?? []).filter((pick) => pick !== choice.item.text)
            pluginPicks.set(sessionId, [...before, choice.item.text])
        }
        const next = `${text.slice(0, trigger.start)}${inserted}${text.slice(caretAt)}`
        setDraft(next, trigger.start + inserted.length)
    }

    // ---- sending ---------------------------------------------------------------------------
    const ready = attachments.filter((item) => item.state === 'ready' && item.path)
    const attaching = attachments.some((item) => item.state === 'attaching')
    const failedAttachment = attachments.find((item) => item.state === 'error')
    const typed = [ready.map((item) => fileMention(item.path!)).join(' '), text].filter((part) => part.trim()).join(ready.length > 0 && text ? ' ' : '')
    const over = withQuotes(quotes, typed).length - MAX_CHAT_TEXT_LENGTH
    const confirmingPick = pendingPick && text.trim() === ''
    const submitBlocked = attaching || over > 0
    const empty = !typed.trim()
    /** nothing typed and no file at all — a file still attaching or one that failed is not an empty box (send-now) */
    const boxEmpty = isComposerEmpty(text, attachments) && !reply && !comment
    useEffect(() => onEmptyChange?.(boxEmpty), [boxEmpty, onEmptyChange])
    const showStop = working && text.trim() === '' && attachments.length === 0
    // only in an empty box, and not while the agent works, a card asks, or the mic or a menu has the box
    const shownSuggestion =
        suggestion && boxEmpty && attachments.length === 0 && !working && promptOptions === null && !pendingPick && !dictation.active && !menuOpen ? suggestion : null
    /** Fills the box with the suggestion — it is not sent: Enter (or Send) still is the person's. */
    const takeSuggestion = (): void => {
        if (!shownSuggestion) return
        // a phone: leave the keyboard down, the Send button is right there
        if (touch) setDraft(shownSuggestion)
        else setDraft(shownSuggestion, shownSuggestion.length)
    }

    /**
     * The box empties at once, so the next message can be typed while this one is typed into the
     * terminal (main queues it behind). A refused message comes back into the box — before what was
     * typed since, a blank line between (019248e1: a long one refused after the person had started the
     * next went nowhere).
     */
    const send = async (override?: string, options?: ChatSendOptions): Promise<void> => {
        const words = override ?? typed
        if (!words.trim() || (override === undefined && (submitBlocked || failedAttachment))) return
        const quoting = reply || comment ? replyMessage(quotes, words, { commands, commandNotice, shortSkills, agentName }) : { text: words }
        if ('refused' in quoting) {
            setNotice({ tone: 'error', text: quoting.refused })
            if (commandNotice) setCommandsAsk((n) => n + 1)
            return
        }
        const outgoing = quoting.text
        const origin = readDraftTarget(sessionId)
        const target = draftTarget ?? null
        const elsewhere = [origin, ...(override === undefined ? attachments : []).map((item) => item.draftTarget)].find((of) => of && of !== target)
        const confirmed = retryHere.current?.target === target && retryHere.current.message === outgoing
        if (elsewhere && !confirmed) {
            retryHere.current = { target, message: outgoing }
            setNotice({ tone: 'error', text: target ? DRAFT_TARGET_CHANGED : 'Conversation unknown. Send again to send here.' })
            return
        }
        retryHere.current = null
        const taken = override === undefined ? { text, attachments: attachments.map((item) => ({ ...item, draftTarget: draftTarget ?? item.draftTarget })) } : null
        const takenQuotes = quotes
        showQuotes({})
        if (taken) lastBoxSendAt.current = Date.now()
        // dictated words in the box: the log keeps the box as sent next to what was heard
        const dictated = taken ? dictation.takeForSend() : []
        if (taken) {
            setDraft('')
            updateAttachments(sessionId, () => [])
        } else if (takenQuotes.reply || takenQuotes.comment) {
            setDraft(textRef.current)
        }
        setSending((count) => count + 1)
        setNotice(null)
        setBusyDraft(null)
        let result: ChatSendResult
        try {
            result = await onSend(outgoing, target || origin ? { ...options, draftTarget: target } : options)
        } catch (error) {
            result = { status: 'rejected', reason: 'not_running', message: error instanceof Error ? error.message : String(error) }
        }
        setSending((count) => count - 1)
        if (result.status !== 'rejected' || result.reason === 'not_submitted') {
            const isBack = result.status === 'rejected' && taken
            noteRefused(sessionId, isBack ? { line: outgoing, words: isBack.text, paths: isBack.attachments.flatMap(({ path }) => path ?? []) } : null)
        }
        if (result.status === 'rejected' && (gone.current || shownSession.current !== sessionId)) {
            // this box is closed or shows another session: what was written in this one since is in its saved draft
            const { words: since, ...sinceQuotes } = splitReply(readDraft(sessionId))
            if (taken) returnToDraft(sessionId, withQuotes(takenQuotes, words), origin)
            else if (takenQuotes.reply || takenQuotes.comment) replaceDraft(sessionId, withQuotes(quotesUnder(sinceQuotes, takenQuotes), since))
            return
        }
        if (result.status === 'rejected') {
            if (result.reason === 'conversation_changed' && result.currentTarget !== undefined) {
                retryHere.current = { target: result.currentTarget, message: outgoing }
            }
            if (result.reason === 'input_busy' && result.draft !== undefined) setBusyDraft(result.draft)
            else setNotice({ tone: 'error', text: result.message, ...(result.reason === 'no_input_line' ? { openTerminal: true as const } : {}) })
            if (taken && boxMessage() === '' && readAttachments(sessionId).length === 0) {
                dictation.restore(dictated)
                showQuotes(takenQuotes)
                setDraft(taken.text, taken.text.length)
                updateAttachments(sessionId, () => taken.attachments)
            } else if (taken) {
                // the box holds what was typed since: both stay, the refused words first (the log counts them discarded)
                returnToDraft(sessionId, withQuotes(takenQuotes, taken.text), target ?? undefined, '\n\n')
                updateAttachments(sessionId, (current) => [...taken.attachments, ...current])
            } else if (takenQuotes.reply || takenQuotes.comment) {
                showQuotes(quotesUnder(quotesRef.current, takenQuotes))
                setDraft(textRef.current)
            }
            return
        }
        dictation.sent(dictated, taken?.text ?? outgoing)
        if (result.status === 'sent' && result.notice && shownSession.current === sessionId) {
            const covered = coveredSubmission(result.notice, outgoing, openCodeSnapshot)
            const warning = { tone: 'error' as const, text: result.notice, covered }
            setNotice(current => covered && current ? current : warning)
        }
        if (result.status === 'queued') {
            queueSeen.current = false
            setNotice({ tone: 'info', text: result.notice ?? `${agentName} is working — it gets this when the turn ends.`, queued: true })
        }
    }

    /** `&Mini …`: the task leaves for a new session there; the box is free for the next words at once. */
    const sendToMac = async (target: NonNullable<typeof macTarget>): Promise<void> => {
        if (attachments.length > 0) {
            setNotice({ tone: 'error', text: `Attached files stay on this Mac — take them off to send to ${target.mac.name}.` })
            return
        }
        if (reply) {
            setNotice({ tone: 'error', text: `${target.mac.name} has not seen this answer — take the quote off (✕) to send there.` })
            return
        }
        if (comment) {
            setNotice({ tone: 'error', text: `${target.mac.name} may not have this file — take the quote off (✕) to send there.` })
            return
        }
        if (!target.task) {
            setNotice({ tone: 'error', text: `Say what to do after ${target.typed}.` })
            return
        }
        const written = text
        lastBoxSendAt.current = Date.now()
        const dictated = dictation.takeForSend()
        setDraft('')
        setNotice({ tone: 'info', text: `Opening ${target.mac.agent} on ${target.mac.name}…` })
        const result = await transport.openOnMac!(sessionId, target.mac.id, target.task).catch((error: unknown) => ({ status: 'rejected' as const, message: error instanceof Error ? error.message : String(error) }))
        if (result.status === 'rejected') {
            // through the saved draft: this box may show another session by now
            returnToDraft(sessionId, written)
            if (shownSession.current === sessionId) {
                dictation.restore(dictated)
                setNotice({ tone: 'error', text: `Nothing opened on ${target.mac.name}: ${result.message}` })
            }
            return
        }
        // the words wait in the new session's own box, not in this one, where Enter would open a second session
        if (result.message === 'held') returnToDraft(result.sessionId, target.task)
        if (shownSession.current !== sessionId) return
        dictation.sent(dictated, target.task)
        setNotice({
            tone: result.message === 'sent' ? 'info' : 'error',
            showSession: result.sessionId,
            text:
                result.message === 'sent'
                    ? `Opened «${result.name}» on ${target.mac.name}; the message went in.`
                    : result.message === 'held'
                      ? `Opened «${result.name}» on ${target.mac.name}, but the message did not go in. ${result.why ?? `${target.mac.agent} may ask something first.`} Your words wait in that session's Chat box.`
                      : `Opened «${result.name}» on ${target.mac.name}, but the message was not seen to go in — look there before sending it again.`
        })
    }

    /** one quick reply at a time: taps on any chip wait until the Mac has answered the first */
    const sendQuick = async (reply: string): Promise<void> => {
        if (quickInFlightRef.current !== null) return
        quickInFlightRef.current = reply
        setQuickInFlight(reply)
        try {
            // the list may still be on its way (it is asked for when the chips first show)
            const known = commands ?? (mayNameCommand(reply) ? (await transport.listCommands(sessionId).catch(() => [])).filter((command) => !isNotice(command)) : [])
            await send(skillTriggerFor(reply, known, codex))
        } finally {
            quickInFlightRef.current = null
            setQuickInFlight(null)
        }
    }

    const stop = async (): Promise<void> => {
        const refused = await onInterrupt()
        setNotice(refused ? { tone: 'error', text: refused } : null)
    }

    const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>): void => {
        // IME composition (Korean, Japanese): Enter confirms the character, it does not send.
        if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return
        // listening: the box is read-only. Enter stops and keeps the words (nothing is sent); Esc takes them back out
        if (dictation.active) {
            if (event.key === 'Enter' || event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                if (event.key === 'Escape') dictation.cancel()
                else dictation.stop()
            }
            return
        }
        if (menuOpen) {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                const step = event.key === 'ArrowDown' ? 1 : -1
                highlight(choices[(selected + step + choices.length) % choices.length])
                return
            }
            if ((event.key === 'Enter' && !event.shiftKey) || event.key === 'Tab') {
                event.preventDefault()
                const choice = choices[selected]
                if (choice !== undefined) choose(choice)
                return
            }
        }
        if ((menuOpen || noticeAlone) && event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            setMenuDismissed(true)
            setMenuPick(null)
            return
        }
        const modifier = event.metaKey || event.ctrlKey
        // Tab takes the suggestion; without one it moves focus as it always did
        if (event.key === 'Tab' && !event.shiftKey && !modifier && !event.altKey && shownSuggestion) {
            event.preventDefault()
            takeSuggestion()
            return
        }
        // a phone keyboard's Return has no Shift: on touch it breaks the line, the Send button sends
        // a phone may choose Return to send (its own setting — 69340cc2)
        const enterSends = touch ? preferences.returnSendsOnTouch === true : preferences.enterSends !== false
        const shouldSend = event.key === 'Enter' && !event.shiftKey && (modifier || (enterSends && !event.altKey))
        // a number typed for the card waits: the empty box's Enter confirms it, Escape cancels it
        if (confirmingPick) {
            if (event.key === 'Escape') {
                event.preventDefault()
                event.stopPropagation()
                onCancelPick()
                return
            }
            // an empty box has no line to break: Return confirms on a touch screen too
            if (shouldSend || (touch && event.key === 'Enter' && !event.shiftKey)) {
                event.preventDefault()
                if (!event.repeat) onConfirmPick()
                return
            }
        }
        // the send key in the empty box, with messages waiting for the turn: the first goes now (fb-1123 00c4df83)
        const now = Date.now()
        if (
            onSendQueuedNow &&
            sendsQueuedNow({
                sendKey: shouldSend,
                composing: event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229,
                repeat: event.repeat,
                boxEmpty,
                queued: queuedCount,
                question: promptOptions !== null || pendingPick,
                boxSending: sending > 0,
                sinceSendMs: now - lastBoxSendAt.current,
                sinceCompositionMs: now - compositionEndAt.current
            })
        ) {
            event.preventDefault()
            // the same quiet window after a send-now: Enter pressed twice fast sends one queued message, not two
            if (onSendQueuedNow()) lastBoxSendAt.current = now
            return
        }
        if (event.key === 'Escape' && working && escapeStops) {
            event.preventDefault()
            event.stopPropagation()
            void stop()
            return
        }
        if (!shouldSend) return
        event.preventDefault()
        if (event.repeat) return
        submit()
    }

    /**
     * Enter and the Send button do the same: a question on screen takes a typed number as its option
     * (the empty box then confirms it); anything else waits for the answer. On a phone Return breaks
     * the line, so the button is the only way to pick by number.
     */
    const submit = (): void => {
        if (readingConversation && readDraftTarget(sessionId)) {
            setWaiting({ session: sessionId, message: boxMessage(), typed, until: Date.now() + 5000 })
            return
        }
        if (readMacs === null) {
            // a pasted or restored `&Mini …` sent before the list is here would go to this chat unsaid
            setNotice({ tone: 'error', text: 'Reading your Macs… press Enter again.' })
            return
        }
        if (macTarget) {
            void sendToMac(macTarget)
            return
        }
        if (promptOptions === 'terminal') {
            setNotice({ tone: 'error', text: 'Answer in the terminal.', terminalOnly: true })
            return
        }
        if (confirmingPick) {
            onConfirmPick()
            return
        }
        if (promptOptions) {
            if (reply || comment || attachments.length || !promptDialog) {
                setNotice({ tone: 'error', text: 'Your draft is still here. Answer the question above first.' })
                return
            }
            const number = /^\s*(\d{1,2})\s*$/.exec(text)?.[1]
            const isOwnAnswerNumber = ownAnswer !== undefined && Number(number) === ownAnswer.number
            if (isOwnAnswerNumber && ownAnswer.focus?.()) {
                setDraft('')
                setNotice(null)
                return
            }
            const pick = number && promptOptions.includes(Number(number))
            if (pick || (onTypedAnswer && text.trim())) {
                const original = readAnswerDialog(sessionId) === promptDialog && readDraftTarget(sessionId) === draftTarget
                const retry = retryAnswer.current
                const confirmed = retry ? retry.dialog === promptDialog && retry.target === draftTarget && retry.words === text : original && !isOwnAnswerNumber
                if (!confirmed) {
                    retryAnswer.current = { dialog: promptDialog, target: draftTarget, words: text }
                    setNotice({ tone: 'error', text: pick ? 'Send again to pick this option for the current question.' : isOwnAnswerNumber && original ? `Type your answer here, or send again to answer “${number}”.` : 'Send again to answer the current question.' })
                    return
                }
                retryAnswer.current = null
                setNotice(null)
            }
            if (pick) {
                onPick(Number(number))
                setDraft('')
                return
            }
            if (onTypedAnswer && text.trim()) {
                const typed = text
                void onTypedAnswer(typed).then((refused) => {
                    if (refused) setNotice({ tone: 'error', text: refused })
                    else if (readDraft(sessionId) === typed) replaceDraft(sessionId, '')
                })
                return
            }
            setNotice({ tone: 'error', text: isOwnAnswerNumber ? 'The card was sending an answer just then and took nothing. Your number is still here.' : 'Answer the question above first — click an option or type its number.' })
            return
        }
        void send()
    }

    // A quick Send on a restored draft belongs to that draft and the first fresh snapshot only.
    useEffect(() => {
        if (!waiting || waiting.session !== sessionId) return
        const remaining = waiting.until - Date.now()
        const expire = (): void => {
            setWaiting(null)
            setNotice({ tone: 'error', text: 'The conversation took too long to load. Check it before sending again.' })
        }
        if (remaining <= 0) return expire()
        if (readingConversation) {
            const timer = window.setTimeout(expire, remaining)
            return () => window.clearTimeout(timer)
        }
        setWaiting(null)
        if (waiting.message === boxMessage() && waiting.typed === typed && !dictation.active) submit()
    }, [readingConversation, sessionId, waiting])

    const onPaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
        const pasted = Array.from(event.clipboardData.items)
            .filter((item) => item.kind === 'file')
            .map((item) => item.getAsFile())
            .filter((file): file is File => file !== null)
        if (pasted.length > 0) {
            event.preventDefault()
            addFiles(pasted)
            return
        }
        const incoming = event.clipboardData.getData('text')
        const element = event.currentTarget
        const room = MAX_CHAT_TEXT_LENGTH - (element.value.length - (element.selectionEnd - element.selectionStart))
        if (incoming.length > room) {
            setNotice({ tone: 'error', text: `${(incoming.length - room).toLocaleString()} characters of the paste did not fit: a message holds ${MAX_CHAT_TEXT_LENGTH.toLocaleString()}.` })
        }
    }

    // also while the agent works: a tap then waits for the turn to end, as a typed message does
    const showQuick = preferences.showQuickReplies === true && !promptOptions && text === '' && attachments.length === 0 && quickReplies.length > 0
    const hint =
        attaching
            ? 'Attaching…'
            : over > 0
              ? `${over.toLocaleString()} characters over the limit`
              : over > -MAX_CHAT_TEXT_LENGTH * (1 - NEAR_LIMIT)
                ? `${(-over).toLocaleString()} characters left`
                : null
    const placeholder = dictation.active
        ? 'Listening… Enter keeps the words · Esc discards them'
        : promptOptions === 'terminal'
        ? 'Answer in the terminal'
        : pendingPick
        ? 'Enter confirms the option above · Esc cancels'
        : promptOptions
          ? // short: the longer words broke onto a second line the one-row box cuts off at 390
            touch
              ? onTypedAnswer
                ? 'Tap an option, or type your answer'
                : 'Type a number, or tap above'
              : 'Type a number, or click above'
          : messagePlaceholder ?? (touch
            ? `Message ${agentName}`
            : preferences.enterSends === false
            ? `Message ${agentName} (⌘Enter to send)`
            : `Message ${agentName} (Enter to send)`)

    return (
        <div
            className={`chat-composer${dragging ? ' is-dragging' : ''}`}
            onDragOver={(event) => {
                if (!event.dataTransfer.types.includes('Files')) return
                event.preventDefault()
                setDragging(true)
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(event) => {
                if (event.dataTransfer.files.length === 0) return
                event.preventDefault()
                // the chat around it also takes a drop (anywhere on the chat): once is one attachment
                event.stopPropagation()
                setDragging(false)
                addFiles(Array.from(event.dataTransfer.files))
            }}
        >
            {showQuick && (
                <QuickReplyRow busy={quickInFlight !== null}>
                    {quickReplies.map((reply) => {
                        const outgoing = commands ? skillTriggerFor(reply, commands, codex) : reply
                        return (
                        <button
                            key={reply}
                            type="button"
                            className={`chat-quick-reply${quickInFlight === reply ? ' is-sending' : ''}`}
                            title={quickInFlight === reply ? 'Sending…' : `Send “${outgoing}”`}
                            disabled={quickInFlight !== null}
                            data-sending={quickInFlight === reply ? 'true' : undefined}
                            data-color={quickReplyColorOf(preferences.quickReplyColors, reply)}
                            onClick={() => void sendQuick(reply)}
                        >
                            {quickInFlight === reply && <Loader2 size={11} className="animate-spin chat-quick-spin" aria-hidden="true" />}
                            {outgoing}
                        </button>
                        )
                    })}
                </QuickReplyRow>
            )}
            {busyDraft !== null && (
                <InputBusyNote
                    key={busyDraft}
                    draft={busyDraft}
                    onClearAndSend={() => void send(undefined, { clearDraft: busyDraft })}
                    onDismiss={() => setBusyDraft(null)}
                />
            )}
            {failedAttachment && (
                <p className="chat-composer-note is-error" role="alert" data-testid="chat-composer-note">
                    <AlertTriangle size={12} aria-hidden="true" /> {(failedAttachment.error || 'Could not attach the file.').replace(/([^.!?…。])$/, '$1.')} Remove the failed file, then reattach it or send without it.
                </p>
            )}
            {notice && (
                <p className={`chat-composer-note${notice.tone === 'error' ? ' is-error' : ''}`} role={notice.tone === 'error' ? 'alert' : 'status'} data-testid="chat-composer-note">
                    {notice.tone === 'error' && <AlertTriangle size={12} aria-hidden="true" />} {notice.text}
                    {notice.openTerminal && onOpenTerminal && (
                        <>
                            {' '}
                            <button type="button" className="chat-link-button" data-testid="chat-composer-open-terminal" onClick={onOpenTerminal}>
                                Open Terminal
                            </button>
                        </>
                    )}
                    {notice.showSession && onShowSession && (
                        <>
                            {' '}
                            <button type="button" className="chat-link-button" data-testid="chat-composer-show-session" onClick={() => onShowSession(notice.showSession!)}>
                                Show
                            </button>
                        </>
                    )}
                </p>
            )}
            {macMention && macSymbol && !menuOpen && (macMention.kind !== 'unknown' || /\s/.test(text.trimStart())) && (
                <MacMentionNote mention={macMention} trigger={macSymbol} attached={attachments.length > 0} here={sendHere} onHere={(here) => { setSendHere(here); box.current?.focus() }} />
            )}
            {(menuOpen || noticeAlone) && trigger && (
                <div className="chat-complete" role="listbox" aria-label={trigger.kind === 'slash' ? 'Commands' : trigger.kind === 'plugin' ? (shownMacs.length > 0 ? 'Macs and plugins' : 'Plugins') : 'Sessions, plugins and files'} data-testid="chat-complete">
                    {trigger.kind === 'slash' && commandNotice && (
                        <div className="chat-complete-group" role="note" data-testid="chat-complete-notice">
                            {commandNotice}
                        </div>
                    )}
                    {choices.map((choice, index) => {
                        const isSession = isSessionMention(choice)
                        const isCommand = isCommandChoice(choice)
                        const group = menuGroupOf(choice, isSession, isCommand)
                        const previous = index > 0 ? choices[index - 1] : null
                        const previousGroup = previous === null ? null : menuGroupOf(previous, isSessionMention(previous), isCommandChoice(previous))
                        // a heading where the group changes; Files alone (no session, no plugin) has none, as before
                        const groupTitle =
                            group === null || group === previousGroup || (group === 'Files' && index === 0) ? null : isPluginChoice(choice) ? choice.group : group
                        const plugin = isPluginChoice(choice) ? choice : null
                        return (
                            <Fragment
                                key={menuChoiceKey(choice)}
                            >
                                {groupTitle && (
                                    <div className="chat-complete-group" data-testid="chat-complete-group">
                                        {groupTitle}
                                    </div>
                                )}
                                <button
                                    id={`chat-menu-${sessionId}-${index}`}
                                    type="button"
                                    role="option"
                                    aria-selected={index === selected}
                                    className={`chat-complete-row${index === selected ? ' is-selected' : ''}`}
                                    data-testid="chat-complete-row"
                                    data-kind={isSession ? 'session' : isMacChoice(choice) ? 'mac' : plugin ? 'plugin' : isCommand ? 'command' : 'file'}
                                    {...(isSessionMention(choice) ? { 'data-session-mention': choice.id } : {})}
                                    {...(plugin ? { 'data-plugin-mention': plugin.plugin } : {})}
                                    onMouseDown={(event) => event.preventDefault()}
                                    onMouseEnter={() => highlight(choice)}
                                    onClick={() => choose(choice)}
                                >
                                    {isSessionMention(choice) ? (
                                        <>
                                            {choice.bot ? <Bot size={13} className="chat-complete-bot-icon" aria-hidden="true" /> : <SquareTerminal size={12} aria-hidden="true" />}
                                            <span className="chat-complete-name chat-complete-session">{choice.name}</span>
                                            {choice.bot && <span className="chat-complete-bot" data-testid="chat-complete-bot">Bot</span>}
                                            <span className="chat-complete-description">{choice.workspace}</span>
                                            {choice.relation && (
                                                <span className="chat-complete-source" data-relation={choice.relation}>
                                                    {RELATION_LABEL[choice.relation]}
                                                </span>
                                            )}
                                        </>
                                    ) : isMacChoice(choice) ? (
                                        <>
                                            <Server size={12} aria-hidden="true" />
                                            <span className="chat-complete-name">{choice.mac.name}</span>
                                            <span className="chat-complete-description">{choice.mac.agent} · {choice.mac.folder}{choice.mac.account ? ` · ${choice.mac.account}` : ''}</span>
                                        </>
                                    ) : plugin ? (
                                        <>
                                            <Puzzle size={12} aria-hidden="true" />
                                            <span className="chat-complete-name">{plugin.item.label}</span>
                                            {plugin.item.detail && <span className="chat-complete-description">{plugin.item.detail}</span>}
                                        </>
                                    ) : isCommandChoice(choice) ? (
                                        <>
                                            <span className="chat-complete-name">
                                                {choice.trigger ?? '/'}
                                                {choice.name}
                                            </span>
                                            <span className="chat-complete-description">{choice.description}</span>
                                            <span className="chat-complete-source">{choice.terminal === 'always' ? 'terminal' : SOURCE_LABEL[choice.source]}</span>
                                        </>
                                    ) : (
                                        <>
                                            <FileText size={12} aria-hidden="true" />
                                            <span className="chat-complete-name">{choice as string}</span>
                                        </>
                                    )}
                                </button>
                            </Fragment>
                        )
                    })}
                </div>
            )}
            <div className="chat-composer-card">
                {reply && (
                    <ReplyCard
                        reply={reply}
                        agentName={agentName}
                        onRemove={() => removeQuote('reply')}
                    />
                )}
                {comment && <CommentCard comment={comment} onRemove={() => removeQuote('comment')} />}
                {attachments.length > 0 && (
                    <div className="chat-attachments" aria-label="Attached files" data-testid="chat-attachments">
                        {attachments.map((item) => (
                            <div key={item.id} className={`chat-attachment is-${item.state}`} data-testid="chat-attachment" data-state={item.state} title={item.error ?? item.path ?? item.name}>
                                {item.previewUrl ? <img src={item.previewUrl} alt="" /> : <FileText size={14} aria-hidden="true" />}
                                <span className="chat-attachment-name">{item.name}</span>
                                {item.state === 'attaching' && <Loader2 size={11} className="animate-spin" aria-label="Attaching" />}
                                {item.state === 'error' && <AlertTriangle size={11} className="text-red-400" aria-label="Failed" />}
                                <button type="button" aria-label={`Remove ${item.name}`} title="Remove" onClick={() => removeAttachment(item.id)}>
                                    <X size={11} />
                                </button>
                            </div>
                        ))}
                    </div>
                )}
                <div className="chat-composer-row">
                    <div className="chat-composer-input">
                    {painted && (
                        // translate="no": Chrome's page translation rewrites this copy but not the textarea's value — the
                        // box then shows words that are not what gets sent (Galaxy M23, fb-1106)
                        <div ref={backdrop} className="chat-composer-backdrop notranslate" translate="no" aria-hidden="true" data-testid="chat-composer-backdrop">
                            {pieces.map((piece, index) =>
                                piece.kind ? (
                                    <span key={index} className="chat-composer-token" data-testid="chat-composer-token" data-kind={piece.kind}>
                                        {piece.text}
                                    </span>
                                ) : (
                                    piece.text
                                )
                            )}
                            {/* a last empty line takes up room in a textarea, not in a div */}
                            {text.endsWith('\n') && '\u200b'}
                        </div>
                    )}
                    <textarea
                        ref={box}
                        rows={1}
                        value={text}
                        maxLength={MAX_CHAT_TEXT_LENGTH}
                        data-testid="chat-composer"
                        data-app-shortcuts="true"
                        className={painted ? 'is-painted' : undefined}
                        data-command={painted ? 'true' : undefined}
                        onScroll={(event) => {
                            if (backdrop.current) backdrop.current.scrollTop = event.currentTarget.scrollTop
                        }}
                        placeholder={shownSuggestion ? '' : placeholder}
                        title={touch ? (preferences.returnSendsOnTouch === true ? 'Return sends' : 'Return starts a new line · the arrow sends') : preferences.enterSends === false ? '⌘Enter sends · Enter starts a new line' : 'Enter sends · Shift+Enter starts a new line'}
                        onChange={(event) => {
                            retryHere.current = null
                            setDraft(event.target.value, undefined, promptDialog)
                            setCaret(event.target.selectionStart)
                            if (!activeTrigger(event.target.value, event.target.selectionStart, codex, builtinsAtStartOnly, pluginChars)) setMenuPick(null)
                            if (notice?.tone === 'error') setNotice(null)
                        }}
                        onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
                        onKeyDown={onKeyDown}
                        onCompositionEnd={() => (compositionEndAt.current = Date.now())}
                        onPaste={onPaste}
                        readOnly={dictation.active}
                        data-dictating={dictation.active ? 'true' : undefined}
                    />
                    {shownSuggestion && <ComposerSuggestion text={shownSuggestion} touch={touch} onUse={takeSuggestion} />}
                    </div>
                    {showStop ? (
                        <button
                            type="button"
                            className="chat-composer-send is-stop"
                            data-testid="chat-stop"
                            onPointerDown={(event) => event.preventDefault()}
                            onClick={() => void stop()}
                            title="Stop the agent (Esc)"
                            aria-label="Stop the agent"
                        >
                            <Square size={12} fill="currentColor" />
                        </button>
                    ) : (
                        <button
                            type="button"
                            className="chat-composer-send"
                            data-testid="chat-send"
                            disabled={submitBlocked || dictation.active || (!confirmingPick && (empty || !!failedAttachment))}
                            onPointerDown={(event) => event.preventDefault()}
                            onClick={submit}
                            title={touch ? 'Send' : preferences.enterSends === false ? 'Send (⌘Enter)' : 'Send (Enter)'}
                            aria-label="Send"
                        >
                            {sending > 0 && empty ? <Loader2 size={14} className="animate-spin" /> : <ArrowUp size={15} />}
                        </button>
                    )}
                </div>
                <div className="chat-composer-status">
                    <input
                        ref={picker}
                        type="file"
                        multiple
                        hidden
                        data-testid="chat-attach-input"
                        onChange={(event) => {
                            const picked = Array.from(event.currentTarget.files ?? [])
                            event.currentTarget.value = ''
                            addFiles(picked)
                        }}
                    />
                    <button type="button" className="chat-meta-chip is-icon" data-testid="chat-attach" title="Attach files (or paste / drop them)" aria-label="Attach files" onClick={() => picker.current?.click()}>
                        <Plus size={13} />
                    </button>
                    <DictationButton controls={dictation} />
                    {status}
                    {hint && (
                        <span className={`chat-composer-hint${over > 0 ? ' is-over' : ''}`} data-testid="chat-composer-hint">
                            {hint}
                        </span>
                    )}
                </div>
            </div>
            {dragging && <div className="chat-drop-hint">Drop files to attach</div>}
        </div>
    )
})
