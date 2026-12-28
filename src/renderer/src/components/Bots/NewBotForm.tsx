import React, { useEffect, useRef, useState } from 'react'
import { Button, Input, TextArea } from '../ui'
import { Check, Copy } from 'lucide-react'
import { BOT_SOUL_MAX } from '../../../../shared/bots'
import { botNameProblem } from '../../utils/bots'
import { newBotForAgent } from '../../utils/botForAgent'

const COPIED_MS = 1500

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
    const [copied, setCopied] = useState<'yes' | 'failed' | null>(null)
    const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    useEffect(() => () => {
        if (copiedTimer.current) clearTimeout(copiedTimer.current)
    }, [])
    const problem = botNameProblem(name, taken)
    const wrongName = name ? problem : null

    const copyForAgent = async (): Promise<void> => {
        const text = newBotForAgent({ name, soul, root, taken })
        setCopied(await navigator.clipboard.writeText(text).then(() => 'yes' as const, () => 'failed' as const))
        if (copiedTimer.current) clearTimeout(copiedTimer.current)
        copiedTimer.current = setTimeout(() => setCopied(null), COPIED_MS)
    }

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
            <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-ds-control text-gray-200">New bot</span>
                <span title={wrongName ?? 'What to tell an agent so it makes the bot, to paste to it — a name and words typed here go with it'}>
                    <Button
                        data-bots-new-copy
                        disabled={wrongName !== null}
                        onClick={() => void copyForAgent()}
                    >
                        {copied === 'yes' ? <Check size={11} /> : <Copy size={11} />}
                        {copied === 'yes' ? 'Copied' : copied === 'failed' ? 'Could not copy' : 'Copy for agent'}
                    </Button>
                </span>
            </div>
            <Input
                autoFocus
                data-bots-new-name
                value={name}
                onChange={(event) => { setName(event.target.value.trim().toLowerCase()); setError(null) }}
                placeholder="name, e.g. release-notes"
                aria-label="Bot name"
                className="placeholder:text-gray-500"
            />
            <p className="text-ds-meta text-gray-500 break-words" data-bots-new-hint>
                {name && problem ? problem : `Lowercase letters, digits and dashes. Its home: ${root ? `${root}/` : ''}${name || '<name>'}/`}
            </p>
            <TextArea
                data-bots-new-soul
                value={soul}
                onChange={(event) => setSoul(event.target.value)}
                maxLength={BOT_SOUL_MAX}
                rows={3}
                placeholder="Who it is and what it does (SOUL.md) — optional, a starter is written without it"
                aria-label="SOUL.md"
                className="!resize-y !py-[3px] placeholder:text-gray-500"
            />
            {error && <p className="text-ds-meta text-red-300" data-bots-new-error>{error}</p>}
            <div className="flex flex-wrap justify-end gap-2">
                <Button onClick={() => onDone(null)}>Cancel</Button>
                <Button type="submit" data-bots-new-create disabled={problem !== null || busy} variant="primary">
                    {busy ? 'Creating…' : 'Create'}
                </Button>
            </div>
        </form>
    )
}
