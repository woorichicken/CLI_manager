import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ArrowRight, Check, ChevronLeft, ChevronRight, Copy, FilePlus, Pencil, Star, Trash2 } from 'lucide-react'
import type { MemoPaper, SessionScreenState } from '../../../../shared/types'
import { followPage, lostEmptyPage } from '../../../../shared/hostMemo'
import { noteMemoWrite } from '../../utils/memoWrites'
import { saveMemoEdit, starMemoPage } from '../../utils/memoStars'
import { moveStars, NEW_PAGE, placesOf } from '../../../../shared/memoStars'
import { importantPages, markFound, matchingPage, type MemoCardItem } from '../../utils/memoCards'
import { BoardStatusIcon, type StatusIconColours } from '../Board/BoardCard'
import { RemoteHostMark } from '../RemoteHostMark'
import { HostMemoNote } from './HostMemoNote'
import { deleteMemoPage, shortenUrl, splitMemoLinks, turnMemoPage } from '../SessionMemo'

const SAVE_DELAY_MS = 500
const COPIED_MS = 1500
const CONFIRM_MS = 3000

const STATUS_ON_PAPER: Record<MemoPaper, StatusIconColours> = {
    yellow: { states: { working: '#1d4ed8', waiting: '#b45309', error: '#b91c1c', done: '#15803d', idle: '#7a6a34' }, mark: '#fff' },
    dark: { states: { working: '#3b82f6', waiting: '#fbbf24', error: '#ef4444', done: '#34d399', idle: '#a8976a' }, mark: '#111' }
}

type Draft = Record<'seen' | 'pages', string[]> & { from: number[] }

interface MemoCardProps {
    item: MemoCardItem
    state: SessionScreenState
    paper: MemoPaper
    /** «3d» for a closed session */
    ago?: string
    query: string
    importantOnly: boolean
    editing: boolean
    /** while a card is edited, whether this one starts a column; the columns are free otherwise */
    startsColumn?: boolean
    onGo: (sessionId: string) => void
    onEdit: (sessionId: string) => void
    onEditEnd: (sessionId: string) => void
    onLeave: (sessionId: string) => void
    onRemoveClosed: (sessionId: string) => void
}

/** True for a moment after `set`, then false again by itself. */
function useFlash(ms: number): [boolean, (on: boolean) => void] {
    const [on, setOn] = useState(false)
    useEffect(() => {
        if (!on) return
        const timer = setTimeout(() => setOn(false), ms)
        return () => clearTimeout(timer)
    }, [on, ms])
    return [on, setOn]
}

