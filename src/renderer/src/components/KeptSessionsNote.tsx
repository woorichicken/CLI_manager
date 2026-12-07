import { useEffect, useState, type ReactElement } from 'react'

/**
 * Under Settings › Terminal «Keep Sessions Across Restarts» (QA-05). On: going back to a release without the terminal
 * host would leave its terminals running where no window reaches them — so say how to avoid it. Off, while the host
 * still runs terminals: a way to end them (each then offers a new shell in the app).
 */
export function KeptSessionsNote({ on }: { on: boolean }): ReactElement | null {
    const [count, setCount] = useState<number | null>(null)
    const [ending, setEnding] = useState(false)

    useEffect(() => {
        if (on) return
        let current = true
        void window.api.ptyDaemonKeptCount().then((n) => {
            if (current) setCount(n)
        })
        return () => {
            current = false
        }
    }, [on])

    if (on) {
        return (
            <p className="text-xs text-gray-400 mt-2" data-testid="kept-sessions-revert-note">
                Going back to an older version without this setting? Quit CLI Manager first, or turn this off — otherwise
                the terminals it keeps go on running where no window reaches them.
            </p>
        )
    }
    if (!count) return null
    const end = async (): Promise<void> => {
        setEnding(true)
        try {
            await window.api.ptyDaemonEndKept()
            setCount(await window.api.ptyDaemonKeptCount())
        } finally {
            setEnding(false)
        }
    }
    return (
        <button
            type="button"
            data-testid="end-kept-sessions"
            disabled={ending}
            onClick={() => void end()}
            className="mt-2 px-3 py-1.5 text-xs rounded bg-white/10 hover:bg-white/15 text-gray-200 disabled:opacity-50"
            title="Each of them shows its history and starts a new shell when you press Enter"
        >
            {ending ? 'Ending…' : `End ${count} ${count === 1 ? 'session' : 'sessions'} kept running in the background`}
        </button>
    )
}
