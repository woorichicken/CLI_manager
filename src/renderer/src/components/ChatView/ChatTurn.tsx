import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import { AlertTriangle, Bot, Check, CircleAlert, CornerUpLeft, FileText, GitFork, Hammer, Link2, Star } from 'lucide-react'
import type { ChatAgent, ChatThread, ConversationTurn } from '../../../../shared/conversation'
import { STAR_NOTE_MAX } from '../../../../shared/stars'
import { Markdown } from './markdown/Markdown'
import { UserParts } from './TurnParts'
import { WorkBlock } from './WorkBlock'
import { isLiveWorkTurn, turnSegments, workBlockStartsOpen } from './workBlocks'
import { answerForAgent, answerMeta, clockTime, copyableUserWords, formatElapsed } from './chatLib'
import { InlineDocuments } from './InlineDocuments'
import { ThreadChip } from './ThreadChip'
import type { StarPlace } from './useStars'
import { Button, CopyButton, Input } from '../ui'

const AGENT_NAMES: Record<ChatAgent, string> = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', opencode: 'OpenCode' }
const COPIED_MS = 1500
/** A quiet shared button as high as the foot's line: 28px to press, no room taken over or under it. */
const FOOT_BUTTON = '-my-1.5 !border-0'
const FOOT_ICON = `${FOOT_BUTTON} !text-ds-ink-2`

let turnFormatters: { time: Intl.DateTimeFormat; day: Intl.DateTimeFormat } | undefined

/** "14:02" today, "11/2 14:02" another day — on hover (ovis TurnTime). */
function turnTime(ts: string | null): string | undefined {
    if (!ts) return undefined
    const date = new Date(ts)
    if (Number.isNaN(date.getTime())) return undefined
    if (!turnFormatters) {
        turnFormatters = {
            time: new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit' }),
            day: new Intl.DateTimeFormat([], { month: 'numeric', day: 'numeric' })
        }
        queueMicrotask(() => { turnFormatters = undefined })
    }
    const time = turnFormatters.time.format(date)
    return date.toDateString() === new Date().toDateString() ? time : `${turnFormatters.day.format(date)} ${time}`
}

