import { useCallback, useEffect, useRef, useState } from 'react'
import type { ConversationSnapshot, PromptAnswerResult, PromptMenu } from '../../../shared/conversation'
import type { PhoneSession } from '../../../shared/phone'
import { chatPath, getJson, postJson } from './api'
import { rowAnswerChoices, rowAnswerText } from './rowAnswer'

type ReadMenu = { menu: PromptMenu | null; startedAt: number }
type Answered = { signature: string; at: number }

const ANSWER_SETTLE_MS = 1_000

export function PhoneRowAnswers({ session }: { session: PhoneSession }) {
    const [shown, setShown] = useState<ReadMenu | null>(null)
    const [sending, setSending] = useState<number | null>(null)
    const [answered, setAnswered] = useState<Answered | null>(null)
    const [refusal, setRefusal] = useState<string | null>(null)
    const reading = useRef(false)
    const readAgain = useRef(false)

    const read = useCallback(async (): Promise<void> => {
        if (reading.current) {
            readAgain.current = true
            return
        }
        reading.current = true
        try {
            do {
                readAgain.current = false
                const startedAt = Date.now()
                const next = await getJson<ConversationSnapshot>(`${chatPath(session.id, 'conversation')}?limit=1`).then(
                    (snapshot): ReadMenu => ({ menu: snapshot.prompt ?? null, startedAt }),
                    () => null
                )
                setShown(next)
            } while (readAgain.current)
        } finally {
            reading.current = false
        }
    }, [session.id])

    useEffect(() => {
        setAnswered(null)
        setRefusal(null)
    }, [session.id, session.question])

    const listRow = session
    useEffect(() => {
        void read()
    }, [read, listRow])

    const prompt = shown?.menu ?? null
    const choices = rowAnswerChoices(prompt)
    if (choices.length === 0 || !prompt || !shown) return null
    const done = answered !== null && answered.signature === prompt.signature && shown.startedAt < answered.at + ANSWER_SETTLE_MS

    const answer = async (optionIndex: number): Promise<void> => {
        if (sending !== null || done) return
        setSending(optionIndex)
        setRefusal(null)
        const result = await postJson<PromptAnswerResult>(chatPath(session.id, 'answer'), { answer: { signature: prompt.signature, optionIndex } }).catch(
            (error): PromptAnswerResult => ({ status: 'rejected', reason: 'not_running', message: error instanceof Error ? error.message : String(error) })
        )
        setSending(null)
        if (result.status === 'answered') {
            setAnswered({ signature: prompt.signature, at: Date.now() })
            return
        }
        setRefusal(result.reason === 'prompt_changed' ? 'The question changed on the Mac — here it is again.' : result.message)
        void read()
    }

    return (
        <div className="phone-row-answers" data-testid="phone-row-answers" data-session-id={session.id} data-answered={done ? 'true' : undefined}>
            {choices.map((option) => (
                <button
                    key={option.index}
                    type="button"
                    className="phone-row-answer"
                    data-testid="phone-row-answer"
                    data-option-index={option.index}
                    aria-busy={sending === option.index ? 'true' : undefined}
                    disabled={sending !== null || done}
                    title={rowAnswerText(option)}
                    onClick={() => void answer(option.index)}
                >
                    {rowAnswerText(option)}
                </button>
            ))}
            {done && (
                <span className="phone-row-answer-note" data-testid="phone-row-answer-sent" role="status">
                    Answered
                </span>
            )}
            {refusal && (
                <span className="phone-row-answer-note phone-row-answer-refused" data-testid="phone-row-answer-refused" role="status">
                    {refusal}
                </span>
            )}
        </div>
    )
}
