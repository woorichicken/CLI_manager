import type { PhoneSessionState } from '../../shared/phone'
import type { SessionScreenStatus } from '../../shared/types'

/**
 * A phone list row's state from what main knows of the session: no terminal → stopped, the program ended → exited,
 * else the phone poller's dot (absent = idle). `done` is "Finished — not viewed yet" — the Mac sidebar's green dot,
 * from the phone poller's own marks (index.ts phoneUnseenDone). Pure, so it is tested without Electron.
 */
export function phoneSessionState(hasTerminal: boolean, exited: boolean, dot: Pick<SessionScreenStatus, 'state'> | undefined): PhoneSessionState {
    if (!hasTerminal) return 'stopped'
    if (exited) return 'exited'
    switch (dot?.state) {
        case 'waiting':
        case 'working':
        case 'error':
        case 'done':
            return dot.state
        default:
            return 'idle'
    }
}
