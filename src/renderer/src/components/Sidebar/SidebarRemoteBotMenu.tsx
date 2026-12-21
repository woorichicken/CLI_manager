import React, { useEffect, useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { BookOpen, EyeOff, ListChecks, MessageSquare, Settings2, Sunrise, Undo2 } from 'lucide-react'
import type { BotMemoryView } from '../../../../shared/botMemoryTidy'
import type { RemoteBotHost, RemoteBotView } from '../../../../shared/remoteBots'
import { MENU_Z_INDEX } from '../../constants/styles'
import { tidiedWords } from '../../utils/bots'
import { requestBotsPage } from '../../utils/botsPageRequest'
import { useCloseOnOutside } from './ContextMenus'

const ROW = 'w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2 disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-gray-300'
const INFO = 'px-2.5 py-1 text-[11px] text-gray-500 truncate'
const MENU_WIDTH_PX = 232
const VIEWPORT_MARGIN_PX = 8

interface SidebarRemoteBotMenuProps {
    x: number
    y: number
    host: RemoteBotHost
    bot: RemoteBotView
    /** Its session as shown here (slice 3b), or null. */
    sessionId: string | null
    onClose: () => void
    onShowItems: () => void
    onWake: () => void
    /** The row's press: its session in Chat — opened on its Mac first when asleep there. */
    onGoToSession: () => void
    onRemoveFromSidebar: () => void
}

type MemoryRead = { state: 'reading' } | { state: 'read'; memory: BotMemoryView } | { state: 'failed'; why: string }

/**
 * A bot row of another Mac's (decision 0027, 2026-12-22): the menu this Mac's bot rows have, through that Mac's
 * Control API — Items…, Wake…, Bot settings…, Go to session, View memory… (read only), Undo last tidy-up and Remove
 * from Sidebar. Its memory summary is read there when the menu opens; what cannot be done is off, the reason in its tooltip.
 */
export function SidebarRemoteBotMenu({ x, y, host, bot, sessionId, onClose, onShowItems, onWake, onGoToSession, onRemoveFromSidebar }: SidebarRemoteBotMenuProps): React.ReactElement {
    const menuRef = useCloseOnOutside(onClose)
    const [memory, setMemory] = useState<MemoryRead>({ state: 'reading' })
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState<string | null>(null)
    const left = Math.max(VIEWPORT_MARGIN_PX, Math.min(x, window.innerWidth - MENU_WIDTH_PX - VIEWPORT_MARGIN_PX))
    const [top, setTop] = useState(y)
    useLayoutEffect(() => {
        const height = menuRef.current?.offsetHeight ?? 0
        const fits = y + height <= window.innerHeight - VIEWPORT_MARGIN_PX
        setTop(fits ? y : Math.max(VIEWPORT_MARGIN_PX, window.innerHeight - height - VIEWPORT_MARGIN_PX))
    })

    const readMemory = (): (() => void) => {
        let cancelled = false
        if (host.apiOff) {
            setMemory({ state: 'failed', why: host.problem ?? "This Mac's Control API is off." })
            return () => undefined
        }
        void window.api.remoteBotDetails(host.hostId, bot.name).then((read) => {
            if (cancelled) return
            setMemory(read.memory ? { state: 'read', memory: read.memory } : { state: 'failed', why: read.problems.memory ?? read.problems.details ?? `${host.hostName} did not answer.` })
        }).catch(() => { if (!cancelled) setMemory({ state: 'failed', why: `${host.hostName} did not answer.` }) })
        return () => { cancelled = true }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
    useEffect(readMemory, [host.hostId, bot.name])

    const elsewhere = !sessionId && bot.sessionId !== null
    const offline = host.apiOff ? host.problem ?? "This Mac's Control API is off (Settings › Agents)." : null
    const undoWhy = offline
        ?? (memory.state === 'reading'
            ? `Reading ${bot.name}'s memory on ${host.hostName}…`
            : memory.state === 'failed'
                ? memory.why
                : memory.memory.canUndo
                    ? `Put MEMORY.md on ${host.hostName} back as it was before the last tidy-up`
                    : memory.memory.changedSinceTidy
                        ? 'MEMORY.md changed after the last tidy-up — Undo would overwrite that edit.'
                        : memory.memory.tidiedAt === null ? 'Nothing to undo: it was never tidied.' : 'Nothing to undo.')
    const undo = async (): Promise<void> => {
        setBusy(true)
        const result = await window.api.undoRemoteBotMemoryTidy(host.hostId, bot.name)
        setBusy(false)
        setMessage(result.ok ? result.message ?? 'Undone.' : result.message)
        readMemory()
    }
    const goWhy = sessionId
        ? `${bot.name}'s session, in Chat`
        : elsewhere
            ? `Awake on ${host.hostName} — shows its session here`
            : `Asleep on ${host.hostName} — opens its session there and shows it here`

    return createPortal(
        <div
            ref={menuRef}
            data-sidebar-menu="remote-bot"
            data-sidebar-remote-bot-menu={`${host.hostId}/${bot.name}`}
            className="fixed bg-[#1e1e20] border border-white/10 rounded shadow-xl py-0.5 backdrop-blur-md"
            style={{ top, left, width: MENU_WIDTH_PX, zIndex: MENU_Z_INDEX }}
            onClick={(event) => event.stopPropagation()}
        >
            <div className={INFO}>on {host.hostName} · {bot.openItems} open · {bot.needsYou} needs you</div>
            <div className={INFO} data-sidebar-remote-bot-memory={memory.state} title={memory.state === 'failed' ? memory.why : undefined}>
                {memory.state === 'reading'
                    ? 'Memory: reading…'
                    : memory.state === 'read'
                        ? `Memory: ${memory.memory.lines} lines · ${tidiedWords(memory.memory.tidiedAt, Date.now())}`
                        : `Memory: ${memory.why}`}
            </div>
            <div className="border-t border-white/10 my-0.5" />
            <button type="button" className={ROW} data-sidebar-bot-show-items onClick={() => { onClose(); onShowItems() }} title={`What ${bot.name} is asked, is doing and has done on ${host.hostName}`}>
                <ListChecks size={12} className="text-gray-400 shrink-0" /> Items…
            </button>
            <span className="block" title={offline ?? `Give ${bot.name} one line of work on ${host.hostName}`}>
                <button type="button" className={ROW} data-sidebar-bot-wake disabled={offline !== null} onClick={() => { onWake(); onClose() }}>
                    <Sunrise size={12} className="text-gray-400 shrink-0" /> Wake…
                </button>
            </span>
            <button type="button" className={ROW} data-sidebar-bot-settings onClick={() => { requestBotsPage({ hostId: host.hostId, name: bot.name }); onClose() }} title={`${bot.name}'s notes, items and Autocron jobs on ${host.hostName}`}>
                <Settings2 size={12} className="text-gray-400 shrink-0" /> Bot settings…
            </button>
            <span className="block" title={offline ?? goWhy}>
                <button type="button" className={ROW} data-sidebar-bot-go disabled={offline !== null} onClick={() => { onClose(); onGoToSession() }}>
                    <MessageSquare size={12} className="text-gray-400 shrink-0" /> Go to session
                </button>
            </span>
            <button type="button" className={ROW} data-sidebar-bot-memory-view onClick={() => { requestBotsPage({ hostId: host.hostId, name: bot.name }, 'memory'); onClose() }} title={`MEMORY.md on ${host.hostName}, read only`}>
                <BookOpen size={12} className="text-gray-400 shrink-0" /> View memory…
            </button>
            <span className="block" title={undoWhy}>
                <button type="button" className={ROW} data-bot-memory-undo disabled={busy || offline !== null || memory.state !== 'read' || !memory.memory.canUndo} onClick={() => void undo()}>
                    <Undo2 size={12} className="text-gray-400 shrink-0" /> Undo last tidy-up
                </button>
            </span>
            <div className="border-t border-white/10 my-0.5" />
            <button
                type="button"
                className={ROW}
                data-sidebar-bot-remove
                onClick={() => { onRemoveFromSidebar(); onClose() }}
                title={`Hides this row only — ${bot.name} on ${host.hostName} is not touched. Show brings it back.`}
            >
                <EyeOff size={12} className="text-gray-400 shrink-0" /> Remove from Sidebar
            </button>
            {message && <p className="px-2.5 py-1 text-[11px] text-gray-400" data-bot-memory-message>{message}</p>}
        </div>,
        document.body
    )
}
