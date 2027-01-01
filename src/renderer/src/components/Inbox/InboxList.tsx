import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type RefObject } from 'react'
import { flushSync } from 'react-dom'
import { Check, CheckCheck, ChevronDown, ChevronRight, Trash2 } from 'lucide-react'
import clsx from 'clsx'
import type { TerminalSession } from '../../../../shared/types'
import { ownerMacName } from '../../../../shared/sharedCrons'
import { ABOUT_THIS_MAC, type InboxRow } from '../../../../shared/sharedInbox'
import { showHostLoginEnded } from '../../utils/showHostLoginEnded'
import { jobMatches } from '../LoopDashboard/jobSearch'
import { OwnerMacMark } from '../LoopDashboard/OwnerCrons'
import { useElementWidth } from '../SystemMonitor/useElementWidth'
import { Button, FindField, ListRow, Select } from '../ui'
import { formatInboxAge, INBOX_KIND_META } from './inboxFormat'
import { InboxKeptReply, replyDrafts, replyNeedsLook } from './InboxReply'

// Keep both names readable beside the time and check.
const LOCAL_ROW_MIN_WIDTH = 180
const REMOTE_ROW_MIN_WIDTH = 256
const ROW_CHECK_MIN_WIDTH = 150
const CLEAR_CONFIRM_MS = 3000
const CLOSED_LINES = 2
const STILL_POINTER_PX = 4

interface Props {
    requests: InboxRow[]
    sessions: Map<string, TerminalSession>
    picked?: string
    pick: (id: string, resume?: boolean) => void
    find: RefObject<HTMLInputElement | null>
    query: string
    setQuery: (value: string) => void
}