/** One turn: the person's message as a bubble, or the agent's answer with its work folded in between. */
export const ChatTurn = memo(function ChatTurn({
    turn,
    last,
    working,
    waiting,
    agent,
    index,
    foldWork = true,
    progressReports = false,
    onFork,
    threads,
    onOpenThread,
    sessionId,
    sessionName,
    answerNumber,
    answerTotal,
    fromOtherSession = false,
    dim = fromOtherSession,
    noticeReply = false,
    starred = false,
    onStar,
    onStarNote,
    starPlace,
    onReply
}: {
    turn: ConversationTurn
    last: boolean
    working: boolean
    /** a question menu is on screen: the running turn waits on the person */
    waiting: boolean
    agent: ChatAgent
    /** its place among the turns shown, for the rail's jumps */
    index: number
    /** Settings › Chat «Collapse work» (default on): every block starts folded */
    foldWork?: boolean
    /** Settings › Chat «Show progress reports» (default off): the words between steps stand outside the work blocks */
    progressReports?: boolean
    /** Reply in thread; Shift opens the existing fork options. */
    onFork?: (index: number, options: boolean) => void
    threads?: ChatThread[]
    onOpenThread?: (childId: string) => void
    /** for «Copy for agent»: which session, and which of its answers this is (1-based; absent when not all are read) */
    sessionId?: string
    sessionName?: string
    answerNumber?: number
    answerTotal?: number
    /** a message the Control API typed, or the agent's answer to one: shown faded (efa3932b r2) */
    fromOtherSession?: boolean
    dim?: boolean
    noticeReply?: boolean
    starred?: boolean
    /** Absent: no star button. */
    onStar?: (index: number) => void
    /** Its star was just made: a line to write a note on it, or `null` to leave it without. Absent: no such line. */
    onStarNote?: (text: string | null) => void
    starPlace?: StarPlace
    /** Absent: nothing can be written here. */
    onReply?: (index: number) => void
}) {
    const noReply = turn.done?.noReply && (
        <span data-testid="chat-no-reply" title={turn.done.started ? 'Time shown is when the agent started this step' : new Date(turn.done.at).toLocaleString()}>
            {turn.via?.client === 'notice' || noticeReply ? 'Notice received' : 'Finished'} · No reply · {clockTime(turn.done.at)}
        </span>
    )
    if (turn.role === 'user') {
        const said = copyableUserWords(turn)
        return (
            <div className={`chat-turn chat-turn-user${turn.via ? ' is-api' : ''}${dim ? ' is-other-session' : ''}`} data-testid="chat-turn" data-role="user" data-via={turn.via?.kind} data-other-session={fromOtherSession || undefined} data-turn-index={index} data-star-place={starPlace} title={turnTime(turn.ts)}>
                {starPlace && <StarPlaceChip place={starPlace} />}
                {turn.via && <ApiMark via={turn.via} />}
                {turn.threadBrief && <ThreadBriefMark note={turn.threadBrief} />}
                {turn.botPreamble && <BotPreambleMark preamble={turn.botPreamble} />}
                <UserParts parts={turn.parts} last={last} />
                {noReply && <div className="chat-turn-foot">{noReply}</div>}
                {said.trim() && (
                    <UserMessageActions text={said} star={onStar && <StarButton starred={starred} onPress={() => onStar(index)} />}
                        starred={starred} onReply={!turn.via && onReply ? () => onReply(index) : undefined} />
                )}
                {onStarNote && <StarNoteBox onDone={onStarNote} />}
            </div>
        )
    }
    const live = isLiveWorkTurn(turn, last, working || waiting)
    const segments = turnSegments(turn.parts, progressReports)
    // reports cut one run of work into several: the turn's length is not each piece's
    const timed = !segments.some((segment) => segment.kind === 'report') || segments.filter((segment) => segment.kind === 'work').length < 2
    const answer = segments
        .filter((segment) => segment.kind === 'answer')
        .flatMap((segment) => segment.parts.map((part) => part.text))
        .join('\n\n')
    const settled = !(live && last)
    return (
        <div className={`chat-turn chat-turn-assistant${dim ? ' is-other-session' : ''}`} data-testid="chat-turn" data-role="assistant" data-other-session={fromOtherSession || undefined} data-turn-index={index} data-star-place={starPlace}>
            {starPlace && <StarPlaceChip place={starPlace} />}
            {segments.map((segment, segmentIndex) => {
                const lastSegment = segmentIndex === segments.length - 1
                if (segment.kind === 'answer') {
                    return (
                        <div key={`a-${segment.start}`} data-testid="chat-answer">
                            {segment.parts.map((part, partIndex) =>
                                part.error ? (
                                    // the look of Codex's «Turn failed» notice (TurnParts): the same failure, the same mark
                                    <div key={partIndex} className="chat-notice is-error" data-testid="chat-api-error" data-chat-api-error role={last ? 'alert' : 'note'}>
                                        <span className="chat-notice-source">
                                            <AlertTriangle size={11} aria-hidden="true" /> Turn failed
                                        </span>
                                        <Markdown>{part.text}</Markdown>
                                    </div>
                                ) : (
                                    <Markdown key={partIndex}>{part.text}</Markdown>
                                )
                            )}
                        </div>
                    )
                }
                if (segment.kind === 'report') {
                    return (
                        <div key={`r-${segment.start}`} className="chat-report" data-testid="chat-report">
                            {segment.parts.map((part, partIndex) => <Markdown key={partIndex}>{part.text}</Markdown>)}
                        </div>
                    )
                }
                return (
                    <WorkBlock
                        key={`w-${segment.start}`}
                        parts={segment.parts}
                        live={live && lastSegment}
                        waiting={waiting && live && lastSegment}
                        startsOpen={workBlockStartsOpen({ live: live && lastSegment, waiting: waiting && live && lastSegment, last: lastSegment }, turn.parts, foldWork)}
                        startTs={turn.ts}
                        endTs={timed ? turn.end_ts : undefined}
                    />
                )
            })}
            {answer && settled && <InlineDocuments markdown={answer} answeredAt={turn.end_ts ?? turn.ts} />}
            {/* Who answered sits on the turn's last line, beside how long it took (e9756d90) — no header line over
                the answer. A turn without a turn-end record (working, stopped, an older record) still says who. */}
            <div className="chat-turn-foot" data-testid="chat-turn-foot">
                <span className="chat-turn-agent" data-testid="chat-turn-agent" title={turnTime(turn.end_ts ?? turn.ts)}>{AGENT_NAMES[agent]}</span>
                {noReply && <><span aria-hidden="true">·</span>{noReply}</>}
                {turn.done && !noReply && settled && (
                    <>
                        <span aria-hidden="true">·</span>
                        {/* The turn-end line: how long the turn took and when it ended (fb-1110 a0ba98c4) — every agent whose
                            record says so (fb-1205 ddb24d92); Antigravity records no length, only when its last answer started */}
                        <span className="chat-turn-done" data-testid="chat-turn-done"
                            title={turn.done.started
                                ? `${new Date(turn.done.at).toLocaleString()} — when the last answer started (the agent records no end time)`
                                : new Date(turn.done.at).toLocaleString()}>
                            {turn.done.ms !== undefined && `Took ${formatElapsed(turn.done.ms)} · `}{turn.done.started ? 'last answer' : 'done'} {clockTime(turn.done.at)}
                        </span>
                    </>
                )}
                {answer && settled && onReply && <span className="chat-foot-break" aria-hidden="true" />}
                {answer && settled && onReply && (
                    <span className="chat-copy-answer chat-reply">
                        <ReplyButton target="answer" onReply={() => onReply(index)} />
                    </span>
                )}
                {answer && settled && onStar && (
                    <span className="chat-copy-answer" data-starred={starred || undefined}>
                        <StarButton starred={starred} onPress={() => onStar(index)} />
                    </span>
                )}
                {onStarNote && <StarNoteBox onDone={onStarNote} />}
                {answer && settled && (
                    <CopyAnswer
                        markdown={answer}
                        forAgent={sessionId ? () => answerForAgent({ sessionName, sessionId, at: turn.end_ts ?? turn.ts, answerNumber, answerTotal, answer }) : undefined}
                        meta={sessionId ? () => answerMeta({ sessionName, sessionId, at: turn.end_ts ?? turn.ts, answerNumber, answerTotal }) : undefined}
                    />
                )}
                {answer && settled && onFork && (
                    <span className="chat-copy-answer">
                        <Button
                            iconOnly
                            className={FOOT_ICON}
                            data-testid="chat-fork"
                            title="Reply in thread (Shift+click for options)"
                            aria-label="Reply in thread"
                            // the keyboard stays where it was (the message box): the dialog gives it back there on close
                            onMouseDown={(event) => event.preventDefault()}
                            onClick={(event) => onFork(index, event.shiftKey)}
                        >
                            <GitFork />
                        </Button>
                    </span>
                )}
            </div>
            {turn.recap && (
                <div className="chat-recap" data-testid="chat-recap">
                    <span className="chat-recap-label">※ recap</span> {turn.recap}
                </div>
            )}
            {threads && threads.length > 0 && onOpenThread && <ThreadChip threads={threads} onOpen={onOpenThread} />}
        </div>
    )
})

