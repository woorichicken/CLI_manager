/** `unknown`: no terminal host is connected, or it could not be told. Shown to nobody. */
export type TerminalHostLoginState = 'ok' | 'ended' | 'unknown'

/** The sessions that a terminal host of an ended login holds. */
export interface HostLoginEnded {
    sessions: number
    working: number
    fromOtherMacs: number
}

export const HOST_LOGIN_CHANNEL = 'terminal-host-login'

export const HOST_LOGIN_ENDED_TEXT = 'This Mac was logged out while your sessions kept running. Internet addresses, ssh and the keychain do not work in them, or in new ones.'

export function hostLoginEndedInbox(macName: string): string {
    return `${macName} was logged out while its sessions kept running: ssh and the keychain do not work in them. Press «End all and reopen» in CLI Manager there.`
}

export function workingNow({ working, sessions }: Pick<HostLoginEnded, 'working' | 'sessions'>): string {
    if (working === 0) return sessions === 1 ? 'It is not working now.' : 'None of them is working now.'
    return `${working} of ${sessions} ${working === 1 ? 'is' : 'are'} working now.`
}
