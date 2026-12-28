import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Bell, CheckCircle2, Loader2, Smartphone, Trash2 } from 'lucide-react'
import qrcode from 'qrcode-generator'
import type { PhoneState } from '../../../shared/types'
import { usePhoneState } from '../hooks/usePhoneState'
import { PhoneConnectionsList } from './PhoneConnectionsList'
import { PhoneMacOrder } from './PhoneMacOrder'
import { Button, CopyButton, Switch } from './ui'

/**
 * Settings › Phone. One switch: on starts a small server on 127.0.0.1 for the phone page,
 * off closes it and cuts every phone off. The app never runs `tailscale serve` — it shows
 * the command (and the one that undoes it) for the person to run, then the phone address
 * as a QR code. Phones signed in to this Mac's Tailscale account get in; others pair with
 * a six-digit code shown here.
 */

export function CommandLine({ text, testId }: { text: string; testId: string }) {
    return (
        <div className="flex items-start gap-1">
            <code className="min-w-0 flex-1 block text-ds-meta text-ds-ink font-mono break-all bg-ds-page rounded p-2" data-testid={testId}>{text}</code>
            <CopyButton value={text} label="value" aria-label="Copy" />
        </div>
    )
}

export function Qr({ text }: { text: string }) {
    const src = useMemo(() => {
        const qr = qrcode(0, 'M')
        qr.addData(text)
        qr.make()
        return qr.createDataURL(4, 2)
    }, [text])
    return <img src={src} alt={`QR code for ${text}`} className="w-32 h-32 rounded bg-white p-1 [image-rendering:pixelated]" data-testid="phone-qr" />
}

function minutesLeft(iso: string): number {
    return Math.max(0, Math.ceil((new Date(iso).getTime() - Date.now()) / 60_000))
}

