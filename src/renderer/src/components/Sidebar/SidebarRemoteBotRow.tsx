import React from 'react'
import { Bot } from 'lucide-react'
import type { RemoteBotHost, RemoteBotView } from '../../../../shared/remoteBots'
import { remoteBotKey } from '../../../../shared/remoteBots'
import { RemoteHostMark } from '../RemoteHostMark'
import { BotState } from './SidebarBotRow'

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
    fontSize: number
    problem?: string | null
}

/**
 * A bot that lives on another Mac (decision 0027, 2026-12-19): the same one row as this Mac's bots, with its host's
 * mark. A press shows its session in Chat — opened on its own Mac first when asleep there. Its menu, memory and items
 * are that Mac's: the row has no menu, and its waiting count only says how many.
 */
export function SidebarRemoteBotRow({ host, bot, sessionId, active, opening, revealed, onOpen, fontSize, problem }: SidebarRemoteBotRowProps): React.ReactElement {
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
                onContextMenu={(event) => event.preventDefault()}
                title={title}
                className={`group flex items-center gap-2 py-1.5 px-2 rounded cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-400 min-w-0 ${
                    active ? 'bg-white/10 text-white' : 'hover:bg-white/5'
                } ${revealed ? 'ring-1 ring-amber-300/60' : ''}`}
            >
                <Bot size={16} className={sessionId || elsewhere ? 'text-sky-300 shrink-0' : 'text-gray-500 shrink-0'} />
                <span className="font-medium truncate min-w-0 flex-1" style={{ fontSize: `${fontSize}px` }} data-sidebar-bot-name>{bot.name}</span>
                <RemoteHostMark host={host.host} sessionId={sessionId ?? undefined} />
                {elsewhere
                    ? <span data-sidebar-bot-elsewhere className={`w-2 h-2 rounded-full shrink-0 bg-sky-300/60 ${opening ? 'animate-pulse' : ''}`} title={opening ? 'Opening…' : `Awake on ${host.hostName}`} />
                    : <BotState sessionId={sessionId} opening={opening} />}
                {bot.needsYou > 0 && (
                    <span
                        data-sidebar-bot-needs={bot.needsYou}
                        title={`${bot.needsYou} waiting for you on ${host.hostName}`}
                        aria-label={`${bot.needsYou} waiting for you on ${host.hostName}`}
                        className="shrink-0 min-w-[18px] h-[16px] px-1 rounded-full bg-amber-400/20 text-[10px] leading-[16px] text-amber-300 text-center tabular-nums"
                    >
                        {bot.needsYou}
                    </span>
                )}
            </div>
            {problem && <p className="ml-6 text-[10.5px] text-amber-300" role="alert" data-sidebar-bot-problem>{problem}</p>}
        </div>
    )
}
