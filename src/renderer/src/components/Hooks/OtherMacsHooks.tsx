import React, { useState } from 'react'
import { ChevronDown, ChevronRight, Server } from 'lucide-react'
import { textHookTargetLabels, type TextHooksState, type TextHookView } from '../../../../shared/textHooks'
import { useOtherMacTextHooks, type OtherMacTextHooksShown } from '../../hooks/useOtherMacTextHooks'
import { addedWords, changeWords, noRoomWords, unreadWords, whenWords } from './textHookWords'

/** One hook, read only: when it is added, for whom, and all its words on a press. */
export function LookedAtHook({ hook }: { hook: TextHookView }): React.ReactElement {
    const [open, setOpen] = useState(false)
    const Chevron = open ? ChevronDown : ChevronRight
    const changed = changeWords(hook)
    const noRoom = noRoomWords(hook)
    return (
        <div className="rounded border border-ds-line p-3 space-y-1" data-looked-at-hook={hook.id}>
            <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full min-w-0 items-center gap-1.5 text-left text-sm text-white hover:underline" title={open ? 'Hide its text' : 'Show its text'} data-looked-at-hook-open>
                <Chevron size={13} className="shrink-0 text-ds-ink-2" />
                <span className="truncate">{hook.name}</span>
                {(!hook.enabled || hook.muted) && <span className="shrink-0 rounded bg-white/10 px-1.5 text-ds-meta text-gray-300" data-looked-at-hook-off>Off</span>}
            </button>
            <p className="text-ds-ink-2 break-words" data-looked-at-hook-rule>{whenWords(hook.when)} → <span className="text-ds-ink">{textHookTargetLabels(hook.target).join(', ')}</span></p>
            {open
                ? <p className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded bg-black/30 p-2 text-ds-ink select-text" data-looked-at-hook-text>{hook.text}</p>
                : <p className="truncate text-ds-ink-2" data-looked-at-hook-text>{hook.text.replace(/\s+/g, ' ')}</p>}
            <p className="text-ds-ink-2 break-words" data-looked-at-hook-added>{addedWords(hook)}</p>
            {hook.files.filter((file) => file.problem).map((file) => <p key={file.path} className="text-ds-warning break-words">{file.path} {file.problem}: the rest of the text is still added.</p>)}
            {noRoom && <p className="text-ds-warning break-words">{noRoom}</p>}
            {changed && <p className="text-gray-300 break-words">{changed}</p>}
        </div>
    )
}

function MacHooks({ mac, shown }: { mac: OtherMacTextHooksShown; shown: Set<string> }): React.ReactElement | null {
    const { name, answer } = mac
    const rows = answer?.ok ? answer.hooks.filter((hook) => !shown.has(`${hook.ownerId ?? mac.id}:${hook.id}`)) : []
    if (answer?.ok && answer.hooks.length && !rows.length && !answer.problem && !answer.unread) return null
    return (
        <div className="space-y-2" data-other-mac-hooks={name}>
            <h4 className="flex items-center gap-1.5 text-ds-ink"><Server size={12} className="text-teal-300" /> On {name}</h4>
            {!answer && <p className="text-ds-ink-2">Reading…</p>}
            {answer && !answer.ok && <p className="text-ds-warning break-words" data-other-mac-hooks-problem>{answer.message}</p>}
            {answer?.ok && (
                <>
                    {answer.problem && <p className="text-ds-warning break-words" data-other-mac-hooks-problem>{answer.problem}</p>}
                    {answer.hooks.length === 0 && answer.unread === 0 && <p className="text-ds-ink-2">No hooks there.</p>}
                    {rows.map((hook) => <LookedAtHook key={`${hook.ownerId ?? mac.id}:${hook.id}`} hook={hook} />)}
                    {answer.unread > 0 && <p className="text-ds-warning">{unreadWords(answer.unread)}</p>}
                </>
            )}
        </div>
    )
}

/** Settings › Hooks: the hooks of the other Macs, only to look at. Each Mac's are changed on that Mac. */
export function OtherMacsHooks({ shown }: { shown: TextHooksState | null }): React.ReactElement | null {
    const macs = useOtherMacTextHooks()
    if (macs.length === 0) return null
    const keys = new Set(shown?.hooks.map((hook) => `${hook.ownerId ?? shown.group?.me}:${hook.id}`))
    return (
        <div className="space-y-4 border-t border-ds-line pt-4" data-testid="other-macs-hooks">
            <div>
                <h3 className="text-sm font-semibold text-white">Other Macs</h3>
                <p className="text-ds-ink-2 mt-1">Hooks local to other Macs are shown here and changed there.</p>
            </div>
            {macs.map((mac) => <MacHooks key={mac.id} mac={mac} shown={keys} />)}
        </div>
    )
}
