import type { OwnerMac } from './sharedCrons'
import type { InboxRequest } from './types'

const ABOUT_MAC = 'about-mac_'
export const ABOUT_THIS_MAC = `${ABOUT_MAC}this`

/** In place of a session's id: the app itself says something of a Mac, and there is no session to open or answer. */
export const aboutMac = (macId: string): string => ABOUT_MAC + macId
export const isAboutMac = ({ sessionId }: Pick<InboxRequest, 'sessionId'>): boolean => sessionId.startsWith(ABOUT_MAC)

/** A request in the bell's list: this Mac's, or one a session of another Mac sent there (decision 0034 slice 6). */
export interface InboxRow extends InboxRequest {
    owner?: OwnerMac
    /** What that Mac calls the session: it may not be in this Mac's list. */
    sessionName?: string | null
    /** Its link was left out on the way here. */
    linkHidden?: true
}

/** A request read here, or cleared after that: one repeated since then is a new one, and stays. */
export interface ReadRequest {
    id: string
    seenAt: number
    clear?: true
}
