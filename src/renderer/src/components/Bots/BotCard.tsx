import React, { useRef, useState } from 'react'
import { Bot, FolderOpen, Moon, SquareArrowOutUpRight, Sunrise } from 'lucide-react'
import { pressAction } from '../../utils/sessionPeek'
import { hasPrimaryModifier } from '../../utils/platform'
import { wakePromptProblem, type BotItemRef, type BotState } from '../../utils/bots'
import { BoardStatusIcon, BOARD_STATE_LABELS } from '../Board/BoardCard'
import type { BotMemoryView } from '../../../../shared/botMemoryTidy'
import { BotMemoryLine } from './BotMemoryLine'

export interface BotCardModel {
    name: string
    home: string
    sessionId: string | null
    sessionName: string | null
    state: BotState
    openItems: number
    needsYou: number
    upNext: BotItemRef[]
    memory: BotMemoryView | null
}

const BUTTON = 'h-6 px-2 flex items-center gap-1 rounded border border-white/10 text-[11px] text-gray-300 hover:bg-white/10 disabled:opacity-40'

interface BotCardProps {
    bot: BotCardModel
    /** A press on the session's name: beside the tab (a click) or going there (⌘ Click, Enter). */
    onSession: (id: string, go: boolean) => void
    /** Reads the bots folder again (after an Undo on the memory line). */
    onReload: () => void
}

/**
 * One bot: its name, its session in CLI Manager and that session's state (Asleep without one), its open items and the
 * next three — working first, then planned. Open session goes to it; without one, Wake asks for one line and wakes the
 * bot the one way bots are woken (BotService.wake — resume or a new conversation in its home). Home folder shows the
 * folder in Finder.
 */
export function BotCard({ bot, onSession, onReload }: BotCardProps): React.ReactElement {
    const [waking, setWaking] = useState(false)
    const [prompt, setPrompt] = useState('')
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState<string | null>(null)
    const wakeButton = useRef<HTMLButtonElement>(null)
    const closeForm = (): void => {
        setWaking(false)
        setPrompt('')
        setMessage(null)
        window.requestAnimationFrame(() => wakeButton.current?.focus())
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
            setPrompt('')
            setWaking(false)
            setMessage(result.note ?? null)
        } else {
            setMessage(result.message)
        }
    }

    return (
        <div data-bot-card={bot.name} data-state={bot.state} className="rounded-[7px] border border-white/10 bg-[#141419] px-3 py-2.5 flex flex-col gap-2 min-w-0">
            <div className="flex items-center gap-1.5 min-w-0">
                <Bot size={14} className="shrink-0 text-blue-300" />
                <span className="truncate min-w-0 text-[13px] text-gray-100" data-bot-card-name>{bot.name}</span>
                {bot.needsYou > 0 && (
                    <span className="shrink-0 rounded-full bg-amber-400/15 px-1.5 text-[10px] text-amber-300" data-bot-card-needs>{bot.needsYou} needs you</span>
                )}
                <span className="ml-auto shrink-0 text-[10.5px] text-gray-500" data-bot-card-open>{bot.openItems} open</span>
            </div>
            <div className="flex items-center gap-1.5 min-w-0 text-[11.5px]" data-bot-card-session={bot.sessionId ?? ''}>
                {bot.state === 'asleep' || !bot.sessionId ? (
                    <span className="flex items-center gap-1.5 text-gray-500" data-bot-card-asleep><Moon size={12} /> Asleep</span>
                ) : (
                    <button
                        type="button"
                        data-bot-card-session-name
                        onClick={(event) => onSession(bot.sessionId!, pressAction(event.detail, hasPrimaryModifier(event)) === 'go')}
                        title={`${bot.sessionName ?? bot.name} — ${BOARD_STATE_LABELS[bot.state]}\nClick to open it beside the tab · ⌘ Click or Enter to go to the session`}
                        className="flex items-center gap-1.5 min-w-0 rounded px-1 -mx-1 text-gray-200 hover:bg-white/10 focus:outline-none focus-visible:ring-1 focus-visible:ring-blue-400"
                    >
                        <BoardStatusIcon state={bot.state} size={12} />
                        <span className="truncate">{bot.sessionName ?? bot.name}</span>
                    </button>
                )}
            </div>
            <div data-bot-card-up-next>
                <div className="text-[10px] uppercase tracking-wider text-gray-500 mb-0.5">Up next</div>
                {bot.upNext.length === 0 ? (
                    <p className="text-[11px] text-gray-500">Nothing planned.</p>
                ) : (
                    <ul className="space-y-0.5">
                        {bot.upNext.map((item) => (
                            <li key={item.key} data-bot-up-next={item.key} data-item-state={item.state} className="flex items-center gap-1.5 min-w-0 text-[11px]" title={`${item.checklistTitle} › #${item.n} ${item.text}`}>
                                <span className={`shrink-0 h-1.5 w-1.5 rounded-full ${item.state === 'working' ? 'bg-blue-400' : 'bg-gray-500'}`} aria-label={item.state} />
                                <span className="truncate min-w-0 text-gray-300">{item.text}</span>
                                <span className="ml-auto shrink-0 text-gray-600">#{item.n}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
            <BotMemoryLine name={bot.name} memory={bot.memory} onChanged={onReload} />
            <div className="flex flex-wrap items-center gap-1.5">
                {bot.sessionId ? (
                    <button type="button" data-bot-open-session className={BUTTON} onClick={() => onSession(bot.sessionId!, true)}>
                        <SquareArrowOutUpRight size={11} /> Open session
                    </button>
                ) : (
                    <button ref={wakeButton} type="button" data-bot-wake className={BUTTON} disabled={busy} onClick={() => { setWaking((open) => !open); setMessage(null) }} aria-expanded={waking}>
                        <Sunrise size={11} /> Wake…
                    </button>
                )}
                <button type="button" data-bot-home className={BUTTON} title={bot.home} onClick={() => void window.api.revealInFinder(bot.home)}>
                    <FolderOpen size={11} /> Home folder
                </button>
            </div>
            {waking && !bot.sessionId && (
                <div
                    className="flex items-center gap-1"
                    data-bot-wake-form
                    onKeyDown={(event) => {
                        if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
                        event.preventDefault()
                        event.stopPropagation()
                        closeForm()
                    }}
                >
                    <input
                        autoFocus
                        data-bot-wake-input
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
                    <button type="button" data-bot-wake-send className={BUTTON} disabled={busy || wakePromptProblem(prompt) !== null} onClick={() => void wake()}>
                        {busy ? 'Waking…' : 'Wake'}
                    </button>
                </div>
            )}
            {message && <p className="text-[10.5px] text-gray-400" data-bot-card-message>{message}</p>}
        </div>
    )
}
