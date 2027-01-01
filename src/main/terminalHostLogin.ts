import type { HostLoginEnded, TerminalHostLoginState } from '../shared/terminalHostLogin'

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
            const [inHost, here] = await Promise.all([this.deps.whoInHost(), this.deps.whoHere()].map((name) => name.catch(() => null)))
            if (asked !== this.asking) return
            const seen = judgeHostLogin(inHost, here, this.deps.uid)
            if (seen === 'ok' || (seen === 'ended' && endedBefore)) return this.set(seen)
            endedBefore = seen === 'ended'
        }
    }

    private set(state: TerminalHostLoginState): void {
        if (state === this.current) return
        this.current = state
        this.deps.onChange(state)
    }
}

const count = (n: number, one: string, more: string): string => `${n} ${n === 1 ? one : more}`

export function reopenDialogFor({ sessions, working, fromOtherMacs }: HostLoginEnded, messagesHeld: number): { message: string; detail: string; buttons: string[]; defaultId: number; cancelId: number } {
    const detail = [
        `${count(sessions, 'session ends', 'sessions end')}${working > 0 ? `, ${working} of them working now` : ''}. CLI Manager opens again by itself: agents go on with their conversation, and every other terminal starts a new shell.`
    ]
    if (fromOtherMacs > 0) detail.push(`${count(fromOtherMacs, 'session', 'sessions')} that other Macs opened here ${fromOtherMacs === 1 ? 'ends' : 'end'} too. Press Enter in ${fromOtherMacs === 1 ? 'it' : 'them'} there to start again.`)
    if (messagesHeld > 0) detail.push(`${count(messagesHeld, 'message in Chat has', 'messages in Chat have')} not been sent and will be lost.`)
    return { message: 'End all sessions and reopen CLI Manager?', detail: detail.join('\n\n'), buttons: ['Cancel', 'End All and Reopen'], defaultId: 0, cancelId: 0 }
}
