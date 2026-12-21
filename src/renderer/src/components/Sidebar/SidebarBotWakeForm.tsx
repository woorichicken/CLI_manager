import React, { useState } from 'react'
import { wakePromptProblem } from '../../utils/bots'

export type BotWakeSent = { ok: true; note?: string } | { ok: false; message: string }

interface SidebarBotWakeFormProps {
    name: string
    /** «on <host>» for a bot on another Mac. */
    where?: string
    send: (prompt: string) => Promise<BotWakeSent>
    /** Escape (null) or a wake that went (its note, if any). */
    onClose: (note: string | null) => void
}

/** Wake…'s one-line box under a bot row (this Mac's or another Mac's): Enter wakes it, Escape closes. */
export function SidebarBotWakeForm({ name, where, send, onClose }: SidebarBotWakeFormProps): React.ReactElement {
    const [prompt, setPrompt] = useState('')
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState<string | null>(null)
    const question = `What should ${name} do${where ? ` ${where}` : ''}?`
    const wake = async (): Promise<void> => {
        const why = wakePromptProblem(prompt)
        if (why || busy) {
            setMessage(why)
            return
        }
        setBusy(true)
        setMessage(null)
        const result = await send(prompt.trim())
        setBusy(false)
        if (result.ok) onClose(result.note ?? null)
        else setMessage(result.message)
    }
    return (
        <>
            <div
                className="ml-6 mr-1 my-0.5 flex items-center gap-1"
                data-sidebar-bot-wake-form
                onKeyDown={(event) => {
                    if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
                    event.preventDefault()
                    event.stopPropagation()
                    onClose(null)
                }}
            >
                <input
                    autoFocus
                    data-sidebar-bot-wake-input
                    value={prompt}
                    onChange={(event) => { setPrompt(event.target.value); setMessage(null) }}
                    onKeyDown={(event) => {
                        if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                            event.preventDefault()
                            void wake()
                        }
                    }}
                    placeholder={question}
                    aria-label={question}
                    className="flex-1 min-w-0 h-6 rounded bg-black/30 px-1.5 text-[11px] text-gray-200 placeholder:text-gray-500 outline-none focus:ring-1 focus:ring-blue-400/50"
                />
                <button
                    type="button"
                    data-sidebar-bot-wake-send
                    disabled={busy || wakePromptProblem(prompt) !== null}
                    onClick={() => void wake()}
                    className="shrink-0 h-6 px-2 rounded border border-white/10 text-[11px] text-gray-300 hover:bg-white/10 disabled:opacity-40"
                >
                    {busy ? 'Waking…' : 'Wake'}
                </button>
            </div>
            {message && <p className="ml-6 text-[10.5px] text-gray-400" data-sidebar-bot-message>{message}</p>}
        </>
    )
}
