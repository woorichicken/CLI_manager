import { useEffect, useState } from 'react'
import type { BotView } from '../../../../shared/bots'

/** The «Bot» field of an Autocron job that wakes a bot: the bots in the bots folder, or how to make one. */
export function AutocronBotField({ value, onChange, task, onTask, label, field, elsewhere, unread }: {
    value: string
    onChange: (name: string) => void
    task: 'prompt' | 'tidy'
    onTask: (task: 'prompt' | 'tidy') => void
    label: string
    field: string
    /** Another Mac's bots by name (null while they are read): the job is made there. */
    elsewhere?: string[] | null
    /** That Mac did not say which bots it has. */
    unread?: string
}) {
    const [own, setBots] = useState<BotView[] | null>(null)
    const bots: Array<Pick<BotView, 'name'> & { sessionId?: string | null }> | null = elsewhere === undefined ? own : elsewhere?.map((name) => ({ name })) ?? null
    const [root, setRoot] = useState('')

    useEffect(() => {
        if (elsewhere !== undefined) {
            // one that is chosen and not listed there stays: the person says who is woken instead
            if (elsewhere?.length && !value) onChange(elsewhere[0])
            return undefined
        }
        let alive = true
        void window.api.listBots().then((result) => {
            if (!alive) return
            setBots(result.bots)
            setRoot(result.root)
            if (!value && result.bots[0]) onChange(result.bots[0].name)
        })
        return () => {
            alive = false
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [elsewhere])

    return (
        <div>
            <span className={label}>Bot</span>
            {unread && !value ? (
                <p className="text-xs text-amber-300" data-testid="autocron-bots-unread">{unread}</p>
            ) : bots !== null && bots.length === 0 && !value ? (
                <p className="text-xs text-gray-500" data-testid="autocron-no-bots">
                    No bots yet — a bot is a folder with a SOUL.md in {root || 'the bots folder'} (<code>clim bot new &lt;name&gt;</code>).
                </p>
            ) : (
                <select className={field} value={value} onChange={(e) => onChange(e.target.value)} data-testid="autocron-bot">
                    {value && !bots?.some((b) => b.name === value) && <option value={value}>{value}{elsewhere ? ' — not in that Mac\'s bots folder' : ''}</option>}
                    {bots?.map((b) => (
                        <option key={b.name} value={b.name}>{b.name}{b.sessionId ? ' · has a session' : ''}</option>
                    ))}
                </select>
            )}
            <p className="mt-1 text-[11px] text-gray-500">Typed into the bot&apos;s session, or a session opens in its home — it stays open and listed.</p>
            <span className={`${label} mt-3`}>Task</span>
            <select className={field} value={task} onChange={(e) => onTask(e.target.value === 'tidy' ? 'tidy' : 'prompt')} data-testid="autocron-bot-task">
                <option value="prompt">Send a prompt</option>
                <option value="tidy">Tidy memory</option>
            </select>
            {task === 'tidy' && (
                <p className="mt-1 text-[11px] text-gray-500" data-testid="autocron-tidy-note">
                    The bot writes a draft of its MEMORY.md; CLI Manager checks it and writes it. Lines without a date are never touched, and a bot's right-click menu in the sidebar can undo the last tidy-up.
                </p>
            )}
        </div>
    )
}