export function InboxList({ requests, sessions, picked, pick, find, query, setQuery }: Props) {
    const [mac, setMac] = useState('')
    const macs = new Map(requests.flatMap(r => r.owner ? [[r.owner.id, r.owner] as const] : []))
    const name = (r: InboxRow) => sessions.get(r.sessionId)?.name ?? r.macName ?? (r.owner ? r.sessionName ?? 'A session' : 'Closed session')
    const filter = mac === 'this' || macs.has(mac) ? mac : ''
    useEffect(() => { if (!macs.size || !filter) setMac('') }, [macs.size, filter])
    const needle = query.trim()
    const searchable = requests.length >= 9 || !!query
    const [here, setHere] = useState('')
    useEffect(() => {
        if (!searchable) return
        let cancelled = false
        window.api.getResourceMacs().then(({ here }) => {
            if (!cancelled) setHere(here)
        }).catch(() => undefined)
        return () => { cancelled = true }
    }, [searchable])
    const visible = requests.filter(r => (!macs.size || !filter || (r.owner?.id ?? 'this') === filter)
        && (!needle || jobMatches(needle, name(r), r.text, undefined, r.owner ? ownerMacName(r.owner) : `This Mac ${here}`)))
    const unread = visible.filter(r => !r.readAt)
    const read = visible.filter(r => r.readAt)
    const unreadCount = requests.filter(r => !r.readAt).length
    const [pendingClear, setPendingClear] = useState<{ key: string; at: number } | null>(null)
    const readKey = () => JSON.stringify(requests.filter(r => r.readAt).map(r => [r.owner?.id, r.id, r.at]))
    const confirming = pendingClear !== null && pendingClear.key === readKey()
    const confirmLabel = confirming ? 'Click again to clear' : undefined
    useEffect(() => {
        if (!pendingClear) return
        if (!confirming) return setPendingClear(null)
        const timer = setTimeout(() => setPendingClear(null), CLEAR_CONFIRM_MS)
        return () => clearTimeout(timer)
    }, [pendingClear, confirming])
    const drafts = replyDrafts.useAll()
    const needsLook = read.some(r => replyNeedsLook(drafts.get(r.id)) || drafts.get(r.id)?.text.trim())
    const [expanded, setExpanded] = useState(needsLook)
    useEffect(() => { if (needsLook) setExpanded(true) }, [needsLook])
    const open = expanded || !!needle
    const [list, width] = useElementWidth<HTMLDivElement>()
    const clickedCheck = useRef(false)
    const checkedIndex = useRef(0)
    const compact = width < REMOTE_ROW_MIN_WIDTH
    const [whole, setWhole] = useState<string>()
    const [isLong, setIsLong] = useState(false)
    useLayoutEffect(() => setWhole(undefined), [picked])
    useLayoutEffect(() => {
        const text = list.current?.querySelector<HTMLElement>('[data-inbox-request][aria-pressed="true"] [data-inbox-text]')
        const pressLeavesList = !!text?.closest('[data-inbox-list-drawer]')
        setIsLong(!!text && !pressLeavesList && text.scrollHeight > (CLOSED_LINES + 0.5) * parseFloat(getComputedStyle(text).lineHeight))
    })
    const pressed = useRef<{ row: Element; x: number; y: number } | null>(null)
    const landsOnMovedRow = (e: MouseEvent): boolean => e.detail > 0 && !!pressed.current && !pressed.current.row.contains(e.target as Node)
    const releasePress = (): void => { pressed.current = null }
    const press = (e: MouseEvent<HTMLButtonElement>, id: string): void => {
        const opens = id === picked && isLong
        const change = (): void => opens ? setWhole(whole === id ? undefined : id) : pick(id)
        if (!opens && !whole) return change()
        const row = e.currentTarget
        const { top } = row.getBoundingClientRect()
        flushSync(change)
        if (list.current) list.current.scrollTop += row.getBoundingClientRect().top - top
        if (e.detail > 0) pressed.current = { row: row.parentElement!, x: e.clientX, y: e.clientY }
    }
    const rows = (items: InboxRow[]) => items.map((r, index) => {
        const { icon: Icon, color, label } = INBOX_KIND_META[r.kind] ?? INBOX_KIND_META.other
        const time = new Date(r.at).toLocaleString()
        const stacked = width < (r.owner ? REMOTE_ROW_MIN_WIDTH : LOCAL_ROW_MIN_WIDTH)
        const isPicked = r.id === picked
        const isWhole = isPicked && whole === r.id
        return (
            <li key={r.id} className="relative">
                <ListRow data-inbox-request={r.id} data-read={!!r.readAt} selected={isPicked}
                    aria-pressed={isPicked} aria-expanded={isPicked && isLong ? isWhole : undefined}
                    title={`${label} — ${r.text}\n${time}`} onClick={e => {
                        press(e, r.id)
                        if (r.sessionId === ABOUT_THIS_MAC) showHostLoginEnded()
                    }}
                    className={clsx('!h-auto !items-start rounded-md py-2', stacked ? 'flex-col !gap-3 !px-1' : 'px-3', !stacked && !r.readAt && '!pr-10', r.readAt && r.id !== picked && 'opacity-60')}
                    leading={<Icon size={14} aria-label={label} className={clsx('mt-1 shrink-0', color)} />}>
                    <span className="min-w-0 w-full flex-1">
                        <span className={clsx('flex items-center gap-1.5', stacked && 'flex-wrap !gap-y-0.5')}>
                            {!r.readAt && <span className="size-1.5 shrink-0 rounded-full bg-orange-400"><span className="sr-only">Unread</span></span>}
                            <span className={clsx('flex min-w-0 flex-1 items-center gap-1.5 [&>[data-owner-mac]]:max-w-[45%]', stacked && 'basis-4/5')}>
                                <span className="truncate text-ds-label font-medium">{name(r)}</span>
                                {r.owner && <OwnerMacMark mac={r.owner} plain />}
                            </span>
                            <span className="ml-auto shrink-0 text-ds-meta text-ds-ink-2" title={time}>{formatInboxAge(r.at)}</span>
                        </span>
                        <span data-inbox-text className={clsx('break-words text-ds-control text-ds-ink-2', isWhole ? 'block' : 'line-clamp-2')}>{r.text}</span>
                    </span>
                </ListRow>
                {!r.readAt && width >= ROW_CHECK_MIN_WIDTH && (
                    <Button iconOnly aria-label="Mark as read" title="Mark as read"
                        className={clsx('absolute top-2', stacked ? 'right-0' : 'right-1.5')}
                        onMouseDown={e => e.preventDefault()}
                        onClick={e => {
                            if (e.detail === 0) {
                                checkedIndex.current = index
                                list.current?.focus({ preventScroll: true })
                            } else clickedCheck.current = true
                            void window.api.markInboxRead(r.id)
                        }}>
                        <Check aria-hidden />
                    </Button>
                )}
                <InboxKeptReply requestId={r.id} onOpen={() => pick(r.id, true)} />
            </li>
        )
    })
    return (
        <>
            <div className="space-y-2 p-3">
                <div className="flex flex-wrap items-center justify-between gap-1 text-ds-control text-ds-ink-2">
                    <span>{unreadCount} unread</span>
                    <Button data-testid="inbox-mark-all-read" disabled={!unreadCount} onClick={() => void window.api.markInboxAllRead()}>
                        <CheckCheck aria-hidden /> Mark all read
                    </Button>
                </div>
                {macs.size > 0 && <Select aria-label="Which Mac's requests" value={filter} onChange={e => setMac(e.target.value)}>
                    <option value="">All Macs</option>
                    <option value="this">This Mac</option>
                    {[...macs.values()].map(m => <option key={m.id} value={m.id}>{ownerMacName(m)}</option>)}
                </Select>}
                {searchable && <FindField ref={find} label="Find in inbox" shortcut value={query} onChange={setQuery}
                    matches={visible.length} total={requests.length} />}
            </div>
            <div ref={list} tabIndex={-1} data-testid="inbox-body" className={clsx('min-h-0 flex-1 overflow-y-auto pb-3 text-ds-control text-ds-ink-2 outline-none', !compact && 'px-1.5')}
                onWheel={releasePress} onPointerLeave={releasePress}
                onPointerMove={e => {
                    const from = pressed.current
                    if (from && Math.hypot(e.clientX - from.x, e.clientY - from.y) > STILL_POINTER_PX) releasePress()
                }}
                onMouseDownCapture={e => {
                    if (landsOnMovedRow(e)) e.preventDefault()
                    if (e.detail <= 1) clickedCheck.current = false
                    else if (clickedCheck.current) e.preventDefault()
                }}
                onClickCapture={e => { if ((clickedCheck.current && e.detail > 1) || landsOnMovedRow(e)) e.stopPropagation() }}
                onKeyDown={e => {
                    releasePress()
                    if (e.nativeEvent.isComposing) return
                    if (e.key === 'Enter' && e.repeat) e.preventDefault()
                    if (!['ArrowUp', 'ArrowDown'].includes(e.key)) return
                    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-inbox-request]'))
                    const index = buttons.indexOf(e.target as HTMLButtonElement)
                    if (index < 0 && e.target !== e.currentTarget) return
                    e.preventDefault()
                    const down = e.key === 'ArrowDown'
                    const start = down ? Math.min(checkedIndex.current, buttons.length - 1) : -1
                    const next = index < 0 ? buttons.at(start) : buttons[index + (down ? 1 : -1)]
                    next?.focus()
                    if (next?.ariaPressed === 'false' && !e.currentTarget.closest('[data-inbox-list-drawer]')) next.click()
                }}>
                {unread.length > 0 && <><h2 className="px-3 pb-1 text-ds-meta">Unread</h2><ul>{rows(unread)}</ul></>}
                {read.length > 0 && (
                    <div data-testid="inbox-read-fold" data-state={open ? 'open' : 'closed'} className="flex flex-wrap justify-between gap-1 px-1.5 py-2">
                        <Button data-testid="inbox-read-toggle" aria-expanded={open} disabled={!!needle} onClick={() => setExpanded(!open)}>
                            {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />} Read ({read.length})
                        </Button>
                        <Button data-testid="inbox-clear-read" variant="danger" confirming={confirming} className="min-w-28"
                            aria-label={confirmLabel} title={confirmLabel ?? 'Remove every read request — unread ones stay'}
                            onBlur={() => setPendingClear(null)}
                            onClick={e => {
                                if (e.detail > 1) return
                                const now = performance.now()
                                const confirmed = confirming && now - pendingClear.at < CLEAR_CONFIRM_MS
                                setPendingClear(confirmed ? null : { key: readKey(), at: now })
                                if (confirmed) void window.api.clearInboxRead()
                            }}>
                            <Trash2 aria-hidden /> {confirming ? 'Click again' : 'Clear read'}
                        </Button>
                    </div>
                )}
                {!unread.length && (!visible.length || (!needle && !filter)) && <p className="p-3">{needle || filter ? 'No matching requests.' :
                    <>{requests.length ? 'No unread requests.' : 'No requests.'} An agent that needs you — a sign-in, a review, a decision — sends its request here. A session that asks on its own screen waits under Work.</>}</p>}
                {open && read.length > 0 && <ul data-testid="inbox-read-list">{rows(read)}</ul>}
            </div>
        </>
    )
}
