import type { PhoneSessionState } from './phone'
import type { SessionScreenState } from './types'
import type { EndedTurn } from './yourTurn'

interface PhoneWorkRowBase {
    key: string
    sessionId: string
    /** when it was asked, or the turn ended (ms); 0: not known */
    at: number
    /** the request, the agent's last words or the error, on one line; '' when they could not be read */
    text: string
    /**
     * The conversation a reply goes to (`ChatSendOptions.draftTarget`). Absent: it is not known, or it is on another
     * machine, where these words may be the turn's before — the row opens its session instead.
     */
    target?: string
}

/** One row of the Work screen's «Your turn», as the Mac's (`workTurns`, `keepsTurn`). */
export type PhoneWorkTurn = PhoneWorkRowBase & (
    | { kind: 'request'; requestId: string; url?: string; linkHidden?: true }
    | { kind: 'finished' }
    | { kind: 'error' }
)

/** A turn that ended with nothing for the person: automated, or over a day old. */
export interface PhoneFinishedTurn extends PhoneWorkRowBase {
    /** what it came after: a session's name, Autocron, a client of the API */
    source?: string
}

/** What GET /api/phone/sessions?work=1 adds for the Work screen. */
export interface PhoneWork {
    /** this run of the Mac's app: a phone sending words again says which run they went to first */
    run?: string
    /** bots first, then the newest */
    turns: PhoneWorkTurn[]
    finished: PhoneFinishedTurn[]
    /** ended turns whose words are still being read: in neither list yet */
    checking: number
    /** the session tree while the Mac's «Show Session Tree» is off, which Work does not follow */
    tree?: { rows: Array<{ id: string; depth: number }>; unlinked: string[] }
    /** the sessions here that are another Mac's bots, the ones taken off the sidebar left out */
    otherBots: string[]
}

/** POST /api/phone/work/done — Done and Clear, for the turns the phone shows; one that ended since stays */
export interface PhoneWorkDoneRequest {
    turns: EndedTurn[]
}

/** Nothing runs and nothing asks in a session with no terminal, or whose program ended: the Mac's Work has both as idle. */
export function screenStateOf(state: PhoneSessionState): SessionScreenState {
    return state === 'stopped' || state === 'exited' ? 'idle' : state
}
