import { keptDrafts } from './keptDrafts'

/** A question as an answer is meant for it; an older app gives it no id. */
export type QuestionId = string | number

export interface AnswerStatus {
    sending: boolean
    error: string | null
    /** the question the words were begun for: another one can take its place while they are typed */
    typedFor: QuestionId | null
}
export const NO_ANSWER: AnswerStatus = { sending: false, error: null, typedFor: null }

/** An answer being written, by the item it is for (`answerKey`): it outlives its box, its list and its question. */
export const answerDrafts = keptDrafts<AnswerStatus>(NO_ANSWER)

/** `owner`: the Mac the checklist is on, when that is another — two Macs can hold checklists of the same id. */
export const answerKey = (owner: string | undefined, checklistId: string, itemId: string): string => `${owner ?? ''}/${checklistId}/${itemId}`
