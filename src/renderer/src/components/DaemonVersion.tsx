import type { PtyDaemonRunning } from '../../../shared/types'

/**
 * Which app started the terminal daemon now running (decision 0023). It outlives app updates, so it is often older than
 * the app; amber then, with why.
 */
export function DaemonVersion({ daemon, appVersion }: { daemon: PtyDaemonRunning; appVersion: string }) {
    const started = new Date(daemon.startedAtMs)
    const older = daemon.version !== appVersion
    const since = `Running since ${started.toLocaleString('en-US')}.`
    return (
        <div
            data-testid="settings-daemon-version"
            data-older={older ? 'true' : undefined}
            className={`text-ds-meta ${older ? 'text-amber-300/80' : 'text-gray-500'}`}
            title={older ? `${since} It keeps your sessions through app updates, so it stays on the version that started it until every session in it has ended.` : since}
        >
            {daemon.version ? `daemon v${daemon.version}` : `daemon since ${started.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`}
        </div>
    )
}
