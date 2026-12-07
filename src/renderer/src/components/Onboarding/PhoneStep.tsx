import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import type { PhoneState } from '../../../../shared/types'
import { CommandLine, Qr } from '../PhoneSettings'
import { GHOST_BUTTON, PRIMARY_BUTTON, ROW, StatusPill, StepFooter, StepTitle } from './wizardUi'

interface PhoneStepProps {
    onPhoneEnabled: (enabled: boolean) => void
    onBack: () => void
    onFinish: () => void
    finishing: boolean
}

function TailscalePill({ state }: { state: PhoneState | null }) {
    if (!state) return <StatusPill tone="busy" testId="wizard-tailscale"><Loader2 size={11} className="animate-spin" /> Checking…</StatusPill>
    const ts = state.tailscale
    if (!ts.found) return <StatusPill tone="muted" testId="wizard-tailscale">Not found</StatusPill>
    if (ts.stopped) return <StatusPill tone="warn" testId="wizard-tailscale">Switched off</StatusPill>
    return <StatusPill tone="ok" testId="wizard-tailscale">{ts.owner ? `Signed in as ${ts.owner}` : 'Signed in'}</StatusPill>
}

export function PhoneStep({ onPhoneEnabled, onBack, onFinish, finishing }: PhoneStepProps) {
    const [state, setState] = useState<PhoneState | null>(null)
    const [busy, setBusy] = useState(false)

    useEffect(() => {
        let alive = true
        window.api.getPhoneState({ tailscale: true }).then((next) => { if (alive) setState(next) }).catch(() => {})
        return () => { alive = false }
    }, [])

    const toggle = async (): Promise<void> => {
        if (!state) return
        setBusy(true)
        try {
            const next = await window.api.setPhoneEnabled(!state.running)
            setState(next)
            onPhoneEnabled(next.running)
        } finally {
            setBusy(false)
        }
    }

    const on = state?.running ?? false
    const noTailscale = state !== null && !state.tailscale.found
    return (
        <>
            <StepTitle optional title="Use it from your phone" sub="Read and answer your agents from the phone, and get an alert when one needs you." />
            <div className="space-y-2">
                <div className={ROW}>
                    <span>Tailscale on this Mac</span>
                    <TailscalePill state={state} />
                </div>
                {noTailscale ? (
                    <p className="text-xs text-gray-400" data-wizard-phone-later>
                        No Tailscale? You can set this up later in Settings › Phone.
                    </p>
                ) : (
                    <div className={ROW}>
                        <span>Phone connection <small className="ml-1.5 text-xs text-gray-500">127.0.0.1 only</small></span>
                        <button
                            type="button"
                            onClick={() => void toggle()}
                            disabled={busy || state === null}
                            aria-pressed={on}
                            className={`relative h-[18px] w-8 shrink-0 rounded-full transition-colors disabled:opacity-40 ${on ? 'bg-emerald-500' : 'bg-white/20'}`}
                            data-wizard-phone-toggle
                        >
                            <span className={`absolute left-0 top-[2px] h-[14px] w-[14px] rounded-full bg-white transition-transform ${on ? 'translate-x-4' : 'translate-x-[2px]'}`} />
                        </button>
                    </div>
                )}
                {state?.error && <p className="text-xs text-amber-300" data-wizard-phone-error>{state.error}</p>}
                {on && state && (
                    <div className="space-y-3 pt-1">
                        <div>
                            <p className="mb-1 text-[12.5px] text-gray-300">Run once in a terminal — Tailscale serves it to your own devices only. The app does not run this for you.</p>
                            <CommandLine text={state.serveCommand} testId="wizard-phone-serve-command" />
                        </div>
                        {state.tailscale.stopped && (
                            <p className="text-xs text-amber-300/90">Tailscale is switched off on this Mac. Turn it on from the Tailscale menu (Connect).</p>
                        )}
                        {state.phoneUrl && (
                            <div className="flex items-center gap-3.5">
                                <Qr text={state.phoneUrl} />
                                <p className="text-xs leading-relaxed text-gray-400">
                                    Scan on a phone signed in to the same Tailscale account.<br />
                                    <code className="break-all text-gray-300">{state.phoneUrl}</code>
                                </p>
                            </div>
                        )}
                    </div>
                )}
            </div>
            <StepFooter
                left={<button type="button" className={GHOST_BUTTON} onClick={onBack}>Back</button>}
                right={(
                    <>
                        {!on && <button type="button" className={GHOST_BUTTON} onClick={onFinish} disabled={finishing} data-wizard-later>Do this later</button>}
                        <button type="button" className={PRIMARY_BUTTON} onClick={onFinish} disabled={finishing} data-wizard-finish>Open CLI Manager →</button>
                    </>
                )}
            />
        </>
    )
}
