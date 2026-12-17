import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { BotMessageSquare, ChevronRight } from 'lucide-react'
import type { BotView } from '../../../../shared/bots'
import { MENU_Z_INDEX } from '../../constants/styles'
import { SUBMENU_ATTRIBUTE } from './SessionLabelMenuItems'

const ROW = 'w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2'
const SUBMENU_WIDTH = 176
const SUBMENU_MARGIN = 8

/**
 * The session menu's `Bot ▸` row (decision 0027): marks the session as one bot's session, or clears it.
 * The list and the session's current bot come from the bots folder (a bot's `sessionId`), so the menu needs
 * nothing from its caller but the session id. A bot that has another session is refused by main and says so.
 */
export function SessionBotMenuItem({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
    const rowRef = useRef<HTMLButtonElement>(null)
    const subRef = useRef<HTMLDivElement>(null)
    const [subOpen, setSubOpen] = useState(false)
    const [subPos, setSubPos] = useState<{ left: number; top: number } | null>(null)
    const [bots, setBots] = useState<BotView[] | null>(null)
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        let alive = true
        void window.api.listBots().then((result) => {
            if (alive) setBots(result.bots)
        })
        return () => {
            alive = false
        }
    }, [])

    useLayoutEffect(() => {
        if (!subOpen || !rowRef.current) return
        const row = rowRef.current.getBoundingClientRect()
        const menu = rowRef.current.closest('[data-sidebar-menu]')?.getBoundingClientRect() ?? row
        const width = subRef.current?.offsetWidth ?? SUBMENU_WIDTH
        const height = subRef.current?.offsetHeight ?? 160
        const right = menu.right + 2
        const left = right + width + SUBMENU_MARGIN > window.innerWidth ? Math.max(SUBMENU_MARGIN, menu.left - width - 2) : right
        const top = Math.max(SUBMENU_MARGIN, Math.min(row.top - 4, window.innerHeight - height - SUBMENU_MARGIN))
        setSubPos({ left, top })
    }, [subOpen, bots])

    useLayoutEffect(() => {
        const menu = rowRef.current?.closest('[data-sidebar-menu]')
        if (!subOpen || !menu) return
        const onOver = (e: Event): void => {
            if (!rowRef.current?.contains(e.target as Node)) setSubOpen(false)
        }
        menu.addEventListener('mouseover', onOver)
        return () => menu.removeEventListener('mouseover', onOver)
    }, [subOpen])

    const current = bots?.find((b) => b.sessionId === sessionId)?.name ?? null

    const choose = async (name: string | null): Promise<void> => {
        const result = await window.api.setSessionBot(sessionId, name)
        if (result.ok) onClose()
        else setError(result.message)
    }

    return (
        <>
            <button
                ref={rowRef}
                data-testid="session-menu-bot"
                aria-haspopup="menu"
                aria-expanded={subOpen}
                className={`${ROW} ${subOpen ? 'bg-white/10 text-white' : ''}`}
                onMouseEnter={() => setSubOpen(true)}
                onClick={() => setSubOpen(true)}
                title="Make this session a bot's session — a bot has one"
            >
                <BotMessageSquare size={12} className={current ? 'text-violet-400 shrink-0' : 'text-gray-400 shrink-0'} />
                <span className="flex-1 truncate">Bot</span>
                <span className="text-[10px] text-gray-500 truncate max-w-[80px]">{current ?? 'None'}</span>
                <ChevronRight size={10} className="text-gray-500 shrink-0" />
            </button>
            {subOpen && createPortal(
                <div
                    ref={subRef}
                    role="menu"
                    {...{ [SUBMENU_ATTRIBUTE]: sessionId }}
                    data-testid="session-menu-bot-submenu"
                    className="fixed bg-[#1e1e20] border border-white/10 rounded shadow-xl py-0.5"
                    style={{ zIndex: MENU_Z_INDEX + 1, width: SUBMENU_WIDTH, left: subPos?.left ?? -9999, top: subPos?.top ?? -9999 }}
                    onClick={e => e.stopPropagation()}
                >
                    {bots === null && <div className="px-2.5 py-1.5 text-xs text-gray-500">Loading…</div>}
                    {bots?.length === 0 && <div className="px-2.5 py-1.5 text-xs text-gray-500">No bots yet</div>}
                    {bots?.map((bot) => {
                        const elsewhere = bot.sessionId !== null && bot.sessionId !== sessionId
                        return (
                            <button
                                key={bot.name}
                                role="menuitemradio"
                                aria-checked={current === bot.name}
                                data-bot-option={bot.name}
                                className={`${ROW} ${current === bot.name ? 'bg-white/10 text-white' : ''}`}
                                onClick={() => void choose(bot.name)}
                                title={elsewhere ? `${bot.name} already has a session` : bot.home}
                            >
                                <span className="flex-1 truncate">{bot.name}</span>
                                {elsewhere && <span className="text-[10px] text-gray-500">in use</span>}
                                {current === bot.name && <span aria-hidden>✓</span>}
                            </button>
                        )
                    })}
                    <div className="border-t border-white/10 my-0.5" />
                    <button
                        role="menuitemradio"
                        aria-checked={!current}
                        data-bot-option="none"
                        className={`${ROW} ${!current ? 'text-white' : ''}`}
                        onClick={() => void choose(null)}
                    >
                        <span className="flex-1">None</span>
                        {!current && <span aria-hidden>✓</span>}
                    </button>
                    {error && <div className="px-2.5 py-1.5 text-[11px] text-red-300 break-words" data-testid="session-menu-bot-error">{error}</div>}
                </div>,
                document.body
            )}
        </>
    )
}
