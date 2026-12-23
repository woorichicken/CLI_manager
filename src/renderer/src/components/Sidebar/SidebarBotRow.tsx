import React, { useRef, useState } from 'react'
import { Bot, Moon, Settings2 } from 'lucide-react'
import type { BotView } from '../../../../shared/bots'
import { useSessionScreenStatus } from '../../hooks/useSessionScreenStatus'
import { SidebarBotWakeForm } from './SidebarBotWakeForm'
import { SCREEN_STATUS_COLORS, screenStatusTitle } from './SessionItem'

interface SidebarBotRowProps {
    bot: BotView
    /** The bot's own session (TerminalSession.bot), if one is open. */
    sessionId: string | null
    /** Its session is the one on screen: the row is drawn as the selected row. */
    active: boolean
    /** A press is opening its session (BotService.open). */
    opening: boolean
    /** Marked for a moment: Go to Folder brought the row into view. */
    revealed: boolean
    onOpen: () => void
    needsYou: number
    /** Its open items (planned · working · waiting · needs_you): the count shown when none waits on the person. */
    openItems: number
    /** Its items list is open: the count is drawn pressed. */
    itemsOpen: boolean
    /** The count's press: the bot's items list opens beside the row. */
    onItems: (anchor: DOMRect, pressedAt: number | null) => void
    /** The bot's own screen (the menu's «Bot settings…»). */
    onSettings: () => void
    onContextMenu: (event: React.MouseEvent) => void
    /** Wake…'s one-line box under the row (from the right-click menu). */
    waking: boolean
    onWakeDone: () => void
    fontSize: number
    /** Why the last thing asked of the row was refused (an open that failed, Remove from Sidebar over the cap). */
    problem?: string | null
}

/**
 * The bot's state where a session row has its dot: asleep (no session), else its session's status dot — the sidebar's
 * own store and setting (Settings › Sidebar «Show Session Status»), so the row reads as its session's row would.
 */
export function BotState({ sessionId, opening }: { sessionId: string | null; opening: boolean }): React.ReactElement | null {
    const screen = useSessionScreenStatus(sessionId ?? '')
    if (!sessionId) {
        return (
            <span className="shrink-0 flex text-gray-500" data-sidebar-bot-asleep title={opening ? 'Opening…' : 'Asleep — click to talk'}>
                <Moon size={11} aria-label="Asleep" className={opening ? 'animate-pulse' : undefined} />
            </span>
        )
    }
    const status = screen.status
    if (!screen.enabled || !status || status.state === 'idle') return null
    return <span data-session-status={status.state} className={`w-2 h-2 rounded-full shrink-0 ${SCREEN_STATUS_COLORS[status.state]}`} title={screenStatusTitle(status)} />
}

/** A bot row's way to the bot's own screen: drawn while the row is pointed at or holds the keyboard, taking no room else. */
export function BotSettingsButton({ onPress }: { onPress: () => void }): React.ReactElement {
    return (
        <button
            type="button"
            data-sidebar-bot-settings
            title="Bot settings"
            aria-label="Bot settings"
            onClick={(event) => {
                event.stopPropagation()
                onPress()
            }}
            onKeyDown={(event) => event.stopPropagation()}
            className="shrink-0 w-0 overflow-hidden opacity-0 group-hover:w-[18px] group-hover:opacity-100 group-focus-within:w-[18px] group-focus-within:opacity-100 -ml-2 group-hover:ml-0 group-focus-within:ml-0 h-[18px] flex items-center justify-center rounded text-gray-400 hover:text-gray-100 hover:bg-white/10"
        >
            <Settings2 size={12} aria-hidden="true" />
        </button>
    )
}

/**
 * The count on a bot's row: amber while items wait on the person, grey with only open ones, none without. A press opens
 * the bot's items list beside the row (decision 0027, 2026-12-20); the row's own press still talks to the bot.
 */
