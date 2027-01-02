import React, { useState, useEffect, useLayoutEffect, useRef, useCallback, useImperativeHandle, forwardRef, useSyncExternalStore } from 'react'
import { Check, ChevronLeft, ChevronRight, Copy, FilePlus, LayoutGrid, Star, StickyNote, Trash2, X } from 'lucide-react'
import type { MemoPaper, MemoShortcutAction, TerminalSession } from '../../../shared/types'
import { createPortal } from 'react-dom'
import { Button } from './ui'
import { useShortcutHint } from '../utils/shortcutHints'
import { memoWriteOf, noteMemoWrite, subscribeMemoWrites } from '../utils/memoWrites'
import { memoStarsOf, saveMemoEdit, starMemoPage, useMemoStarChanges } from '../utils/memoStars'
import { moveStars, NEW_PAGE, placesOf, type MemoStars } from '../../../shared/memoStars'
import { MEMOS_TAB_ID, requestAppPageTab } from '../hooks/usePluginTabs'
import { memoDrawnAt, useMemoHost } from './memoHosts'
import { pageTabInFront } from '../hooks/usePageTabFocus'
import { inputOf } from '../utils/sessionInputFocus'
import { MemoCommandMenu, useMemoCommands, useMemoReadCommands } from './MemoCommandMenu'
import { commandPieces } from './ChatView/chatLib'
import type { ChatCommand } from '../../../shared/conversation'
import { followPage, lostEmptyPage, type HostMemo } from '../../../shared/hostMemo'
import { HostMemoNote } from './Memos/HostMemoNote'
import './Memos/memoPaper.css'

interface SessionMemoProps {
    sessionId: string
    workspaceId: string
    /** Page 1 of the memo. */
    initialMemo?: string
    /** Pages 2..n (`TerminalSession.memoPages`). */
    initialMemoPages?: string[]
    memoStars?: MemoStars
    visible: boolean
    paper: MemoPaper
    remote?: TerminalSession['remote']
    hostMemo?: HostMemo
}

export interface SessionMemoHandle {
    toggle: () => void
    /** A header button by keyboard. Opens the memo first, so what it did is on screen. */
    run: (action: MemoShortcutAction) => void
}

// Debounce delay for auto-saving memo (ms)
const SAVE_DEBOUNCE_MS = 500

// How long the copy button shows its check mark after copying (ms).
const COPIED_FEEDBACK_MS = 1500

// The delete-page button asks for a second click this long before it resets (ms).
const DELETE_CONFIRM_MS = 3000

// A link in the reading view is shown at about this many characters; the tooltip has the whole URL.
const LINK_DISPLAY_MAX_CHARS = 40

