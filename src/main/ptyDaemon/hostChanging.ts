/** Why this app may be showing a terminal's screen from before: its daemon changes its code, or the connection to it dropped. */
export type HostBehind = 'updating' | 'reconnecting'

/** What someone hears whose input was refused for it. */
export const HOST_BEHIND: Record<HostBehind, { code: string; message: string }> = {
    updating: {
        code: 'host_updating',
        message: 'The background process that keeps this terminal is changing to the new version, so nothing more was typed. Send it again in a moment.'
    },
    reconnecting: {
        code: 'host_reconnecting',
        message: 'The connection to this terminal is coming back and its screen is not here yet, so nothing more was typed. Send it again in a moment.'
    }
}

/** Said to the person whose own keys waited for the daemon and came too late. The window shows one such line at a time. */
export function keysTooLate(sessions: string[]): string {
    return `Not sent in ${sessions.map((name) => `«${name}»`).join(', ')} — the background process that keeps the terminals took too long to change to the new version. Type it again.`
}

export function isHostBehindCode(code: string | undefined): boolean {
    return code === HOST_BEHIND.updating.code || code === HOST_BEHIND.reconnecting.code
}
