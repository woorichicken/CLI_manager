import { useEffect, useState } from 'react'
import { Check, Copy, Star } from 'lucide-react'
import { CHAT_AGENT_NAMES } from '../../../../shared/conversation'
import { isSameMessage, type StarredMessage } from '../../../../shared/stars'
import { shortActivityTime, TIME_REFRESH_MS } from './SidebarThreads'
import type { StarredRow } from './useStarredView'

const COPIED_MS = 1500

export function starAuthor(star: StarredMessage): string {
    return star.role === 'user' ? star.from ?? 'You' : CHAT_AGENT_NAMES[star.agent]
}

/** Every starred message, newest star first. A row whose star was taken off here stays, hollow, until the list is left. */
export function SidebarStarred({ rows, selectedId, onOpen }: {
    rows: StarredRow[]
    selectedId: string | null
    onOpen: (row: StarredRow) => void
}) {
    const [now, setNow] = useState(Date.now)
    const [removed, setRemoved] = useState<StarredRow[]>([])
    const [failure, setFailure] = useState<string | null>(null)
    const [copiedId, setCopiedId] = useState<string | null>(null)
    useEffect(() => {
        const tick = window.setInterval(() => setNow(Date.now()), TIME_REFRESH_MS)
        return () => window.clearInterval(tick)
    }, [])
    const starredIds = new Set(rows.map((row) => row.star.id))
    const drawn = [...rows, ...removed.filter((gone) => !rows.some((row) => isSameMessage(row.star, gone.star)))].sort((a, b) => b.star.starredAt - a.star.starredAt)

    const press = async (row: StarredRow, starred: boolean): Promise<void> => {
        const id = row.star.id
        if (starred) setRemoved((kept) => [...kept.filter((other) => other.star.id !== id), row])
        const result = await (starred ? window.api.unstarMessage(id) : window.api.restoreStar(id))
        setFailure(result.ok ? null : result.message)
    }

    const copy = async (star: StarredMessage): Promise<void> => {
        const text = await window.api.getStarText(star.id).catch(() => null)
        try {
            await navigator.clipboard.writeText(text ?? star.preview)
        } catch {
            return setFailure('Could not copy the message')
        }
        setFailure(null)
        setCopiedId(star.id)
        window.setTimeout(() => setCopiedId((id) => (id === star.id ? null : id)), COPIED_MS)
    }

    return (
        <>
            {failure && <div role="alert" className="px-2 py-1.5 text-[11px] text-red-400" data-testid="sidebar-starred-error">{failure}</div>}
            {drawn.length === 0 ? (
                <div className="px-2 py-3 text-xs text-gray-500" data-testid="sidebar-starred-empty">No starred messages yet — use the star under an answer or your own message in Chat</div>
            ) : (
                <div className="space-y-0.5" data-testid="sidebar-starred" role="list" aria-label="Starred messages">
                    {drawn.map((row) => {
                        const { star, session, workspace } = row
                        const starred = starredIds.has(star.id)
                        const selected = star.id === selectedId
                        const where = [starAuthor(star), session?.name ?? star.sessionName, workspace?.name ?? star.workspaceName].join(' · ')
                        const saidAt = star.saidAt ? Date.parse(star.saidAt) : star.starredAt
                        return (
                            <div key={star.id} role="listitem" className={`group relative rounded-md transition-colors ${selected ? 'bg-blue-500/20' : 'hover:bg-white/5'} ${starred ? '' : 'opacity-50'}`}>
                                <button
                                    type="button"
                                    data-testid="sidebar-starred-row"
                                    data-star-id={star.id}
                                    data-closed={session ? undefined : 'true'}
                                    data-selected={selected ? 'true' : undefined}
                                    aria-current={selected ? 'true' : undefined}
                                    disabled={!starred}
                                    title={star.preview}
                                    onClick={() => onOpen(row)}
                                    className="w-full min-w-0 text-left pl-[27px] pr-2 py-[7px]"
                                >
                                    <span className="text-[12.5px] leading-[1.45] text-gray-200 line-clamp-2 break-words" data-testid="sidebar-starred-words">{star.preview}</span>
                                    <span className="flex items-center gap-1.5 mt-[3px] text-[11px] text-gray-500">
                                        <span className="flex-1 min-w-0 truncate" data-testid="sidebar-starred-where" title={where}>{where}</span>
                                        {!session && <span className="shrink-0 text-[10px] border border-white/[0.14] rounded-full px-1.5 text-gray-400">Closed</span>}
                                        <span className={`shrink-0 min-w-[18px] text-right group-hover:opacity-0 group-focus-within:opacity-0 ${copiedId === star.id ? 'opacity-0' : ''}`} title={new Date(saidAt).toLocaleString()}>{shortActivityTime(saidAt, now)}</span>
                                    </span>
                                </button>
                                <button
                                    type="button"
                                    data-testid="sidebar-starred-copy"
                                    data-copied={copiedId === star.id ? 'true' : undefined}
                                    title={copiedId === star.id ? 'Copied' : 'Copy message'}
                                    aria-label={copiedId === star.id ? 'Copied' : 'Copy message'}
                                    onClick={() => void copy(star)}
                                    className={`absolute right-[5px] bottom-[4px] p-[4px] rounded text-gray-400 hover:text-gray-100 hover:bg-white/10 group-hover:opacity-100 group-focus-within:opacity-100 ${copiedId === star.id ? '' : 'opacity-0'}`}
                                >
                                    {copiedId === star.id ? <Check size={12} className="text-emerald-400" aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
                                </button>
                                <button
                                    type="button"
                                    data-testid="sidebar-starred-star"
                                    aria-pressed={starred}
                                    title={starred ? 'Remove star' : 'Star it again'}
                                    aria-label={starred ? 'Remove star' : 'Star it again'}
                                    onClick={(event) => { if (event.detail < 2) void press(row, starred) }}
                                    className="absolute left-[5px] top-[6px] p-[3px] rounded text-amber-400 hover:bg-white/10"
                                >
                                    <Star size={12} fill={starred ? 'currentColor' : 'none'} aria-hidden="true" />
                                </button>
                            </div>
                        )
                    })}
                </div>
            )}
        </>
    )
}
