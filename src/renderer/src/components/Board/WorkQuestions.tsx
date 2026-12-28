import React, { useEffect, useState } from 'react'
import { ArrowUp } from 'lucide-react'
import clsx from 'clsx'
import type { PromptMenu } from '../../../../shared/conversation'
import type { ChecklistItemAsk } from '../../../../shared/types'
import { electronChatTransport } from '../../utils/electronChatTransport'
import type { NeedsYouRow } from '../../utils/bots'
import { formatAgo } from '../../utils/board'
import { questionDrafts, questionOver, sendAnswer, wordsAreFor, writeAnswer } from '../../utils/questionDrafts'
import { answersOnCard, QUESTIONS_SHOWN } from '../../utils/work'
import type { BotFaceInfo } from '../../hooks/useBotFaces'
import { BotFace } from '../BotFace'
import { useConversation } from '../ChatView/useConversation'
import { ItemAskBox } from '../Checklists/ItemAskBox'
import { Button } from '../ui'
import { BoardStatusIcon, type BoardCardModel } from './BoardCard'
import { Capped, goes, Matched, Section, useWork } from './WorkRows'

/** Claude Code's row under its menu; the card's own field says the same */
const CHAT_ABOUT_THIS = 'Chat about this'
/** Claude Code's short title over one question: `☐ Color` */
const QUESTION_TITLE = /^\s*[☐☒☑✔]\s+\S/

const CARD = 'min-w-0 rounded-[10px] bg-ds-surface ring-1 ring-white/10'

export type WorkQuestion =
    | { kind: 'screen'; key: string; card: BoardCardModel; by: string }
    /** a checklist item a bot marked «needs you» */
    | { kind: 'item'; key: string; face: BotFaceInfo; row: NeedsYouRow; ask: ChecklistItemAsk }

type CardAnswer = { optionIndex: number } | { customText: string }

interface AnswerState {
    sending: boolean
    refused: string | null
    answer: (prompt: PromptMenu, value: CardAnswer) => void
}

function useAnswer(sessionId: string, onAnswered: () => void): AnswerState {
    const { sending } = questionDrafts.use(sessionId).status
    const [refused, setRefused] = useState<string | null>(null)
    const answer = (prompt: PromptMenu, value: CardAnswer): void => {
        setRefused(null)
        void sendAnswer(sessionId, prompt.dialog, async () => {
            try {
                const result = await electronChatTransport.answerPrompt(sessionId, { signature: prompt.signature, ...value })
                if (result.status === 'rejected') setRefused(result.message)
                return result.status === 'answered'
            } catch (error) {
                setRefused(error instanceof Error ? error.message : String(error))
                return false
            }
        }).finally(onAnswered)
    }
    return { sending, refused, answer }
}

