import { useEffect, useRef, useState } from 'react'
import { ArrowDownToLine, Check, Copy, PencilLine, Star } from 'lucide-react'
import { CHAT_AGENT_NAMES } from '../../../../shared/conversation'
import { isSameMessage, STAR_NOTE_MAX, type StarredMessage } from '../../../../shared/stars'
import { shortActivityTime, TIME_REFRESH_MS } from './SidebarThreads'
import { forgetStarMoves, moveStarToLatest, undoStarMove, useStarMoves, useStarPicking, type StarMove } from '../../utils/starred'
import type { StarredRow } from './useStarredView'

const COPIED_MS = 1500

export function starAuthor(star: StarredMessage): string {
    return star.role === 'user' ? star.from ?? 'You' : CHAT_AGENT_NAMES[star.agent]
}

/** Every starred message, newest star first. A row whose star was taken off here stays, hollow, until the list is left. */
export function SidebarStarred({ rows, selectedId, onOpen, onPick }: {
    rows: StarredRow[]
    selectedId: string | null
    onOpen: (row: StarredRow) => void
    onPick: (row: StarredRow) => void
}) {
    const [now, setNow] = useState(Date.now)
    const [removed, setRemoved] = useState<StarredRow[]>([])
    const [failure, setFailure] = useState<string | null>(null)
    const [copiedId, setCopiedId] = useState<string | null>(null)
    const [noting, setNoting] = useState<string | null>(null)
    // the whole words of the stars taken off here: main gives them only while the star is on
    const removedWords = useRef(new Map<string, string>())
    useEffect(() => {
        const tick = window.setInterval(() => setNow(Date.now()), TIME_REFRESH_MS)
        return () => window.clearInterval(tick)
    }, [])
    const moves = useStarMoves()
    const picking = useStarPicking()
    useEffect(() => forgetStarMoves, [])
    const starredIds = new Set(rows.map((row) => row.star.id))
    const drawn = [...rows, ...removed.filter((gone) => !rows.some((row) => isSameMessage(row.star, gone.star)))].sort((a, b) => b.star.starredAt - a.star.starredAt)

    const wholeWords = (id: string): Promise<string | null> => window.api.getStarText(id).catch(() => null)

    const press = async (row: StarredRow, starred: boolean): Promise<void> => {
        const id = row.star.id
        if (starred) {
            setRemoved((kept) => [...kept.filter((other) => other.star.id !== id), row])
            const words = await wholeWords(id)
            if (words !== null) removedWords.current.set(id, words)
        }
        const result = await (starred ? window.api.unstarMessage(id) : window.api.restoreStar(id))
        setFailure(result.ok ? null : result.message)
    }

    const copy = async (star: StarredMessage): Promise<void> => {
        const text = (await wholeWords(star.id)) ?? removedWords.current.get(star.id)
        if (text === undefined) return setFailure('Could not copy the message')
        try {
            await navigator.clipboard.writeText(text)
        } catch {
            return setFailure('Could not copy the message')
        }
        setFailure(null)
        setCopiedId(star.id)
        window.setTimeout(() => setCopiedId((id) => (id === star.id ? null : id)), COPIED_MS)
    }

    const saveNote = async (star: StarredMessage, text: string | null): Promise<void> => {
        setNoting(null)
        if (text === null || text.trim() === (star.note ?? '')) return
        const result = await window.api.noteStar(star.id, text)
        setFailure(result.ok ? null : result.message)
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
                                {/* the message's own box: what sits at its foot stays off the note under it */}
                                <div className="relative">
                                    <button
                                        type="button"
                                        data-testid="sidebar-starred-row"
                                        data-star-id={star.id}
                                        data-closed={session ? undefined : 'true'}
                                        data-selected={selected ? 'true' : undefined}
                                        aria-current={selected ? 'true' : undefined}
                                        disabled={!starred}
                                        title={star.preview}
                                        aria-describedby={star.note ? `star-note-${star.id}` : undefined}
                                        onClick={() => onOpen(row)}
                                        className="w-full min-w-0 text-left pl-[27px] pr-2 py-[7px]"
                                    >
                                        <span className="text-[12.5px] leading-[1.45] text-gray-200 line-clamp-2 break-words" data-testid="sidebar-starred-words">{star.preview}</span>
                                        <span className="flex items-center gap-1.5 mt-[3px] text-[11px] text-gray-500">
                                            <span className="flex-1 min-w-0 truncate" data-testid="sidebar-starred-where" title={where}>{where}</span>
                                            {!session && <span className="shrink-0 text-[10px] border border-white/[0.14] rounded-full px-1.5 text-gray-400">Closed</span>}
                                            <span className={`shrink-0 min-w-[18px] text-right ${starred ? 'group-hover:min-w-[41px] group-focus-within:min-w-[41px]' : ''} group-hover:opacity-0 group-focus-within:opacity-0 ${copiedId === star.id ? 'opacity-0' : ''}`} title={new Date(saidAt).toLocaleString()}>{shortActivityTime(saidAt, now)}</span>
                                        </span>
                                    </button>
                                    {starred && (
                                        <button
                                            type="button"
                                            data-testid="sidebar-starred-latest"
                                            title="Move to the latest message"
                                            aria-label="Move the star to the latest message"
                                            onClick={(event) => { if (event.detail < 2) void moveStarToLatest(star, session?.id ?? null) }}
                                            className="absolute right-[27px] bottom-[4px] p-[4px] rounded text-gray-400 opacity-0 hover:text-gray-100 hover:bg-white/10 group-hover:opacity-100 group-focus-within:opacity-100"
                                        >
                                            <ArrowDownToLine size={12} aria-hidden="true" />
                                        </button>
                                    )}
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
                                </div>
                                {noting === star.id ? (
                                    <NoteInput initial={star.note ?? ''} onDone={(text) => void saveNote(star, text)} />
                                ) : star.note ? (
                                    <button
                                        type="button"
                                        id={`star-note-${star.id}`}
                                        data-testid="sidebar-starred-note"
                                        disabled={!starred}
                                        title={`${star.note} — click to edit`}
                                        onClick={() => setNoting(star.id)}
                                        className="block w-full text-left pl-[27px] pr-2 pb-[7px] -mt-[3px] text-[11.5px] leading-[1.4] text-amber-200/90 break-words hover:text-amber-100"
                                    >
                                        {star.note}
                                    </button>
                                ) : starred && (
                                    <button
                                        type="button"
                                        data-testid="sidebar-starred-add-note"
                                        title="Add a note"
                                        aria-label="Add a note"
                                        onClick={() => setNoting(star.id)}
                                        className="absolute left-[5px] top-[26px] p-[3px] rounded text-gray-500 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:text-gray-200 hover:bg-white/10"
                                    >
                                        <PencilLine size={12} aria-hidden="true" />
                                    </button>
                                )}
                                {starred && moves.has(star.id) && <MoveLine move={moves.get(star.id)!} picking={picking?.starId === star.id} onPick={session && (() => onPick(row))} onUndo={() => void undoStarMove(star.id, session?.id ?? null)} />}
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

const MOVED = { latest: 'Moved to the latest', picked: 'Moved to the message you chose' }

function MoveLine({ move, picking, onPick, onUndo }: { move: StarMove; picking: boolean; onPick?: () => void; onUndo: () => void }) {
    const made = move.kind === 'refused' ? move.after : move
    return (
        <div className="flex flex-wrap items-center gap-x-[9px] gap-y-[3px] pl-[27px] pr-2 pb-2 text-[11.5px] leading-[1.4] text-gray-400" data-testid="sidebar-starred-move" data-kind={picking ? 'picking' : move.kind}>
            {picking ? <span role="status" className="text-amber-300">Pick a message in the chat…</span> : move.kind === 'refused' ? <span role="alert" className="text-amber-300/90">{move.message}</span> : <span role="status">{MOVED[move.kind]}</span>}
            {!picking && made?.kind === 'latest' && onPick && (
                <button type="button" data-testid="sidebar-starred-pick" onClick={onPick} className="text-blue-300 underline hover:text-blue-200">Pick in the chat</button>
            )}
            {!picking && made?.canUndo && (
                <button type="button" data-testid="sidebar-starred-undo-move" onClick={onUndo} className="text-blue-300 underline hover:text-blue-200">Undo</button>
            )}
        </div>
    )
}

/** Enter or leaving it saves, Esc leaves the note as it was; emptied, the note is taken off. */
function NoteInput({ initial, onDone }: { initial: string; onDone: (text: string | null) => void }) {
    const [text, setText] = useState(initial)
    const input = useRef<HTMLInputElement>(null)
    const settled = useRef(false)
    useEffect(() => { input.current?.select() }, [])
    const done = (result: string | null): void => {
        if (settled.current) return
        settled.current = true
        onDone(result)
    }
    return (
        <div className="pl-[27px] pr-2 pb-[7px]">
            <input
                ref={input}
                type="text"
                autoFocus
                data-testid="sidebar-starred-note-input"
                value={text}
                maxLength={STAR_NOTE_MAX}
                placeholder="Note"
                aria-label="Note on this star"
                onChange={(event) => setText(event.target.value)}
                onBlur={() => done(text)}
                onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return
                    event.preventDefault()
                    event.stopPropagation()
                    done(event.key === 'Enter' ? text : null)
                }}
                className="w-full px-1.5 py-0.5 rounded border border-amber-400/40 bg-black/30 text-[11.5px] text-gray-100 outline-none focus:border-amber-400"
            />
        </div>
    )
}
