import { useEffect } from 'react'
import { keptDrafts } from './keptDrafts'

/** A question as an answer is meant for it; an older app gives it no id. */
export type QuestionId = string | number

export type Answered = { ok: true } | { ok: false; message: string; /** Sent, and no answer came back: it may have gone. */ unknown?: true }

export interface AnswerStatus {
    sending: boolean
    error: string | null
    /** the question the words were begun for: another one can take its place while they are typed */
    typedFor: QuestionId | null
    /** An answer that may have gone. Not words to send: put in the box, it would become the answer to the next question. */
    maybe: { text: string; question: QuestionId; why: string } | null
}
export const NO_ANSWER: AnswerStatus = { sending: false, error: null, typedFor: null, maybe: null }

/** An answer being written, by the item it is for (`answerKey`): it outlives its box, its list and its question. */
export const answerDrafts = keptDrafts<AnswerStatus>(NO_ANSWER)

/** `owner`: the Mac the checklist is on, when that is another — two Macs can hold checklists of the same id. */
export const answerKey = (owner: string | undefined, checklistId: string, itemId: string): string => `${owner ?? ''}/${checklistId}/${itemId}`

export function setAnswer(key: string, change: Partial<AnswerStatus>, text?: string): void {
    const kept = answerDrafts.get(key)
    answerDrafts.set(key, { status: { ...kept.status, ...change }, ...(text === undefined ? {} : { text }) })
}

/** A copy from another Mac is on one line. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim()

/** The item says what its answer is: one that may have gone, went. */
export function useAnswerSeen(key: string, saved: string | undefined): void {
    const sent = answerDrafts.use(key).status.maybe?.text
    const went = sent !== undefined && saved !== undefined && oneLine(saved) === oneLine(sent)
    useEffect(() => {
        if (went) setAnswer(key, { maybe: null })
    }, [went, key])
}
