import React, { useState } from 'react'
import { BOT_SOUL_MAX } from '../../../../shared/bots'
import { botNameProblem } from '../../utils/bots'

interface NewBotFormProps {
    root: string
    taken: readonly string[]
    /** The new bot's name, or null when the form was left. */
    onDone: (made: string | null) => void
}

/**
 * Makes a bot: a folder `<bots folder>/<name>/` with its SOUL.md and an empty MEMORY.md (the Control API's
 * `POST /v1/bots`). The name is the folder's, so it stays to lowercase letters, digits and dashes.
 */
export function NewBotForm({ root, taken, onDone }: NewBotFormProps): React.ReactElement {
    const [name, setName] = useState('')
    const [soul, setSoul] = useState('')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const problem = botNameProblem(name, taken)

    const create = async (): Promise<void> => {
        if (problem || busy) return
        setBusy(true)
        const result = await window.api.createBot(name, soul.trim() ? soul : undefined)
        setBusy(false)
        if (result.ok) onDone(name)
        else setError(result.message)
    }

    return (
        <form
            data-bots-new-form
            onSubmit={(event) => { event.preventDefault(); void create() }}
            onKeyDown={(event) => {
                if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
                event.preventDefault()
                event.stopPropagation()
                onDone(null)
            }}
            className="rounded-[7px] border border-blue-400/30 bg-blue-500/[0.04] p-2 space-y-2"
        >
            <div className="text-xs text-gray-200">New bot</div>
            <input
                autoFocus
                data-bots-new-name
                value={name}
                onChange={(event) => { setName(event.target.value.trim().toLowerCase()); setError(null) }}
                placeholder="name, e.g. release-notes"
                aria-label="Bot name"
                className="w-full h-7 rounded bg-black/30 px-2 text-xs text-gray-200 placeholder:text-gray-500 outline-none focus:ring-1 focus:ring-blue-400/50"
            />
            <p className="text-[10.5px] text-gray-500" data-bots-new-hint>
                {name && problem ? problem : `Lowercase letters, digits and dashes. Its home: ${root ? `${root}/` : ''}${name || '<name>'}/`}
            </p>
            <textarea
                data-bots-new-soul
                value={soul}
                onChange={(event) => setSoul(event.target.value)}
                maxLength={BOT_SOUL_MAX}
                rows={3}
                placeholder="Who it is and what it does (SOUL.md) — optional, a starter is written without it"
                aria-label="SOUL.md"
                className="w-full resize-y rounded bg-black/30 px-2 py-1 text-xs text-gray-200 placeholder:text-gray-500 outline-none focus:ring-1 focus:ring-blue-400/50"
            />
            {error && <p className="text-[10.5px] text-red-300" data-bots-new-error>{error}</p>}
            <div className="flex justify-end gap-1.5">
                <button type="button" onClick={() => onDone(null)} className="h-6 px-2 rounded text-[11px] text-gray-400 hover:bg-white/10">Cancel</button>
                <button type="submit" data-bots-new-create disabled={problem !== null || busy} className="h-6 px-2.5 rounded bg-blue-600 text-[11px] text-white hover:bg-blue-500 disabled:opacity-40">
                    {busy ? 'Creating…' : 'Create'}
                </button>
            </div>
        </form>
    )
}