export function PhoneSettings({ onEnabledChange }: { onEnabledChange: (enabled: boolean) => void }) {
    const [state, setState] = usePhoneState()
    const [busy, setBusy] = useState(false)
    const [pushResult, setPushResult] = useState<string | null>(null)
    const [, tick] = useState(0)

    // the code's minutes count down while it shows
    useEffect(() => {
        if (!state?.pairing) return
        const timer = setInterval(() => tick((n) => n + 1), 15_000)
        return () => clearInterval(timer)
    }, [state?.pairing])

    const run = async (action: () => Promise<PhoneState>): Promise<void> => {
        setBusy(true)
        try {
            const next = await action()
            setState(next)
            return
        } finally {
            setBusy(false)
        }
    }

    const on = state?.running ?? false
    const toggle = (): void => {
        void run(async () => {
            const next = await window.api.setPhoneEnabled(!on)
            onEnabledChange(next.running)
            return next
        })
    }

    return (
        <div className="mb-8" data-testid="phone-settings">
            <h3 className="text-ds-label font-semibold text-white mb-1 flex items-center gap-2">
                <Smartphone size={14} className="text-ds-success" />
                Phone
            </h3>
            <p className="text-ds-control text-ds-ink-2 mb-4">
                See this Mac’s sessions on your phone — their chat and their terminal — answer questions and type, and get
                an alert when an agent needs you. The phone reaches the Mac over Tailscale; nothing is opened to the internet.
            </p>

            <Switch
                label={<>
                    Phone connection
                    {busy && <Loader2 size={14} className="inline ml-2 text-ds-ink-2 animate-spin" />}
                </>}
                description="Turning this off or quitting disconnects every phone."
                more="Off by default. On: a small server on 127.0.0.1 only, apart from the AI Control API. Off: it closes and every phone is cut off. Quitting the app turns it off too."
                checked={on}
                role="button"
                aria-pressed={on}
                data-testid="phone-toggle"
                disabled={busy || state === null}
                onClick={toggle}
            />

            {state?.error && (
                <p className="mt-3 text-ds-meta text-ds-warning flex items-start gap-1" data-testid="phone-error">
                    <AlertTriangle size={11} className="mt-0.5 shrink-0" />
                    <span>{state.error}</span>
                </p>
            )}

            {on && state && (
                <div className="mt-5 space-y-5">
                    <p className="text-ds-meta text-ds-success flex items-start gap-1" data-testid="phone-listening">
                        <CheckCircle2 size={11} className="mt-0.5 shrink-0" />
                        <span>
                            Listening on <code>{state.localUrl}</code> · {state.connected} connected
                        </span>
                    </p>

                    <PhoneConnectionsList state={state} onState={setState} />

                    <div>
                        <p className="text-ds-label text-ds-ink">1. Let the phone reach it — run once in a terminal</p>
                        <p className="text-ds-control text-ds-ink-2 mt-0.5 mb-1">
                            Tailscale serves it as HTTPS to your own devices only. The app does not run this for you.
                            Never use <code>tailscale funnel</code> — that is the public internet, and the app refuses it.
                        </p>
                        <CommandLine text={state.serveCommand} testId="phone-serve-command" />
                        <p className="text-ds-control text-ds-ink-2 mt-2 mb-1">To undo it later:</p>
                        <CommandLine text={state.serveOffCommand} testId="phone-serve-off-command" />
                    </div>

                    <div>
                        <p className="text-ds-label text-ds-ink">2. Open it on the phone</p>
                        {state.tailscale.stopped && (
                            <p className="text-ds-control text-ds-warning mt-1" data-testid="phone-tailscale-stopped">
                                Tailscale is switched off on this Mac, so no phone can reach it. Turn it on from the Tailscale menu
                                (Connect), or run <code>tailscale up</code>.
                            </p>
                        )}
                        {state.phoneUrl ? (
                            <div className="flex items-center gap-4 mt-2">
                                <Qr text={state.phoneUrl} />
                                <div className="min-w-0 space-y-1">
                                    <code className="block text-ds-control text-ds-ink break-all" data-testid="phone-url">{state.phoneUrl}</code>
                                    <p className="text-ds-control text-ds-ink-2">
                                        Scan with the phone’s camera. On iPhone, then Share → Add to Home Screen — alerts need the
                                        Home Screen app (iOS 16.4+).
                                    </p>
                                    {state.tailscale.owner && (
                                        <p className="text-ds-control text-ds-ink-2" data-testid="phone-owner">
                                            Phones signed in as <span className="text-ds-ink">{state.tailscale.owner}</span> get in without a code.
                                        </p>
                                    )}
                                </div>
                            </div>
                        ) : (
                            <p className="text-ds-control text-ds-warning mt-1" data-testid="phone-no-tailscale">
                                {state.tailscale.found
                                    ? 'Tailscale gives this Mac no MagicDNS name. Turn on MagicDNS and HTTPS in the Tailscale admin console.'
                                    : 'Tailscale was not found on this Mac. Install it on the Mac and the phone, and sign both in to the same account.'}
                            </p>
                        )}
                    </div>

                    <PhoneMacOrder
                        macs={state.macs ?? []}
                        disabled={busy}
                        onSave={(next) => run(() => window.api.setPhoneMacOrder(next))}
                    />

                    <div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-ds-label text-ds-ink">Pair another device</p>
                            {!state.pairing && (
                                <div className="flex flex-wrap gap-2">
                                    <Button
                                        data-testid="phone-pair-drive"
                                        onClick={() => void run(() => window.api.startPhonePairing('drive'))}
                                    >
                                        Code — can type
                                    </Button>
                                    <Button
                                        data-testid="phone-pair-watch"
                                        onClick={() => void run(() => window.api.startPhonePairing('watch'))}
                                    >
                                        Code — view only
                                    </Button>
                                </div>
                            )}
                        </div>
                        <p className="text-ds-control text-ds-ink-2 mt-0.5">
                            For a phone not signed in to this Mac’s Tailscale account. The code works for 10 minutes and 5 tries.
                        </p>
                        {state.pairing && (
                            <div className="mt-2 flex items-center gap-3">
                                <code className="text-2xl tracking-[0.3em] text-white font-mono" data-testid="phone-pair-code-mac">
                                    {state.pairing.code.slice(0, 3)} {state.pairing.code.slice(3)}
                                </code>
                                <span className="text-ds-control text-ds-ink-2">
                                    {state.pairing.role === 'watch' ? 'view only' : 'can type'} · {minutesLeft(state.pairing.expiresAt)} min left
                                </span>
                                <Button className="ml-auto" onClick={() => void run(() => window.api.cancelPhonePairing())}>
                                    Cancel
                                </Button>
                            </div>
                        )}
                    </div>

                    <div>
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <p className="text-ds-label text-ds-ink">Paired devices ({state.devices.length})</p>
                            {state.devices.length > 0 && (
                                <Button
                                    variant="danger"
                                    data-testid="phone-revoke-all"
                                    onClick={() => void run(() => window.api.revokeAllPhoneDevices())}
                                >
                                    Disconnect all
                                </Button>
                            )}
                        </div>
                        {state.devices.length === 0 ? (
                            <p className="text-ds-control text-ds-ink-2 mt-1">None. Your own phone on Tailscale needs no pairing.</p>
                        ) : (
                            <ul className="mt-2 space-y-1" data-testid="phone-devices">
                                {state.devices.map((device) => (
                                    <li key={device.id} className="flex items-center gap-2 text-ds-control text-ds-ink bg-white/5 rounded px-2 py-1.5" data-testid="phone-device">
                                        <Smartphone size={12} className="text-ds-ink-2" />
                                        <span className="flex-1 min-w-0 truncate">{device.label}</span>
                                        <span className="text-ds-ink-2">{device.role === 'watch' ? 'view only' : 'can type'}</span>
                                        <span className="text-ds-ink-2">{device.lastSeenAt ? new Date(device.lastSeenAt).toLocaleString() : ''}</span>
                                        <Button
                                            iconOnly
                                            variant="danger"
                                            aria-label="Disconnect this device now"
                                            title="Disconnect this device now"
                                            data-testid="phone-revoke"
                                            onClick={() => void run(() => window.api.revokePhoneDevice(device.id))}
                                        >
                                            <Trash2 size={12} />
                                        </Button>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </div>

                    <div className="flex items-center justify-between gap-2">
                        <div>
                            <p className="text-ds-label text-ds-ink flex items-center gap-1.5"><Bell size={12} /> Alerts</p>
                            <p className="text-ds-control text-ds-ink-2 mt-0.5">
                                {state.pushDevices} device{state.pushDevices === 1 ? '' : 's'} turned alerts on (the bell on the phone page, then Alerts). A
                                question, a request in the inbox or a finished turn; never while you use the app here.
                            </p>
                            {state.pushError && <p className="text-ds-control text-ds-warning mt-1" data-testid="phone-push-error">{state.pushError}</p>}
                            {pushResult && <p className="text-ds-control text-blue-300 mt-1" data-testid="phone-push-result">{pushResult}</p>}
                        </div>
                        <Button
                            data-testid="phone-test-push"
                            onClick={async () => {
                                const result = await window.api.testPhonePush()
                                setPushResult(result.status === 'sent' ? `Sent to ${result.devices} device${result.devices === 1 ? '' : 's'}.` : result.message)
                            }}
                        >
                            Send a test alert
                        </Button>
                    </div>
                </div>
            )}
        </div>
    )
}