export function MemoCard({ item, state, paper, ago, query, importantOnly, editing, startsColumn, onGo, onEdit, onEditEnd, onLeave, onRemoveClosed }: MemoCardProps): React.ReactElement {
    const { sessionId, workspaceId } = item
    const closed = item.closedAt !== undefined
    const card = useRef<HTMLDivElement>(null)
    const words = useRef<HTMLDivElement>(null)
    const name = useRef<HTMLButtonElement & HTMLSpanElement>(null)
    const box = useRef<HTMLTextAreaElement>(null)

    // Typed and not saved yet: it wins over what is stored, and over a write from elsewhere.
    const [draft, setDraft] = useState<Draft | null>(null)
    const unsaved = useRef<Draft & { timer: ReturnType<typeof setTimeout> } | null>(null)
    // A new, empty page other words took the place of: kept on the card after them, saved only once it is typed in.
    const [emptyPage, setEmptyPage] = useState<{ after: string[]; pages: string[] } | null>(null)
    const pages = draft?.pages ?? (editing && emptyPage?.after === item.pages ? emptyPage.pages : item.pages)
    const stars = useRef({ pages: item.pages, at: item.starred })
    stars.current = { pages: item.pages, at: item.starred }
    const saveNow = useCallback(() => {
        const waiting = unsaved.current
        if (!waiting) return
        clearTimeout(waiting.timer)
        unsaved.current = null
        saveMemoEdit({ id: sessionId, workspaceId, memoStars: stars.current }, waiting)
        noteMemoWrite(sessionId, waiting.pages, 'page', waiting.seen)
        setDraft(null)
    }, [workspaceId, sessionId])
    const seen = draft?.seen ?? item.pages
    const cameFrom = draft?.from ?? pages.map((_, i) => (i < seen.length ? i : NEW_PAGE))
    const write = (next: string[], from = cameFrom): void => {
        if (unsaved.current) clearTimeout(unsaved.current.timer)
        const edit = { seen, pages: next, from }
        unsaved.current = { ...edit, timer: setTimeout(saveNow, SAVE_DELAY_MS) }
        setDraft(edit)
    }
    // when the card goes away, and when the window closes or reloads (nothing goes away then)
    useEffect(() => {
        window.addEventListener('pagehide', saveNow)
        return () => {
            window.removeEventListener('pagehide', saveNow)
            saveNow()
        }
    }, [saveNow])

    const [turnedTo, setTurnedTo] = useState(0)
    const [drawn, setDrawn] = useState(pages)
    const caretStays = useRef(false)
    if (drawn !== pages) {
        // the page on the card stays the one it was, wherever another Mac's words put it
        const at = draft ? turnedTo : followPage(drawn, Math.min(turnedTo, drawn.length - 1), pages)
        if (editing && !draft && lostEmptyPage(drawn, Math.min(turnedTo, drawn.length - 1), pages)) {
            const kept = [...pages, '']
            setEmptyPage({ after: pages, pages: kept })
            setDrawn(kept)
            setTurnedTo(pages.length)
        } else {
            setDrawn(pages)
            if (at !== turnedTo) {
                caretStays.current = editing && pages[at] === drawn[turnedTo]
                setTurnedTo(at)
            }
        }
    }
    const onCard = Math.min(turnedTo, pages.length - 1)
    const starredSeen = moveStars({ pages: item.pages, at: item.starred }, seen)
    const starred = placesOf(pages).filter((i) => starredSeen.includes(cameFrom[i]))
    const turnable = importantOnly && !editing ? importantPages({ pages, starred }) : placesOf(pages)
    const shown = editing ? onCard : matchingPage(pages, onCard, query, turnable)
    const text = pages[shown] ?? ''

    const [copied, setCopied] = useFlash(COPIED_MS)
    // the second press is for the words the first one was on, not for others that took their place meanwhile
    const [asked, setAsked] = useState<{ about: string } | null>(null)
    const confirming = asked !== null && asked.about === text
    const askFirst = (): void => setAsked({ about: text })
    useEffect(() => {
        if (!asked) return
        const timer = setTimeout(() => setAsked(null), CONFIRM_MS)
        return () => clearTimeout(timer)
    }, [asked])
    const [expanded, setExpanded] = useState(false)
    const [long, setLong] = useState(false)
    const folded = !editing && !expanded && !query.trim()

    const turn = (step: number): void => {
        setAsked(null)
        setCopied(false)
        setTurnedTo(turnable[turnMemoPage(turnable.indexOf(shown), step, turnable.length)] ?? shown)
    }
    const copy = async (): Promise<void> => {
        try {
            await navigator.clipboard.writeText(text)
            setCopied(true)
        } catch (error) {
            console.error('Failed to copy memo:', error)
        }
    }
    const important = starred.includes(shown)
    const toggleStar = async (event: React.MouseEvent): Promise<void> => {
        const byKeyboard = event.detail === 0
        saveNow()
        await starMemoPage(sessionId, pages, shown, !important)
        if (byKeyboard) requestAnimationFrame(() => card.current?.querySelector<HTMLElement>('[data-memo-star]')?.focus())
    }
    const addPage = (): void => {
        write([...pages, ''], [...cameFrom, NEW_PAGE])
        setTurnedTo(pages.length)
    }
    const deletePage = (): void => {
        if (text && !confirming) return askFirst()
        setAsked(null)
        const left = deleteMemoPage(pages, shown)
        write(left.pages, pages.length > 1 ? cameFrom.filter((_, i) => i !== shown) : [NEW_PAGE])
        if (!editing) saveNow()
        setTurnedTo(left.index)
    }

    // As in the session header: the folder goes before the session's name is cut, then the word «Closed».
    const fit = useCallback(() => {
        const foot = card.current?.querySelector('.memo-foot')
        if (foot && name.current) {
            foot.removeAttribute('data-gives')
            const cut = (): boolean => name.current!.scrollWidth > name.current!.clientWidth
            if (cut()) foot.setAttribute('data-gives', 'folder')
            if (cut()) foot.setAttribute('data-gives', 'folder mark')
        }
        const shownWords = words.current
        if (shownWords?.hasAttribute('data-folded')) setLong(shownWords.scrollHeight > shownWords.clientHeight + 2)
    }, [])
    useLayoutEffect(fit)
    useEffect(() => {
        if (!card.current) return
        const observer = new ResizeObserver(fit)
        observer.observe(card.current)
        return () => observer.disconnect()
    }, [fit])

    useEffect(() => {
        const area = box.current
        if (!editing || !area) return
        if (caretStays.current && document.activeElement === area) {
            caretStays.current = false
            return
        }
        area.focus()
        area.setSelectionRange(area.value.length, area.value.length)
    }, [editing, shown])

    const goByCard = (event: React.MouseEvent<HTMLDivElement>): void => {
        if (closed || editing || (event.target as Element).closest('button, a')) return
        // words picked by dragging over them end in a click too
        const picked = window.getSelection()
        if (picked && !picked.isCollapsed && event.currentTarget.contains(picked.anchorNode)) return
        onGo(sessionId)
    }
    const keepCaret = (event: React.MouseEvent): void => event.preventDefault()

    const pager = pages.length > 1 && (
        <span className="inline-flex items-center gap-0.5" data-memo-pager>
            <button type="button" className="memo-tool disabled:opacity-40" disabled={turnable.length < 2} onMouseDown={keepCaret} onClick={() => turn(-1)} title="Previous page" aria-label="Previous page"><ChevronLeft size={11} /></button>
            <span data-memo-page>{shown + 1} / {pages.length}</span>
            <button type="button" className="memo-tool disabled:opacity-40" disabled={turnable.length < 2} onMouseDown={keepCaret} onClick={() => turn(1)} title="Next page" aria-label="Next page"><ChevronRight size={11} /></button>
        </span>
    )
    const copyWords = copied ? 'Copied' : pages.length > 1 ? 'Copy this page' : 'Copy memo'
    const copyButton = (
        <button type="button" className="memo-tool disabled:opacity-40" data-memo-copy data-tone={copied ? 'ok' : undefined} disabled={!text} onMouseDown={keepCaret} onClick={() => void copy()} title={copyWords} aria-label={copyWords}>
            {copied ? <Check size={12} /> : <Copy size={12} />}
        </button>
    )
    const starButton = (
        <button type="button" className="memo-tool disabled:opacity-40" data-memo-star data-tone={important ? 'star' : undefined} aria-pressed={important} disabled={!text.trim()} onMouseDown={keepCaret} onClick={(event) => void toggleStar(event)} title={important ? 'Important — click to unmark this page' : 'Mark this page important'} aria-label="Mark this page important">
            <Star size={12} fill={important ? 'currentColor' : 'none'} />
        </button>
    )
    const deletes = pages.length === 1 ? 'this memo' : closed ? `this memo, all ${pages.length} pages` : 'this page'
    const deleteWords = confirming ? `Click again to delete ${deletes}` : `Delete ${deletes}`
    const deleteButton = (onClick: () => void): React.ReactElement => (
        <button type="button" className="memo-tool" data-memo-delete data-tone={confirming ? 'warn' : undefined} onMouseDown={keepCaret} onClick={onClick} title={deleteWords} aria-label={deleteWords}>
            <Trash2 size={12} />
        </button>
    )

    return (
        <div
            ref={card}
            className="memo-card"
            data-memo-card={sessionId}
            data-goes={closed ? undefined : ''}
            data-closed={closed ? '' : undefined}
            data-editing={editing ? '' : undefined}
            style={startsColumn === undefined ? undefined : { breakBefore: startsColumn ? 'column' : 'avoid-column' }}
            onClick={goByCard}
            onBlur={(event) => {
                // leaving the window is not «done editing»
                if (editing && document.hasFocus() && !event.currentTarget.contains(event.relatedTarget)) onLeave(sessionId)
            }}
        >
            {editing ? (
                <textarea
                    ref={box}
                    value={text}
                    onChange={(event) => write(pages.map((page, index) => (index === shown ? event.target.value : page)))}
                    onKeyDown={(event) => {
                        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
                        event.preventDefault()
                        event.stopPropagation()
                        onEditEnd(sessionId)
                        requestAnimationFrame(() => name.current?.focus())
                    }}
                    placeholder="Quick notes..."
                    aria-label={`Memo of ${item.name}`}
                    spellCheck={false}
                    data-memo-box
                    className="memo-text block w-full bg-transparent resize-none outline-none p-0 [field-sizing:content] min-h-[39px]"
                />
            ) : (
                <div ref={words} className="memo-text" data-memo-text data-folded={folded ? '' : undefined}>
                    {splitMemoLinks(text.trimEnd()).map((segment, index) => segment.type === 'link' ? (
                        <a key={index} className="memo-link" href={segment.url} title={segment.url} onClick={(event) => {
                            event.preventDefault()
                            window.api.openExternal(segment.url)
                        }}>{shortenUrl(segment.url)}</a>
                    ) : (
                        <React.Fragment key={index}>
                            {markFound(segment.text, query).map((piece, at) => piece.found ? <mark key={at}>{piece.text}</mark> : <React.Fragment key={at}>{piece.text}</React.Fragment>)}
                        </React.Fragment>
                    ))}
                </div>
            )}
            {!editing && !query.trim() && (long || expanded) && (
                <button type="button" className="memo-link mt-1 text-[11.5px] no-underline" data-memo-more onClick={() => setExpanded(!expanded)}>
                    {expanded ? 'Show less' : 'Show all'}
                </button>
            )}
            <HostMemoNote sessionId={sessionId} remote={item.remote} hostMemo={item.hostMemo} className="mt-1" />
            {editing && (
                <div className="mt-[7px] pt-1.5 border-t border-[var(--memo-line)] flex items-center gap-[9px] text-[11px]" data-memo-tools>
                    {pager}
                    {starButton}
                    <button type="button" className="memo-tool" data-memo-new-page onMouseDown={keepCaret} onClick={addPage} title="New page" aria-label="New page"><FilePlus size={12} /></button>
                    {pages.length > 1 && deleteButton(deletePage)}
                    {copyButton}
                </div>
            )}
            <div className="memo-foot">
                {!closed && <BoardStatusIcon state={state} size={12} colours={STATUS_ON_PAPER[paper]} />}
                <span className="memo-folder truncate" data-memo-folder>{item.folder}</span>
                <ChevronRight size={10} aria-hidden className="memo-sep shrink-0 -mx-0.5 opacity-75" />
                {closed ? (
                    <span ref={name} className="memo-name truncate" title={`${item.folder} > ${item.name}`}>{item.name}</span>
                ) : (
                    <button ref={name} type="button" className="memo-name truncate" data-memo-go onClick={() => onGo(sessionId)} title={`Go to ${item.folder} > ${item.name}`}>{item.name}</button>
                )}
                {item.remote && <RemoteHostMark host={item.remote.host} sessionId={sessionId} cwd={item.remote.cwd} compact />}
                {closed && <span className="memo-closed shrink-0 rounded-full border border-current px-1.5 text-[10px] leading-[14px]">Closed</span>}
                {editing ? (
                    <button type="button" className="memo-end memo-name" onClick={() => onGo(sessionId)}>Go to session <ArrowRight size={11} /></button>
                ) : (
                    <span className="memo-end">
                        <span className="memo-hover-tool" data-asking={confirming ? '' : undefined}>
                            {!important && starButton}
                            {!closed && (
                                <button type="button" className="memo-tool" data-memo-edit onClick={() => {
                                    setTurnedTo(shown)
                                    onEdit(sessionId)
                                }} title="Edit memo" aria-label="Edit memo"><Pencil size={12} /></button>
                            )}
                            {deleteButton(closed ? () => (confirming ? onRemoveClosed(sessionId) : askFirst()) : deletePage)}
                        </span>
                        {pager}
                        {ago && <span title="When its session was closed">{ago}</span>}
                        {important && starButton}
                        {copyButton}
                    </span>
                )}
            </div>
        </div>
    )
}
