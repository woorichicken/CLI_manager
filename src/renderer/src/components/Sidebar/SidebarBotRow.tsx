import React, { useRef, useState } from 'react'
import { Bot, ChevronDown, ChevronRight, Moon } from 'lucide-react'
import type { BotView } from '../../../../shared/bots'
import { useSessionScreenStatus } from '../../hooks/useSessionScreenStatus'
import { wakePromptProblem, type BotSessionEntry } from '../../utils/bots'
import { SCREEN_STATUS_COLORS, screenStatusTitle } from './SessionItem'
import { SidebarSessionList } from './SidebarSessionList'

export type BotSessionRowProps = Omit<React.ComponentProps<typeof SidebarSessionList>, 'entries' | 'dividePinned' | 'selection'>

interface SidebarBotRowProps {
    bot: BotView
    expanded: boolean
    onToggle: () => void
    /** The bot's own session (TerminalSession.bot), if one is open. */
    sessionId: string | null
    /** Its sessions and its home's, drawn under the row while it is open. */
    sessions: BotSessionEntry[]
    needsYou: number
    onNeedsYou: () => void
    onContextMenu: (event: React.MouseEvent) => void
    /** Wake…'s one-line box under the row (from the right-click menu). */
    waking: boolean
    onWakeDone: () => void
    fontSize: number
    rowProps: BotSessionRowProps
    /** Why the last thing asked of the row was refused (Remove from Sidebar over the cap). */
    problem?: string | null
}

/** The bot's state where a workspace row has its count: asleep (no session), else its session's dot, if dots are on. */
function BotState({ sessionId }: { sessionId: string | null }): React.ReactElement | null {
    const screen = useSessionScreenStatus(sessionId ?? '')
    if (!sessionId) {
        return (
            <span className="shrink-0 flex text-gray-500" data-sidebar-bot-asleep title="Asleep">
                <Moon size={11} aria-label="Asleep" />
            </span>
        )
    }
    const status = screen.status
    if (!screen.enabled || !status || status.state === 'idle') return null
    return <span data-session-status={status.state} className={`w-2 h-2 rounded-full shrink-0 ${SCREEN_STATUS_COLORS[status.state]}`} title={screenStatusTitle(status)} />
}

/**
 * One bot in the sidebar's Bots section, a workspace row's shape: open it for its sessions, right-click for its menu.
 * An amber count says how many of its items wait on the person; a press opens the checklist with the first of them.
 */
export function SidebarBotRow({ bot, expanded, onToggle, sessionId, sessions, needsYou, onNeedsYou, onContextMenu, waking, onWakeDone, fontSize, rowProps, problem }: SidebarBotRowProps): React.ReactElement {
    const rowRef = useRef<HTMLDivElement>(null)
    const [prompt, setPrompt] = useState('')
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState<string | null>(null)

    const closeWake = (): void => {
        setPrompt('')
        onWakeDone()
        window.requestAnimationFrame(() => rowRef.current?.focus())
    }
    const wake = async (): Promise<void> => {
        const problem = wakePromptProblem(prompt)
        if (problem || busy) {
            setMessage(problem)
            return
        }
        setBusy(true)
        setMessage(null)
        const result = await window.api.wakeBot(bot.name, prompt.trim())
        setBusy(false)
        if (result.ok) {
            setMessage(result.note ?? null)
            closeWake()
        } else {
            setMessage(result.message)
        }
    }

    return (
        <div data-sidebar-bot={bot.name} data-state={sessionId ? 'awake' : 'asleep'}>
            <div
                ref={rowRef}
                role="button"
                tabIndex={0}
                aria-expanded={expanded}
                data-sidebar-bot-row
                onClick={(event) => {
                    if (event.detail > 0 && document.activeElement === event.currentTarget) event.currentTarget.blur()
                    onToggle()
                }}
                onKeyDown={(event) => {
                    if (event.repeat || event.target !== event.currentTarget) return
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        onToggle()
                    }
                }}
                onContextMenu={onContextMenu}
                title={bot.home}
                className="group flex items-center gap-2 py-1.5 px-2 rounded hover:bg-white/5 cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-400 min-w-0"
            >
                {expanded ? <ChevronDown size={14} className="text-gray-400 shrink-0" /> : <ChevronRight size={14} className="text-gray-400 shrink-0" />}
                <Bot size={16} className="text-sky-300 shrink-0" />
                <span className="font-medium truncate min-w-0 flex-1" style={{ fontSize: `${fontSize}px` }} data-sidebar-bot-name>{bot.name}</span>
                <BotState sessionId={sessionId} />
                {needsYou > 0 && (
                    <button
                        type="button"
                        data-sidebar-bot-needs={needsYou}
                        onClick={(event) => {
                            event.stopPropagation()
                            onNeedsYou()
                        }}
                        title={`${needsYou} waiting for you`}
                        aria-label={`${needsYou} waiting for you`}
                        className="shrink-0 min-w-[18px] h-[16px] px-1 rounded-full bg-amber-400/20 text-[10px] leading-[16px] text-amber-300 hover:bg-amber-400/35 tabular-nums"
                    >
                        {needsYou}
                    </button>
                )}
            </div>
            {waking && !sessionId && (
                <div
                    className="ml-6 mr-1 my-0.5 flex items-center gap-1"
                    data-sidebar-bot-wake-form
                    onKeyDown={(event) => {
                        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
                        event.preventDefault()
                        event.stopPropagation()
                        closeWake()
                    }}
                >
                    <input
                        autoFocus
                        data-sidebar-bot-wake-input
                        value={prompt}
                        onChange={(event) => { setPrompt(event.target.value); setMessage(null) }}
                        onKeyDown={(event) => {
                            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                                event.preventDefault()
                                void wake()
                            }
                        }}
                        placeholder={`What should ${bot.name} do?`}
                        aria-label={`What should ${bot.name} do?`}
                        className="flex-1 min-w-0 h-6 rounded bg-black/30 px-1.5 text-[11px] text-gray-200 placeholder:text-gray-500 outline-none focus:ring-1 focus:ring-blue-400/50"
                    />
                    <button
                        type="button"
                        data-sidebar-bot-wake-send
                        disabled={busy || wakePromptProblem(prompt) !== null}
                        onClick={() => void wake()}
                        className="shrink-0 h-6 px-2 rounded border border-white/10 text-[11px] text-gray-300 hover:bg-white/10 disabled:opacity-40"
                    >
                        {busy ? 'Waking…' : 'Wake'}
                    </button>
                </div>
            )}
            {message && <p className="ml-6 text-[10.5px] text-gray-400" data-sidebar-bot-message>{message}</p>}
            {problem && <p className="ml-6 text-[10.5px] text-amber-300" role="alert" data-sidebar-bot-problem>{problem}</p>}
            {expanded && (
                <div className="ml-4 pl-2 border-l border-white/5 space-y-0.5" data-sidebar-bot-sessions>
                    {sessions.length > 0 ? (
                        <SidebarSessionList entries={sessions} {...rowProps} />
                    ) : waking && !sessionId ? null : (
                        <p className="py-1 px-2 text-[11px] text-gray-500" data-sidebar-bot-empty>Asleep — right-click › Wake…</p>
                    )}
                </div>
            )}
        </div>
    )
}