export function BotItemsCount({ rowRef, needsYou, openItems, pressed, onPress, where }: {
    rowRef: React.RefObject<HTMLDivElement | null>
    needsYou: number
    openItems: number
    pressed: boolean
    /** `pressedAt`: when the pointer went down on it (Date.now), null from the keyboard. */
    onPress: (anchor: DOMRect, pressedAt: number | null) => void
    /** «on Mini» for a bot on another Mac. */
    where?: string
}): React.ReactElement | null {
    const pressedAt = useRef<number | null>(null)
    if (needsYou <= 0 && openItems <= 0) return null
    const waiting = needsYou > 0
    const label = waiting ? `${needsYou} waiting for you${where ? ` ${where}` : ''} — show items` : `${openItems} open item${openItems === 1 ? '' : 's'}${where ? ` ${where}` : ''} — show items`
    return (
        <button
            type="button"
            data-sidebar-bot-needs={waiting ? needsYou : undefined}
            data-sidebar-bot-open-items={openItems}
            data-sidebar-bot-items-button
            aria-expanded={pressed}
            aria-haspopup="dialog"
            onPointerDown={() => { pressedAt.current = Date.now() }}
            onClick={(event) => {
                event.stopPropagation()
                const row = rowRef.current ?? event.currentTarget
                onPress(row.getBoundingClientRect(), event.detail > 0 ? pressedAt.current : null)
                pressedAt.current = null
            }}
            onKeyDown={(event) => event.stopPropagation()}
            title={label}
            aria-label={label}
            className={`shrink-0 min-w-[18px] h-[16px] px-1 rounded-full text-[10px] leading-[16px] text-center tabular-nums ${
                waiting ? 'bg-amber-400/20 text-amber-300 hover:bg-amber-400/35' : 'bg-white/10 text-gray-400 hover:bg-white/20 hover:text-gray-200'
            } ${pressed ? 'ring-1 ring-white/40' : ''}`}
        >
            {waiting ? needsYou : openItems}
        </button>
    )
}

/**
 * One bot in the sidebar's Bots section: a single row that is its session (2026-12-18 「봇 = 한 줄 대화」). A press shows
 * that session in Chat, opening it in the bot's home when the bot is asleep. Right-click for its menu. An amber count
 * says how many of its items wait on the person (grey: how many are open, none waiting); a press on it opens the bot's
 * items list beside the row.
 */
export function SidebarBotRow({ bot, sessionId, active, opening, revealed, onOpen, needsYou, openItems, itemsOpen, onItems, onSettings, onContextMenu, waking, onWakeDone, fontSize, problem }: SidebarBotRowProps): React.ReactElement {
    const rowRef = useRef<HTMLDivElement>(null)
    const [message, setMessage] = useState<string | null>(null)

    const closeWake = (note: string | null): void => {
        setMessage(note)
        onWakeDone()
        window.requestAnimationFrame(() => rowRef.current?.focus())
    }

    return (
        <div data-sidebar-bot={bot.name} data-state={sessionId ? 'awake' : 'asleep'}>
            <div
                ref={rowRef}
                role="button"
                tabIndex={0}
                data-sidebar-bot-row
                data-active={active ? 'true' : undefined}
                data-revealed={revealed ? 'true' : undefined}
                aria-current={active ? 'true' : undefined}
                aria-busy={opening || undefined}
                onClick={(event) => {
                    if (event.detail > 0 && document.activeElement === event.currentTarget) event.currentTarget.blur()
                    onOpen()
                }}
                onKeyDown={(event) => {
                    if (event.repeat || event.target !== event.currentTarget) return
                    if (event.key === 'Enter' || event.key === ' ') {
                        event.preventDefault()
                        onOpen()
                    }
                }}
                onContextMenu={onContextMenu}
                title={sessionId ? `${bot.name} — ${bot.home}` : `${bot.name} is asleep — click to talk (${bot.home})`}
                className={`group flex items-center gap-2 py-1.5 px-2 rounded cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-400 min-w-0 ${
                    active ? 'bg-white/10 text-white' : 'hover:bg-white/5'
                } ${revealed ? 'ring-1 ring-amber-300/60' : ''}`}
            >
                <Bot size={16} className={sessionId ? 'text-sky-300 shrink-0' : 'text-gray-500 shrink-0'} />
                <span className="font-medium truncate min-w-0 flex-1" style={{ fontSize: `${fontSize}px` }} data-sidebar-bot-name>{bot.name}</span>
                <BotState sessionId={sessionId} opening={opening} />
                <BotSettingsButton onPress={onSettings} />
                <BotItemsCount
                    rowRef={rowRef}
                    needsYou={needsYou}
                    openItems={openItems}
                    pressed={itemsOpen}
                    onPress={onItems}
                />
            </div>
            {waking && (
                <SidebarBotWakeForm
                    name={bot.name}
                    send={async (prompt) => {
                        setMessage(null)
                        return window.api.wakeBot(bot.name, prompt)
                    }}
                    onClose={closeWake}
                />
            )}
            {message && <p className="ml-6 text-[10.5px] text-gray-400" data-sidebar-bot-message>{message}</p>}
            {problem && <p className="ml-6 text-[10.5px] text-amber-300" role="alert" data-sidebar-bot-problem>{problem}</p>}
        </div>
    )
}