/**
 * A message the Control API typed, not the person (fb-1128 efa3932b): who sent it, over the bubble. «Mine» hides
 * these. The client name says it when no session did (an AI outside CLI Manager, Autocron).
 */
function ApiMark({ via }: { via: NonNullable<ConversationTurn['via']> }) {
    const who = via.from ? `From ${via.from}` : via.client === 'autocron' ? 'From Autocron' : via.client === 'notice' ? 'Session notice' : via.client === 'finished' ? 'Finished sessions' : 'Sent through the Control API'
    return (
        <div className="chat-api-mark" data-testid="chat-api-mark" title={via.client ? `${who} · ${via.client}` : who}>
            <Bot size={11} aria-hidden="true" /> {who}
        </div>
    )
}

/**
 * A thread's first message went with the work-session brief in front (fb-1204 a71d6af7): the bubble keeps the
 * person's words, this line says a note went with them, its tooltip the note itself (main's threadBrief.ts).
 */
function ThreadBriefMark({ note }: { note: string }) {
    return (
        <div className="chat-api-mark chat-thread-brief-mark" data-testid="chat-thread-brief-mark" title={note}>
            <Hammer size={11} aria-hidden="true" /> Sent with the work-session note
        </div>
    )
}

/** A bot's first message went with the bot preamble in front (main's botPreamble.ts): its tooltip is the preamble. */
function BotPreambleMark({ preamble }: { preamble: string }) {
    return (
        <div className="chat-api-mark chat-bot-preamble-mark" data-testid="chat-bot-preamble-mark" title={preamble}>
            <Bot size={11} aria-hidden="true" /> Sent with the bot preamble
        </div>
    )
}

