/** The starred messages as a phone gets them (decision 0032, amended 2026-12-26): to read, the same for every device that may look. */
export interface PhoneStar {
    id: string
    /** «You», an agent, or the session that typed it */
    by: string
    saidAt: number
    preview: string
    note: string | null
    sessionName: string
    workspaceName: string
    /** The listed session that holds the conversation now; null: it is closed. */
    sessionId: string | null
}

export interface PhoneStarsResponse {
    /** Newest star first. */
    stars: PhoneStar[]
    /** How many older ones the phone may read, past what one answer holds. */
    older: number
    /** How many the phone is not given: their session is not one it could see. */
    macOnly: number
}

export interface PhoneStarText {
    text: string
}
