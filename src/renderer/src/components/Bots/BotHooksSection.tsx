import React from 'react'
import { CornerDownRight, Settings } from 'lucide-react'
import { useTextHooks } from '../../hooks/useTextHooks'
import { requestSettingsTab } from '../../utils/openSettings'
import { addedWords, noRoomWords, whenWords } from '../Hooks/textHookWords'

/** The text hooks that name one of this Mac's bots (decision 0040), read only: they are changed in Settings › Hooks. */
export function BotHooksSection({ bot }: { bot: string }): React.ReactElement {
    const { state, failed } = useTextHooks()
    const hooks = state?.hooks.filter((hook) => hook.change.what !== 'removed' && (hook.target.all || hook.target.bots?.includes(bot)))
    return (
        <section data-bot-section="hooks" className="space-y-2">
            <div className="flex items-center justify-between gap-2">
                <h3 className="text-[11px] uppercase tracking-wide text-gray-500">Hooks</h3>
                <button type="button" className="inline-flex items-center gap-1.5 px-2 py-1 rounded border border-white/10 text-[11px] text-gray-300 hover:text-white hover:border-white/25 whitespace-nowrap" onClick={() => requestSettingsTab('hooks')} title="Hooks are made and changed in Settings › Hooks" data-bot-hooks-settings>
                    <Settings size={11} /> Manage…
                </button>
            </div>
            {failed && <p className="text-xs text-amber-300">The hooks could not be read.</p>}
            {hooks?.length === 0 && <p className="text-xs text-gray-500" data-bot-hooks-empty>No hook adds a text to {bot}&apos;s conversation.</p>}
            {hooks?.map((hook) => (
                <div key={hook.id} className="rounded border border-white/10 p-3 space-y-1.5 text-xs" data-bot-hook={hook.id}>
                    <p className="flex items-center gap-2 text-gray-200 min-w-0"><CornerDownRight size={12} className="text-gray-500 shrink-0" /><span className="truncate">{hook.name}</span>{!hook.enabled && <span className="text-gray-500 shrink-0">off</span>}</p>
                    <p className="text-gray-500 break-words">{whenWords(hook.when)} · {addedWords(hook)}</p>
                    {noRoomWords(hook) && <p className="text-amber-300 break-words">{noRoomWords(hook)}</p>}
                </div>
            ))}
        </section>
    )
}
