import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowUpRight, Bot, Search, Send, X } from 'lucide-react'
import {
    DEFAULT_QUICK_REPLIES,
    chatAgentOf,
    quickReplyColorOf,
    type ChatPreferences,
    type ChatSendResult,
    type SessionMention
} from '../../../shared/conversation'
import type { SessionPeek, SessionRelation, TerminalSession, Workspace } from '../../../shared/types'
import { isAgentSession } from '../utils/agentSession'
import { sessionMentionsFor } from '../utils/sessionMentions'
import { peekWords, sendToAgentText, sessionInfoLines } from '../utils/sendToAgent'
import { isKnownRemoteBot } from '../hooks/useRemoteBots'
import { useModalKeyboard } from '../hooks/useModalKeyboard'
import { skillTriggerFor } from './ChatView/chatLib'
import './ChatView/chat.css'

const OPEN_EVENT = 'climanager:send-to-agent'
const MAX_ROWS = 40
/** As often as the Board reads its cards. */
const PEEK_MS = 3000
const UNREACHABLE = 'Could not reach the session.'
const NO_AGENT = 'No agent in this session to read a message'
/** chat.css draws the chips from the chat's own colours, which this window is outside of. */
const CHIP_COLOURS = { '--chat-line': 'rgba(255, 255, 255, 0.15)', '--chat-dim': '#9ca3af', '--chat-fg': '#ffffff' } as React.CSSProperties

/** Opens the window about a session — from a session's menu in the sidebar, on the Board, on the Map or on a tab. */
export function requestSendToAgent(sessionId: string): void {
    window.dispatchEvent(new CustomEvent(OPEN_EVENT, { detail: sessionId }))
}

interface HostProps {
    workspaces: Workspace[]
    relations: SessionRelation[]
    chat: ChatPreferences | undefined
    onOpenSession: (sessionId: string) => void
}

/** Mounted once: shows the window for whichever menu asked. */
export function SendToAgentHost({ workspaces, relations, chat, onOpenSession }: HostProps) {
    const [sessionId, setSessionId] = useState<string | null>(null)
    useEffect(() => {
        const onRequest = (e: Event): void => setSessionId((e as CustomEvent<string>).detail)
        window.addEventListener(OPEN_EVENT, onRequest)
        return () => window.removeEventListener(OPEN_EVENT, onRequest)
    }, [])
    const workspace = sessionId ? workspaces.find((w) => w.sessions?.some((s) => s.id === sessionId)) : undefined
    const session = workspace?.sessions.find((s) => s.id === sessionId)
    if (!workspace || !session) return null
    const close = (): void => setSessionId(null)
    return (
        <SendToAgentDialog
            key={session.id}
            session={session}
            workspace={workspace}
            workspaces={workspaces}
            relations={relations}
            chat={chat}
            onClose={close}
            onOpenSession={(id) => {
                close()
                onOpenSession(id)
            }}
        />
    )
}

type SendState =
    | { state: 'idle' | 'sending' }
    | { state: 'rejected'; message: string }
    | { state: 'sent' | 'queued'; message: string; to: SessionMention }

interface DialogProps extends HostProps {
    session: TerminalSession
    workspace: Workspace
    onClose: () => void
}

/**
 * «Send to agent…» on a session (6b9dff6e): pick another session, say something or press a quick reply, and it goes
 * there with this session's link, folder and state — through the Chat view's send, as the person's own message.
 */
