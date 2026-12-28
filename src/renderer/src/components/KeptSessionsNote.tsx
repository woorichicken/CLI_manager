import { Button } from './ui'
import { useEffect, useState, type ReactElement } from 'react'

/**
 * Under Settings › Terminal «Keep Sessions Across Restarts» (QA-05). On: going back to a release without the terminal
 * host would leave its terminals running where no window reaches them — so say how to avoid it. Off, while the host
 * still runs terminals: a way to end them (each then offers a new shell in the app).
 */
export function KeptSessionsNote({ on }: { on: boolean }): ReactElement | null {
    const [count, setCount] = useState<number | null>(null)
    const [ending, setEnding] = useState(false)
    const [legacy, setLegacy] = useState(0)

    useEffect(() => {
        let current = true
        void window.api.ptyDaemonLegacyCount().then((n) => {
            if (current) setLegacy(n)
        })
        return () => {
            current = false
        }
    }, [])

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

    const endLegacy = async (): Promise<void> => {
        setEnding(true)
        try {
            await window.api.ptyDaemonEndLegacy()
            setLegacy(await window.api.ptyDaemonLegacyCount())
        } finally {
            setEnding(false)
        }
    }
    // An update that changed how the app talks to its terminal host left the earlier host running (QA-01).
    const legacyButton =
        legacy > 0 ? (
            <Button
                variant="danger"
                data-testid="end-legacy-sessions"
                disabled={ending}
                onClick={() => void endLegacy()}
                className="mt-2 mr-2"
                title="Left by an earlier version of CLI Manager; this version cannot show them"
            >
                {`End ${legacy} ${legacy === 1 ? 'terminal' : 'terminals'} left running by an earlier version`}
            </Button>
        ) : null

    if (on) {
        return (
            <>
            {legacyButton}
            <p className="text-ds-control text-ds-ink-2 mt-2" data-testid="kept-sessions-revert-note">
                Going back to an older version without this setting? Quit with Terminate All &amp; Quit first, or turn
                this off — otherwise the terminals it keeps go on running where no window reaches them.
            </p>
            </>
        )
    }
    if (!count) return legacyButton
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
        <>
        {legacyButton}
        <Button
            variant="danger"
            data-testid="end-kept-sessions"
            disabled={ending}
            onClick={() => void end()}
            className="mt-2"
            title="Each of them shows its history and starts a new shell when you press Enter"
        >
            {ending ? 'Ending…' : `End ${count} ${count === 1 ? 'session' : 'sessions'} kept running in the background`}
        </Button>
        </>
    )
}
