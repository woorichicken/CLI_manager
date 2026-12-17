import React, { useState } from 'react'
import { Brain, Undo2 } from 'lucide-react'
import type { BotMemoryView } from '../../../../shared/botMemoryTidy'
import { formatAgo } from '../../utils/board'

interface BotMemoryLineProps {
    name: string
    memory: BotMemoryView | null
    /** Reads the bots folder again after an undo. */
    onChanged: () => void
}

function tidiedWords(at: number | null, now: number): string {
    if (at === null) return 'never tidied'
    const ago = formatAgo(at, now)
    return ago === 'now' ? 'tidied just now' : `tidied ${ago} ago`
}

/**
 * One small line on a bot's card: how long its MEMORY.md is, when it was last tidied, and Undo for that tidy-up
 * (decision 0027 «Tidying» — one step back, refused once MEMORY.md changed after it).
 */
export function BotMemoryLine({ name, memory, onChanged }: BotMemoryLineProps): React.ReactElement {
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState<string | null>(null)
    if (!memory) {
        return <p className="text-[10.5px] text-gray-500" data-bot-memory="unreadable">Memory: not readable (a link in the home?)</p>
    }
    const undo = async (): Promise<void> => {
        setBusy(true)
        const result = await window.api.undoBotMemoryTidy(name)
        setBusy(false)
        setMessage(result.ok ? `Undone — ${result.lines} lines.` : result.message)
        onChanged()
    }
    return (
        <div className="flex flex-col gap-0.5" data-bot-memory={name}>
            <div className="flex items-center gap-1.5 min-w-0 text-[10.5px] text-gray-400">
                <Brain size={11} className="shrink-0 text-gray-500" />
                <span className="truncate min-w-0" data-bot-memory-summary title={memory.changedSinceTidy ? 'MEMORY.md changed after the last tidy-up — Undo would overwrite that edit.' : undefined}>
                    Memory: {memory.lines} lines · <span data-bot-memory-tidied={memory.tidiedAt ?? ''}>{tidiedWords(memory.tidiedAt, Date.now())}</span>
                </span>
                {memory.canUndo && (
                    <button
                        type="button"
                        data-bot-memory-undo
                        disabled={busy}
                        onClick={() => void undo()}
                        title="Put MEMORY.md back as it was before the last tidy-up"
                        className="ml-auto shrink-0 flex items-center gap-0.5 rounded px-1 text-gray-300 hover:bg-white/10 disabled:opacity-40"
                    >
                        <Undo2 size={10} /> Undo
                    </button>
                )}
            </div>
            {memory.lastRefusal && (
                <p className="truncate text-[10.5px] text-amber-300/80" data-bot-memory-refused={memory.lastRefusal.code} title={memory.lastRefusal.message}>
                    Last draft refused: {memory.lastRefusal.message}
                </p>
            )}
            {message && <p className="text-[10.5px] text-gray-400" data-bot-memory-message>{message}</p>}
        </div>
    )
}
