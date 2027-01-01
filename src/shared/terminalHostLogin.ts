/** `unknown`: no terminal host is connected, or it could not be told. Shown to nobody. */
export type TerminalHostLoginState = 'ok' | 'ended' | 'unknown'

/** All that ending the terminal host and the app's own shells ends. */
export interface SessionsToEnd {
    sessions: number
    working: number
    /** Of these no screen is read here, so whether they work cannot be told. */
    unseen: number
    fromOtherMacs: number
}

/** `ending` is null when the terminal host did not say what it runs. */
export interface HostLoginEnded {
    ending: SessionsToEnd | null
}

export const HOST_LOGIN_CHANNEL = 'terminal-host-login'

export const HOST_LOGIN_ENDED_TEXT = 'This Mac was logged out while your sessions kept running. Internet addresses, ssh and the keychain do not work in them.'

export function hostLoginEndedInbox(macName: string): string {
    return `${macName} was logged out while its sessions kept running: ssh and the keychain do not work in them. Press «End all and reopen» at the bottom of the window.`
}

export function workingNow({ working, unseen, sessions }: Pick<SessionsToEnd, 'working' | 'unseen' | 'sessions'>): string {
    const seen = `${working} of ${sessions} working now.`
    if (unseen === 0) return working === 0 ? 'None is working now.' : seen
    const notSeen = `Whether ${unseen} ${unseen === 1 ? 'session is' : 'sessions are'} working is not known.`
    return working === 0 ? notSeen : `${seen} ${notSeen}`
}
