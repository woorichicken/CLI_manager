import type http from 'http'
import type { InboxRow } from '../../shared/sharedInbox'
import type { PhoneApiDeps } from './phoneApi'

/** The Mac's bell, every Mac's requests in it (InboxStore and SharedInbox). */
export interface PhoneInboxDeps {
    rows(): InboxRow[]
    /** False: no such request. */
    markRead(id: string): boolean
    markAllRead(): void
    clearRead(): number
}

/** The inbox routes; false when the path is none of them. */
export async function handlePhoneInbox(_req: http.IncomingMessage, _res: http.ServerResponse, _path: string, _method: string, _deps: PhoneApiDeps): Promise<boolean> {
    return false
}
