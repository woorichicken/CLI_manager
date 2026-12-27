import { keptDrafts } from './keptDrafts'

interface QuestionStatus {
    sending: boolean
    /** the question (`PromptMenu.dialog`) the words were begun for; null once it has gone, as the next may read the same */
    typedFor: string | null
    /** another question took its place: the next send answers that one */
    changed: boolean
}

const NOTHING_WRITTEN: QuestionStatus = { sending: false, typedFor: null, changed: false }

/** An answer being written on a Work card, by session: it outlives the card, which a filter, a group or a longer list takes away. */
export const questionDrafts = keptDrafts<QuestionStatus>(NOTHING_WRITTEN)

export function writeAnswer(sessionId: string, dialog: string, text: string): void {
    const kept = questionDrafts.get(sessionId)
    questionDrafts.set(sessionId, text === '' ? { text, status: NOTHING_WRITTEN } : { text, status: { ...kept.status, typedFor: kept.text ? kept.status.typedFor : dialog } })
}

/** The session's question has gone: the words stay, and a question that comes up later is another one. */
export function questionOver(sessionId: string): void {
    const { text, status } = questionDrafts.get(sessionId)
    if (text !== '' && status.typedFor !== null) questionDrafts.set(sessionId, { status: { ...status, typedFor: null, changed: false } })
}

export function questionsOver(isWaiting: (sessionId: string) => boolean): void {
    for (const id of questionDrafts.ids()) if (!isWaiting(id)) questionOver(id)
}

/** False when the words were begun for another question: said once, then they are this one's. */
export function wordsAreFor(sessionId: string, dialog: string): boolean {
    const { status } = questionDrafts.get(sessionId)
    if (status.typedFor === dialog) return true
    questionDrafts.set(sessionId, { status: { ...status, typedFor: dialog, changed: true } })
    return false
}

/** One answer at a time for a session, whichever card it was pressed on. `deliver` says whether it was taken. */
export async function sendAnswer(sessionId: string, dialog: string, deliver: () => Promise<boolean>): Promise<void> {
    const { status } = questionDrafts.get(sessionId)
    if (status.sending) return
    const wordsAnswerIt = status.typedFor === dialog
    questionDrafts.set(sessionId, { status: { ...status, sending: true, changed: false } })
    let taken = false
    try {
        taken = await deliver()
    } finally {
        const kept = questionDrafts.get(sessionId)
        questionDrafts.set(sessionId, (taken && wordsAnswerIt) || kept.text === '' ? { text: '', status: NOTHING_WRITTEN } : { status: { ...kept.status, sending: false } })
    }
}
