import type { InboxKind } from './types'

/** Another Mac a row belongs to; `url` is its own phone page, null when this phone cannot be sent there. */
export interface PhoneOwnerMac {
    id: string
    name: string
    reachable: boolean
    url: string | null
}

/** A session's request in the Mac's bell. `mac` null: a session of the Mac this phone is on. */
export interface PhoneInboxRequest {
    id: string
    mac: PhoneOwnerMac | null
    sessionId: string
    sessionName: string | null
    kind: InboxKind
    text: string
    url?: string
    at: number
    readAt?: number
}

/** An answer to a bot's question that never reached the bot: it can be sent again as it is. */
export interface PhoneUndeliveredAnswer {
    checklistId: string
    checklistTitle: string
    itemId: string
    n: number
    bot: string
    text: string
    answer: string
    note: string | null
}

/** GET /api/phone/inbox */
export interface PhoneInboxResponse {
    requests: PhoneInboxRequest[]
    undelivered: PhoneUndeliveredAnswer[]
}

/** POST /api/phone/inbox/read: one request, or every one; `clear` drops the read ones. */
export type PhoneInboxReadRequest = { id: string } | { all: true } | { clear: true }
