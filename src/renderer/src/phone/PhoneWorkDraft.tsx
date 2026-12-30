import { Send } from 'lucide-react'
import { keptDrafts } from '../utils/keptDrafts'

type DraftStatus = { state: 'idle' } | { state: 'sending'; words: string } | { state: 'problem'; message: string }
interface WrittenFor {
    sessionId: string
    sessionName: string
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

/** Another answer is on its way: what became of the last one is not said of this one. The words stay. */
export function forgetProblem(key: string): void {
    if (drafts.get(key).status.state === 'problem') drafts.set(key, { status: IDLE })
}

/** The words for that one are not needed any more: it was answered another way. */
export function dropDraft(key: string, name: string): void {
    if (drafts.get(key).context?.name === name) drafts.set(key, { text: '', status: IDLE, context: undefined })
}

/**
 * Words go straight only to what was on the screen when they were begun. For anything else they stay, and one press makes
 * them the present one's. `name`: the present one; null: nothing here takes words now.
 */
export function PhoneWorkDraft({ draftKey, session, name, noun, label, isOff = false, testId, run, shownProblem, onSend }: {
    draftKey: string
    session: { id: string; name: string }
    name: string | null
    noun: 'answer' | 'question'
    label: string
    isOff?: boolean
    testId: string
    run?: string
    shownProblem?: string | null
    onSend: (words: string, sent: SentWords) => Promise<DraftSent>
}) {
    const { text, status, context } = drafts.use(draftKey)
    const isSending = status.state === 'sending'
    const isElsewhere = text !== '' && context?.name !== name
    const writtenFor = { sessionId: session.id, sessionName: session.name, name: name ?? '' }
    const send = async (): Promise<void> => {
        if (isSending || isElsewhere || name === null || !text.trim()) return
        // not randomUUID: the page may not be on https
        const sent: SentWords = context?.sent?.words === text ? { ...context.sent, again: true } : { sendId: `${Date.now()}-${Math.random()}`, words: text, run }
        const { isGone, isUnsure } = await drafts.send(draftKey, { state: 'sending', words: text }, (words) => onSend(words, sent), ({ back, problem }) => ({ status: problem ? { state: 'problem', message: problem } : IDLE, back }))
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
                        drafts.set(draftKey, { text: words, status: IDLE, context: words === '' ? undefined : text === '' ? writtenFor : context })
                    }}
                />
                {!isElsewhere && name !== null && (
                    <button type="submit" className="phone-bot-ask-send" aria-label={`Send ${testId === 'phone-work-own' ? 'answer' : 'reply'}`} data-acts data-testid={`${testId}-send`} disabled={isSending || isOff || !text.trim()}>
                        <Send size={16} />
                    </button>
                )}
            </form>
            {status.state === 'problem' && status.message !== shownProblem && <p className="phone-work-problem" role="alert" data-testid={`${testId}-problem`}>{status.message}</p>}
            {isElsewhere && !isSending && !isOff && name !== null && (
                <button key={name} type="button" className="phone-work-action" data-acts data-testid={`${testId}-use`} onClick={() => drafts.set(draftKey, { status: IDLE, context: writtenFor })}>
                    Use it here
                </button>
            )}
        </div>
    )
}

export function PhoneUnavailableWorkDraft({ draftKey }: { draftKey: string }) {
    const { text, status, context } = drafts.use(draftKey)
    if (!context) return null
    const isQuestion = draftKey.startsWith('screen:')
    const isSending = status.state === 'sending'
    const label = isQuestion ? 'Draft answer' : 'Draft reply'
    return (
        <article className="phone-work-item phone-work-body" data-testid="phone-work-unavailable-draft" data-session-id={context.sessionId}>
            <div className="phone-row-name-line">
                <span className="phone-row-name">{context.sessionName}</span>
                <span className="phone-work-by">{label}</span>
            </div>
            <p className="phone-work-note" role="status">
                This session is unavailable in Work.{isSending && ' Waiting for the send result.'}
            </p>
            <div className="phone-work-reply">
                <div className="phone-bot-ask-own">
                    <textarea
                        rows={1}
                        aria-label={`${label} for ${context.sessionName}`}
                        data-testid={isQuestion ? 'phone-work-own-input' : 'phone-work-reply-input'}
                        value={isSending ? status.words : text}
                        readOnly={isSending}
                        onChange={(event) => {
                            const words = event.target.value
                            drafts.set(draftKey, { text: words, status: IDLE, context: words === '' ? undefined : context })
                        }}
                    />
                </div>
                {status.state === 'problem' && <p className="phone-work-problem" role="alert">{status.message}</p>}
            </div>
        </article>
    )
}