// Memos are plain text the user typed. Only web links are made clickable: a subset of what a
// terminal may hand to the OS (TerminalView's ALLOWED_LINK_PROTOCOLS), so nothing new can open.
const MEMO_URL_PATTERN = /https?:\/\/[^\s<>"'`]+/g
const TRAILING_PUNCTUATION = /[.,;:!?'"]+$/

export type MemoSegment = { type: 'text'; text: string } | { type: 'link'; url: string }

/** Drops what a sentence puts after a URL: "see https://x.dev/a)." links https://x.dev/a. */
function trimUrlEnd(raw: string): string {
    let url = raw
    for (;;) {
        const stripped = url.replace(TRAILING_PUNCTUATION, '')
        const closer = stripped.slice(-1)
        const opener = closer === ')' ? '(' : closer === ']' ? '[' : closer === '}' ? '{' : ''
        // A closing bracket belongs to the URL only when it has its opener inside it (wiki links).
        const unbalanced = opener !== '' && stripped.split(closer).length > stripped.split(opener).length
        const next = unbalanced ? stripped.slice(0, -1) : stripped
        if (next === url) return url
        url = next
    }
}

/** Splits memo text into plain runs and http(s) links, keeping every character of the text. */
export function splitMemoLinks(text: string): MemoSegment[] {
    const segments: MemoSegment[] = []
    let cursor = 0
    for (const match of text.matchAll(MEMO_URL_PATTERN)) {
        const url = trimUrlEnd(match[0])
        const start = match.index ?? 0
        try {
            new URL(url)
        } catch {
            continue
        }
        if (start > cursor) segments.push({ type: 'text', text: text.slice(cursor, start) })
        segments.push({ type: 'link', url })
        cursor = start + url.length
    }
    if (cursor < text.length) segments.push({ type: 'text', text: text.slice(cursor) })
    return segments
}

export type MemoReadPiece = MemoSegment | { type: 'command'; text: string }

/**
 * The reading view's pieces: links as splitMemoLinks finds them, and the session's `/skill` words painted as the Chat
 * box paints them (commandPieces). Each line is read as its own message — the memo's `/` menu offers every command at
 * a line's start too. A command word never overlaps a link: it stands after a space, a URL has none.
 */
export function memoReadPieces(text: string, commands: ChatCommand[] | null, codex: boolean): MemoReadPiece[] {
    if (!commands || commands.length === 0) return splitMemoLinks(text)
    const pieces: MemoReadPiece[] = []
    const lines = text.split('\n')
    lines.forEach((line, index) => {
        for (const piece of commandPieces(line, commands, codex)) {
            if (piece.command) pieces.push({ type: 'command', text: piece.text })
            else pieces.push(...splitMemoLinks(piece.text))
        }
        if (index < lines.length - 1) pieces.push({ type: 'text', text: '\n' })
    })
    return pieces
}

/** "docs.example.com/…/page-name": host plus the last path piece, about LINK_DISPLAY_MAX_CHARS long. */
export function shortenUrl(url: string, maxChars = LINK_DISPLAY_MAX_CHARS): string {
    const parsed = new URL(url)
    const host = parsed.host.replace(/^www\./, '')
    const path = parsed.pathname.replace(/\/+$/, '')
    const whole = `${host}${path}${parsed.search}${parsed.hash}`
    if (whole.length <= maxChars) return whole

    const pieces = path.split('/').filter(Boolean)
    const last = pieces[pieces.length - 1] ?? ''
    const short = pieces.length > 1 ? `${host}/…/${last}` : `${host}/${last}`
    return short.length <= maxChars ? short : `${short.slice(0, maxChars - 1)}…`
}

/** A session's memo as pages: page 1 is the `memo` field, the rest come from `memoPages`. */
export function memoPagesOf(memo?: string, morePages?: string[]): string[] {
    return [memo ?? '', ...(morePages ?? [])]
}

/** The page shown after moving `step` pages from `index`. Going past either end wraps around. */
export function turnMemoPage(index: number, step: number, pageCount: number): number {
    if (pageCount <= 0) return 0
    return ((index + step) % pageCount + pageCount) % pageCount
}

/** Pages left after deleting one, and the page to show next: the one that took its place, or the new last one. */
export function deleteMemoPage(pages: string[], index: number): { pages: string[]; index: number } {
    if (pages.length <= 1) return { pages: [''], index: 0 }
    const rest = pages.filter((_, i) => i !== index)
    return { pages: rest, index: Math.min(index, rest.length - 1) }
}

/**
 * The box to type in after the memo closes where it was drawn in a chat: the thread card's chat box, or the parent
 * chat's own beside the card (`.chat-main` holds that chat's box, not the card's). The terminal under it is hidden.
 */
function focusChatBox(place: HTMLElement): void {
    const box = place.querySelector<HTMLElement>('[data-testid="chat-composer"]') ?? place
    box.focus()
}

export const SessionMemo = forwardRef<SessionMemoHandle, SessionMemoProps>(
    function SessionMemo({ sessionId, workspaceId, initialMemo, initialMemoPages, memoStars, visible, paper, remote, hostMemo }, ref) {
        const [isOpen, setIsOpen] = useState(false)
        const hint = useShortcutHint()
        // fb-1204 7d23416f: with a thread card open, the parent's memo is drawn in its chat left of the card ('main',
        // only while the parent is on screen) and the thread's memo in the card ('thread', unless the thread is on
        // screen itself — then its own area keeps it). Still this one pad: only where it is drawn changes.
        const host = useMemoHost(sessionId)
        const hostElement = host && memoDrawnAt(host.kind, visible) ? host.element : null
        const shown = visible || hostElement !== null
        const hostElementRef = useRef(hostElement)
        hostElementRef.current = hostElement
        // Read by closeMemo's delayed focus: a memo reopened meanwhile keeps the focus.
        const isOpenRef = useRef(isOpen)
        isOpenRef.current = isOpen
        // Pages instead of one sheet split by "-----" lines (report 533a22ba). Page 1 is what older builds show.
        const [pages, setPages] = useState<string[]>(() => memoPagesOf(initialMemo, initialMemoPages))
        // The memo as it was before what is typed now: main keeps words another Mac wrote since beside these.
        const seenPages = useRef(pages)
        const cameFrom = useRef(placesOf(pages))
        const [pageIndex, setPageIndex] = useState(0)
        const pagesRef = useRef(pages)
        pagesRef.current = pages
        const shownRef = useRef({ index: 0, typing: false })
        /** Pages from outside this pad. The page on screen stays the one it was, wherever it is in them now. */
        const showPages = (next: string[]): void => {
            const before = pagesRef.current
            seenPages.current = next
            const shown = shownRef.current
            const typingInEmpty = shown.typing && lostEmptyPage(before, shown.index, next)
            const drawn = typingInEmpty ? [...next, ''] : next
            cameFrom.current = drawn.map((_, i) => (i < next.length ? i : NEW_PAGE))
            pagesRef.current = drawn
            setPages(drawn)
            shownRef.current.index = typingInEmpty ? drawn.length - 1 : followPage(before, shown.index, next)
            setPageIndex(shownRef.current.index)
        }
        const [confirmingDelete, setConfirmingDelete] = useState(false)
        const confirmTimerRef = useRef<NodeJS.Timeout | null>(null)
        const memo = pages[pageIndex] ?? ''
        const hasAnyText = pages.some(page => page.length > 0)
        // Typing happens in the textarea; while the memo is not being edited it is shown as text
        // so its links can be clicked. An empty memo has nothing to read, so it stays the textarea.
        const [isEditing, setIsEditing] = useState(true)
        shownRef.current = { index: pageIndex, typing: isOpen && isEditing }
        const saveTimerRef = useRef<NodeJS.Timeout | null>(null)
        const textareaRef = useRef<HTMLTextAreaElement>(null)
        // Moving between places draws a new text box (a portal is a new subtree). Read while the old box is still in
        // the page — this render runs before the move — so the new box takes the focus, caret and scroll back.
        const placeRef = useRef(hostElement)
        const restoreRef = useRef<{ start: number; end: number; scrollTop: number } | null>(null)
        if (placeRef.current !== hostElement) {
            placeRef.current = hostElement
            const old = textareaRef.current
            if (old && typeof document !== 'undefined' && document.activeElement === old) {
                restoreRef.current = { start: old.selectionStart, end: old.selectionEnd, scrollTop: old.scrollTop }
            }
        }
        const [copied, setCopied] = useState(false)
        const copiedTimerRef = useRef<NodeJS.Timeout | null>(null)

        // Sync with external memo changes (e.g., session switch). Compared by value: the pages
        // array is a new object on every workspace refresh, and that must not reset the page shown.
        // While a save is still waiting, what is on screen is newer than any stored copy: keep it.
        const storedPagesKey = JSON.stringify(memoPagesOf(initialMemo, initialMemoPages))
        useEffect(() => {
            if (saveTimerRef.current) return
            const stored = JSON.parse(storedPagesKey) as string[]
            showPages(stored)
            setConfirmingDelete(false)
        }, [storedPagesKey, sessionId])

        // Written from the phone or the Memos tab: shown at once — unless this pad is about to save, and then its typing wins.
        const write = useSyncExternalStore(subscribeMemoWrites, () => memoWriteOf(sessionId))
        // a write heard before this pad was made is already in what it started from
        const seenWriteSeqRef = useRef(write?.seq ?? 0)
        useEffect(() => {
            if (!write || write.seq <= seenWriteSeqRef.current) return
            seenWriteSeqRef.current = write.seq
            if (write.by === 'pad' || saveTimerRef.current) return
            showPages(write.pages)
            setConfirmingDelete(false)
        }, [write])

        // Auto-save memo with debounce. Every save sends all pages, so the last one written wins whole.
        // What is waiting is kept, so a pad that goes away before the timer still saves it.
        const pendingSaveRef = useRef<(() => void) | null>(null)
        const savePages = useCallback((next: string[], from = cameFrom.current) => {
            cameFrom.current = from
            if (saveTimerRef.current) {
                clearTimeout(saveTimerRef.current)
            }
            const save = (): void => {
                saveTimerRef.current = null
                pendingSaveRef.current = null
                const seen = seenPages.current
                saveMemoEdit({ id: sessionId, workspaceId, memoStars }, { seen, pages: next, from: cameFrom.current })
                seenPages.current = next
                cameFrom.current = placesOf(next)
                noteMemoWrite(sessionId, next, 'pad', seen)
            }
            pendingSaveRef.current = save
            saveTimerRef.current = setTimeout(save, SAVE_DEBOUNCE_MS)
        }, [workspaceId, sessionId, memoStars])

        const saveWaiting = useCallback((): void => {
            if (!saveTimerRef.current) return
            clearTimeout(saveTimerRef.current)
            pendingSaveRef.current?.()
        }, [])

        // The text typed just before is saved, not dropped: on unmount, and when the window closes or reloads (no unmount then)
        useEffect(() => {
            window.addEventListener('pagehide', saveWaiting)
            return () => {
                window.removeEventListener('pagehide', saveWaiting)
                saveWaiting()
                if (copiedTimerRef.current) {
                    clearTimeout(copiedTimerRef.current)
                }
                if (confirmTimerRef.current) {
                    clearTimeout(confirmTimerRef.current)
                }
            }
        }, [saveWaiting])

        useMemoStarChanges()
        const starredSeen = moveStars(memoStarsOf({ id: sessionId, memoStars }), seenPages.current)
        const starred = memo.trim() !== '' && starredSeen.includes(cameFrom.current[pageIndex] ?? NEW_PAGE)
        const toggleStar = (): void => {
            saveWaiting()
            void starMemoPage(sessionId, pages, pageIndex, !starred)
        }

        // Copies the page on screen, so it can be pasted to an agent without selecting it first (report 533a22ba).
        const copyMemo = useCallback(async () => {
            if (!memo) return
            try {
                await navigator.clipboard.writeText(memo)
            } catch (err) {
                console.error('Failed to copy memo:', err)
                return
            }
            setCopied(true)
            if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
            copiedTimerRef.current = setTimeout(() => setCopied(false), COPIED_FEEDBACK_MS)
        }, [memo])

        const openMemo = useCallback(() => {
            setIsOpen(true)
            setIsEditing(true)
            setTimeout(() => {
                const ta = textareaRef.current
                if (ta) {
                    ta.focus()
                    ta.selectionStart = ta.selectionEnd = ta.value.length
                }
            }, 50)
        }, [])

        const closeMemo = useCallback(() => {
            setIsOpen(false)
            // Return focus to the session's input on screen — its terminal, or the Chat over it — unless a shortcut
            // opened the memo again in the meantime. In a thread card the card's chat box takes it.
            setTimeout(() => {
                if (isOpenRef.current) return
                // something to type in took the keyboard meanwhile (another memo, the chat box): leave it there.
                // A clicked button (this memo's own toggle) does not count — closing by it still gives the keyboard back.
                const active = document.activeElement
                if (active instanceof HTMLElement && (active.matches('textarea, input, [contenteditable="true"]'))) return
                const place = hostElementRef.current
                if (place?.isConnected) focusChatBox(place)
                else if (!pageTabInFront()) inputOf(sessionId)?.focus()
            }, 50)
        }, [sessionId])

        const handleToggle = useCallback(() => {
            if (isOpen) {
                closeMemo()
            } else {
                openMemo()
            }
        }, [isOpen, openMemo, closeMemo])


        const writePage = (text: string) => {
            // An empty page shows the textarea even outside editing; the first letter must not swap it for the reading view.
            setIsEditing(true)
            const next = pages.map((page, i) => i === pageIndex ? text : page)
            setPages(next)
            savePages(next)
        }
        const handleChange = (e: React.ChangeEvent<HTMLTextAreaElement>) => {
            setCaret(e.target.selectionStart ?? e.target.value.length)
            writePage(e.target.value)
        }

        // `/` offers the session's commands, as in the Chat box (fb-1204 577a424b)
        const [caret, setCaret] = useState(0)
        const readCaret = (e: React.SyntheticEvent<HTMLTextAreaElement>) => setCaret(e.currentTarget.selectionStart ?? 0)
        const reading = isOpen && !isEditing && !!memo
        const readCommands = useMemoReadCommands(sessionId, memo, reading)
        const pickedCaret = useRef<number | null>(null)
        useLayoutEffect(() => {
            const at = pickedCaret.current
            pickedCaret.current = null
            if (at !== null) textareaRef.current?.setSelectionRange(at, at)
        })
        const commandMenu = useMemoCommands({
            sessionId,
            text: memo,
            caret,
            active: isOpen && (isEditing || !memo),
            onPick: (text, at) => {
                pickedCaret.current = at
                writePage(text)
                setCaret(at)
            },
        })

        const cancelDeleteConfirm = () => {
            setConfirmingDelete(false)
            if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current)
        }

        const turnPage = (step: number) => {
            cancelDeleteConfirm()
            setPageIndex(index => turnMemoPage(index, step, pages.length))
        }

        // A new page goes at the end and opens for typing.
        const addPage = () => {
            cancelDeleteConfirm()
            const next = [...pages, '']
            setPages(next)
            setPageIndex(next.length - 1)
            setIsEditing(true)
            savePages(next, [...cameFrom.current, NEW_PAGE])
            setTimeout(() => textareaRef.current?.focus(), 0)
        }

        // An empty page goes at once; a page with text asks for a second click, since there is no undo.
        const deletePage = () => {
            if (memo.length > 0 && !confirmingDelete) {
                setConfirmingDelete(true)
                if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current)
                confirmTimerRef.current = setTimeout(() => setConfirmingDelete(false), DELETE_CONFIRM_MS)
                return
            }
            cancelDeleteConfirm()
            const next = deleteMemoPage(pages, pageIndex)
            setPages(next.pages)
            setPageIndex(next.index)
            savePages(next.pages, pages.length > 1 ? cameFrom.current.filter((_, i) => i !== pageIndex) : [NEW_PAGE])
        }

        // Each shortcut does what its button does, and nothing when that button is hidden:
        // turning and deleting need a second page (deleting the only page would blank it).
        const runShortcut = (action: MemoShortcutAction) => {
            // Hidden (grid view): a page added, deleted or copied there would happen out of sight.
            if (!shown) return
            if (!isOpen) openMemo()
            const hasPages = pages.length > 1
            if (action === 'memoNewPage') addPage()
            else if (action === 'memoPrevPage' && hasPages) turnPage(-1)
            else if (action === 'memoNextPage' && hasPages) turnPage(1)
            else if (action === 'memoDeletePage' && hasPages) deletePage()
            else if (action === 'memoCopyPage') void copyMemo()
        }

        // Expose the memo to keyboard shortcuts. No deps: the page handlers are new every render.
        useImperativeHandle(ref, () => ({
            toggle: handleToggle,
            run: runShortcut,
        }))

        // Entering the edit mode mounts a fresh textarea: put the caret at the end like openMemo does —
        // or where it was, when the pad only moved to another place (a thread card opening or closing).
        useEffect(() => {
            if (!isOpen || !isEditing) return
            const ta = textareaRef.current
            const restore = restoreRef.current
            if (ta && document.activeElement !== ta) {
                ta.focus()
                if (restore) {
                    ta.setSelectionRange(restore.start, restore.end)
                    ta.scrollTop = restore.scrollTop
                } else {
                    ta.selectionStart = ta.selectionEnd = ta.value.length
                }
            }
            restoreRef.current = null
        }, [isOpen, isEditing, hostElement])
        // the old box's blur (it left the page) must not turn the moved pad into the reading view
        useLayoutEffect(() => {
            if (restoreRef.current && isOpen) setIsEditing(true)
        }, [hostElement, isOpen])

        const openLink = (e: React.MouseEvent, url: string) => {
            e.preventDefault()
            e.stopPropagation()
            window.api.openExternal(url)
        }

        const handleReadViewKeyDown = (e: React.KeyboardEvent) => {
            if (e.key === 'Escape') closeMemo()
            // Enter on a focused link opens that link (its own click); only Enter on the memo itself starts editing.
            else if (e.key === 'Enter' && !(e.target as HTMLElement).closest('a')) setIsEditing(true)
            e.stopPropagation()
        }

        const handleReadViewClick = (e: React.MouseEvent<HTMLDivElement>) => {
            // Selecting text by dragging ends in a click too: keep the selection rather than swap in the textarea.
            const selection = window.getSelection()
            if (selection && !selection.isCollapsed && e.currentTarget.contains(selection.anchorNode)) return
            setIsEditing(true)
        }

        // Keyboard shortcut: Escape to close (with the `/` menu open, Escape closes only the menu)
        const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
            if (commandMenu.onKeyDown(e)) {
                e.stopPropagation()
                return
            }
            if (e.key === 'Escape') {
                closeMemo()
            }
            // Prevent terminal from capturing keystrokes
            e.stopPropagation()
        }

        if (!shown) return null

        const slot = host?.kind === 'peek' ? hostElement?.querySelector('[data-peek-memo]') : null
        const toggle = (
            <Button
                iconOnly
                aria-label="Session Memo"
                onClick={handleToggle}
                data-session-memo-toggle={sessionId}
                data-memo-place={hostElement ? host?.kind : 'session'}
                className={`${slot ? '' : 'absolute top-2 right-14 z-[46]'} border-transparent transition-all duration-200 ${
                    isOpen
                        ? 'bg-yellow-500/30 text-yellow-300'
                        : hasAnyText
                            ? 'bg-yellow-500/20 text-yellow-400 opacity-60 hover:opacity-100'
                            : 'bg-white/5 text-gray-500 opacity-40 hover:opacity-100'
                }`}
                title={hint('Session Memo', 'toggleMemo')}
            >
                <StickyNote aria-hidden="true" />
            </Button>
        )
        const content = (
            <>
                {slot ? createPortal(toggle, slot) : toggle}
                {/* Memo panel */}
                {isOpen && (
                    // the `/` menu hangs below the box, so the box clips its own corners but the frame clips nothing
                    <div data-session-memo-panel={sessionId} data-memo-paper={paper} className="absolute top-1 right-1 z-[46] w-72">
                    <div className="memo-pad rounded-[3px] shadow-2xl flex flex-col overflow-hidden">
                        {/* Header */}
                        <div className="flex items-center justify-between pl-3 pr-1 h-8 border-b border-[var(--memo-line)]" data-testid="session-memo-head">
                            <span className="text-xs font-medium">Memo</span>
                            <div className="flex items-center">
                                {/* Header buttons keep the textarea focused (mousedown is cancelled): a blur would switch it to the reading view. */}
                                {pages.length > 1 && (
                                    <div className="flex items-center" data-testid="session-memo-pager">
                                        <button
                                            data-testid="session-memo-prev"
                                            onClick={() => turnPage(-1)}
                                            onMouseDown={(e) => e.preventDefault()}
                                            className="memo-tool transition-colors"
                                            title={hint('Previous page', 'memoPrevPage')}
                                            aria-label="Previous page"
                                        >
                                            <ChevronLeft size={12} />
                                        </button>
                                        <span data-testid="session-memo-page" className="text-[10px] tabular-nums min-w-[2.25rem] text-center">
                                            {pageIndex + 1} / {pages.length}
                                        </span>
                                        <button
                                            data-testid="session-memo-next"
                                            onClick={() => turnPage(1)}
                                            onMouseDown={(e) => e.preventDefault()}
                                            className="memo-tool transition-colors"
                                            title={hint('Next page', 'memoNextPage')}
                                            aria-label="Next page"
                                        >
                                            <ChevronRight size={12} />
                                        </button>
                                    </div>
                                )}
                                <button
                                    data-testid="session-memo-star"
                                    onClick={toggleStar}
                                    onMouseDown={(e) => e.preventDefault()}
                                    disabled={!memo.trim()}
                                    data-tone={starred ? 'star' : undefined}
                                    aria-pressed={starred}
                                    className="memo-tool transition-colors disabled:opacity-30 disabled:cursor-default"
                                    title={starred ? 'Important — click to unmark this page' : 'Mark this page important'}
                                    aria-label="Mark this page important"
                                >
                                    <Star size={13} fill={starred ? 'currentColor' : 'none'} />
                                </button>
                                <button
                                    data-testid="session-memo-all"
                                    onClick={() => requestAppPageTab(MEMOS_TAB_ID, 'Memos')}
                                    className="memo-tool transition-colors"
                                    title={hint('All memos', 'openMemos')}
                                    aria-label="All memos"
                                >
                                    <LayoutGrid size={12} />
                                </button>
                                <button
                                    data-testid="session-memo-new-page"
                                    onClick={addPage}
                                    onMouseDown={(e) => e.preventDefault()}
                                    className="memo-tool transition-colors"
                                    title={hint('New page', 'memoNewPage')}
                                    aria-label="New page"
                                >
                                    <FilePlus size={12} />
                                </button>
                                {pages.length > 1 && (
                                    <button
                                        data-testid="session-memo-delete-page"
                                        data-state={confirmingDelete ? 'confirm' : 'idle'}
                                        onClick={deletePage}
                                        onMouseDown={(e) => e.preventDefault()}
                                        data-tone={confirmingDelete ? 'warn' : undefined}
                                        className="memo-tool transition-colors"
                                        title={confirmingDelete ? 'Click again to delete this page' : hint('Delete this page', 'memoDeletePage')}
                                        aria-label={confirmingDelete ? 'Click again to delete this page' : 'Delete this page'}
                                    >
                                        <Trash2 size={12} />
                                    </button>
                                )}
                                <button
                                    data-testid="session-memo-copy"
                                    onClick={copyMemo}
                                    // Keep the textarea focused: a blur would switch it to the reading view.
                                    onMouseDown={(e) => e.preventDefault()}
                                    disabled={!memo}
                                    data-tone={copied ? 'ok' : undefined}
                                    className="memo-tool transition-colors disabled:opacity-30 disabled:cursor-default"
                                    title={copied ? 'Copied' : hint(pages.length > 1 ? 'Copy this page' : 'Copy memo', 'memoCopyPage')}
                                    aria-label={copied ? 'Copied' : pages.length > 1 ? 'Copy this page' : 'Copy memo'}
                                >
                                    {copied ? <Check size={12} /> : <Copy size={12} />}
                                </button>
                                <button
                                    onClick={closeMemo}
                                    className="memo-tool transition-colors"
                                    title={hint('Close memo', 'toggleMemo')}
                                    aria-label="Close memo"
                                >
                                    <X size={12} />
                                </button>
                            </div>
                        </div>
                        {isEditing || !memo ? (
                            <textarea
                                ref={textareaRef}
                                value={memo}
                                onChange={handleChange}
                                onKeyDown={handleKeyDown}
                                onSelect={readCaret}
                                onClick={readCaret}
                                aria-expanded={commandMenu.open}
                                aria-activedescendant={commandMenu.open ? `memo-command-${sessionId}-${commandMenu.selected}` : undefined}
                                // Leaving the window blurs the textarea too; that is not "done editing".
                                onBlur={() => { if (document.hasFocus()) setIsEditing(false) }}
                                placeholder="Quick notes..."
                                className="w-full h-32 px-3 py-2 bg-transparent text-sm resize-none outline-none"
                                spellCheck={false}
                            />
                        ) : (
                            // Reading view: links are shortened and clickable, anywhere else goes back to editing.
                            <div
                                data-testid="session-memo-read"
                                tabIndex={0}
                                onClick={handleReadViewClick}
                                onKeyDown={handleReadViewKeyDown}
                                className="w-full h-32 px-3 py-2 text-sm whitespace-pre-wrap break-words overflow-y-auto cursor-text outline-none"
                            >
                                {memoReadPieces(memo, readCommands.commands, readCommands.codex).map((segment, index) => segment.type === 'text' ? (
                                    <React.Fragment key={index}>{segment.text}</React.Fragment>
                                ) : segment.type === 'command' ? (
                                    <span key={index} data-memo-command className="text-[var(--memo-link)]">{segment.text}</span>
                                ) : (
                                    <a
                                        key={index}
                                        data-memo-link
                                        href={segment.url}
                                        title={segment.url}
                                        onClick={(e) => openLink(e, segment.url)}
                                        className="text-[var(--memo-link)] underline cursor-pointer break-all"
                                    >
                                        {shortenUrl(segment.url)}
                                    </a>
                                ))}
                            </div>
                        )}
                        <HostMemoNote sessionId={sessionId} remote={remote} hostMemo={hostMemo} className="px-3 pb-2" />
                    </div>
                    <MemoCommandMenu sessionId={sessionId} menu={commandMenu} />
                    </div>
                )}
            </>
        )
        return hostElement ? createPortal(content, hostElement) : content
    }
)
