import { Send } from 'lucide-react'
import { keptDrafts } from '../utils/keptDrafts'

type DraftStatus = { state: 'idle' } | { state: 'sending' } | { state: 'problem'; message: string }
interface WrittenFor {
    sessionId: string
    /** the name of the turn or the question that was on the screen; '' once that one has gone */
    name: string
    sent?: SentWords
}
/** Words sent, and what became of them is not known: sent again as they are they go under the same number, and the Mac types them once. */
export interface SentWords {
    sendId: string
    words: string
    run?: string
    again?: true
}
export interface DraftSent {
    /** the words come back into the box */
    back: boolean
    problem?: string
    /** they may have gone all the same */
    isUnsure?: boolean
    /** they came back because what they were for has gone */
    isGone?: boolean
}

const IDLE: DraftStatus = { state: 'idle' }

/** Replies and answers being written in Work, by row: only the words and the name of what they are for, so they outlive the row. */
const drafts = keptDrafts<DraftStatus, WrittenFor>(IDLE)
export const useWorkDrafts = drafts.useAll
export const useHasDraft = (key: string): boolean => drafts.use(key).text !== ''

/** What the words were for has gone, unless it is still the one of that `name`: one that comes up later is another, whatever it reads. */
export function releaseDraft(key: string, name?: string): void {
    const { context } = drafts.get(key)
    if (context && context.name !== name) drafts.set(key, { context: { ...context, name: '' } })
}

/** The words for that one are not needed any more: it was answered another way. */
export function dropDraft(key: string, name: string): void {
    if (drafts.get(key).context?.name === name) drafts.set(key, { text: '', status: IDLE, context: undefined })
}

/**
 * Words go straight only to what was on the screen when they were begun. For anything else they stay, and one press makes
 * them the present one's. `name`: the present one; null: nothing here takes words now.
 */
export function PhoneWorkDraft({ draftKey, sessionId, name, noun, label, isOff = false, testId, run, onSend }: {
    draftKey: string
    sessionId: string
    name: string | null
    noun: 'answer' | 'question'
    label: string
    isOff?: boolean
    testId: string
    run?: string
    onSend: (words: string, sent: SentWords) => Promise<DraftSent>
}) {
    const { text, status, context } = drafts.use(draftKey)
    const isSending = status.state === 'sending'
    const isElsewhere = text !== '' && context?.name !== name
    const send = async (): Promise<void> => {
        if (isSending || isElsewhere || name === null || !text.trim()) return
        // not randomUUID: the page may not be on https
        const sent: SentWords = context?.sent?.words === text ? { ...context.sent, again: true } : { sendId: `${Date.now()}-${Math.random()}`, words: text, run }
        const { isGone, isUnsure } = await drafts.send(draftKey, { state: 'sending' }, (words) => onSend(words, sent), ({ back, problem }) => ({ status: problem ? { state: 'problem', message: problem } : IDLE, back }))
        drafts.set(draftKey, { context: { ...drafts.get(draftKey).context!, sent: isUnsure ? sent : undefined } })
        if (isGone) releaseDraft(draftKey)
    }
    return (
        <div className="phone-work-reply">
            {isElsewhere && !isSending && <p className="phone-work-earlier" data-testid={`${testId}-earlier`}>Written for an earlier {noun}</p>}
            <form
                className="phone-bot-ask-own"
                onSubmit={(event) => {
                    event.preventDefault()
                    void send()
                }}
            >
                <textarea
                    rows={1}
                    value={text}
                    readOnly={isSending || isOff}
                    placeholder={`${label}…`}
                    aria-label={label}
                    data-testid={`${testId}-input`}
                    onChange={(event) => {
                        const words = event.target.value
                        drafts.set(draftKey, { text: words, status: IDLE, context: words === '' ? undefined : text === '' ? { sessionId, name: name ?? '' } : context })
                    }}
                />
                {!isElsewhere && name !== null && (
                    <button type="submit" className="phone-bot-ask-send" aria-label={`Send ${testId === 'phone-work-own' ? 'answer' : 'reply'}`} data-acts data-testid={`${testId}-send`} disabled={isSending || isOff || !text.trim()}>
                        <Send size={16} />
                    </button>
                )}
            </form>
            {status.state === 'problem' && <p className="phone-work-problem" role="alert" data-testid={`${testId}-problem`}>{status.message}</p>}
            {isElsewhere && !isSending && !isOff && name !== null && (
                <button key={name} type="button" className="phone-work-action" data-acts data-testid={`${testId}-use`} onClick={() => drafts.set(draftKey, { status: IDLE, context: { sessionId, name } })}>
                    Use it here
                </button>
            )}
        </div>
    )
}