function SendToAgentDialog({ session, workspace, workspaces, relations, chat, onClose, onOpenSession }: DialogProps) {
    const [query, setQuery] = useState('')
    const [viewedIds, setViewedIds] = useState<string[]>([])
    const [peeks, setPeeks] = useState<ReadonlyMap<string, SessionPeek>>(new Map())
    const [target, setTarget] = useState<SessionMention | null>(null)
    const [marked, setMarked] = useState(0)
    const [words, setWords] = useState('')
    const [status, setStatus] = useState<SendState>({ state: 'idle' })
    const layerRef = useRef<HTMLDivElement>(null)
    const dialogRef = useRef<HTMLDivElement>(null)
    const searchRef = useRef<HTMLInputElement>(null)
    const wordsRef = useRef<HTMLTextAreaElement>(null)
    const listRef = useRef<HTMLDivElement>(null)
    const done = status.state === 'sent' || status.state === 'queued'

    useModalKeyboard(layerRef, dialogRef, true, { initialFocus: () => searchRef.current ?? wordsRef.current, onEscape: onClose })

    const sessionById = useMemo(() => new Map(workspaces.flatMap((w) => w.sessions ?? []).map((s) => [s.id, s])), [workspaces])
    const canRead = (id: string): boolean => isAgentSession(sessionById.get(id))
    // the `@` menu's list and order, with the sessions no agent runs in after the ones that can read it
    const rows = useMemo(() => {
        const found = sessionMentionsFor({ relations, sessionId: session.id, workspaces, viewedIds, query, limit: Infinity, isRemoteBot: isKnownRemoteBot })
        return [...found.filter((row) => canRead(row.id)), ...found.filter((row) => !canRead(row.id))].slice(0, MAX_ROWS)
    }, [relations, session.id, workspaces, viewedIds, query])

    useEffect(() => {
        void window.api.getRecentSessions().then(setViewedIds).catch(() => {})
    }, [])
    // what each is doing now: a working agent queues the message, one that asks refuses it
    const peekIds = [session.id, ...(target ? [target] : rows.filter((row) => canRead(row.id))).map((row) => row.id)].join()
    useEffect(() => {
        if (done) return
        let stopped = false
        let timer = 0
        const read = async (): Promise<void> => {
            const found = await window.api.peekSessions(peekIds.split(',')).catch(() => [] as SessionPeek[])
            if (stopped) return
            setPeeks((known) => new Map([...known, ...found.map((peek) => [peek.sessionId, peek] as const)]))
            timer = window.setTimeout(() => void read(), PEEK_MS)
        }
        void read()
        return () => {
            stopped = true
            window.clearTimeout(timer)
        }
    }, [peekIds, done])
    useEffect(() => setMarked(0), [query])
    // in the same commit as the pick, so the next key lands in the box it leads to
    useLayoutEffect(() => {
        if (target) wordsRef.current?.focus()
        else searchRef.current?.focus()
    }, [target])
    useEffect(() => {
        listRef.current?.querySelector('[data-marked]')?.scrollIntoView({ block: 'nearest' })
    }, [marked])

    const info = sessionInfoLines(session, workspace, peeks.get(session.id))
    const replies = [...new Set((chat?.quickReplies ?? DEFAULT_QUICK_REPLIES).filter((reply) => reply.trim()))]

    const pick = (row: SessionMention | undefined): void => {
        if (!row || !canRead(row.id)) return
        setTarget(row)
        setStatus({ state: 'idle' })
    }
    const changeTarget = (): void => {
        setTarget(null)
        setStatus({ state: 'idle' })
    }

    const send = async (): Promise<void> => {
        if (!target || status.state === 'sending' || done) return
        setStatus({ state: 'sending' })
        let result: ChatSendResult
        try {
            const agent = chatAgentOf(sessionById.get(target.id)?.cliToolName)
            const said = /^\s*[/$]/.test(words)
                ? skillTriggerFor(words, await window.api.listChatCommands(target.id).catch(() => []), agent === 'codex')
                : words
            result = await window.api.sendChatMessage(target.id, sendToAgentText(said, info, agent))
        } catch {
            result = { status: 'rejected', reason: 'not_running', message: UNREACHABLE }
        }
        if (result.status === 'rejected') setStatus({ state: 'rejected', message: result.message })
        else if (result.status === 'queued') setStatus({ state: 'queued', message: result.notice ?? 'Queued — it goes in when the agent finishes its turn', to: target })
        else setStatus({ state: 'sent', message: result.notice ?? `Sent to ${target.name}`, to: target })
    }

    const onSearchKey = (e: React.KeyboardEvent): void => {
        if (e.nativeEvent.isComposing) return
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            const last = rows.filter((row) => canRead(row.id)).length - 1
            setMarked((at) => Math.max(0, Math.min(last, at + (e.key === 'ArrowDown' ? 1 : -1))))
        } else if (e.key === 'Enter') {
            e.preventDefault()
            pick(rows[marked])
        } else if (e.key === 'Escape' && query) {
            e.preventDefault()
            setQuery('')
        }
    }

    const field = 'w-full min-w-0 bg-black/30 border border-white/10 rounded text-xs text-gray-100 placeholder-gray-600 outline-none focus:border-blue-500/60'
    const label = 'text-[11px] text-gray-500'

    return (
        <div ref={layerRef} className="fixed inset-0 z-50 flex items-center justify-center px-4 no-drag">
            <div className="absolute inset-0 bg-black/40 backdrop-blur-[2px]" onClick={onClose} />
            <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-label="Send to agent"
                tabIndex={-1}
                data-send-to-agent={session.id}
                className="relative w-full max-w-md max-h-[calc(100vh-32px)] overflow-y-auto glass-panel rounded-lg shadow-2xl border border-white/10 px-4 py-3 space-y-3 outline-none"
            >
                <div className="flex items-center gap-2 text-sm text-white">
                    <Bot size={14} className="text-gray-400 shrink-0" />
                    <span className="truncate">Send “{session.name}” to an agent</span>
                    <button type="button" onClick={onClose} aria-label="Close" className="ml-auto shrink-0 p-0.5 rounded text-gray-500 hover:text-white hover:bg-white/10">
                        <X size={14} />
                    </button>
                </div>

                <div className="space-y-1">
                    <div className={label}>To</div>
                    {target ? (
                        <div data-send-target={target.id} className="flex items-center gap-2 px-2 py-1.5 rounded border border-blue-500/40 bg-blue-500/10 text-xs text-white">
                            <span className="truncate">{target.name}</span>
                            <span className="truncate text-[10px] text-gray-400">{target.workspace}</span>
                            <span className="ml-auto shrink-0 text-[10px] text-gray-400">{peekWords(peeks.get(target.id))}</span>
                            {!done && (
                                <button type="button" onClick={changeTarget} disabled={status.state === 'sending'} className="shrink-0 text-[11px] text-blue-300 hover:text-blue-200 disabled:opacity-40 disabled:hover:text-blue-300" data-send-change>
                                    Change
                                </button>
                            )}
                        </div>
                    ) : (
                        <>
                            <div className="relative">
                                <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-gray-500" aria-hidden="true" />
                                <input
                                    ref={searchRef}
                                    value={query}
                                    onChange={(e) => setQuery(e.target.value)}
                                    onKeyDown={onSearchKey}
                                    placeholder="Find a session…"
                                    aria-label="Find a session"
                                    className={`${field} pl-7 pr-2 py-1.5`}
                                    data-send-search
                                />
                            </div>
                            <div ref={listRef} className="max-h-44 overflow-y-auto rounded border border-white/10 py-0.5" role="listbox" aria-label="Sessions">
                                {rows.map((row, i) => {
                                    const reads = canRead(row.id)
                                    const isMarked = reads && i === marked
                                    return (
                                        <button
                                            key={row.id}
                                            type="button"
                                            role="option"
                                            aria-selected={isMarked}
                                            disabled={!reads}
                                            data-send-row={row.id}
                                            data-marked={isMarked ? 'true' : undefined}
                                            title={reads ? row.name : NO_AGENT}
                                            onClick={() => pick(row)}
                                            className={`w-full flex items-center gap-2 px-2 py-1 text-left text-xs ${isMarked ? 'bg-blue-500/20 text-white' : 'text-gray-300'} ${reads ? 'hover:bg-white/10' : 'opacity-40'}`}
                                        >
                                            {row.bot && <Bot size={11} className="shrink-0 text-gray-400" aria-label="Bot" />}
                                            <span className="truncate">{row.name}</span>
                                            <span className="truncate text-[10px] text-gray-500">{row.workspace}</span>
                                            <span className="ml-auto shrink-0 text-[10px] text-gray-500">{reads ? peekWords(peeks.get(row.id)) : 'no agent'}</span>
                                        </button>
                                    )
                                })}
                                {rows.length === 0 && <div className="px-2 py-1.5 text-xs text-gray-500">No other session matches.</div>}
                            </div>
                        </>
                    )}
                </div>

                <div className="space-y-1.5">
                    <label className={label} htmlFor="send-to-agent-words">Message</label>
                    <textarea
                        id="send-to-agent-words"
                        ref={wordsRef}
                        rows={3}
                        value={words}
                        disabled={done}
                        onChange={(e) => {
                            setWords(e.target.value)
                            if (status.state === 'rejected') setStatus({ state: 'idle' })
                        }}
                        onKeyDown={(e) => {
                            if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing) return
                            e.preventDefault()
                            void send()
                        }}
                        placeholder="What should it do with this session? (optional)"
                        className={`${field} resize-none px-2 py-1.5 disabled:opacity-60`}
                        data-send-words
                    />
                    {replies.length > 0 && !done && (
                        <div className="flex flex-wrap gap-1.5 text-[13px]" style={CHIP_COLOURS} data-send-replies>
                            {replies.map((reply) => (
                                <button
                                    key={reply}
                                    type="button"
                                    className="chat-quick-reply"
                                    title="Put it in the message"
                                    data-color={quickReplyColorOf(chat?.quickReplyColors, reply)}
                                    onClick={() => {
                                        setWords((typed) => (typed.trim() ? `${typed.trimEnd()}\n${reply}` : reply))
                                        wordsRef.current?.focus()
                                    }}
                                >
                                    {reply}
                                </button>
                            ))}
                        </div>
                    )}
                </div>

                <div className="space-y-1">
                    <div className={label}>Goes with it</div>
                    <div className="rounded bg-white/5 px-2 py-1.5 text-[11px] leading-relaxed text-gray-400 break-words" data-send-info>
                        {info.map((line) => <div key={line}>{line}</div>)}
                    </div>
                </div>

                <div className="flex items-center gap-2">
                    <span
                        role="status"
                        data-send-status={status.state}
                        className={`min-w-0 text-[11px] ${status.state === 'rejected' ? 'text-red-300' : done ? 'text-green-300' : 'text-gray-500'}`}
                    >
                        {status.state === 'sending' ? 'Sending…' : 'message' in status ? status.message : target ? 'Enter to send · Shift+Enter for a new line' : 'Pick a session'}
                    </span>
                    <span className="ml-auto flex shrink-0 items-center gap-2">
                        {done ? (
                            <>
                                <button type="button" onClick={() => onOpenSession(status.to.id)} className="flex items-center gap-1 px-2.5 py-1 rounded text-xs text-blue-300 hover:text-blue-200 hover:bg-white/10" data-send-open>
                                    <ArrowUpRight size={12} />
                                    Open session
                                </button>
                                <button type="button" onClick={onClose} autoFocus className="px-2.5 py-1 rounded text-xs text-white bg-white/10 hover:bg-white/20" data-send-done>
                                    Done
                                </button>
                            </>
                        ) : (
                            <>
                                <button type="button" onClick={onClose} className="px-2.5 py-1 rounded text-xs text-gray-400 hover:text-white hover:bg-white/10">
                                    Cancel
                                </button>
                                <button
                                    type="button"
                                    onClick={() => void send()}
                                    disabled={!target || status.state === 'sending'}
                                    className="flex items-center gap-1 px-2.5 py-1 rounded text-xs text-white bg-blue-600 hover:bg-blue-500 disabled:bg-white/5 disabled:text-gray-500 transition-colors"
                                    data-send-button
                                >
                                    <Send size={12} />
                                    Send
                                </button>
                            </>
                        )}
                    </span>
                </div>
            </div>
        </div>
    )
}
