import { useEffect, useState } from 'react'

/**
 * Settings › Remote hosts «Sessions other Macs started here» (decision 0024): this Mac shows, in its own sidebar, the
 * tmux sessions another Mac's remote sessions run here — so this Mac's phone and Control API still reach them when
 * that Mac is off. Saved at once, like the host list.
 */
export function HostSessionsSetting() {
    const [enabled, setEnabled] = useState<boolean | null>(null)

    useEffect(() => {
        let cancelled = false
        void window.api.getHostSessions().then((value) => { if (!cancelled) setEnabled(value.enabled) }).catch(() => { if (!cancelled) setEnabled(false) })
        return () => { cancelled = true }
    }, [])

    const toggle = (): void => {
        const next = !enabled
        setEnabled(next)
        void window.api.setHostSessionsEnabled(next).then((value) => setEnabled(value.enabled)).catch(() => setEnabled(!next))
    }

    const on = enabled === true
    return (
        <div className="mb-6 pb-6 border-b border-white/10" data-testid="host-sessions-setting">
            <div className="flex items-center justify-between">
                <div>
                    <h3 className="text-sm font-semibold text-white">Sessions other Macs started here</h3>
                    <p className="text-xs text-gray-400 mt-1">
                        When another Mac opens a remote session on this Mac, show it here too, in the session folder «From other Macs». This
                        Mac&apos;s phone connection and Control API then reach it even when the other Mac is off. Ending it here leaves it running
                        for the other Mac. The terminal view only — Chat is not there yet.
                    </p>
                </div>
                <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label="Sessions other Macs started here"
                    disabled={enabled === null}
                    data-testid="host-sessions-switch"
                    onClick={toggle}
                    className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ml-4 ${on ? 'bg-emerald-600' : 'bg-white/20'}`}
                >
                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${on ? 'translate-x-6' : 'translate-x-1'}`} />
                </button>
            </div>
        </div>
    )
}
