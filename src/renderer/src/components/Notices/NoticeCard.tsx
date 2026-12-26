import React, { useEffect, useRef, useState } from 'react'
import clsx from 'clsx'
import { Check, ChevronDown, ChevronRight, Copy, Pencil, Trash2 } from 'lucide-react'
import type { NoticeSessionView, NoticeView } from '../../../../shared/types'
import { formatNoticeTime, noticeForAgent, noticeMacLabel, noticeStatusLabel, releaseStateLabel, sessionStateLabel } from './noticeFormat'

const STATE_COLOURS: Record<NoticeSessionView['state'], string> = {
    read: 'text-emerald-300',
    sent: 'text-blue-300',
    left: 'text-amber-300',
    unknown: 'text-amber-300',
    pending: 'text-gray-400',
    skipped: 'text-gray-500'
}

const placeOf = (row: NoticeSessionView): string => (row.mac ? `${row.mac} · ${row.workspaceName}` : row.workspaceName)

/** A longer list starts folded: the header already counts who got it and who read it. */
const OPEN_SESSIONS_MAX = 5

const COPIED_MS = 1500

interface NoticeCardProps {
    notice: NoticeView
    /** The form that changes it, drawn in the card's place. */
    editForm: (close: () => void) => React.ReactElement
    /** Release… is open (1) or not any more (-1): the page stays mounted behind the sessions for what is written there. */
    onForm: (by: 1 | -1) => void
    onShowSession: (sessionId: string) => void
    onRelease: (sessionIds: string[], text: string) => Promise<string | null>
    onStopHere: () => Promise<string | null>
    onRemove: () => Promise<string | null>
}

