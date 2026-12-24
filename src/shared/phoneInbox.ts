import type { ReadRequest } from './sharedInbox'
import type { InboxKind } from './types'

/** Another Mac a row belongs to; `url` is its own phone page, null when this phone cannot be sent there. */
export interface PhoneOwnerMac {
    id: string
    name: string
    reachable: boolean
    url: string | null
    /** Why a tap goes nowhere, while `url` is null. */
    why?: string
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
    /** It has a link this phone is not given: not a web address, one of the Mac itself, one that holds a key, or, for a view-only device, one that may sign someone in. */
    linkHidden?: true
    at: number
    readAt?: number
}

/** An answer to a bot's question that never reached the bot: it can be sent again as it is. */
export interface PhoneUndeliveredAnswer {
    /** The answer, not the item: one written since is another one. Absent: saved before answers had ids. */
    answerId?: string
    checklistId: string
    checklistTitle: string
    itemId: string
    n: number
    bot: string
    text: string
    answer: string
    note: string | null
}

/** An answer its bot is not known to have. `unconfirmed`: it may have arrived, so it is not sent again from here. */
export interface PhoneSentAnswer extends PhoneUndeliveredAnswer {
    state: 'sending' | 'undelivered' | 'unconfirmed'
}

/** GET /api/phone/inbox */
export interface PhoneInboxResponse {
    requests: PhoneInboxRequest[]
    undelivered: PhoneUndeliveredAnswer[]
    /** What became of the others that are not known to have arrived, for the one this phone just sent again. */
    pending?: PhoneSentAnswer[]
}

/** POST /api/phone/inbox/read: the requests as the phone shows them (`seenAt`: their `at`); one asked again since is a new one, and stays. */
export interface PhoneInboxReadRequest {
    requests: ReadRequest[]
}

/** POST /api/phone/inbox/send-again: the words stay on the Mac, which has them whole. */
export type PhoneSendAgainRequest = Pick<PhoneUndeliveredAnswer, 'checklistId' | 'itemId' | 'answerId'>
