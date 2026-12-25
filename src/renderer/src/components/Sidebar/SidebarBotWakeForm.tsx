import React, { useEffect, useRef } from 'react'
import { wakePromptProblem } from '../../utils/bots'
import { sendWake, typeWake, useWakeDraft, wakeText } from '../../utils/wakeDrafts'

export type BotWakeSent = { ok: true; note?: string } | { ok: false; message: string }

interface SidebarBotWakeFormProps {
    /** Whose line it is: `<name>`, or `<host id>/<name>`. */
    botKey: string
    name: string
    /** «on <host>» for a bot on another Mac. */
    where?: string
    send: (prompt: string) => Promise<BotWakeSent>
    /** Escape, or a wake that went. */
    onClose: () => void
}

/** Wake…'s one-line box under a bot row (this Mac's or another Mac's): Enter wakes it, Escape closes. */
export function SidebarBotWakeForm({ botKey, name, where, send, onClose }: SidebarBotWakeFormProps): React.ReactElement {
    const { text: prompt, status } = useWakeDraft(botKey)
    const { waking: busy, message } = status
    const open = useRef(true)
    useEffect(() => {
        open.current = true
        return () => { open.current = false }
    }, [])
    const question = `What should ${name} do${where ? ` ${where}` : ''}?`
    const wake = async (): Promise<void> => {
        const end = await sendWake(botKey, async (line) => {
            const result = await send(line)
            return { ok: result.ok, message: result.ok ? null : result.message }
        })
        // the next line may be in it by now, and another bot's box may be the one open
        if (end?.ok && open.current && !wakeText(botKey)) onClose()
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
                    onClose()
                }}
            >
                <input
                    autoFocus
                    data-sidebar-bot-wake-input
                    value={prompt}
                    onChange={(event) => typeWake(botKey, event.target.value)}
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
            {message && <p className="ml-6 text-[10.5px] text-gray-400" data-sidebar-bot-message>{message.text}</p>}
        </>
    )
}
