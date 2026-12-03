import type { PhoneSession, PhoneSessionState, PhoneSessionsResponse } from '../../../shared/phone'
import type { SessionScreenState } from '../../../shared/types'
import { statusBoard, type StatusColumn } from '../utils/board'
import { listedSessions } from './sessionListLines'

/**
 * The phone's Board (agent visualisation r3): the Mac Board's Status group as one column of groups —
 * Needs you · Done, not seen · Working · Idle, the same order and words (`statusBoard`). The phone has
 * one screen, so it has no Lead lanes; the Tree list already groups sessions under their lead.
 *
 * Everything comes from the list the page already polls (`/api/phone/sessions`): the same sessions as the
 * list (reply threads and Autocron's background sessions left out) in the same order, each placed by its
 * `state`. Pure, so T244 checks it without a page.
 */

/**
 * A phone row's state on the Mac Board's scale. The phone also says `stopped` (no terminal) and `exited`
 * (the program ended): nothing runs and nothing asks, so they sit with Idle — where the Mac Board puts a
 * session its status store has nothing for (BoardPage `stateOf` falls back to idle).
 */
export function boardStateOf(state: PhoneSessionState): SessionScreenState {
    return state === 'stopped' || state === 'exited' ? 'idle' : state
}

export interface PhoneBoardGroup {
    key: StatusColumn['key']
    title: string
    sessions: PhoneSession[]
}

export function phoneBoardGroups(data: PhoneSessionsResponse): PhoneBoardGroup[] {
    const sessions = listedSessions(data)
    const byId = new Map(sessions.map((session) => [session.id, session]))
    const stateOf = (id: string): SessionScreenState => boardStateOf(byId.get(id)?.state ?? 'idle')
    return statusBoard(
        sessions.map((session) => session.id),
        stateOf
    ).map((column) => ({ key: column.key, title: column.title, sessions: column.ids.map((id) => byId.get(id)!) }))
}
