import { useEffect, useRef, useState } from 'react'
import { macNames, type GroupRemovePlan } from '../../../../shared/macGroup'

/** Settings › My Macs › Remove from group… (decision 0035): what goes, and what stays because the person set it up. */
export function RemoveMacDialog({ macId, onClose }: { macId: string; onClose: () => void }) {
    const [plan, setPlan] = useState<GroupRemovePlan | null>(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const cancel = useRef<HTMLButtonElement>(null)
    const close = useRef(onClose)
    close.current = onClose
    useEffect(() => {
        let gone = false
        void window.api.planMacRemoval(macId).then((next) => { if (!gone) next ? setPlan(next) : close.current() }).catch(() => close.current())
        return () => { gone = true }
    }, [macId])
    useEffect(() => { cancel.current?.focus() }, [plan])
    if (!plan) return null
    const remove = async (): Promise<void> => {
        setBusy(true)
        setError(null)
        try {
            const answer = await window.api.removeFromMacGroup(macId)
            if (answer.ok) onClose()
            else setError(answer.message)
        } catch {
            setError('Could not take it out. Nothing was changed.')
        } finally {
            setBusy(false)
        }
    }
    const { name, from } = plan
    return (
        <div
            // a click on its plain words keeps the keyboard here, and with it Esc: Settings is behind it
            tabIndex={-1}
            className="fixed inset-0 z-[400] flex items-center justify-center bg-black/60 outline-none"
            onKeyDown={(event) => {
                if (event.key !== 'Escape') return
                event.preventDefault()
                event.stopPropagation()
                onClose()
            }}
        >
            <div className="w-[560px] max-w-[calc(100vw-32px)] max-h-[calc(100vh-48px)] overflow-y-auto rounded-lg border border-white/10 bg-[#1e1e20] shadow-2xl p-5 space-y-3" role="dialog" aria-modal="true" aria-label={`Remove ${name}`} data-testid="remove-mac-dialog">
                <h3 className="text-sm font-semibold text-white">Remove «{name}» from your Macs?</h3>
                <p className="text-xs text-gray-200" data-testid="remove-mac-what">
                    It is taken off on {macNames(from)}, and {from.length > 1 ? 'they are' : 'that one is'} taken off there. Sessions running on it go on there and leave the lists here.
                    {plan.names > 1 ? ` ${plan.names === 2 ? 'Both' : 'All'} of its names here go.` : ''}
                </p>
                <ul className="list-disc pl-5 space-y-1.5 text-xs text-gray-200">
                    {plan.madeLogins && <li>The lines and keys CLI Manager added are taken out, and connections still open are closed.</li>}
                    <li>Notices, jobs, checklists, loops and the inbox are no longer shared with it. Its own stay on it.</li>
                    <li data-testid="remove-mac-bot-copies">Copies of bots&apos; memory are deleted on both sides. On a Mac that is off they stay until CLI Manager is open there again.</li>
                </ul>
                {plan.offMembers.length > 0 && <p className="text-xs text-gray-400" data-testid="remove-mac-off-members">{macNames(plan.offMembers)} {plan.offMembers.length > 1 ? 'are' : 'is'} off: {name} is taken off there when {plan.offMembers.length > 1 ? 'they are' : 'it is'} on, and not before.</p>}
                {plan.off && <p className="text-xs text-gray-400" data-testid="remove-mac-off">It is off or does not answer. Its own side is cleaned when it is on and CLI Manager is open there.</p>}
                {plan.ownInto.length > 0 && (
                    <p className="text-xs text-amber-300" data-testid="remove-mac-own-key">
                        {name} can still sign in on {macNames(plan.ownInto)} with a key you added yourself (<code className="font-mono">~/.ssh/authorized_keys</code>). CLI Manager leaves that one.
                    </p>
                )}
                {plan.unknownInto.length > 0 && <p className="text-xs text-amber-300" data-testid="remove-mac-unknown">It is not known whether {name} has a key of yours on {macNames(plan.unknownInto)}. If it has, that key stays: see <code className="font-mono">~/.ssh/authorized_keys</code> there.</p>}
                {plan.ownFrom.length > 0 && <p className="text-xs text-gray-400">{macNames(plan.ownFrom)} can still sign in there the same way.</p>}
                {error && <p className="text-xs text-red-400" role="alert">{error}</p>}
                <div className="flex justify-end gap-2 pt-1">
                    <button ref={cancel} type="button" onClick={onClose} className="px-3 py-1.5 rounded text-xs bg-white/10 hover:bg-white/15 text-gray-200">Cancel</button>
                    <button type="button" disabled={busy} onClick={() => void remove()} className="px-3 py-1.5 rounded text-xs text-white bg-red-600 hover:bg-red-500 disabled:opacity-50" data-testid="remove-mac-confirm">Remove from group</button>
                </div>
            </div>
        </div>
    )
}
