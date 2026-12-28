import React, { useLayoutEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { EyeOff, FileText, FolderOpen, ListChecks, Power, Settings2, Sunrise, Undo2 } from 'lucide-react'
import type { BotView } from '../../../../shared/bots'
import { MENU_Z_INDEX } from '../../constants/styles'
import { tidiedWords } from '../../utils/bots'
import { requestBotsPage } from '../../utils/botsPageRequest'
import { useCloseOnOutside } from './ContextMenus'

const ROW = 'w-full text-left px-2.5 py-1.5 text-ds-control text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2 disabled:opacity-40 disabled:hover:bg-transparent disabled:hover:text-gray-300'
const INFO = 'px-2.5 py-1 text-ds-meta text-gray-500 truncate'
const MENU_WIDTH_PX = 224
const VIEWPORT_MARGIN_PX = 8

interface SidebarBotMenuProps {
    x: number
    y: number
    bot: BotView
    openItems: number
    needsYou: number
    /** The bot's own session, when it has one: End session is offered. */
    sessionId: string | null
    /** Plain sessions in its home, made before a bot was one session: drawn nowhere in the folders, so the menu says where. */
    otherSessions: number
    onClose: () => void
    onWake: () => void
    /** The bot's items list beside its row — reached here too when nothing is open (only done items). */
    onShowItems: () => void
    /** Closes its session the sidebar's Delete way; its conversation stays in the home for the next press. */
    onEndSession: () => void
    /** Reads the bots folder again after an undo. */
    onReload: () => void
    onRemoveFromSidebar: () => void
}

/**
 * A bot row's right-click menu in the sidebar's Bots section (decision 0027): lines of what it holds, then Wake… (a
 * line of work), Bot settings… (the Bots tab on it), End session while it is awake, its home in Finder, its MEMORY.md, Undo of its last memory tidy-up, and
 * Remove from Sidebar — the row only; its home folder and sessions are not touched. Talking to it is the row's press.
 */
export function SidebarBotMenu({ x, y, bot, openItems, needsYou, sessionId, otherSessions, onClose, onWake, onShowItems, onEndSession, onReload, onRemoveFromSidebar }: SidebarBotMenuProps): React.ReactElement {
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
            className="fixed bg-ds-surface border border-white/10 rounded shadow-xl py-0.5 backdrop-blur-md"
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
            {otherSessions > 0 && (
                <div className={INFO} data-sidebar-bot-other-sessions={otherSessions} title={`Sessions in ${bot.home} that are not ${bot.name}'s own`}>
                    {otherSessions} other {otherSessions === 1 ? 'session' : 'sessions'} in this home — see All sessions
                </div>
            )}
            <div className="border-t border-white/10 my-0.5" />
            <button type="button" className={ROW} data-sidebar-bot-show-items onClick={() => { onClose(); onShowItems() }} title={`What ${bot.name} is asked, is doing and has done`}>
                <ListChecks size={12} className="text-gray-400 shrink-0" /> Items…
            </button>
            <button type="button" className={ROW} data-sidebar-bot-wake onClick={() => { onWake(); onClose() }} title={`Give ${bot.name} one line of work`}>
                <Sunrise size={12} className="text-gray-400 shrink-0" /> Wake…
            </button>
            <button type="button" className={ROW} data-sidebar-bot-settings onClick={() => { requestBotsPage({ name: bot.name }); onClose() }} title={`${bot.name}'s notes, items and Autocron jobs, in the Bots tab`}>
                <Settings2 size={12} className="text-gray-400 shrink-0" /> Bot settings…
            </button>
            {sessionId && (
                <button
                    type="button"
                    className={ROW}
                    data-sidebar-bot-end
                    onClick={() => { onEndSession(); onClose() }}
                    title="Close its session — the conversation stays in its home, and the next press resumes it"
                >
                    <Power size={12} className="text-gray-400 shrink-0" /> End session
                </button>
            )}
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
            {message && <p className="px-2.5 py-1 text-ds-meta text-gray-400" data-bot-memory-message>{message}</p>}
        </div>,
        document.body
    )
}
