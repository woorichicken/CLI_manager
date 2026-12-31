import React, { useEffect, useState } from 'react'
import type { ChecklistAssignee } from '../../../../shared/types'
import { assigneeKey, isBotName } from '../../../../shared/bots'
import type { ChecklistOpResult } from '../../utils/checklistOps'

export const assignDrafts = new Map<string, { botName: string; session: string }>()

interface ItemAssignFormProps {
    draftKey: string
    onAssign: (assignee: string | null) => Promise<ChecklistOpResult>
    current?: ChecklistAssignee
    sessionNames: Map<string, string>
    here?: boolean
    onDone: () => void
}

const BOT_PREFIX = 'bot:'
const BOTS_NAMED = 5

const readBotNames = async (): Promise<string[]> => (await window.api.listBots()).bots.map((bot) => bot.name)

function unknownBotWords(name: string, known: readonly string[]): string {
    const named = known.slice(0, BOTS_NAMED).join(', ')
    const others = known.length > BOTS_NAMED ? ` and ${known.length - BOTS_NAMED} more` : ''
    return `No bot named “${name}” on this Mac${named ? ` — it has ${named}${others}` : ''}.`
}

/**
 * Assign…: a bot by name or one of the open sessions, or nobody. The same checks as the Control API
 * run in main; a refusal shows under the form.
 */
export function ItemAssignForm({ draftKey, onAssign, current, sessionNames, here = false, onDone }: ItemAssignFormProps) {
    const [botName, setBotName] = useState(assignDrafts.get(draftKey)?.botName ?? (current?.kind === 'bot' ? current.name : ''))
    const [session, setSession] = useState(assignDrafts.get(draftKey)?.session ?? (current?.kind === 'session' ? current.id : ''))
    const [error, setError] = useState<string | null>(null)
    const botTyped = botName.trim() !== ''
    const botValid = !botTyped || isBotName(botName.trim())
    const askedBot = here && botTyped && botValid ? botName.trim() : null
    const [noSuchBot, setNoSuchBot] = useState<{ name: string; words: string } | null>(null)
    useEffect(() => {
        if (askedBot === null) return
        let alive = true
        readBotNames()
            .then((names) => (names.includes(askedBot) ? null : { name: askedBot, words: unknownBotWords(askedBot, names) }), () => null)
            .then((answer) => { if (alive) setNoSuchBot(answer) })
        return () => { alive = false }
    }, [askedBot])

    const keep = (change: { botName?: string; session?: string }): void => void assignDrafts.set(draftKey, { botName, session, ...change })

    const save = async (assignee: string | null): Promise<void> => {
        if (current && assignee === assigneeKey(current)) return onDone()
        const result = await onAssign(assignee)
        if (result.ok) onDone()
        else setError(result.message)
    }

    const submit = (e: React.FormEvent): void => {
        e.preventDefault()
        if (botTyped) {
            if (botValid) void save(BOT_PREFIX + botName.trim())
            return
        }
        if (session) void save(`session:${session}`)
    }

    return (
        <form data-testid="checklist-item-assign" onSubmit={submit} onKeyDown={(e) => {
            e.stopPropagation()
            if (e.key === 'Escape') onDone()
        }} className="mt-1 flex flex-col gap-1 rounded bg-white/5 px-2 py-1.5 text-[11px]">
            <label className="flex items-center gap-1.5">
                <span className="w-12 shrink-0 text-gray-500">Bot</span>
                <input
                    data-testid="checklist-item-assign-bot"
                    autoFocus
                    value={botName}
                    onChange={(e) => {
                        setBotName(e.target.value)
                        keep({ botName: e.target.value })
                        setError(null)
                    }}
                    placeholder="release-bot"
                    spellCheck={false}
                    className={`flex-1 min-w-0 rounded bg-black/30 px-1 h-5 outline-none ${botValid ? 'text-gray-200' : 'text-red-300'}`}
                />
            </label>
            <label className="flex items-center gap-1.5">
                <span className="w-12 shrink-0 text-gray-500">Session</span>
                <select
                    data-testid="checklist-item-assign-session"
                    value={session}
                    disabled={botTyped}
                    onChange={(e) => {
                        setSession(e.target.value)
                        keep({ session: e.target.value })
                    }}
                    className="flex-1 min-w-0 truncate rounded bg-black/30 px-1 h-5 outline-none [color-scheme:dark] disabled:opacity-40"
                >
                    <option value="">Pick a session…</option>
                    {[...sessionNames].map(([id, name]) => (
                        <option key={id} value={id}>{name}</option>
                    ))}
                </select>
            </label>
            {!botValid && <p className="text-[10px] text-red-300">Lowercase letters, digits and dashes, at most 32.</p>}
            {noSuchBot && noSuchBot.name === askedBot && <p data-testid="checklist-item-assign-unknown" role="status" className="text-ds-meta text-ds-warning">{noSuchBot.words}</p>}
            {error && <p className="text-[10px] text-red-300">{error}</p>}
            <div className="flex items-center justify-end gap-2">
                {current && (
                    <button type="button" data-testid="checklist-item-unassign" onClick={() => void save(null)} className="mr-auto text-gray-500 hover:text-red-300">
                        Unassign
                    </button>
                )}
                <button type="button" onClick={onDone} className="text-gray-500 hover:text-gray-300">Cancel</button>
                <button type="submit" data-testid="checklist-item-assign-save" disabled={botTyped ? !botValid : !session} className="text-sky-300 disabled:opacity-30">
                    Assign
                </button>
            </div>
        </form>
    )
}
