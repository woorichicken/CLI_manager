import React from 'react'
import { CornerDownRight, Settings } from 'lucide-react'
import type { TextHookView } from '../../../../shared/textHooks'
import { useOtherMacTextHooks } from '../../hooks/useOtherMacTextHooks'
import { useTextHooks } from '../../hooks/useTextHooks'
import { requestSettingsTab } from '../../utils/openSettings'
import { LookedAtHook } from '../Hooks/OtherMacsHooks'
import { addedWords, noRoomWords, otherTargetsWords, unreadWords, whenWords } from '../Hooks/textHookWords'

/** Those that name the bot or go to every session, and how many go by role, tag or session: these may reach it too, which a hook does not say. */
function hooksOfBot(bot: string, hooks: TextHookView[]): { named: TextHookView[]; others: number } {
    const live = hooks.filter((hook) => hook.change.what !== 'removed')
    return {
        named: live.filter(({ target }) => target.all || target.bots?.includes(bot)),
        others: live.filter(({ target }) => !target.all && !target.bots?.includes(bot) && (target.roles || target.tags || target.sessionIds)).length
    }
}

/** The text hooks that name one of this Mac's bots (decision 0040), read only: they are changed in Settings › Hooks. */
export function BotHooksSection({ bot, active }: { bot: string; active: boolean }): React.ReactElement {
    const { state, failed } = useTextHooks(active)
    const { named: hooks, others } = hooksOfBot(bot, state?.hooks ?? [])
    return (
        <section data-bot-section="hooks" className="space-y-2">
            <div className="flex items-center justify-between gap-2">
                <h3 className="text-[11px] uppercase tracking-wide text-gray-500">Hooks</h3>
                <button type="button" className="inline-flex items-center gap-1.5 px-2 py-1 rounded border border-white/10 text-[11px] text-gray-300 hover:text-white hover:border-white/25 whitespace-nowrap" onClick={() => requestSettingsTab('hooks')} title="Hooks are made and changed in Settings › Hooks" data-bot-hooks-settings>
                    <Settings size={11} /> Manage…
                </button>
            </div>
            {failed && <p className="text-xs text-amber-300">The hooks could not be read.</p>}
            {state?.problem && <p className="text-xs text-amber-300 break-words">{state.problem}</p>}
            {state && hooks.length === 0 && <p className="text-xs text-gray-500" data-bot-hooks-empty>No hook names {bot} or goes to every session.</p>}
            {hooks.map((hook) => (
                <div key={hook.id} className="rounded border border-white/10 p-3 space-y-1.5 text-xs" data-bot-hook={hook.id}>
                    <p className="flex items-center gap-2 text-gray-200 min-w-0"><CornerDownRight size={12} className="text-gray-500 shrink-0" /><span className="truncate">{hook.name}</span>{!hook.enabled && <span className="text-gray-500 shrink-0">off</span>}</p>
                    <p className="text-gray-500 break-words">{whenWords(hook.when)} · {addedWords(hook)}</p>
                    {noRoomWords(hook) && <p className="text-amber-300 break-words">{noRoomWords(hook)}</p>}
                </div>
            ))}
            {others > 0 && <p className="text-xs text-gray-500" data-bot-hooks-others>{otherTargetsWords(others)}</p>}
        </section>
    )
}

/** The hooks of a bot on another Mac, asked of that Mac and only looked at here. */
export function OtherMacBotHooks({ bot, hostId, active }: { bot: string; hostId: string; active: boolean }): React.ReactElement | null {
    const mac = useOtherMacTextHooks(active).find((one) => one.hostIds.includes(hostId))
    if (!mac) return null
    const { answer, name } = mac
    const { named: hooks, others } = hooksOfBot(bot, answer?.ok ? answer.hooks : [])
    return (
        <section data-bot-section="hooks" className="space-y-2 text-xs">
            <h3 className="text-ds-meta uppercase tracking-wide text-gray-500">Hooks</h3>
            {!answer && <p className="text-gray-500">Reading…</p>}
            {answer && !answer.ok && <p className="text-amber-300 break-words">{answer.message}</p>}
            {answer?.ok && answer.problem && <p className="text-amber-300 break-words">{answer.problem}</p>}
            {answer?.ok && hooks.length === 0 && answer.unread === 0 && <p className="text-gray-500" data-bot-hooks-empty>No hook on {name} names {bot} or goes to every session.</p>}
            {hooks.map((hook) => <LookedAtHook key={hook.id} hook={hook} />)}
            {others > 0 && <p className="text-gray-500" data-bot-hooks-others>{otherTargetsWords(others)}</p>}
            {answer?.ok && answer.unread > 0 && <p className="text-amber-300">{unreadWords(answer.unread)}</p>}
            {hooks.length > 0 && <p className="text-gray-500">Changed on {name}, in Settings › Hooks.</p>}
        </section>
    )
}