function StarPlaceChip({ place }: { place: StarPlace }) {
    return <span className="chat-star-chip">{place === 'now' ? '★ now here' : '☆ was here'}</span>
}

/** Keeps this message in the sidebar's ★ list. A double-click is one press. */
function StarButton({ starred, onPress }: { starred: boolean; onPress: () => void }) {
    const label = starred ? 'Remove star' : 'Star this message'
    return (
        <Button
            iconOnly
            className={`chat-star ${FOOT_BUTTON} ${starred ? '!text-amber-400' : '!text-ds-ink-2'}`}
            data-testid="chat-star"
            title={starred ? label : `${label} — the ★ in the sidebar lists them`}
            aria-label={label}
            aria-pressed={starred}
            onMouseDown={(event) => event.preventDefault()}
            onClick={(event) => { if (event.detail < 2) onPress() }}
        >
            <Star fill={starred ? 'currentColor' : 'none'} />
        </Button>
    )
}

/** How long the note line of a new star waits untouched. */
const STAR_NOTE_WAIT_MS = 8000

/**
 * One line beside a star just made (e76ea1a2). It asks for nothing: the keys stay in the message box, and untouched it
 * goes away by itself. Enter, or leaving it with words in it, keeps the note; Esc leaves the star without one.
 */
function StarNoteBox({ onDone }: { onDone: (text: string | null) => void }) {
    const [text, setText] = useState('')
    const [touched, setTouched] = useState(false)
    const settled = useRef(false)
    const done = (note: string | null): void => {
        if (settled.current) return
        settled.current = true
        onDone(note?.trim() ? note : null)
    }
    const latest = useRef(done)
    latest.current = done
    useEffect(() => {
        if (touched) return
        const timer = window.setTimeout(() => latest.current(null), STAR_NOTE_WAIT_MS)
        return () => window.clearTimeout(timer)
    }, [touched])
    return (
        <Input
            type="text"
            className="chat-star-note -my-1.5 !w-[220px] max-w-full"
            data-testid="chat-star-note"
            value={text}
            maxLength={STAR_NOTE_MAX}
            placeholder="Add a note (optional)"
            aria-label="Note on this star (optional)"
            onFocus={() => setTouched(true)}
            onChange={(event) => setText(event.target.value)}
            onBlur={() => done(text)}
            onKeyDown={(event) => {
                if (event.nativeEvent.isComposing) return
                if (event.key !== 'Enter' && event.key !== 'Escape') return
                event.preventDefault()
                event.stopPropagation()
                done(event.key === 'Enter' ? text : null)
            }}
        />
    )
}

