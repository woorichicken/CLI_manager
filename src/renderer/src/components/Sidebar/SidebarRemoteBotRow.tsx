import React, { useRef, useState } from 'react'
import { Bot } from 'lucide-react'
import type { RemoteBotHost, RemoteBotView } from '../../../../shared/remoteBots'
import { remoteBotKey } from '../../../../shared/remoteBots'
import { useRemoteBotConnection } from '../../hooks/useRemoteBotConnection'
import { RemoteHostMark } from '../RemoteHostMark'
import { BotItemsCount, BotSettingsButton, BotState } from './SidebarBotRow'
import { SidebarBotWakeForm } from './SidebarBotWakeForm'

interface SidebarRemoteBotRowProps {
    host: RemoteBotHost
    bot: RemoteBotView
    /** Its session, when slice 3b shows it here; null asleep, or awake there but not shown here yet. */
    sessionId: string | null
    active: boolean
    opening: boolean
    /** Marked for a moment: Go to Folder brought the row into view. */
    revealed: boolean
    onOpen: () => void
    /** Its items list (that Mac's checklists) is open: the count is drawn pressed. */
    itemsOpen: boolean
    onItems: (anchor: DOMRect, pressedAt: number | null) => void
    /** The bot's own screen (the menu's «Bot settings…»). */
    onSettings: () => void
    fontSize: number
    problem?: string | null
    /** Right-click: the bot menu, through that Mac's Control API (SidebarRemoteBotMenu). */
    onContextMenu: (event: React.MouseEvent) => void
    /** Wake…'s one-line box under the row (from the right-click menu). */
    waking: boolean
    onWakeDone: () => void
}

/**
 * A bot that lives on another Mac (decision 0027, 2026-12-19): the same one row as this Mac's bots, with its host's
 * mark. A press shows its session in Chat — opened on its own Mac first when asleep there. Its menu, memory and items
 * are that Mac's, reached through its Control API (2026-12-22: the row had no menu); its count opens the bot's items
 * list, read from that Mac and answered there.
 */
export function SidebarRemoteBotRow({ host, bot, sessionId, active, opening, revealed, onOpen, itemsOpen, onItems, onSettings, fontSize, problem, onContextMenu, waking, onWakeDone }: SidebarRemoteBotRowProps): React.ReactElement {
    const rowRef = useRef<HTMLDivElement>(null)
    const [message, setMessage] = useState<string | null>(null)
    const connection = useRemoteBotConnection(host, sessionId)
    const elsewhere = !sessionId && bot.sessionId !== null
    const state = sessionId ? 'awake' : elsewhere ? 'elsewhere' : 'asleep'
    const title = sessionId
        ? `${bot.name} on ${host.hostName}`
        : elsewhere
            ? `${bot.name} is awake on ${host.hostName} — click to talk`
            : `${bot.name} is asleep on ${host.hostName} — click to talk`
    return (
        <div data-sidebar-remote-bot={remoteBotKey(host.hostId, bot.name)} data-sidebar-bot-host={host.host} data-state={state}>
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
                title={title}
                className={`group flex items-center gap-2 py-1.5 px-2 rounded cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-400 min-w-0 ${
                    active ? 'bg-white/10 text-white' : 'hover:bg-white/5'
                } ${revealed ? 'ring-1 ring-amber-300/60' : ''}`}
            >
                <Bot size={16} className={sessionId || elsewhere ? 'text-sky-300 shrink-0' : 'text-gray-500 shrink-0'} />
                <span className="font-medium truncate min-w-0 flex-auto" style={{ fontSize: `${fontSize}px` }} data-sidebar-bot-name>{bot.name}</span>
                <span className="flex min-w-[18px] shrink-0 overflow-hidden rounded group-hover:shrink-[1000] group-focus-within:shrink-[1000]">
                    <RemoteHostMark host={host.host} label={host.hostName} connection={connection} />
                </span>
                {elsewhere
                    ? <span data-sidebar-bot-elsewhere className={`w-2 h-2 rounded-full shrink-0 bg-sky-300/60 ${opening ? 'animate-pulse' : ''}`} title={opening ? 'Opening…' : `Awake on ${host.hostName}`} />
                    : <BotState sessionId={sessionId} opening={opening} />}
                <BotSettingsButton onPress={onSettings} />
                <BotItemsCount rowRef={rowRef} needsYou={bot.needsYou} openItems={bot.openItems} pressed={itemsOpen} onPress={onItems} where={`on ${host.hostName}`} />
            </div>
            {waking && (
                <SidebarBotWakeForm
                    name={bot.name}
                    where={`on ${host.hostName}`}
                    send={async (prompt) => {
                        setMessage(null)
                        const result = await window.api.wakeRemoteBot(host.hostId, bot.name, prompt)
                        return result.ok ? { ok: true, note: result.message } : result
                    }}
                    onClose={(note) => {
                        setMessage(note)
                        onWakeDone()
                        window.requestAnimationFrame(() => rowRef.current?.focus())
                    }}
                />
            )}
            {message && <p className="ml-6 text-[10.5px] text-gray-400" data-sidebar-bot-message>{message}</p>}
            {problem && <p className="ml-6 text-[10.5px] text-amber-300" role="alert" data-sidebar-bot-problem>{problem}</p>}
        </div>
    )
}
