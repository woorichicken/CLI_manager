import React, { useRef, useState } from 'react'
import { botTitle } from '../../../../shared/bots'
import type { RemoteBotHost, RemoteBotView } from '../../../../shared/remoteBots'
import { remoteBotKey } from '../../../../shared/remoteBots'
import type { BotItemsPart } from '../../../../shared/botItems'
import { useRemoteBotConnection } from '../../hooks/useRemoteBotConnection'
import { BotFace, botFaceTitle } from '../BotFace'
import { RemoteHostMark } from '../RemoteHostMark'
import { BotItemsCount, BotSettingsButton, BotState, keysAreHere } from './SidebarBotRow'
import { SidebarBotWakeForm } from './SidebarBotWakeForm'
import { useWakeDraft, type BotMessage } from '../../utils/wakeDrafts'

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
    /** Its items list (that Mac's checklists) is open: opened at this part, or at none (the menu's Items…). */
    itemsOpen: BotItemsPart | boolean
    onItems: (part: BotItemsPart, anchor: DOMRect, pressedAt: number | null) => void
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
 * are that Mac's, reached through its Control API (2026-12-22: the row had no menu); its counts open the bot's items
 * list, read from that Mac and answered there.
 */
export function SidebarRemoteBotRow({ host, bot, sessionId, active, opening, revealed, onOpen, itemsOpen, onItems, onSettings, fontSize, problem, onContextMenu, waking, onWakeDone }: SidebarRemoteBotRowProps): React.ReactElement {
    const rowRef = useRef<HTMLDivElement>(null)
    const [message, setMessage] = useState<BotMessage | null>(null)
    // a line that did not go may have gone since, from the bot's own screen
    const stillBad = useWakeDraft(remoteBotKey(host.hostId, bot.name)).status.message?.text === message?.text
    const connection = useRemoteBotConnection(host, sessionId)
    const elsewhere = !sessionId && bot.sessionId !== null
    const state = sessionId ? 'awake' : elsewhere ? 'elsewhere' : bot.copy ? 'unknown' : 'asleep'
    const named = botFaceTitle(bot)
    const shown = botFaceTitle({ ...bot, hostName: host.hostName })
    const title = sessionId
        ? shown
        : elsewhere
            ? `${named} is awake on ${host.hostName} — click to talk`
            : bot.copy
                ? `${named} on ${host.hostName}, which can't be read now — its notes here are a copy (Bot settings)`
                : `${named} is asleep on ${host.hostName} — click to talk`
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
                className={`group flex items-center gap-1.5 py-1.5 px-2 rounded cursor-pointer transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-blue-400 min-w-0 ${
                    active ? 'bg-white/10 text-white' : 'hover:bg-white/5'
                } ${revealed ? 'ring-1 ring-amber-300/60' : ''}`}
            >
                <span className="mr-0.5 shrink-0 flex"><BotFace bot={{ ...bot, hostId: host.hostId }} size={16} moves awake={Boolean(sessionId) || elsewhere} /></span>
                <span className="font-medium truncate min-w-0 flex-auto" style={{ fontSize: `${fontSize}px` }} data-sidebar-bot-name>{botTitle(bot)}</span>
                <RemoteHostMark host={host.host} label={host.hostName} connection={connection} yields />
                {elsewhere
                    ? <span data-sidebar-bot-elsewhere className={`w-2 h-2 rounded-full shrink-0 bg-sky-300/60 ${opening ? 'animate-pulse' : ''}`} title={opening ? 'Opening…' : `Awake on ${host.hostName}`} />
                    : (!bot.copy || opening) && <BotState sessionId={sessionId} opening={opening} />}
                <BotSettingsButton onPress={onSettings} />
                <BotItemsCount rowRef={rowRef} needsYou={bot.needsYou} openItems={bot.openItems} pressed={itemsOpen} onPress={onItems} where={`on ${host.hostName}`} />
            </div>
            {waking && (
                <SidebarBotWakeForm
                    botKey={remoteBotKey(host.hostId, bot.name)}
                    name={bot.name}
                    where={`on ${host.hostName}`}
                    send={async (prompt) => {
                        setMessage(null)
                        const result = await window.api.wakeRemoteBot(host.hostId, bot.name, prompt)
                        if (result.message) setMessage({ text: result.message, bad: !result.ok })
                        return result.ok ? { ok: true } : result
                    }}
                    onClose={() => {
                        setMessage((last) => (last?.bad ? null : last))
                        onWakeDone()
                        if (keysAreHere(rowRef.current)) window.requestAnimationFrame(() => rowRef.current?.focus())
                    }}
                />
            )}
            {message && (!message.bad || (stillBad && !waking)) && <p className="ml-6 text-[10.5px] text-gray-400" data-sidebar-bot-message>{message.text}</p>}
            {problem && <p className="ml-6 text-[10.5px] text-amber-300" role="alert" data-sidebar-bot-problem>{problem}</p>}
        </div>
    )
}
