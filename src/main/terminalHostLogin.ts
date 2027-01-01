import { workingNow, type SessionsToEnd, type TerminalHostLoginState } from '../shared/terminalHostLogin'

/** Read again after this long before it is believed: a login that is still coming up answers a moment later. */
const SURE_AFTER_MS = 3_000
/** No answer, or one that says nothing: asked this often in all. */
const ATTEMPTS = 3

/**
 * What `id -un` printed in the terminal host and in the app, for the user with this uid. macOS answers a process whose
 * login has ended with the bare number: its name lookups go through the login's bootstrap port, which is gone. Measured
 * with such a port: the host's own os.userInfo() goes on answering over the connection it made before, its children do
 * not, and an address lookup can fail for want of a network just as well. So a child is asked, in both places.
 */
export function judgeHostLogin(inHost: string | null, here: string | null, uid: number): TerminalHostLoginState {
    const nameless = String(uid)
    if (!here || here === nameless || !inHost) return 'unknown'
    if (inHost === here) return 'ok'
    return inHost === nameless ? 'ended' : 'unknown'
}

export interface TerminalHostLoginDeps {
    uid: number
    whoInHost(): Promise<string | null>
    whoHere(): Promise<string | null>
    onChange(state: TerminalHostLoginState): void
    wait?(ms: number): Promise<void>
}

/**
 * Whether the terminal host (decision 0023) belongs to a login that has ended: it outlives a log-out of the Mac, and
 * nothing it starts from then on can use the network by name, ssh or the keychain, while the app beside it can.
 */
export class TerminalHostLogin {
    private current: TerminalHostLoginState = 'unknown'
    private asking = 0

    constructor(private readonly deps: TerminalHostLoginDeps) {}

    get state(): TerminalHostLoginState {
        return this.current
    }

    /** The app is connected to a terminal host, or not any more: a login only ends with the app, so this is when to ask. */
    async connected(up: boolean): Promise<void> {
        const asked = ++this.asking
        if (!up) return this.set('unknown')
        const wait = this.deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)))
        let endedBefore = false
        for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
            if (attempt > 0) await wait(SURE_AFTER_MS)
            if (asked !== this.asking) return
            const seen = await this.look()
            if (asked !== this.asking) return
            if (seen === 'ok' || (seen === 'ended' && endedBefore)) return this.set(seen)
            endedBefore = seen === 'ended'
        }
    }

    /** Asked once more right before all is ended for it: another host may be there by now. No answer changes nothing that is said. */
    async stillEnded(): Promise<boolean> {
        const asked = this.asking
        const seen = await this.look()
        if (asked !== this.asking) return false
        if (seen === 'ok') this.set(seen)
        return seen === 'ended' && this.current === 'ended'
    }

    private async look(): Promise<TerminalHostLoginState> {
        const [inHost, here] = await Promise.all([this.deps.whoInHost(), this.deps.whoHere()].map((name) => name.catch(() => null)))
        return judgeHostLogin(inHost, here, this.deps.uid)
    }

    private set(state: TerminalHostLoginState): void {
        if (state === this.current) return
        this.current = state
        this.deps.onChange(state)
    }
}

export interface ReopenSteps {
    stillEnded(): Promise<boolean>
    saveHistory(): Promise<void>
    /** What is known now, without asking: a host the app came to meanwhile is not known to be of an ended login. */
    knownEnded(): boolean
    endHost(): Promise<boolean>
    /** The app goes on as it is, and says why. */
    stay(why: StayDialog): void
    endRest(): Promise<void>
    open(): void
}

export async function endAllAndReopen(steps: ReopenSteps): Promise<void> {
    if (!(await steps.stillEnded())) return steps.stay(NOTHING_ENDED_DIALOG)
    await steps.saveHistory()
    // Nothing is waited for from here to the end: what is printed after the save is in no history.
    if (!steps.knownEnded()) return steps.stay(NOTHING_ENDED_DIALOG)
    if (!(await steps.endHost())) return steps.stay(HOST_STAYED_DIALOG)
    await steps.endRest()
    steps.open()
}

const count = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`

export function reopenDialogFor(ending: SessionsToEnd | null, messagesHeld: number): { message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number } {
    const detail = [
        ending ? `${count(ending.sessions, 'session ends', 'sessions end')}. ${workingNow(ending)}` : 'Every session that runs on this Mac ends. How many there are, and whether they are working, is not known: the background process that runs them did not say.',
        'CLI Manager then opens again by itself. Agents with a saved conversation pick it up; every other terminal starts a new shell.'
    ]
    if (ending?.fromOtherMacs) detail.push(`${count(ending.fromOtherMacs, 'of them was', 'of them were')} opened here by other Macs.`)
    if (messagesHeld > 0) detail.push(`${count(messagesHeld, 'message in Chat has', 'messages in Chat have')} not been sent and will be lost.`)
    return { message: 'End all sessions and reopen CLI Manager?', detail: detail.join('\n\n'), buttons: ['Cancel', 'End All and Reopen'], defaultId: 0, cancelId: 0 }
}

export interface StayDialog {
    message: string
    detail: string
    buttons: string[]
}

export const NOTHING_ENDED_DIALOG: StayDialog = {
    message: 'Nothing was ended',
    detail: 'Asked once more, the background process that runs your sessions did not confirm that its login has ended. If the notice is still there, try again in a moment.',
    buttons: ['OK']
}

export const HOST_STAYED_DIALOG: StayDialog = {
    message: 'CLI Manager was not reopened',
    detail: 'The background process that runs your sessions did not end, and opening again would lead back to it. What still runs in it is not known. Try again, or restart this Mac.',
    buttons: ['OK']
}
