import React, { useRef, useState } from 'react'
import { ListTodo, Moon, Settings2 } from 'lucide-react'
import type { BotItemsPart } from '../../../../shared/botItems'
import { botTitle, type BotView } from '../../../../shared/bots'
import { useSessionScreenStatus } from '../../hooks/useSessionScreenStatus'
import { BotFace, botFaceTitle } from '../BotFace'
import { SidebarBotWakeForm } from './SidebarBotWakeForm'
import { forgetRefusal, refusedLately, useWakeDraft } from '../../utils/wakeDrafts'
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
    /** Of those, the ones not marked read. */
    unread: number
    /** Its open items, the questions among them (planned · working · waiting · needs_you). */
    openItems: number
    /** Its items list is open: opened at this part, or at none (the menu's Items…). */
    itemsOpen: BotItemsPart | boolean
    /** A count's press: the bot's items list opens beside the row, at that part. */
    onItems: (part: BotItemsPart, anchor: DOMRect, pressedAt: number | null) => void
    /** The bot's own screen (the menu's «Bot settings…»). */
    onSettings: () => void
    onContextMenu: (event: React.MouseEvent) => void
    /** Wake…'s one-line box under the row (from the right-click menu). */
    waking: boolean
    onWakeDone: () => void
    fontSize: number
    onWoken?: () => void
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

/** Whether closing something under this row may bring the keys back to it: not from someone typing elsewhere. */
export function keysAreHere(row: HTMLElement | null): boolean {
    const at = document.activeElement
    return !at || at === document.body || Boolean(row?.parentElement?.contains(at))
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
 * The two counts on a bot's row: amber what it asks the person, grey with a list mark what it has to do (9d5a3314: one number that was
 * either read as questions only). Questions without a to-do still show the 0; a bot with neither has no count. A press
 * opens the bot's items list beside the row, at that part (decision 0027); the row's own press still talks to the bot.
 * The amber one counts what was not marked read; with all of them read it stays, grey, with how many there are.
 */
export function BotItemsCount({ rowRef, needsYou, unread, openItems, pressed, onPress, where }: {
    rowRef: React.RefObject<HTMLDivElement | null>
    needsYou: number
    unread: number
    openItems: number
    pressed: BotItemsPart | boolean
    /** `pressedAt`: when the pointer went down on it (Date.now), null from the keyboard. */
    onPress: (part: BotItemsPart, anchor: DOMRect, pressedAt: number | null) => void
    /** «on Mini» for a bot on another Mac. */
    where?: string
}): React.ReactElement | null {
    const pressedAt = useRef<number | null>(null)
    const todo = Math.max(0, openItems - needsYou)
    if (needsYou <= 0 && todo <= 0) return null
    const at = where ? ` ${where}` : ''
    const count = (part: BotItemsPart, n: number, label: string, look: string, icon?: React.ReactNode): React.ReactElement => (
        <button
            type="button"
            data-sidebar-bot-needs={part === 'needs-you' ? n : undefined}
            data-sidebar-bot-todo={part === 'up-next' ? n : undefined}
            data-sidebar-bot-items-button={part}
            aria-expanded={pressed === part}
            aria-haspopup="dialog"
            onPointerDown={() => { pressedAt.current = Date.now() }}
            onClick={(event) => {
                event.stopPropagation()
                const row = rowRef.current ?? event.currentTarget
                onPress(part, row.getBoundingClientRect(), event.detail > 0 ? pressedAt.current : null)
                pressedAt.current = null
            }}
            onKeyDown={(event) => event.stopPropagation()}
            title={label}
            aria-label={label}
            className={`inline-flex items-center justify-center gap-[3px] min-w-[18px] h-[16px] px-[5px] rounded-full text-ds-meta leading-[16px] tabular-nums ${look} ${pressed === part ? 'ring-1 ring-white/40' : ''}`}
        >
            {icon}
            {n}
        </button>
    )
    return (
        <span className="shrink-0 inline-flex items-center gap-1">
            {needsYou > 0 && (unread > 0
                ? count('needs-you', unread, `${unread} waiting for you${at}${needsYou > unread ? ` · ${needsYou - unread} more read` : ''} — show items`, 'bg-amber-400/20 text-amber-300 hover:bg-amber-400/35')
                : count('needs-you', needsYou, `${needsYou} read, not answered${at} — show items`, 'bg-white/10 text-gray-300 hover:bg-white/20 hover:text-gray-100'))}
            {count('up-next', todo, `${todo} to do${at} — show items`, todo > 0 ? 'bg-white/10 text-gray-300 hover:bg-white/20 hover:text-gray-100' : 'bg-white/5 text-gray-500 hover:bg-white/15 hover:text-gray-300', <ListTodo size={10} aria-hidden="true" />)}
        </span>
    )
}

/**
 * One bot in the sidebar's Bots section: a single row that is its session (2026-12-18 「봇 = 한 줄 대화」). A press shows
 * that session in Chat, opening it in the bot's home when the bot is asleep. Right-click for its menu. Its counts say
 * what it asks and what it has to do; a press on one opens the bot's items list beside the row.
 */
export function SidebarBotRow({ bot, sessionId, active, opening, revealed, onOpen, needsYou, unread, openItems, itemsOpen, onItems, onSettings, onContextMenu, waking, onWakeDone, fontSize, onWoken }: SidebarBotRowProps): React.ReactElement {
    const rowRef = useRef<HTMLDivElement>(null)
    const [note, setNote] = useState<string | null>(null)
    const { message } = useWakeDraft(bot.name).status
    const isRefused = refusedLately(message) && !waking

    const closeWake = (): void => {
        forgetRefusal(bot.name)
        onWakeDone()
        if (keysAreHere(rowRef.current)) window.requestAnimationFrame(() => rowRef.current?.focus())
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
                title={sessionId ? `${botFaceTitle(bot)} — ${bot.home}` : `${botFaceTitle(bot)} is asleep — click to talk (${bot.home})`}
                className={`group flex items-center gap-2 py-1.5 px-2 rounded cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-400 min-w-0 ${
                    active ? 'bg-white/10 text-white' : 'hover:bg-white/5'
                } ${revealed ? 'ring-1 ring-amber-300/60' : ''}`}
            >
                <BotFace bot={{ ...bot, hostId: null }} size={16} moves awake={sessionId !== null} />
                <span className="font-medium truncate min-w-0 flex-1" style={{ fontSize: `${fontSize}px` }} data-sidebar-bot-name>{botTitle(bot)}</span>
                <BotState sessionId={sessionId} opening={opening} />
                <BotSettingsButton onPress={onSettings} />
                <BotItemsCount
                    rowRef={rowRef}
                    needsYou={needsYou}
                    unread={unread}
                    openItems={openItems}
                    pressed={itemsOpen}
                    onPress={onItems}
                />
            </div>
            {waking && (
                <SidebarBotWakeForm
                    botKey={bot.name}
                    name={bot.name}
                    send={async (prompt) => {
                        setNote(null)
                        const result = await window.api.wakeBot(bot.name, prompt)
                        if (result.ok) {
                            onWoken?.()
                            setNote(result.note ?? null)
                        }
                        return result
                    }}
                    onClose={closeWake}
                />
            )}
            {isRefused
                ? <p className="ml-6 text-ds-meta text-amber-300" role="alert" data-sidebar-bot-message>{message!.text}</p>
                : note && <p className="ml-6 text-ds-meta text-gray-400" data-sidebar-bot-message>{note}</p>}
        </div>
    )
}
