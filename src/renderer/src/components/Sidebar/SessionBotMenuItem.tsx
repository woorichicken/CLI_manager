import { useEffect, useState } from 'react'
import { BotOff } from 'lucide-react'

const ROW = 'w-full text-left px-2.5 py-1.5 text-xs text-gray-300 hover:bg-white/10 hover:text-white transition-colors flex items-center gap-2'

/**
 * The session menu's «Clear bot» (decision 0027): only on a session that is a bot's — it takes the mark off and leaves
 * the session. No session is made a bot's here: a bot has one session, opened from its row in its home (2026-12-18).
 * Read from the saved session's mark — one marked outside the bot's home (an old mark, no row's) clears the same way.
 */
export function SessionBotMenuItem({ sessionId, onClose }: { sessionId: string; onClose: () => void }) {
    const [bot, setBot] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)

    useEffect(() => {
        let alive = true
        void window.api.getWorkspaces().then((workspaces) => {
            if (alive) setBot(workspaces.flatMap((workspace) => workspace.sessions ?? []).find((session) => session.id === sessionId)?.bot ?? null)
        })
        return () => {
            alive = false
        }
    }, [sessionId])

    if (!bot) return null
    const clear = async (): Promise<void> => {
        const result = await window.api.clearSessionBot(sessionId)
        if (result.ok) onClose()
        else setError(result.message)
    }
    return (
        <>
            <button
                type="button"
                data-testid="session-menu-bot-clear"
                className={ROW}
                onClick={() => void clear()}
                title={`Take the ${bot} mark off this session — the session stays. ${bot}'s next session opens from its row.`}
            >
                <BotOff size={12} className="text-gray-400 shrink-0" />
                <span className="flex-1 truncate">Clear bot</span>
                <span className="text-[10px] text-gray-500 truncate max-w-[80px]">{bot}</span>
            </button>
            {error && <div className="px-2.5 py-1.5 text-[11px] text-red-300 break-words" data-testid="session-menu-bot-error">{error}</div>}
        </>
    )
}