/** One notice: what it says, how long, and every target session's state — and its Release and Delete. */
export function NoticeCard({ notice, editForm, onForm, onShowSession, onRelease, onStopHere, onRemove }: NoticeCardProps): React.ReactElement {
    const [releasing, setReleasing] = useState(false)
    const [releaseTo, setReleaseTo] = useState<Set<string>>(new Set())
    const [releaseText, setReleaseText] = useState('')
    const [confirmDelete, setConfirmDelete] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [editing, setEditing] = useState(false)
    const [copied, setCopied] = useState<'yes' | 'failed' | null>(null)
    const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    useEffect(() => () => {
        if (copiedTimer.current) clearTimeout(copiedTimer.current)
    }, [])
    const active = notice.status === 'active'
    const sentCount = notice.sessions.filter((s) => s.state === 'sent' || s.state === 'read').length
    const readCount = notice.sessions.filter((s) => s.state === 'read' || s.readAt !== undefined).length
    const targets = notice.sessions.filter((s) => s.state !== 'skipped')
    const releaseOpen = active && releasing
    useEffect(() => {
        if (!releaseOpen) return undefined
        onForm(1)
        return () => onForm(-1)
    }, [releaseOpen, onForm])
    // one closed since it was picked is not on the list any more, and main refuses a release that names it
    const tell = targets.filter((row) => releaseTo.has(row.sessionId)).map((row) => row.sessionId)
    const [foldChosen, setFoldChosen] = useState<boolean | null>(null)
    const listOpen = foldChosen ?? notice.sessions.length <= OPEN_SESSIONS_MAX
    const waitingCount = notice.sessions.filter((s) => s.state === 'pending').length
    const checkCount = notice.sessions.filter((s) => s.state === 'left' || s.state === 'unknown').length

    const toggle = (id: string): void => {
        setReleaseTo((current) => {
            const next = new Set(current)
            if (next.has(id)) next.delete(id)
            else next.add(id)
            return next
        })
    }

    const release = async (): Promise<void> => {
        setError(await onRelease(tell, releaseText))
        setReleasing(false)
    }

    const remove = async (): Promise<void> => {
        if (!confirmDelete) return setConfirmDelete(true)
        setError(await onRemove())
    }

    const copyForAgent = async (): Promise<void> => {
        setCopied(await navigator.clipboard.writeText(noticeForAgent(notice)).then(() => 'yes' as const, () => 'failed' as const))
        if (copiedTimer.current) clearTimeout(copiedTimer.current)
        copiedTimer.current = setTimeout(() => setCopied(null), COPIED_MS)
    }

    if (editing) return <div data-notice-editing={notice.id}>{editForm(() => setEditing(false))}</div>

    return (
        <article data-notice={notice.id} data-notice-status={notice.status} className="rounded-lg border border-white/10 bg-white/[0.03]">
            <header className="flex items-start gap-2 px-3 pt-2.5">
                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 text-[11px]">
                        <span
                            data-notice-status-label
                            className={clsx('px-1.5 py-0.5 rounded font-medium', active ? 'bg-blue-500/15 text-blue-200' : 'bg-white/5 text-gray-400')}
                        >
                            {noticeStatusLabel(notice)}
                        </span>
                        <span className="text-gray-500 truncate">{notice.targetLabel}</span>
                        <span className="text-gray-600 shrink-0">· {sentCount}/{targets.length} sent · {readCount} read</span>
                    </div>
                    <p data-notice-body className="mt-1.5 text-sm text-gray-100 whitespace-pre-wrap break-words">{notice.text}</p>
                    <p className="mt-1 text-[10px] text-gray-500">
                        Posted {formatNoticeTime(notice.createdAt)} {notice.from ? `on ${notice.from}` : notice.createdByName ? `by ${notice.createdByName}` : notice.client === 'app' ? 'here' : `through ${notice.client}`}
                    </p>
                    {notice.macs.length > 0 && (
                        <p data-notice-mac-states className="mt-1 flex flex-wrap gap-x-3 text-[11px] text-gray-400">
                            {notice.macs.map((mac) => <span key={mac.name} data-notice-mac-state={mac.state}>{noticeMacLabel(mac)}</span>)}
                        </p>
                    )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                    <button
                        type="button"
                        data-notice-copy
                        onClick={() => void copyForAgent()}
                        title="Its words, who it is for, until when and its id, to paste to an agent"
                        className="h-7 px-2 rounded text-xs flex items-center gap-1 text-gray-400 hover:bg-white/10 hover:text-gray-200"
                    >
                        {copied === 'yes' ? <Check size={12} /> : <Copy size={12} />}
                        {copied === 'yes' ? 'Copied' : copied === 'failed' ? 'Could not copy' : 'Copy for agent'}
                    </button>
                    {active && (
                        <button
                            type="button"
                            data-notice-edit
                            onClick={() => setEditing(true)}
                            title="Change its words, who gets it or how long it lasts"
                            className="h-7 px-2 rounded text-xs flex items-center gap-1 text-gray-400 hover:bg-white/10 hover:text-gray-200"
                        >
                            <Pencil size={12} /> Edit
                        </button>
                    )}
                    {active && (
                        <button
                            type="button"
                            data-notice-release-open
                            onClick={() => setReleasing((open) => !open)}
                            className="h-7 px-2.5 rounded text-xs border border-white/10 text-gray-300 hover:bg-white/10"
                        >
                            Release…
                        </button>
                    )}
                    <button
                        type="button"
                        data-notice-delete
                        data-state={confirmDelete ? 'confirm' : undefined}
                        onClick={() => void remove()}
                        onBlur={() => setConfirmDelete(false)}
                        title={confirmDelete ? 'Click again to delete' : 'Delete this notice and its record'}
                        className={clsx('h-7 px-2 rounded text-xs flex items-center gap-1', confirmDelete ? 'bg-red-500/20 text-red-200' : 'text-gray-400 hover:bg-white/10')}
                    >
                        <Trash2 size={12} />
                        {confirmDelete && 'Delete?'}
                    </button>
                </div>
            </header>

            {releaseOpen && (
                <div data-notice-release className="mx-3 mt-2 rounded border border-white/10 bg-black/20 p-2 space-y-2">
                    <p className="text-xs text-gray-300">
                        Releasing ends it now{notice.from ? ` on every Mac — ${notice.from}, where it was made, is asked to` : ''}. Pick the sessions that should be told — none is fine; then nothing is typed anywhere.
                    </p>
                    <div className="max-h-40 overflow-y-auto">
                        {targets.length === 0 && <p className="text-xs text-gray-500">No agent session to tell.</p>}
                        {targets.map((row) => (
                            <label key={row.sessionId} data-notice-release-choice={row.sessionId} className="flex items-center gap-2 px-1 py-0.5 text-xs text-gray-200 cursor-pointer hover:bg-white/5">
                                <input type="checkbox" checked={releaseTo.has(row.sessionId)} onChange={() => toggle(row.sessionId)} />
                                <span className="truncate">{row.name}</span>
                                <span className="ml-auto text-[10px] text-gray-500 truncate">{placeOf(row)}</span>
                            </label>
                        ))}
                    </div>
                    <input
                        data-notice-release-text
                        value={releaseText}
                        onChange={(event) => setReleaseText(event.target.value)}
                        placeholder="What to tell them (default: the notice no longer applies)"
                        className="w-full rounded bg-black/30 border border-white/10 px-2 py-1 text-xs text-gray-100 placeholder:text-gray-500 outline-none focus:border-blue-400/60"
                    />
                    <div className="flex justify-end gap-2">
                        {notice.from && (
                            <button
                                type="button"
                                data-notice-stop-here
                                onClick={() => void onStopHere().then(setError)}
                                title={`No session of this Mac gets it any more. The other Macs keep it — for when ${notice.from} can't be reached.`}
                                className="mr-auto h-7 px-3 rounded text-xs border border-white/10 text-gray-300 hover:bg-white/10"
                            >
                                Stop on this Mac only
                            </button>
                        )}
                        <button type="button" onClick={() => setReleasing(false)} className="h-7 px-3 rounded text-xs text-gray-300 hover:bg-white/10">Cancel</button>
                        <button type="button" data-notice-release-confirm onClick={() => void release()} className="h-7 px-3 rounded text-xs bg-blue-500/80 text-white hover:bg-blue-500">
                            {tell.length > 0 ? `Release and tell ${tell.length}` : 'Release'}
                        </button>
                    </div>
                </div>
            )}
            {error && <p className="px-3 pt-2 text-xs text-red-300">{error}</p>}

            <button
                type="button"
                data-notice-sessions-toggle
                aria-expanded={listOpen}
                onClick={() => setFoldChosen(!listOpen)}
                className="mt-2 w-full flex items-center gap-1 px-2 py-1.5 border-t border-white/5 text-left text-xs text-gray-400 hover:bg-white/5 hover:text-gray-200"
            >
                {listOpen ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                <span>Sessions ({notice.sessions.length})</span>
                {!listOpen && waitingCount > 0 && <span className="text-amber-300">· {waitingCount} not delivered yet</span>}
                {!listOpen && checkCount > 0 && <span className="text-amber-300">· {checkCount} to check</span>}
            </button>
            {listOpen && <table className="w-full table-fixed text-xs border-t border-white/5">
                <colgroup>
                    <col className="w-[38%]" />
                    <col className="w-[24%]" />
                    <col />
                </colgroup>
                <tbody>
                    {notice.sessions.length === 0 && (
                        <tr><td colSpan={3} className="px-3 py-2 text-gray-500">No session matches it right now.</td></tr>
                    )}
                    {notice.sessions.map((row) => (
                        <tr key={row.sessionId} data-notice-session={row.sessionId} data-state={row.state} className="border-b border-white/5 last:border-0">
                            <td className="px-3 py-1.5">
                                <button type="button" onClick={() => onShowSession(row.sessionId)} className="block truncate max-w-full text-left text-gray-200 hover:underline" title={`Go to ${row.name}`}>
                                    {row.name}
                                </button>
                            </td>
                            <td data-notice-session-mac={row.mac} className="px-2 py-1.5 text-gray-500 truncate" title={placeOf(row)}>{placeOf(row)}</td>
                            <td data-notice-session-state className={clsx('px-2 py-1.5', STATE_COLOURS[row.state])}>
                                {sessionStateLabel(row, active)}
                                {row.release && <span className="block text-[10px] text-gray-400">{releaseStateLabel(row.release)}</span>}
                            </td>
                        </tr>
                    ))}
                </tbody>
            </table>}
        </article>
    )
}
