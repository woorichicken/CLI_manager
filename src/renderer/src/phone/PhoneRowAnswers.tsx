import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import type { ConversationSnapshot, PromptAnswerResult, PromptMenu, PromptOption } from '../../../shared/conversation'
import type { PhoneSession } from '../../../shared/phone'
import { chatPath, getJson, sendToMac } from './api'
import { rowAnswerChoices, rowAnswerText } from './rowAnswer'
import { keptDrafts } from '../utils/keptDrafts'
import { answersOnCard, questionContext } from '../utils/work'
import { type DraftSent, dropDraft, forgetProblem, PhoneWorkDraft, releaseDraft, useHasDraft } from './PhoneWorkDraft'
import { PhoneWorkLine } from './PhoneWorkLine'

/** `listed`: the question the list had when it was read */
type ReadMenu = { menu: PromptMenu | null; startedAt: number; listed: string | undefined }
type Answered = { signature: string; at: number }

const ANSWER_SETTLE_MS = 1_000
type AnswerValue = { optionIndex: number } | { customText: string }
interface AnswerStatus {
    sending: AnswerValue | null
    answered: Answered | null
    /** the Mac did not say what it did with the last one */
    isUnsure: boolean
}
const NO_ANSWER_YET: AnswerStatus = { sending: null, answered: null, isUnsure: false }
const UNSURE = 'The Mac did not say whether it took your last answer. Look at the chat before you answer again.'
/** By session: a row that is taken away and drawn again finds its answer still on the way, and hears what became of it. */
const answering = keptDrafts<AnswerStatus>(NO_ANSWER_YET)

/** The question on a session's screen, read again with every list while `isOn`. Null: not read yet, the read failed, or the list has another question since. */
function useScreenQuestion(session: PhoneSession, isOn = true, onRead?: (prompt: PromptMenu | null) => void): { shown: ReadMenu | null; read: () => Promise<void> } {
    const [shown, setShown] = useState<ReadMenu | null>(null)
    const reading = useRef(false)
    const readAgain = useRef(false)
    const listed = useRef(session.question)
    listed.current = session.question
    const wanted = useRef(isOn)
    wanted.current = isOn
    const heard = useRef(onRead)
    heard.current = onRead

    const read = useCallback(async (): Promise<void> => {
        if (!wanted.current) return
        if (reading.current) {
            readAgain.current = true
            return
        }
        reading.current = true
        try {
            do {
                readAgain.current = false
                const [startedAt, asked] = [Date.now(), listed.current]
                const next = await getJson<ConversationSnapshot>(`${chatPath(session.id, 'conversation')}?limit=1`).then(
                    (snapshot): ReadMenu => ({ menu: snapshot.prompt ?? null, startedAt, listed: asked }),
                    () => null
                )
                if (next) heard.current?.(next.menu)
                setShown(wanted.current ? next : null)
            } while (readAgain.current && wanted.current)
        } finally {
            reading.current = false
        }
    }, [session.id])

    const listRow = session
    useEffect(() => {
        if (isOn) void read()
        else setShown(null)
    }, [read, listRow, isOn])
    return { shown: shown?.listed === session.question ? shown : null, read }
}

function useAnswers(session: PhoneSession, shown: ReadMenu | null, read: () => Promise<void>) {
    const { sending, answered, isUnsure } = answering.use(session.id).status
    const [refusal, setRefusal] = useState<string | null>(null)
    useEffect(() => setRefusal(null), [session.id, session.question])
    const listed = useRef(session.question)
    listed.current = session.question
    const prompt = shown?.menu ?? null
    const isDone = prompt !== null && answered !== null && answered.signature === prompt.signature && shown!.startedAt < answered.at + ANSWER_SETTLE_MS

    const answer = async (value: AnswerValue): Promise<DraftSent> => {
        if (!prompt || answering.get(session.id).status.sending || isDone) return { back: true, isGone: true }
        answering.set(session.id, { status: { sending: value, answered, isUnsure: false } })
        setRefusal(null)
        const result = await sendToMac<PromptAnswerResult>(chatPath(session.id, 'answer'), { answer: { signature: prompt.signature, ...value } }, ['answered'])
        const isTaken = result?.status === 'answered'
        answering.set(session.id, { status: { sending: null, answered: isTaken ? { signature: prompt.signature, at: Date.now() } : null, isUnsure: result === null } })
        if (isTaken) return { back: false }
        void read()
        if (result === null) return { back: true, isGone: true, isUnsure: true, problem: UNSURE }
        const problem = result.reason === 'prompt_changed' ? 'The question changed on the Mac — here it is again.' : result.message
        if (listed.current === session.question) setRefusal(problem)
        return { back: true, isGone: true, problem }
    }
    return { sending, isDone, problem: refusal ?? (isUnsure ? UNSURE : null), answer }
}

