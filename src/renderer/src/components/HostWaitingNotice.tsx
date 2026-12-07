import { useEffect, useState, type ReactElement } from 'react'

/**
 * Over a terminal whose session the terminal host holds but does not answer for (followup8 #2): the app waits — never a
 * second shell on its own — and says so, with a way to start a new shell for this session in the app instead. The
 * host's shell for it is then given up: ended once the host answers (QA-09).
 */
export function HostWaitingNotice({ id }: { id: string }): ReactElement | null {
    const [waiting, setWaiting] = useState(false)
    const [asked, setAsked] = useState(false)

    useEffect(
        () =>
            window.api.onTerminalHostWaiting(id, (now) => {
                setWaiting(now)
                if (!now) setAsked(false)
            }),
        [id]
    )

    if (!waiting) return null
    return (
        <div
            data-terminal-host-waiting={id}
            className="absolute inset-x-0 top-0 z-10 m-3 p-3 rounded border border-white/15 bg-gray-900/95 text-xs text-gray-200 flex items-center gap-3"
        >
            <span className="flex-1">
                Waiting for the terminal host — it holds this session&apos;s shell but does not answer.
            </span>
            <button
                type="button"
                disabled={asked}
                onClick={() => {
                    setAsked(true)
                    void window.api.startFreshTerminal(id)
                }}
                className="shrink-0 px-2.5 py-1 rounded bg-white/10 hover:bg-white/15 disabled:opacity-50"
                title="Starts a new shell for this session here; the one the host holds ends when the host answers"
            >
                Start a new shell
            </button>
        </div>
    )
}