/** One press answers once: a key held down, or the Enter that ends a Korean syllable, sends nothing. */
function onlyAWholePress(event: React.KeyboardEvent): void {
    if (event.key === 'Enter' && (event.repeat || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) event.preventDefault()
}

/** A double-click must not go past the word that the question changed. */
function onlyTheFirstClick(event: React.MouseEvent): void {
    if (event.detail > 1) event.preventDefault()
}

function OwnAnswer({ sessionId, prompt, state }: { sessionId: string; prompt: PromptMenu; state: AnswerState }): React.ReactElement {
    const { text, status } = questionDrafts.use(sessionId)
    const send = (event: React.FormEvent): void => {
        event.preventDefault()
        const words = text.trim()
        if (!words || state.sending || !wordsAreFor(sessionId, prompt.dialog)) return
        state.answer(prompt, { customText: words })
    }
    return (
        <>
            <form onSubmit={send} className="flex h-9 items-center rounded-[7px] pl-3 pr-1.5 ring-1 ring-inset ring-white/10 focus-within:ring-ds-focus">
                <input
                    data-work-answer-input
                    aria-label="Write an answer"
                    placeholder="Write an answer"
                    value={text}
                    disabled={state.sending}
                    onChange={event => writeAnswer(sessionId, prompt.dialog, event.target.value)}
                    className="min-w-0 flex-1 bg-transparent text-ds-control text-ds-ink outline-none placeholder:text-gray-500"
                />
                <button type="submit" data-work-answer-send aria-label="Send answer" disabled={state.sending || !text.trim()} onClick={onlyTheFirstClick} className="ds-focus grid size-6 place-items-center rounded-[5px] bg-white/[0.08] text-ds-ink-2 disabled:opacity-40">
                    <ArrowUp size={13} />
                </button>
            </form>
            {status.changed && <p className="mt-1.5 text-ds-warning" role="alert">The question changed while you were typing — send again to answer this one.</p>}
        </>
    )
}

function Choices({ sessionId, prompt, compact, state }: { sessionId: string; prompt: PromptMenu; compact: boolean; state: AnswerState }): React.ReactElement {
    const { text } = questionDrafts.use(sessionId)
    // open on a kept answer, and still open once all of it is erased
    const [pressed, setPressed] = useState(text !== '')
    const writing = pressed || text !== ''
    const custom = prompt.options.some(option => option.custom)
    const choices = prompt.options.filter(option => !option.custom && !(custom && option.label === CHAT_ABOUT_THIS))
    const context = prompt.context.filter(line => !QUESTION_TITLE.test(line))
    const choose = (index: number) => (event: React.MouseEvent): void => {
        // the second click of a double-click must not land on a question that came up in between
        if (event.detail < 2) state.answer(prompt, { optionIndex: index })
    }
    return (
        <div onKeyDown={onlyAWholePress}>
            {context.length > 0 && <pre className="mb-3 whitespace-pre-wrap break-words font-mono text-ds-meta text-ds-ink-2" data-work-question-context>{context.join('\n')}</pre>}
            {compact ? (
                <div className="flex flex-wrap gap-1.5">
                    {choices.map(option => (
                        <Button key={option.index} data-work-option={option.index} title={option.description} disabled={state.sending} onClick={choose(option.index)} className="!h-auto min-h-7 max-w-full !shrink !whitespace-normal py-1 text-left">{option.label}</Button>
                    ))}
                    {custom && !writing && <button type="button" data-work-write onClick={() => setPressed(true)} className="ds-focus h-7 rounded px-2 text-ds-control text-ds-ink-2 hover:text-ds-ink">Write an answer</button>}
                </div>
            ) : (
                <div className="flex flex-col gap-1.5">
                    {choices.map(option => (
                        <button key={option.index} type="button" data-work-option={option.index} disabled={state.sending} onClick={choose(option.index)} className="ds-focus flex min-h-9 items-baseline gap-2.5 rounded-[7px] bg-white/5 px-3 py-2 text-left enabled:hover:bg-white/10 disabled:opacity-50">
                            <span className="w-2 shrink-0 text-gray-500">{option.number ?? '•'}</span>
                            <span className="min-w-0"><b className="font-semibold text-ds-ink">{option.label}</b>{option.description && <span className="ml-2.5 text-ds-ink-2">{option.description}</span>}</span>
                        </button>
                    ))}
                </div>
            )}
            {custom && (writing || !compact) && <div className="mt-1.5"><OwnAnswer sessionId={sessionId} prompt={prompt} state={state} /></div>}
        </div>
    )
}

function QuestionHead({ mark, name, by, ago }: { mark: React.ReactNode; name: string; by: string; ago: string }): React.ReactElement {
    return (
        <span className="flex items-center gap-2 text-ds-ink-2">
            {mark}
            <b className="truncate font-medium text-gray-300" data-work-question-name><Matched text={name} /></b>
            <span className="min-w-0 truncate"><Matched text={by} /></span>
            <span className="ml-auto shrink-0 tabular-nums">{ago}</span>
        </span>
    )
}

/** The question on a session's screen. The head opens the session beside the list; what a card cannot answer whole is answered there. */
export function ScreenQuestion({ card, by, compact }: { card: BoardCardModel; by: string; compact: boolean }): React.ReactElement {
    const { onShow, live } = useWork()
    const { snapshot, refresh } = useConversation(electronChatTransport, card.id, 1, live)
    const state = useAnswer(card.id, refresh)
    const prompt = snapshot?.prompt ?? null
    const gone = snapshot !== null && !snapshot.prompt
    useEffect(() => {
        if (gone) questionOver(card.id)
    }, [gone, card.id])
    const onCard = prompt !== null && answersOnCard(prompt)
    return (
        <article data-work-question={card.id} data-on-card={onCard ? 'true' : 'false'} className={clsx(CARD, compact ? 'px-3.5 py-3' : 'p-4')}>
            <button type="button" data-work-question-open={card.id} onClick={event => onShow(card.id, goes(event))} title="Click to open it beside the list" className="ds-focus block w-full rounded text-left">
                <QuestionHead mark={card.bot ? <BotFace bot={card.bot} size={compact ? 18 : 20} /> : <BoardStatusIcon state={card.state} size={14} />} name={card.name} by={by} ago={card.ago} />
                <span className={clsx('block break-words font-semibold text-white', compact ? 'mt-1.5 mb-2.5 text-ds-label' : 'mt-2 mb-3.5 text-ds-detail-title')} data-work-question-text>
                    {prompt?.question || card.line || 'Waiting for an answer'}
                </span>
            </button>
            {onCard ? <Choices sessionId={card.id} prompt={prompt} compact={compact} state={state} />
                : <Button data-work-question-panel onClick={() => onShow(card.id, false)}>Open to answer</Button>}
            {state.refused && <p className="mt-2 text-ds-danger" role="alert">{state.refused}</p>}
        </article>
    )
}

function ItemQuestion({ face, row, ask, now }: { face: BotFaceInfo; row: NeedsYouRow; ask: ChecklistItemAsk; now: number }): React.ReactElement {
    return (
        <article data-work-item-question={row.key} className={clsx(CARD, 'px-3.5 py-3')}>
            <QuestionHead mark={<BotFace bot={face} size={18} />} name={face.displayName ?? face.name} by={row.text} ago={formatAgo(row.askedAt, now)} />
            <ItemAskBox checklistId={row.checklistId} itemId={row.itemId} ask={ask} />
        </article>
    )
}

export function Questions({ questions, compact, now }: { questions: readonly WorkQuestion[]; compact: boolean; now: number }): React.ReactElement | null {
    if (questions.length === 0) return null
    return (
        <Section name="waiting" title="Waiting for you" count={questions.length}>
            <Capped items={questions} limit={QUESTIONS_SHOWN} name="waiting" className="grid items-start gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,320px),1fr))]">
                {question => question.kind === 'screen'
                    ? <ScreenQuestion key={question.key} card={question.card} by={question.by} compact={compact} />
                    : <ItemQuestion key={question.key} face={question.face} row={question.row} ask={question.ask} now={now} />}
            </Capped>
        </Section>
    )
}
