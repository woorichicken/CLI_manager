import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { onShowHostLoginEnded } from '../utils/showHostLoginEnded'
import { HOST_LOGIN_ENDED_TEXT, workingNow, type HostLoginEnded } from '../../../shared/terminalHostLogin'

const COUNT_AGAIN_MS = 5_000

/** The terminal host outlived a log-out of this Mac: what that breaks, and the way out of it (decision 0023). */
export function HostLoginEndedBand() {
    const [ended, setEnded] = useState<HostLoginEnded | null>(null)
    const [hidden, setHidden] = useState(false)
    const shown = ended !== null && !hidden
    useEffect(() => {
        let heard = false
        const stop = window.api.onTerminalHostLoginEnded((next) => {
            heard = true
            setEnded(next)
        })
        void window.api.getTerminalHostLoginEnded().then((first) => {
            if (!heard) setEnded(first)
        }).catch(() => {})
        return stop
    }, [])
    useEffect(() => onShowHostLoginEnded(() => setHidden(false)), [])
    useEffect(() => {
        if (!shown) return
        const timer = setInterval(() => void window.api.getTerminalHostLoginEnded().then(setEnded).catch(() => {}), COUNT_AGAIN_MS)
        return () => clearInterval(timer)
    }, [shown])
    if (!shown) return null
    return (
        <div role="status" data-testid="host-login-ended" className="w-full rounded-lg border border-amber-400/40 bg-ds-surface shadow-2xl no-drag flex flex-wrap items-center justify-end gap-2 pl-3 pr-1.5 py-2 text-xs text-gray-300">
            <div className="min-w-[240px] flex-1">
                <p>{HOST_LOGIN_ENDED_TEXT}</p>
                <p className="mt-1">Reopening fixes it, and agents pick up their saved conversations. {ended.ending && <span data-testid="host-login-working">{workingNow(ended.ending)}</span>}</p>
            </div>
            <button
                type="button"
                data-testid="host-login-reopen"
                onClick={() => void window.api.endAllAndReopen()}
                className="shrink-0 px-2 py-1 rounded border border-amber-400/40 text-amber-200 hover:bg-white/10 transition-colors"
            >
                End all and reopen…
            </button>
            <button type="button" aria-label="Hide" title="Hide — its line in the Inbox shows this again" onClick={() => setHidden(true)} className="shrink-0 p-1 rounded text-gray-400 hover:text-white hover:bg-white/10 transition-colors">
                <X size={12} />
            </button>
        </div>
    )
}
