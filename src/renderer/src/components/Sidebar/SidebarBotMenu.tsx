import React, { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { EyeOff, FileText, FolderOpen, Plus, SquareArrowOutUpRight, Sunrise, Undo2 } from 'lucide-react'
import type { BotView } from '../../../../shared/bots'
import { MENU_Z_INDEX } from '../../constants/styles'
import { tidiedWords } from '../../utils/bots'
import { useCloseOnOutside } from './ContextMenus'

const ROW = 'w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2 disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-gray-300'
const INFO = 'px-2.5 py-1 text-[11px] text-gray-500 truncate'
const MENU_WIDTH_PX = 224
const VIEWPORT_MARGIN_PX = 8

interface SidebarBotMenuProps {
    x: number
    y: number
    bot: BotView
    openItems: number
    needsYou: number
    /** The bot's own session, when it has one: Go to session takes Wake…'s place. */
    sessionId: string | null
    onClose: () => void
    onWake: () => void
    onGoToSession: (sessionId: string) => void
    /** Reads the bots folder again after an undo. */
    onReload: () => void
    onRemoveFromSidebar: () => void
}

/**
 * A bot row's right-click menu in the sidebar's Bots section (decision 0027): two lines of what it holds, then
 * Wake… (or Go to session), a plain session in its home, its home in Finder, its MEMORY.md, Undo of its last memory
 * tidy-up, and Remove from Sidebar — the row only; its home folder and sessions are not touched.
 */
export function SidebarBotMenu({ x, y, bot, openItems, needsYou, sessionId, onClose, onWake, onGoToSession, onReload, onRemoveFromSidebar }: SidebarBotMenuProps): React.ReactElement {
    const menuRef = useCloseOnOutside(onClose)
    const [message, setMessage] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)
    const memory = bot.memory
    const left = Math.max(VIEWPORT_MARGIN_PX, Math.min(x, window.innerWidth - MENU_WIDTH_PX - VIEWPORT_MARGIN_PX))
    // the Bots section sits low in the sidebar: a menu that would run off the bottom opens upward from the press
    const [top, setTop] = useState(y)
    useLayoutEffect(() => {
        const height = menuRef.current?.offsetHeight ?? 0
        const fits = y + height <= window.innerHeight - VIEWPORT_MARGIN_PX
        setTop(fits ? y : Math.max(VIEWPORT_MARGIN_PX, window.innerHeight - height - VIEWPORT_MARGIN_PX))
    })

    const run = async (work: () => Promise<string | null>): Promise<void> => {
        setBusy(true)
        const failed = await work()
        setBusy(false)
        if (failed) setMessage(failed)
        else onClose()
    }

    const newSession = (): Promise<void> => run(async () => {
        const result = await window.api.openBotHomeSession(bot.name)
        return result.ok ? null : result.message
    })
    const openMemory = (): Promise<void> => run(async () => {
        const result = await window.api.openChatPath(`${bot.home}/MEMORY.md`)
        return result.success ? null : result.error ?? 'MEMORY.md could not be opened.'
    })
    const undo = async (): Promise<void> => {
        setBusy(true)
        const result = await window.api.undoBotMemoryTidy(bot.name)
        setBusy(false)
        setMessage(result.ok ? `Undone — ${result.lines} lines.` : result.message)
        onReload()
    }
    const undoWhy = !memory
        ? 'MEMORY.md could not be read (a link in the home?)'
        : memory.canUndo
            ? 'Put MEMORY.md back as it was before the last tidy-up'
            : memory.changedSinceTidy
                ? 'MEMORY.md changed after the last tidy-up — Undo would overwrite that edit.'
                : memory.tidiedAt === null
                    ? 'Nothing to undo: it was never tidied.'
                    : 'Nothing to undo.'

    return createPortal(
        <div
            ref={menuRef}
            data-sidebar-menu="bot"
            data-sidebar-bot-menu={bot.name}
            className="fixed bg-[#1e1e20] border border-white/10 rounded shadow-xl py-0.5 backdrop-blur-md"
            style={{ top, left, width: MENU_WIDTH_PX, zIndex: MENU_Z_INDEX }}
            onClick={(event) => event.stopPropagation()}
        >
            <div className={INFO} data-sidebar-bot-menu-items>{openItems} open · {needsYou} needs you</div>
            <div
                className={INFO}
                data-bot-memory={memory ? bot.name : 'unreadable'}
                data-bot-memory-summary
                title={memory ? `${bot.home}/MEMORY.md` : undefined}
            >
                {memory ? `Memory: ${memory.lines} lines · ${tidiedWords(memory.tidiedAt, Date.now())}` : 'Memory: not readable (a link in the home?)'}
            </div>
            {memory?.lastRefusal && (
                <div className={`${INFO} text-amber-300/80`} data-bot-memory-refused={memory.lastRefusal.code} title={memory.lastRefusal.message}>
                    Last draft refused: {memory.lastRefusal.message}
                </div>
            )}
            <div className="border-t border-white/10 my-0.5" />
            {sessionId ? (
                <button type="button" className={ROW} data-sidebar-bot-go onClick={() => { onGoToSession(sessionId); onClose() }}>
                    <SquareArrowOutUpRight size={12} className="text-gray-400 shrink-0" /> Go to session
                </button>
            ) : (
                <button type="button" className={ROW} data-sidebar-bot-wake onClick={() => { onWake(); onClose() }}>
                    <Sunrise size={12} className="text-gray-400 shrink-0" /> Wake…
                </button>
            )}
            <button type="button" className={ROW} data-sidebar-bot-new-session disabled={busy} onClick={() => void newSession()} title={`A plain session in ${bot.home}`}>
                <Plus size={12} className="text-gray-400 shrink-0" /> New session
            </button>
            <button type="button" className={ROW} data-sidebar-bot-home title={bot.home} onClick={() => { void window.api.revealInFinder(bot.home); onClose() }}>
                <FolderOpen size={12} className="text-gray-400 shrink-0" /> Home folder
            </button>
            <button type="button" className={ROW} data-sidebar-bot-memory-open disabled={busy} onClick={() => void openMemory()}>
                <FileText size={12} className="text-gray-400 shrink-0" /> Open MEMORY.md
            </button>
            <span className="block" title={undoWhy}>
                <button type="button" className={ROW} data-bot-memory-undo disabled={busy || !memory?.canUndo} onClick={() => void undo()}>
                    <Undo2 size={12} className="text-gray-400 shrink-0" /> Undo last tidy-up
                </button>
            </span>
            <div className="border-t border-white/10 my-0.5" />
            <button
                type="button"
                className={ROW}
                data-sidebar-bot-remove
                onClick={() => { onRemoveFromSidebar(); onClose() }}
                title="Hides this row only — its home folder and sessions stay. Show brings it back."
            >
                <EyeOff size={12} className="text-gray-400 shrink-0" /> Remove from Sidebar
            </button>
            {message && <p className="px-2.5 py-1 text-[11px] text-gray-400" data-bot-memory-message>{message}</p>}
        </div>,
        document.body
    )
}
