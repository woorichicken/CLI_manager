import { powerMonitor } from 'electron'

/**
 * "The person is at the Mac": the one idle rule both places that ask it share.
 *
 * - "Finished — not viewed yet" (src/main/index.ts, UnseenDone): a turn that ends while the main window is in front
 *   but nobody is at the keyboard was not seen.
 * - The phone's alerts (src/main/phone/phoneSetup.ts `macInUse`): no push while someone is using the Mac.
 *
 * Each caller keeps its own other conditions (the main window focused, or any visible window focused) and its own
 * test override (`__atDesk`, `__phoneMacInUse`); only the idle clock and its limit live here, so the two cannot drift.
 */

/** Away from the Mac after this long without input: the screen may be locked or the person gone. */
export const AT_DESK_IDLE_SECONDS = 120

/** Pure, for tests: someone touched the Mac less than AT_DESK_IDLE_SECONDS ago. */
export function isAtDesk(idleSeconds: number): boolean {
    return idleSeconds < AT_DESK_IDLE_SECONDS
}

/** The system idle clock (every input device, not only this app's windows). */
export function personAtDesk(): boolean {
    return isAtDesk(powerMonitor.getSystemIdleTime())
}
