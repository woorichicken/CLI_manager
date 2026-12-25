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
    /** Answers that may have gone, each by itself. Not words to send: put in the box, one would answer the next question. */
    maybe: readonly MaybeGone[]
}
export interface MaybeGone { text: string; question: QuestionId; why: string }
export const NO_ANSWER: AnswerStatus = { sending: false, error: null, typedFor: null, maybe: [] }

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

export const withoutMaybe = (all: readonly MaybeGone[], text: string): MaybeGone[] => all.filter((one) => oneLine(one.text) !== oneLine(text))
export const withMaybe = (all: readonly MaybeGone[], one: MaybeGone): MaybeGone[] => [...withoutMaybe(all, one.text), one]

/** The item says what its answer is: the same words went, whether they are among those that may have or back in the box. */
export function useAnswerSeen(key: string, saved: string | undefined): void {
    const { text, status: { maybe, sending } } = answerDrafts.use(key)
    const inBox = !sending && saved !== undefined && text !== '' && oneLine(text) === oneLine(saved)
    const went = inBox || (saved !== undefined && withoutMaybe(maybe, saved).length < maybe.length)
    useEffect(() => {
        if (!went || saved === undefined) return
        const now = answerDrafts.get(key).status
        setAnswer(key, { maybe: withoutMaybe(now.maybe, saved), ...(inBox ? { error: null, typedFor: null } : {}) }, inBox ? '' : undefined)
    }, [went, inBox, key, saved])
}
