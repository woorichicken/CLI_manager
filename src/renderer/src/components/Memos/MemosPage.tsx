import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, Star } from 'lucide-react'
import type { ClosedMemo } from '../../../../shared/closedMemos'
import type { MemoPaper, TerminalSession, Workspace, WorkspaceFolder } from '../../../../shared/types'
import { usePageTabEscape } from '../../hooks/usePageTabEscape'
import { usePageTabFocus } from '../../hooks/usePageTabFocus'
import { useAllSessionScreenStatuses } from '../../hooks/useSessionScreenStatus'
import { formatAgo } from '../../utils/board'
import { moveStars } from '../../../../shared/memoStars'
import { memoStarsOf, useMemoStarChanges } from '../../utils/memoStars'
import { closedMemoCards, importantPages, memoCardsOf, memoMatches, type MemoCardItem } from '../../utils/memoCards'
import { MEMO_ORDERS, type MemoOrder } from '../../utils/memoOrder'
import { lastMemoWriteSeq, memoTimeOf, memoWriteOf, useMemoWriteSeq } from '../../utils/memoWrites'
import { otherLayerOpen } from '../../utils/pageEscapeLayers'
import { hasPrimaryModifier } from '../../utils/platform'
import { useShortcutKeys } from '../../utils/shortcutHints'
import { memoPagesOf } from '../SessionMemo'
import { Button, FindField, Select } from '../ui'
import { MemoCard } from './MemoCard'
import { useMemoOrder } from './useMemoOrder'
import './memoPaper.css'

const CLOSED_OPEN_KEY = 'memos-closed-open'

interface MemosPageProps {
    /** In front of the sessions; behind, the page draws and reads nothing. */
    active: boolean
    workspaces: Workspace[]
    folders: WorkspaceFolder[]
    paper: MemoPaper
    onShowSession: (sessionId: string) => void
    onBack: () => void
}

/** Every session's memo as a card on one page, and under them the memos of sessions that were closed. */
export function MemosPage({ active, onBack, ...body }: MemosPageProps): React.ReactElement {
    const root = useRef<HTMLDivElement>(null)
    const scrollTop = useRef(0)
    const [query, setQuery] = useState('')
    const [importantOnly, setImportantOnly] = useState(false)
    usePageTabFocus(root, active)
    usePageTabEscape(root, active, onBack)
    return (
        <div
            ref={root}
            tabIndex={-1}
            data-memos-page
            data-memo-paper={body.paper}
            data-active={active ? 'true' : undefined}
            aria-hidden={!active}
            className={`absolute inset-0 z-[60] flex flex-col overflow-hidden bg-[#121216] outline-none ${active ? '' : 'invisible pointer-events-none'}`}
        >
            {active && <MemosBody {...body} root={root} scrollTop={scrollTop} query={query} onQuery={setQuery} importantOnly={importantOnly} onImportantOnly={setImportantOnly} />}
        </div>
    )
}

interface StoredMemos {
    memos: Map<string, { pages: string[]; editedAt?: number }>
    seq: number
}

/** What main has now (App's copy of a session does not follow its memo's saves), and which writes it already holds. */
function useStoredMemos(): StoredMemos | null {
    const [stored, setStored] = useState<StoredMemos | null>(null)
    useEffect(() => {
        let live = true
        const seq = lastMemoWriteSeq()
        window.api.getWorkspaces().then((workspaces) => {
            if (live) setStored({ seq, memos: new Map(workspaces.flatMap((w) => (w.sessions ?? []).map((s) => [s.id, savedIn(s)] as const))) })
        }).catch((error) => console.error('[memos] read failed', error))
        return () => {
            live = false
        }
    }, [])
    return stored
}

const savedIn = (session: TerminalSession): { pages: string[]; editedAt?: number } => ({ pages: memoPagesOf(session.memo, session.memoPages), editedAt: session.memoEditedAt })

/**
 * The closed ones, and for each session closed and seen again the writes made before the close: what this page read or
 * heard until then is over. While the session is among the closed ones that is not so yet: the list comes before App
 * takes the session out, and App's copy of the memo is an old one. A memo removed here takes with it what was typed on
 * it after the close.
 */
