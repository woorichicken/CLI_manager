import { useEffect, useState, type RefObject } from 'react'
import { CheckCheck, ChevronDown, ChevronRight, Trash2 } from 'lucide-react'
import clsx from 'clsx'
import type { TerminalSession } from '../../../../shared/types'
import { ownerMacName } from '../../../../shared/sharedCrons'
import type { InboxRow } from '../../../../shared/sharedInbox'
import { jobMatches } from '../LoopDashboard/jobSearch'
import { OwnerMacMark } from '../LoopDashboard/OwnerCrons'
import { Button, FindField, ListRow, Select } from '../ui'
import { formatInboxAge, INBOX_KIND_META } from './inboxFormat'
import { InboxKeptReply, replyDrafts, replyNeedsLook } from './InboxReply'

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
    const name = (r: InboxRow) => sessions.get(r.sessionId)?.name ?? (r.owner ? r.sessionName ?? 'A session' : 'Closed session')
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
    const drafts = replyDrafts.useAll()
    const needsLook = read.some(r => replyNeedsLook(drafts.get(r.id)) || drafts.get(r.id)?.text.trim())
    const [expanded, setExpanded] = useState(needsLook)
    useEffect(() => { if (needsLook) setExpanded(true) }, [needsLook])
    const open = expanded || !!needle
    const rows = (items: InboxRow[]) => items.map(r => {
        const { icon: Icon, color, label } = INBOX_KIND_META[r.kind] ?? INBOX_KIND_META.other
        const time = new Date(r.at).toLocaleString()
        return (
            <li key={r.id}>
                <ListRow data-inbox-request={r.id} data-read={!!r.readAt} selected={r.id === picked}
                    title={`${label} — ${r.text}\n${time}`} onClick={() => pick(r.id)}
                    className={clsx('!h-auto !items-start rounded-md px-3 py-2', r.readAt && r.id !== picked && 'opacity-60')}
                    leading={<Icon size={14} aria-label={label} className={clsx('mt-1 shrink-0', color)} />}>
                    <span className="min-w-0 flex-1">
                        <span className="flex items-center gap-1.5">
                            {!r.readAt && <span className="size-1.5 shrink-0 rounded-full bg-orange-400"><span className="sr-only">Unread</span></span>}
                            <span className="truncate text-ds-label font-medium">{name(r)}</span>
                            {r.owner && <OwnerMacMark mac={r.owner} plain />}
                            <span className="ml-auto shrink-0 text-ds-meta text-ds-ink-2" title={time}>{formatInboxAge(r.at)}</span>
                        </span>
                        <span data-inbox-text className="line-clamp-2 break-words text-ds-control text-ds-ink-2">{r.text}</span>
                    </span>
                </ListRow>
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
            <div data-testid="inbox-body" className="min-h-0 flex-1 overflow-y-auto px-1.5 pb-3 text-ds-control text-ds-ink-2"
                onKeyDown={e => {
                    if (e.nativeEvent.isComposing || !['ArrowUp', 'ArrowDown'].includes(e.key)) return
                    const buttons = Array.from(e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-inbox-request]'))
                    const index = buttons.indexOf(e.target as HTMLButtonElement)
                    if (index < 0) return
                    e.preventDefault()
                    const next = buttons[index + (e.key === 'ArrowDown' ? 1 : -1)]
                    next?.focus()
                    if (!e.currentTarget.closest('[data-inbox-list-drawer]')) next?.click()
                }}>
                {unread.length > 0 && <><h2 className="px-3 pb-1 text-ds-meta">Unread</h2><ul>{rows(unread)}</ul></>}
                {read.length > 0 && (
                    <div data-testid="inbox-read-fold" data-state={open ? 'open' : 'closed'} className="flex flex-wrap justify-between gap-1 px-1.5 py-2">
                        <Button data-testid="inbox-read-toggle" aria-expanded={open} disabled={!!needle} onClick={() => setExpanded(!open)}>
                            {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />} Read ({read.length})
                        </Button>
                        <Button data-testid="inbox-clear-read" variant="danger" title="Remove every read request — unread ones stay"
                            onClick={() => void window.api.clearInboxRead()}><Trash2 aria-hidden /> Clear read</Button>
                    </div>
                )}
                {!unread.length && (!visible.length || (!needle && !filter)) && <p className="p-3">{needle || filter ? 'No matching requests.' :
                    <>{requests.length ? 'No unread requests.' : 'No requests.'} When a session needs you — a sign-in, a review, a question — it shows up here.</>}</p>}
                {open && read.length > 0 && <ul data-testid="inbox-read-list">{rows(read)}</ul>}
            </div>
        </>
    )
}
