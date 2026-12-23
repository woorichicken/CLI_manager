import type { PtyDaemonRunning } from '../../../shared/types'

/**
 * Whose code the terminal daemon runs (decision 0023). It outlives app updates and changes to the new version in place;
 * amber while it has not, with why.
 */
export function DaemonVersion({ daemon, appVersion }: { daemon: PtyDaemonRunning; appVersion: string }) {
    const started = new Date(daemon.startedAtMs)
    const older = daemon.version !== appVersion
    const since = `Running since ${started.toLocaleString()}.`
    return (
        <div
            data-testid="settings-daemon-version"
            data-older={older ? 'true' : undefined}
            className={`text-[10px] ${older ? 'text-amber-300/80' : 'text-gray-500'}`}
            title={older ? `${since} It could not change to this version yet, so it goes on as it was — your sessions in it are fine. The next time the app starts it tries again.` : since}
        >
            {daemon.version ? `daemon v${daemon.version}` : `daemon since ${started.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}`}
        </div>
    )
}