function useClosedMemos(): { memos: ClosedMemo[]; closedAt: ReadonlyMap<string, number>; read: boolean; remove: (sessionId: string) => void } {
    const [memos, setMemos] = useState<ClosedMemo[]>([])
    const [read, setRead] = useState(false)
    const closedAt = useRef(new Map<string, number>())
    const closing = useRef(new Map<string, number>())
    useEffect(() => {
        let closedNow = new Set<string>()
        const off = window.api.onClosedMemosChanged((next) => {
            // another Mac's session can be closed, seen again and closed once more
            for (const { sessionId } of next) if (!closedNow.has(sessionId)) closing.current.set(sessionId, lastMemoWriteSeq())
            closedNow = new Set(next.map(({ sessionId }) => sessionId))
            for (const [sessionId, seq] of closing.current) {
                if (closedNow.has(sessionId)) continue
                closedAt.current.set(sessionId, seq)
                closing.current.delete(sessionId)
            }
            setMemos(next)
        })
        window.api.listClosedMemos().then((now) => {
            closedNow = new Set(now.map(({ sessionId }) => sessionId))
            setMemos(now)
            setRead(true)
        }).catch((error) => console.error('[memos] closed ones could not be read', error))
        return off
    }, [])
    const remove = useCallback((sessionId: string) => {
        closing.current.set(sessionId, lastMemoWriteSeq())
        void window.api.removeClosedMemo(sessionId)
    }, [])
    return { memos, closedAt: closedAt.current, read, remove }
}

interface MemosBodyProps extends Omit<MemosPageProps, 'active' | 'onBack'> {
    root: React.RefObject<HTMLDivElement | null>
    scrollTop: React.MutableRefObject<number>
    query: string
    onQuery: (query: string) => void
    importantOnly: boolean
    onImportantOnly: (only: boolean) => void
}