function ReplyButton({ target, onReply }: { target: 'answer' | 'message'; onReply: () => void }) {
    return (
        <Button className={`chat-reply-button ${FOOT_BUTTON}`} data-testid="chat-reply" title={`Reply — quotes this ${target} in your next message`}
            onMouseDown={(event) => event.preventDefault()} onClick={onReply}>
            <CornerUpLeft aria-hidden="true" /> Reply
        </Button>
    )
}

function UserMessageActions({ text, star, starred, onReply }: { text: string; star?: ReactNode; starred: boolean; onReply?: () => void }) {
    return (
        <span className="chat-copy-answer chat-copy-mine" data-starred={starred || undefined}>
            {onReply && <ReplyButton target="message" onReply={onReply} />}
            {star}
            <CopyButton keepWidth className="-my-1.5" data-testid="chat-copy-mine" label="your message" value={text} />
        </span>
    )
}

type CopyKind = 'text' | 'agent' | 'meta'

/**
 * Copy an answer as Markdown (what the agent wrote) or as plain text (what the chat shows: the
 * rendered words, without `**` and fences) — ovis "Copy an answer as Markdown or plain text".
 */
function CopyAnswer({ markdown, forAgent, meta }: { markdown: string; forAgent?: () => string; meta?: () => string }) {
    const [result, setResult] = useState<{ kind: CopyKind; copied: boolean; id: number } | null>(null)
    const attempt = useRef(0)
    const timer = useRef(0)
    useEffect(() => () => {
        attempt.current++
        window.clearTimeout(timer.current)
    }, [])
    const anchor = useRef<HTMLSpanElement>(null)
    const copy = async (kind: CopyKind): Promise<void> => {
        const id = ++attempt.current
        let text = ''
        if (kind === 'agent' && forAgent) text = forAgent()
        if (kind === 'meta' && meta) text = meta()
        if (kind === 'text') {
            const turn = anchor.current?.closest('[data-role="assistant"]')
            const answers = turn ? Array.from(turn.querySelectorAll<HTMLElement>('[data-testid="chat-answer"]')) : []
            text = answers.map((element) => element.innerText.trim()).join('\n\n')
        }
        let copied = false
        try {
            await navigator.clipboard.writeText(text)
            copied = true
        } catch {
            // refused, or a page without a clipboard: the button says so
        }
        if (attempt.current !== id) return
        window.clearTimeout(timer.current)
        setResult({ kind, copied, id })
        timer.current = window.setTimeout(() => setResult(null), COPIED_MS)
    }
    const button = (kind: CopyKind, icon: ReactNode) => {
        const shown = result?.kind === kind ? result : null
        return {
            className: `${FOOT_BUTTON} ${!shown ? '!text-ds-ink-2' : shown.copied ? '!text-ds-success' : '!text-ds-danger'}`,
            onClick: () => void copy(kind),
            children: !shown ? icon : shown.copied ? <Check /> : <CircleAlert />
        }
    }
    return (
        <span className="chat-copy-answer relative" ref={anchor}>
            <span role="status" className="sr-only">{result && <span key={result.id}>{result.copied ? 'Copied' : 'Could not copy'}</span>}</span>
            <CopyButton keepWidth className="-my-1.5" data-testid="chat-copy-markdown" label="answer as Markdown" value={markdown} />
            <Button iconOnly data-testid="chat-copy-text" title="Copy answer as plain text" aria-label="Copy answer as plain text" {...button('text', <FileText />)} />
            {forAgent && (
                // for another agent: the session's name and link and the turn's place and time over the answer (45127b82)
                <Button iconOnly data-testid="chat-copy-for-agent" title="Copy for agent — the answer with its session link, turn and time" aria-label="Copy answer for an agent" {...button('agent', <Bot />)} />
            )}
            {meta && (
                // which answer, without it (952d50ec): the session link, its place and time — the agent reads it there
                <Button iconOnly data-testid="chat-copy-meta" title="Copy link — the session link, turn and time, without the answer" aria-label="Copy a link to this answer" {...button('meta', <Link2 />)} />
            )}
        </span>
    )
}
