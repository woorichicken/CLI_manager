/** The memo of a session that was closed: kept until the person deletes it. */
export interface ClosedMemo {
    sessionId: string
    name: string
    /** the workspace the session was in */
    folder: string
    /** its pages that held something, first page first */
    pages: string[]
    closedAt: number
}