function MemosBody({ workspaces, folders, paper, onShowSession, root, scrollTop, query, onQuery, importantOnly, onImportantOnly }: MemosBodyProps): React.ReactElement {
    const { statuses } = useAllSessionScreenStatuses()
    const keys = useShortcutKeys()
    const stored = useStoredMemos()
    const writeSeq = useMemoWriteSeq()
    const starChanges = useMemoStarChanges()
    const { memos: closedMemos, closedAt, read: closedRead, remove: removeClosed } = useClosedMemos()
    const [editing, setEditing] = useState<{ id: string; columnStarts: ReadonlySet<string> | null } | null>(null)

    const live = useMemo(() => {
        const savedOf = (session: TerminalSession): { pages: string[]; editedAt?: number } => {
            const ended = closedAt.get(session.id)
            const read = (ended === undefined && stored?.memos.get(session.id)) || savedIn(session)
            const isLater = (heard: { seq: number } | undefined): boolean => heard !== undefined && heard.seq > Math.max(stored?.seq ?? 0, ended ?? 0)
            const [write, time] = [memoWriteOf(session.id), memoTimeOf(session.id)]
            return { pages: isLater(write) ? write!.pages : read.pages, editedAt: isLater(time) ? time!.editedAt ?? undefined : read.editedAt }
        }
        return memoCardsOf(workspaces, folders, (session) => savedOf(session).pages, editing?.id ?? null, (session, pages) => moveStars(memoStarsOf(session), pages), (session) => savedOf(session).editedAt)
    // `writeSeq` and `starChanges` are what makes `memoWriteOf` and `memoStarsOf` answer anew
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [workspaces, folders, stored, writeSeq, starChanges, closedMemos, editing?.id])
    // The card being edited, as it last was with its session open. Closed by something else (the API, the phone, another
    // Mac), the session leaves the list, and the card stays where it is until the person leaves it: what is typed goes on
    // into the closed memo. Left, it is a closed one like the others, and does not open by itself if the session comes back.
    const edited = useRef<{ item: MemoCardItem; before: string[]; seq: number } | null>(null)
    useEffect(() => {
        const at = live.findIndex((item) => item.sessionId === editing?.id)
        if (at >= 0) edited.current = { item: live[at], before: live.slice(0, at).map((item) => item.sessionId), seq: lastMemoWriteSeq() }
    }, [editing?.id, live])
    const open = useMemo(() => {
        const kept = edited.current
        if (!editing || kept?.item.sessionId !== editing.id || live.some((item) => item.sessionId === editing.id)) return live
        const write = memoWriteOf(editing.id)
        const pages = write && write.seq > kept.seq ? write.pages : kept.item.pages
        const item: MemoCardItem = {
            ...kept.item,
            pages,
            starred: moveStars(memoStarsOf({ id: editing.id, memoStars: { pages: kept.item.pages, at: kept.item.starred } }), pages),
            closedAt: closedMemos.find((memo) => memo.sessionId === editing.id)?.closedAt ?? 0
        }
        const above = kept.before.findLast((id) => live.some((other) => other.sessionId === id))
        const place = live.findIndex((other) => other.sessionId === above) + 1
        return [...live.slice(0, place), item, ...live.slice(place)]
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editing, live, writeSeq, starChanges, closedMemos])
    const closed = useMemo(() => closedMemoCards(closedMemos.filter((memo) => memo.sessionId !== editing?.id)), [closedMemos, editing?.id])
    const finding = query.trim() !== ''
    const isShown = (item: MemoCardItem): boolean => {
        const important = importantPages(item)
        if (importantOnly && important.length === 0) return false
        return memoMatches(importantOnly ? { ...item, pages: important.map((at) => item.pages[at]) } : item, query)
    }
    const list = useRef<HTMLDivElement>(null)
    const sorted = useMemoOrder(list, { open, closed }, editing !== null, stored !== null && closedRead)
    const shownLive = sorted.open.filter((item) => item.sessionId === editing?.id || isShown(item))
    const shownClosed = sorted.closed.filter(isShown)
    const importantCount = [...open, ...closed].reduce((count, item) => count + importantPages(item).length, 0)
    const total = open.length + closed.length
    const found = shownLive.length + shownClosed.length

    const [closedOpen, setClosedOpen] = useState(() => localStorage.getItem(CLOSED_OPEN_KEY) === 'true')
    const closedShown = closedOpen || finding || importantOnly || open.length === 0

    // Until everything is read the page can be too short for the place it was left at, and `scrollTop` takes the shorter one.
    // No longer where it was put then: the person moved it, and it stays there.
    const leftAt = useRef<number | null>(scrollTop.current)
    const putAt = useRef<number | null>(null)
    useLayoutEffect(() => {
        const box = list.current
        if (leftAt.current === null || !box) return
        if (putAt.current === null || box.scrollTop === putAt.current) box.scrollTop = leftAt.current
        putAt.current = box.scrollTop
        if (sorted.read) leftAt.current = null
    }, [sorted.read])
    const pickOrder = (order: MemoOrder): void => {
        leftAt.current = null
        setEditing(null)
        sorted.pick(order)
        list.current?.scrollTo({ top: 0 })
    }

    // The columns even out their heights: a card growing under the typing would send others, or itself, to the next
    // column. While one is edited each column starts at the card it started with.
    const startEdit = useCallback((id: string) => {
        const starts = new Set<string>()
        let left: number | null = null
        for (const card of Array.from(list.current?.querySelectorAll<HTMLElement>('[data-memo-live] > [data-memo-card]') ?? [])) {
            const at = Math.round(card.getBoundingClientRect().left)
            if (left !== null && at !== left) starts.add(card.dataset.memoCard!)
            left = at
        }
        setEditing({ id, columnStarts: starts })
    }, [])
    const endEdit = useCallback((id: string) => setEditing((now) => (now?.id === id ? null : now)), [])
    // its card goes away with the edit, and what had the keyboard on it
    const endClosedEdit = useCallback((id: string) => {
        endEdit(id)
        root.current?.focus()
    }, [endEdit, root])
    // A press elsewhere takes the focus before it is a click. Ending the edit at once would fold this card and move the
    // one being pressed from under the pointer, so it ends after the click.
    const pressed = useRef(false)
    useEffect(() => {
        const down = (): void => { pressed.current = true }
        const up = (): void => { pressed.current = false }
        window.addEventListener('pointerdown', down, true)
        window.addEventListener('pointerup', up, true)
        window.addEventListener('pointercancel', up, true)
        return () => {
            window.removeEventListener('pointerdown', down, true)
            window.removeEventListener('pointerup', up, true)
            window.removeEventListener('pointercancel', up, true)
        }
    }, [])
    const leaveEdit = useCallback((id: string) => {
        if (!pressed.current) return endEdit(id)
        const after = (): void => {
            window.removeEventListener('pointerup', after, true)
            window.removeEventListener('pointercancel', after, true)
            setTimeout(() => endEdit(id))
        }
        window.addEventListener('pointerup', after, true)
        window.addEventListener('pointercancel', after, true)
    }, [endEdit])
    useEffect(() => {
        const box = list.current
        if (!box) return
        let width = box.clientWidth
        const observer = new ResizeObserver(() => {
            if (box.clientWidth === width) return
            width = box.clientWidth
            setEditing((now) => now && { ...now, columnStarts: null })
        })
        observer.observe(box)
        return () => observer.disconnect()
    }, [])

    const find = useRef<HTMLInputElement>(null)
    useEffect(() => {
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.defaultPrevented || !hasPrimaryModifier(event) || event.shiftKey || event.altKey || event.code !== 'KeyF') return
            const target = event.target as Node | null
            const page = root.current
            if (!page || !find.current || (target && target !== document.body && !page.contains(target)) || otherLayerOpen(page)) return
            event.preventDefault()
            event.stopPropagation()
            find.current.focus()
            find.current.select()
        }
        window.addEventListener('keydown', onKeyDown)
        return () => window.removeEventListener('keydown', onKeyDown)
    }, [root])

    const card = (item: MemoCardItem): React.ReactElement => (
        <MemoCard
            key={item.sessionId}
            item={item}
            state={statuses.get(item.sessionId)?.state ?? 'idle'}
            paper={paper}
            ago={item.closedAt === undefined ? undefined : formatAgo(item.closedAt, Date.now())}
            query={query}
            importantOnly={importantOnly}
            editing={editing?.id === item.sessionId}
            startsColumn={item.closedAt === undefined || editing?.id === item.sessionId ? editing?.columnStarts?.has(item.sessionId) : undefined}
            onGo={item.closedAt === undefined ? onShowSession : endClosedEdit}
            onEdit={startEdit}
            onEditEnd={item.closedAt === undefined ? endEdit : endClosedEdit}
            onLeave={leaveEdit}
            onRemoveClosed={removeClosed}
        />
    )

    return (
        <>
            <div className="shrink-0 flex flex-wrap items-center gap-2 px-3.5 py-[9px] border-b border-white/10 text-xs text-gray-400">
                <span className="shrink-0" data-memos-total>{total} {total === 1 ? 'memo' : 'memos'}</span>
                {total > 0 && (
                    <div className="grow basis-[140px] max-w-[248px] min-w-0">
                        <FindField ref={find} label="Find in memos" shortcut data-memos-find value={query}
                            onChange={onQuery} matches={found} total={total} />
                    </div>
                )}
                {total > 0 && (
                    <Button
                        aria-pressed={importantOnly}
                        onClick={() => onImportantOnly(!importantOnly)}
                        title={importantOnly ? 'Show all memos' : 'Show only the pages marked important'}
                        data-memos-important
                        className={importantOnly ? '!border-amber-400/60 !bg-amber-400/15 !text-amber-300' : undefined}
                    >
                        <Star size={14} fill={importantOnly ? 'currentColor' : 'none'} aria-hidden />
                        <span>Important</span>
                        <span className="opacity-70 tabular-nums" data-memos-important-count>{importantCount}</span>
                    </Button>
                )}
                {total > 0 && (
                    <label className="min-w-0 flex items-center gap-1.5">
                        Sort
                        <span className="min-w-0 w-[132px]">
                            <Select value={sorted.order} onChange={(event) => pickOrder(event.target.value as MemoOrder)}
                                title="Order of the cards. Those it says nothing of come last, in the sidebar's order." data-memos-order>
                                {MEMO_ORDERS.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
                            </Select>
                        </span>
                    </label>
                )}
            </div>
            <div ref={list} data-memos-list className="flex-1 min-h-0 overflow-y-auto px-3.5 pt-2.5 pb-1" onScroll={(event) => { scrollTop.current = event.currentTarget.scrollTop }}>
                {total === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center gap-1.5 text-[13px] text-gray-400 text-center" data-memos-empty>
                        <strong className="text-sm font-medium text-gray-200">No memos yet</strong>
                        <span>{keys('toggleMemo') ? <>Press <kbd className="font-sans text-gray-300 border border-white/20 rounded px-1">{keys('toggleMemo')}</kbd> in a session to write one.</> : 'Open a session’s memo at its top right to write one.'} It shows up here.</span>
                    </div>
                ) : found === 0 && importantOnly && importantCount === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center gap-1.5 text-[13px] text-gray-400 text-center" data-memos-no-important>
                        <strong className="text-sm font-medium text-gray-200">No page is marked important yet</strong>
                        <span>Press the star on a memo to mark the page you are on.</span>
                    </div>
                ) : found === 0 ? (
                    <div className="h-full flex flex-col items-center justify-center gap-1.5 text-[13px] text-gray-400 text-center" data-memos-no-match>
                        <strong className="text-sm font-medium text-gray-200">No {importantOnly ? 'important page' : 'memo'} has “{query.trim()}”</strong>
                        <span>Clear the search to see all {importantOnly ? importantCount : total}.</span>
                    </div>
                ) : (
                    <>
                        <div className="memo-columns" data-memo-live>{shownLive.map(card)}</div>
                        {shownClosed.length > 0 && (
                            <section aria-label="Memos of closed sessions" data-memos-closed>
                                <button
                                    type="button"
                                    aria-expanded={closedShown}
                                    disabled={finding || importantOnly || open.length === 0}
                                    data-memos-closed-toggle
                                    onClick={() => {
                                        localStorage.setItem(CLOSED_OPEN_KEY, String(!closedOpen))
                                        setClosedOpen(!closedOpen)
                                    }}
                                    className="w-full mt-1 mb-2.5 pt-2.5 border-t border-white/10 flex items-center gap-1.5 text-xs text-gray-300 enabled:hover:text-white"
                                >
                                    {closedShown ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                                    Closed sessions <span className="text-gray-500">{shownClosed.length}</span>
                                </button>
                                {closedShown && <div className="memo-columns">{shownClosed.map(card)}</div>}
                            </section>
                        )}
                    </>
                )}
            </div>
        </>
    )
}
