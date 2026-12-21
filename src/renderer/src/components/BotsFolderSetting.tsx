import { useEffect, useRef, useState } from 'react'
import { BotMessageSquare, FolderOpen } from 'lucide-react'
import { isBotsFolder } from '../../../shared/bots'

const fieldClass = 'bg-black/30 border border-white/10 rounded px-2 py-1 text-xs text-white focus:outline-none focus:border-emerald-500/60'

interface BotsFolderSettingProps {
    value: string | undefined
    onChange(value: string | undefined): void
}

/** Settings › Agents «Bots folder» — the same rule as `PATCH /v1/settings` (an absolute path, `~` or `~/…`). */
export function BotsFolderSetting({ value, onChange }: BotsFolderSettingProps) {
    const [draft, setDraft] = useState(value ?? '')
    const typing = useRef(false)
    const editedSinceFocus = useRef(false)
    const latest = useRef(value)

    useEffect(() => {
        latest.current = value
        if (!typing.current) setDraft(value ?? '')
    }, [value])
    const trimmed = draft.trim()
    const valid = !trimmed || isBotsFolder(trimmed)

    const take = (next: string): void => {
        if (typing.current) editedSinceFocus.current = true
        setDraft(next)
        const chosen = next.trim()
        if (!chosen) onChange(undefined)
        else if (isBotsFolder(chosen)) onChange(chosen)
    }

    return (
        <div className="mb-8 pb-6 border-b border-white/10" data-testid="bots-folder-setting">
            <h3 className="text-sm font-semibold text-white mb-1 flex items-center gap-2">
                <BotMessageSquare size={14} className="text-emerald-400" />
                Bots folder
            </h3>
            <p className="text-xs text-gray-400 mb-4">
                Each bot is a folder here with a <code className="font-mono text-gray-300">SOUL.md</code>. Empty uses{' '}
                <code className="font-mono text-gray-300">~/.climanager/bots</code>. Bots already open keep their sessions.
            </p>
            <div className="flex items-center gap-2 min-w-0">
                <input
                    value={draft}
                    onChange={(e) => take(e.target.value)}
                    onFocus={() => {
                        typing.current = true
                        editedSinceFocus.current = false
                    }}
                    onBlur={() => {
                        typing.current = false
                        if (!editedSinceFocus.current) setDraft(latest.current ?? '')
                    }}
                    placeholder="~/.climanager/bots"
                    aria-label="Bots folder"
                    aria-invalid={!valid}
                    className={`${fieldClass} flex-1 font-mono`}
                    data-testid="bots-folder-input"
                    spellCheck={false}
                />
                <button
                    type="button"
                    onClick={async () => {
                        const chosen = await window.api.selectDirectory?.()
                        if (chosen) take(chosen)
                    }}
                    className="px-2 py-1 bg-white/10 hover:bg-white/20 text-white text-xs rounded transition-colors flex items-center gap-1"
                    title="Choose a folder"
                    aria-label="Choose a folder"
                >
                    <FolderOpen size={12} />
                </button>
            </div>
            {!valid && (
                <p className="text-xs text-red-400 mt-2" data-testid="bots-folder-error">
                    Use an absolute path, ~ or ~/… — a relative path has no fixed place. Not saved.
                </p>
            )}
        </div>
    )
}
