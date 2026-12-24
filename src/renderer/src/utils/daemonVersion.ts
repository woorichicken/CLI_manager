import type { PtyDaemonRunning } from '../../../shared/types'

const STAYS: Record<NonNullable<PtyDaemonRunning['stays']>, string> = {
    too_old: 'That version cannot change while it runs, so it stays on it until every session in it has ended. The one after it changes with the app.',
    off: '«Update the Background Process in Place» is off in Settings › Terminal, so it stays on this version until every session in it has ended.',
    not_asked: 'This copy of the app does not ask it to change, so it stays on this version until every session in it has ended.'
}
const TRIES_AGAIN = 'It has not changed to this version yet. The next time the app starts it tries again.'

/** The tooltip on «daemon v…»; null while it runs the app's own version. */
export function daemonBehind(daemon: PtyDaemonRunning, appVersion: string): string | null {
    if (daemon.version === appVersion) return null
    return `${daemon.stays ? STAYS[daemon.stays] : TRIES_AGAIN} Your sessions in it are fine.`
}
