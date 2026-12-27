import type { PtyDaemonRunning } from '../../../shared/types'
import { daemonBehind } from '../utils/daemonVersion'

/**
 * Whose code the terminal daemon runs (decision 0023). It outlives app updates and changes to the new version in place;
 * amber while it has not, with why.
 */
export function DaemonVersion({ daemon, appVersion }: { daemon: PtyDaemonRunning; appVersion: string }) {
    const started = new Date(daemon.startedAtMs)
    const behind = daemonBehind(daemon, appVersion)
    const since = `Running since ${started.toLocaleString('en-US')}.`
    return (
        <div
            data-testid="settings-daemon-version"
            data-older={behind ? 'true' : undefined}
            className={`text-[10px] ${behind ? 'text-amber-300/80' : 'text-gray-500'}`}
            title={behind ? `${since} ${behind}` : since}
        >
            {daemon.version ? `daemon v${daemon.version}` : `daemon since ${started.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}`}
        </div>
    )
}
