import React from 'react'
import { CornerDownRight, Settings } from 'lucide-react'
import { textHookTargetLabels, type TextHooksState, type TextHookView } from '../../../../shared/textHooks'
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
    const applies = state?.hooks.filter(({ macs, groupId }) => (!groupId || groupId === state.group?.id) && (!Array.isArray(macs) || macs.includes(state.group?.me ?? '')))
    const { named: hooks, others } = hooksOfBot(bot, applies ?? [])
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
                <div key={`${hook.ownerId}:${hook.id}`} className="rounded border border-white/10 p-3 space-y-1.5 text-xs" data-bot-hook={hook.id}>
                    <p className="flex items-center gap-2 text-gray-200 min-w-0"><CornerDownRight size={12} className="text-gray-500 shrink-0" /><span className="truncate">{hook.name}</span>{(!hook.enabled || hook.muted) && <span className="text-gray-500 shrink-0">off</span>}</p>
                    <p className="text-gray-500 break-words">{whenWords(hook.when)} · {addedWords(hook)}
                        {hook.ownerId && hook.ownerId !== state?.group?.me && ` · From ${state?.group?.macs.find((mac) => mac.id === hook.ownerId)?.name ?? hook.ownerId}`}</p>
                    {noRoomWords(hook) && <p className="text-amber-300 break-words">{noRoomWords(hook)}</p>}
                </div>
            ))}
            {others > 0 && <p className="text-xs text-gray-500" data-bot-hooks-others>{otherTargetsWords(others)}</p>}
        </section>
    )
}

function GroupBotHook({ hook, group }: { hook: TextHookView; group: NonNullable<TextHooksState['group']> }): React.ReactElement {
    const created = hook.createdBy ?? (hook.change.what === 'added' ? hook.change : undefined)
    const author = !created ? 'unknown' : created.via === 'app' ? 'you' : created.by ?? 'agent'
    const source = created?.macId ?? hook.ownerId ?? group.me
    const from = group.macs.find((one) => one.id === source)?.name ?? source
    return (
        <details className="rounded border border-ds-line p-3 space-y-1 break-words" data-bot-group-hook={hook.id}>
            <summary className="cursor-pointer text-ds-ink">
                {hook.name}{!hook.enabled && <span className="text-ds-ink-2"> · Off for all Macs</span>}
                <span className="block text-ds-ink-2">Created by {author} on {from}</span>
            </summary>
            <p className="text-ds-ink-2">{whenWords(hook.when)} → {textHookTargetLabels(hook.target).join(', ')}</p>
            <p className="max-h-48 overflow-y-auto whitespace-pre-wrap select-text text-ds-ink">{hook.text}</p>
        </details>
    )
}

export function OtherMacBotHooks({ bot, hostId, active }: { bot: string; hostId: string; active: boolean }): React.ReactElement | null {
    const mac = useOtherMacTextHooks(active).find((one) => one.hostIds.includes(hostId))
    const { state, failed } = useTextHooks(active)
    if (!mac) return null
    const { answer, name } = mac
    const group = state?.group?.macs.some(({ id }) => id === mac.id) ? state.group : undefined
    const shared = group && state ? state.hooks.filter(({ groupId, macs }) =>
        groupId === group.id && (macs === 'group' || (Array.isArray(macs) && macs.includes(mac.id)))
    ) : []
    const known = new Set(shared.map((hook) => `${hook.ownerId ?? group?.me}:${hook.id}`))
    const local = answer?.ok ? answer.hooks.filter((hook) => !known.has(`${hook.ownerId ?? mac.id}:${hook.id}`)) : []
    const { named: hooks, others } = hooksOfBot(bot, local)
    const { named: rules, others: indirect } = hooksOfBot(bot, shared)
    return (
        <section data-bot-section="hooks" className="space-y-2 text-xs">
            <h3 className="text-ds-meta uppercase tracking-wide text-gray-500">Hooks</h3>
            {!answer && <p className="text-gray-500">Reading…</p>}
            {answer && !answer.ok && <p className="text-amber-300 break-words">{answer.message}</p>}
            {answer?.ok && answer.problem && <p className="text-amber-300 break-words">{answer.problem}</p>}
            {state && !group && answer?.ok && hooks.length === 0 && answer.unread === 0 && <p className="text-gray-500" data-bot-hooks-empty>No hook on {name} names {bot} or goes to every session.</p>}
            {hooks.map((hook) => <LookedAtHook key={`${hook.ownerId}:${hook.id}`} hook={hook} />)}
            {answer?.ok && answer.unread > 0 && <p className="text-amber-300">{unreadWords(answer.unread)}</p>}
            {hooks.length > 0 && <p className="text-gray-500">Changed on {name}, in Settings › Hooks.</p>}
            {failed && <p className="text-ds-warning">Group hooks could not be read.</p>}
            {group && <>
                <h4 className="text-ds-ink">Group hooks known to this Mac</h4>
                {rules.map((hook) => <GroupBotHook key={`${hook.ownerId}:${hook.id}`} hook={hook} group={group} />)}
                <p className="text-ds-ink-2 break-words">Check {name} for other group hooks and which ones are muted there.</p>
            </>}
            {others + indirect > 0 && <p className="text-gray-500" data-bot-hooks-others>{otherTargetsWords(others + indirect)}</p>}
        </section>
    )
}
