import React, { useState } from 'react'
import { ChevronDown, ChevronRight, Server } from 'lucide-react'
import { textHookTargetLabels, type TextHookView } from '../../../../shared/textHooks'
import { useOtherMacTextHooks, type OtherMacTextHooksShown } from '../../hooks/useOtherMacTextHooks'
import { addedWords, changeWords, noRoomWords, unreadWords, whenWords } from './textHookWords'

/** One hook, read only: when it is added, for whom, and all its words on a press. */
export function LookedAtHook({ hook }: { hook: TextHookView }): React.ReactElement {
    const [open, setOpen] = useState(false)
    const Chevron = open ? ChevronDown : ChevronRight
    const changed = changeWords(hook)
    const noRoom = noRoomWords(hook)
    return (
        <div className="rounded border border-white/10 p-3 space-y-1" data-looked-at-hook={hook.id}>
            <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex w-full min-w-0 items-center gap-1.5 text-left text-sm text-white hover:underline" title={open ? 'Hide its text' : 'Show its text'} data-looked-at-hook-open>
                <Chevron size={13} className="shrink-0 text-gray-500" />
                <span className="truncate">{hook.name}</span>
                {!hook.enabled && <span className="shrink-0 rounded bg-white/10 px-1.5 text-ds-meta text-gray-300" data-looked-at-hook-off>Off</span>}
            </button>
            <p className="text-gray-400 break-words" data-looked-at-hook-rule>{whenWords(hook.when)} → <span className="text-gray-200">{textHookTargetLabels(hook.target).join(', ')}</span></p>
            {open
                ? <p className="max-h-72 overflow-y-auto whitespace-pre-wrap break-words rounded bg-black/30 p-2 text-gray-200 select-text" data-looked-at-hook-text>{hook.text}</p>
                : <p className="truncate text-gray-500" data-looked-at-hook-text>{hook.text.replace(/\s+/g, ' ')}</p>}
            <p className="text-gray-500 break-words" data-looked-at-hook-added>{addedWords(hook)}</p>
            {hook.files.filter((file) => file.problem).map((file) => <p key={file.path} className="text-amber-400 break-words">{file.path} {file.problem}: the rest of the text is still added.</p>)}
            {noRoom && <p className="text-amber-400 break-words">{noRoom}</p>}
            {changed && <p className="text-gray-300 break-words">{changed}</p>}
        </div>
    )
}

function MacHooks({ mac }: { mac: OtherMacTextHooksShown }): React.ReactElement {
    const { name, answer } = mac
    return (
        <div className="space-y-2" data-other-mac-hooks={name}>
            <h4 className="flex items-center gap-1.5 text-gray-200"><Server size={12} className="text-teal-300" /> On {name}</h4>
            {!answer && <p className="text-gray-500">Reading…</p>}
            {answer && !answer.ok && <p className="text-amber-400 break-words" data-other-mac-hooks-problem>{answer.message}</p>}
            {answer?.ok && (
                <>
                    {answer.problem && <p className="text-amber-400 break-words" data-other-mac-hooks-problem>{answer.problem}</p>}
                    {answer.hooks.length === 0 && answer.unread === 0 && <p className="text-gray-500">No hooks there.</p>}
                    {answer.hooks.map((hook) => <LookedAtHook key={hook.id} hook={hook} />)}
                    {answer.unread > 0 && <p className="text-amber-400">{unreadWords(answer.unread)}</p>}
                </>
            )}
        </div>
    )
}

/** Settings › Hooks: the hooks of the other Macs, only to look at. Each Mac's are changed on that Mac. */
export function OtherMacsHooks(): React.ReactElement | null {
    const macs = useOtherMacTextHooks()
    if (macs.length === 0) return null
    return (
        <div className="space-y-4 border-t border-white/10 pt-4" data-testid="other-macs-hooks">
            <div>
                <h3 className="text-sm font-semibold text-white">Other Macs</h3>
                <p className="text-gray-400 mt-1">What runs on another Mac gets that Mac&apos;s hooks. They are shown here and changed there.</p>
            </div>
            {macs.map((mac) => <MacHooks key={mac.id} mac={mac} />)}
        </div>
    )
}
