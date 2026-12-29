import { useEffect, useRef, useState } from 'react'
import { Button, Dialog, DialogActions } from '../ui'
import { macNames, type GroupRemovePlan } from '../../../../shared/macGroup'

/** Settings › My Macs › Remove from group… (decision 0035): what goes, and what stays because the person set it up. */
export function RemoveMacDialog({ macId, onClose }: { macId: string; onClose: () => void }) {
    const [plan, setPlan] = useState<GroupRemovePlan | null>(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const cancel = useRef<HTMLButtonElement>(null)
    const refusal = useRef<HTMLParagraphElement>(null)
    const close = useRef(onClose)
    close.current = onClose
    const removing = useRef(false)
    const read = useRef<() => Promise<void>>(async () => undefined)
    useEffect(() => {
        let latest = 0
        let isShown = false
        read.current = async () => {
            const mine = ++latest
            const next = await window.api.planMacRemoval(macId).catch(() => undefined)
            if (mine !== latest) return
            if (next) {
                isShown = true
                setPlan(next)
            // its own answer says how a removal went
            } else if (!removing.current && (next === null || !isShown)) close.current()
        }
        void read.current()
        const stop = window.api.onMacGroupChanged(() => void read.current())
        return () => {
            latest = -1
            stop()
        }
    }, [macId])
    const isOpen = plan !== null
    useEffect(() => { if (isOpen) cancel.current?.focus() }, [isOpen])
    // the pressed button lost the keyboard while it was off; on a button, one more Enter would close or remove unread
    useEffect(() => { if (error) refusal.current?.focus() }, [error])
    if (!plan) return null
    const remove = async (): Promise<void> => {
        setBusy(true)
        setError(null)
        removing.current = true
        try {
            const answer = await window.api.removeFromMacGroup(macId, plan)
            if (answer.ok) return onClose()
            await read.current()
            setError(answer.message)
        } catch {
            setError('Could not take it out. Nothing was changed.')
        } finally {
            removing.current = false
            setBusy(false)
        }
    }
    const { name, from } = plan
    return (
        <Dialog
            title={<h3>Remove «{name}» from your Macs?</h3>}
            role="dialog"
            aria-modal="true"
            aria-label={`Remove ${name}`}
            data-testid="remove-mac-dialog"
            layer={{
                tabIndex: -1,
                style: { zIndex: 400 },
                onKeyDown: event => {
                    if (event.key !== 'Escape') return
                    event.preventDefault()
                    event.stopPropagation()
                    onClose()
                }
            }}
        >
            <div className="space-y-3">
                <p data-testid="remove-mac-what">
                    It is taken off on {macNames(from)}, and {from.length > 1 ? 'they are' : 'that one is'} taken off there. Sessions running on it go on there and leave the lists here.
                    {plan.names > 1 ? ` ${plan.names === 2 ? 'Both' : 'All'} of its names here go.` : ''}
                </p>
                <ul className="list-disc pl-5 space-y-1.5">
                    <li>Messages queued here for sessions on that Mac will be discarded. Copy them before removing it.</li>
                    {plan.madeLogins && <li>The lines and keys CLI Manager added are taken out, and connections still open are closed.</li>}
                    <li>Notices, jobs, checklists, loops and the inbox are no longer shared with it. Its own stay on it.</li>
                    <li data-testid="remove-mac-bot-copies">Copies of bots&apos; memory are deleted on both sides. On a Mac that is off they stay until CLI Manager is open there again.</li>
                </ul>
                {plan.offMembers.length > 0 && <p className="text-ds-ink-2" data-testid="remove-mac-off-members">{macNames(plan.offMembers)} {plan.offMembers.length > 1 ? 'are' : 'is'} off: {name} is taken off there when {plan.offMembers.length > 1 ? 'they are' : 'it is'} on, and not before.</p>}
                {plan.off && <p className="text-ds-ink-2" data-testid="remove-mac-off">It is off or does not answer. Its own side is cleaned when it is on and CLI Manager is open there.</p>}
                {plan.ownInto.length > 0 && (
                    <p className="text-amber-300" data-testid="remove-mac-own-key">
                        {name} can still sign in on {macNames(plan.ownInto)} with a key you added yourself (<code className="font-mono">~/.ssh/authorized_keys</code>). CLI Manager leaves that one.
                    </p>
                )}
                {plan.unknownInto.length > 0 && <p className="text-amber-300" data-testid="remove-mac-unknown">It is not known whether {name} has a key of yours on {macNames(plan.unknownInto)}. If it has, that key stays: see <code className="font-mono">~/.ssh/authorized_keys</code> there.</p>}
                {plan.ownFrom.length > 0 && <p className="text-ds-ink-2">{macNames(plan.ownFrom)} can still sign in there the same way.</p>}
                {plan.unknownFrom.length > 0 && <p className="text-ds-ink-2" data-testid="remove-mac-unknown-from">It is not known whether {macNames(plan.unknownFrom)} can still sign in there with a key of yours.</p>}
                {error && <p ref={refusal} tabIndex={-1} className="text-ds-danger outline-none" role="alert">{error}</p>}
            </div>
            <DialogActions>
                <Button ref={cancel} onClick={onClose}>Cancel</Button>
                <Button variant="danger" disabled={busy} onClick={() => void remove()} data-testid="remove-mac-confirm">Remove from group</Button>
            </DialogActions>
        </Dialog>
    )
}
