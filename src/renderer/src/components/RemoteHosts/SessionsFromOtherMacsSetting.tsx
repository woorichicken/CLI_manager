import { useEffect, useState } from 'react'

/**
 * Settings › Remote hosts «Sessions from other Macs» (decision 0024): another Mac opens sessions in this Mac's CLI Manager
 * over ssh, and this app shows them in «From other Macs» — so this Mac's phone and Control API reach them when that Mac is
 * off. Saved at once, like the host list.
 */
export function SessionsFromOtherMacsSetting() {
    const [enabled, setEnabled] = useState<boolean | null>(null)

    useEffect(() => {
        let cancelled = false
        void window.api.getSessionsFromOtherMacs().then((value) => { if (!cancelled) setEnabled(value.enabled) }).catch(() => { if (!cancelled) setEnabled(false) })
        const stop = window.api.onSessionsFromOtherMacsChanged((value) => setEnabled(value))
        return () => {
            cancelled = true
            stop()
        }
    }, [])

    const toggle = (): void => {
        const next = !enabled
        setEnabled(next)
        void window.api.setSessionsFromOtherMacs(next).then((value) => setEnabled(value.enabled)).catch(() => setEnabled(!next))
    }

    const on = enabled === true
    return (
        <div className="mb-6 pb-6 border-b border-white/10" data-testid="sessions-from-other-macs-setting">
            <div className="flex items-center justify-between">
                <div>
                    <h3 className="text-sm font-semibold text-white">Sessions from other Macs</h3>
                    <p className="text-xs text-gray-400 mt-1">
                        Other Macs whose Remote hosts entry for this Mac says «Open new sessions in CLI Manager» run their sessions here. They keep
                        running when that Mac is off, and show here in «From other Macs» — this Mac&apos;s phone and Control API reach them. Keep CLI
                        Manager open on this Mac. Closing one here leaves it running for the other Mac.
                    </p>
                </div>
                <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label="Sessions from other Macs"
                    disabled={enabled === null}
                    data-testid="sessions-from-other-macs-switch"
                    onClick={toggle}
                    className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ml-4 ${on ? 'bg-emerald-600' : 'bg-white/20'}`}
                >
                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${on ? 'translate-x-6' : 'translate-x-1'}`} />
                </button>
            </div>
        </div>
    )
}