function Answers({ session, dialog, choices, answers: { sending, isDone, problem, answer }, onAnswered, children }: {
    session: PhoneSession
    dialog: string
    choices: readonly PromptOption[]
    answers: ReturnType<typeof useAnswers>
    onAnswered?: () => void
    children?: ReactNode
}) {
    const isSending = (index: number): boolean => sending !== null && 'optionIndex' in sending && sending.optionIndex === index
    return (
        <div className="phone-row-answers" data-testid="phone-row-answers" data-session-id={session.id} data-answered={isDone ? 'true' : undefined}>
            {choices.map((option) => (
                <button
                    key={`${option.index}:${dialog}`}
                    type="button"
                    className="phone-row-answer"
                    data-acts
                    data-testid="phone-row-answer"
                    data-option-index={option.index}
                    aria-busy={isSending(option.index) ? 'true' : undefined}
                    disabled={sending !== null || isDone}
                    title={rowAnswerText(option)}
                    onClick={() => void answer({ optionIndex: option.index }).then(({ back }) => !back && onAnswered?.())}
                >
                    {rowAnswerText(option)}
                </button>
            ))}
            {children}
            {isDone && (
                <span className="phone-row-answer-note" data-testid="phone-row-answer-sent" role="status">
                    Answered
                </span>
            )}
            {problem && (
                <span className="phone-row-answer-note phone-row-answer-refused" data-testid="phone-row-answer-refused" role="status">
                    {problem}
                </span>
            )}
        </div>
    )
}

export function PhoneRowAnswers({ session }: { session: PhoneSession }) {
    const { shown, read } = useScreenQuestion(session)
    const answers = useAnswers(session, shown, read)
    const choices = rowAnswerChoices(shown?.menu)
    return choices.length > 0 ? <Answers session={session} dialog={shown!.menu!.dialog} choices={choices} answers={answers} /> : null
}

/** A question in Work: a line, and unfolded its words, options and own answer, all of one reading of the screen. */
export function PhoneWorkQuestionLine({ draftKey, session, by, canRead, canAnswer, isOpen, onToggle, onOpen }: {
    draftKey: string
    session: PhoneSession
    by: string
    canRead: boolean
    canAnswer: boolean
    isOpen: boolean
    onToggle: () => void
    onOpen: () => void
}) {
    const { shown, read } = useScreenQuestion(session, isOpen && canRead, (prompt) => releaseDraft(draftKey, prompt?.dialog))
    // nobody watches a question that is not in the list: the next one may read the same
    useEffect(() => () => releaseDraft(draftKey), [draftKey, session.question])
    const answers = useAnswers(session, shown, read)
    const pick = (value: AnswerValue): Promise<DraftSent> => {
        forgetProblem(draftKey)
        return answers.answer(value)
    }
    const hasDraft = useHasDraft(draftKey) && canAnswer
    const prompt = shown?.menu ?? null
    const choices = prompt && answersOnCard(prompt) ? rowAnswerChoices(prompt) : []
    const context = prompt ? questionContext(prompt) : []
    const listed = session.question || 'Waiting for you'
    const isElsewhere = canAnswer && shown !== null && choices.length === 0
    return (
        <PhoneWorkLine
            kind="question" sessionId={session.id} press={prompt?.dialog ?? ''} tone="waiting" name={session.name} by={by} words={listed} hasDraft={hasDraft} isOpen={isOpen} onToggle={onToggle} bodyKey={prompt?.dialog}
            below={!(isOpen && canAnswer && choices.length > 0) && answers.problem && <p className="phone-work-problem" role="alert">{answers.problem}</p>}
        >
            {context.length > 0 && <p className="phone-work-question-context" data-testid="phone-work-question-context">{context.join('\n')}</p>}
            <p className="phone-work-question-text" data-testid="phone-work-question-text">{prompt?.question || listed}</p>
            {prompt && canAnswer && choices.length > 0 && (
                <Answers session={session} dialog={prompt.dialog} choices={choices} answers={{ ...answers, answer: pick }} onAnswered={() => dropDraft(draftKey, prompt.dialog)}>
                    {prompt.options.some((option) => option.custom) && (
                        <PhoneWorkDraft
                            draftKey={draftKey} session={session} name={prompt.dialog} noun="question" label="Write an answer" isOff={answers.isDone || answers.sending !== null} testId="phone-work-own"
                            shownProblem={answers.problem}
                            onSend={(customText) => answers.answer({ customText })}
                        />
                    )}
                </Answers>
            )}
            {!canAnswer && choices.length > 0 && <ul className="phone-work-options">{choices.map((option) => <li key={option.index}>{rowAnswerText(option)}</li>)}</ul>}
            <button type="button" className="phone-work-action" data-testid={isElsewhere ? 'phone-work-open-to-answer' : 'phone-work-open'} onClick={onOpen}>
                {isElsewhere ? 'Open to answer' : 'Open session'} <ChevronRight size={14} aria-hidden="true" />
            </button>
        </PhoneWorkLine>
    )
}
