import { useState, type ReactNode } from 'react'
import { Check, ChevronDown, ChevronRight, ExternalLink } from 'lucide-react'
import type { ChatSendResult } from '../../../shared/conversation'
import { PHONE_API, type PhoneSession } from '../../../shared/phone'
import type { PhoneInboxReadRequest } from '../../../shared/phoneInbox'
import type { PhoneFinishedTurn, PhoneWorkDoneRequest, PhoneWorkTurn } from '../../../shared/phoneWork'
import { shortLink } from '../components/Inbox/inboxFormat'
import { formatAgo } from '../utils/board'
import { chatPath, PhoneApiError, postJson, sendToMac, writeLimit } from './api'
import { PhoneBotFace } from './PhoneBotFace'
import { PhoneUnavailableWorkDraft, PhoneWorkDraft, useHasDraft, useWorkDrafts, type DraftSent, type SentWords } from './PhoneWorkDraft'
import { PhoneWorkLine, type OpenLine } from './PhoneWorkLine'

const NO_ANSWER = 'The Mac did not answer.'
const said = (error: unknown): string => (error instanceof PhoneApiError ? error.message : NO_ANSWER)

/** Checks the turns off on the Mac, as the phone shows them: one asked or ended since stays. */
async function finish(turns: ReadonlyArray<PhoneWorkTurn | PhoneFinishedTurn>): Promise<void> {
    const signal = writeLimit()
    const requests = turns.flatMap((turn) => ('kind' in turn && turn.kind === 'request' ? [{ id: turn.requestId, seenAt: turn.at }] : []))
    const ended = turns.flatMap((turn) => (!('kind' in turn) || turn.kind === 'finished' ? [{ id: turn.sessionId, at: turn.at }] : []))
    if (requests.length > 0) await postJson(`${PHONE_API.inbox}/read`, { requests } satisfies PhoneInboxReadRequest, { signal })
    if (ended.length > 0) await postJson(PHONE_API.workDone, { turns: ended } satisfies PhoneWorkDoneRequest, { signal })
}

interface TurnsProps {
    sessions: ReadonlyMap<string, PhoneSession>
    leadOf: (id: string) => string | undefined
    now: number
    canDrive: boolean
    /** false with an older Mac, which keeps no such marks for a phone */
    canFinish: boolean
    run?: string
    onOpen: (session: PhoneSession) => void
    /** something was sent or checked off; `notice` says so once the row has gone */
    onChanged: (notice?: string) => void
}

function TurnHead({ session, by, at, now }: { session: PhoneSession; by: string; at: number; now: number }) {
    return (
        <span className="phone-work-turn-head">
            <span className="phone-row-name">{session.name}</span>
            <span className="phone-work-by">{by}</span>
            {at > 0 && <span className="phone-work-ago">{formatAgo(at, now)}</span>}
        </span>
    )
}

/** Which turn that is, in which conversation. */
const nameOf = (turn: PhoneWorkTurn): string => `${turn.target}@${turn.at}`

function ReplyBox({ draftKey, turn, session, canFinish, run, onClose, onChanged }: {
    draftKey: string
    /** undefined: nothing here can be replied to now */
    turn: PhoneWorkTurn | undefined
    session: PhoneSession
    canFinish: boolean
    run?: string
    onClose: () => void
    onChanged: TurnsProps['onChanged']
}) {
    const send = async (text: string, { sendId, run, again }: SentWords): Promise<DraftSent> => {
        const answer = await sendToMac<ChatSendResult>(chatPath(session.id, 'send'), { text, draftTarget: turn!.target, sendId, run, again }, ['sent', 'queued'])
        if (answer === null) return { back: true, isUnsure: true, problem: `${NO_ANSWER} Look at the chat before you send it again.` }
        if (answer.status === 'rejected') {
            const isGone = answer.reason === 'conversation_changed'
            if (isGone) onChanged()
            return { back: true, problem: answer.message, isGone }
        }
        if (answer.status === 'sent' && answer.notice) return { back: false, problem: answer.notice }
        onClose()
        let left = ''
        if (canFinish || turn!.kind === 'request') {
            // the session going on since is what an answer does: whatever is in the list then is its next turn
            await finish([turn!]).catch((error: unknown) => {
                if (!(error instanceof PhoneApiError && error.code === 'turn_changed')) left = ` ${said(error)}`
            })
        }
        onChanged(`${answer.notice ?? (answer.status === 'queued' ? `Queued — ${session.name} gets it when its turn ends.` : `Sent to ${session.name}.`)}${left}`)
        return { back: false }
    }
    return <PhoneWorkDraft draftKey={draftKey} session={session} name={turn ? nameOf(turn) : null} noun="answer" label={`Reply to ${session.name}`} testId="phone-work-reply" run={run} onSend={send} />
}

/** `turn` undefined: it has gone, and words written for it have not. */
function TurnRow({ rowKey, turn, session, open, ...props }: YourTurnProps & { rowKey: string; turn: PhoneWorkTurn | undefined; session: PhoneSession }) {
    const { leadOf, now, canDrive, canFinish, onOpen, onChanged } = props
    const hasDraft = useHasDraft(rowKey) && canDrive
    const [isBusy, setIsBusy] = useState(false)
    const [problem, setProblem] = useState<string | null>(null)
    const isGone = session.state === 'exited' || session.state === 'stopped'
    const replyTo = canDrive && session.agent !== null && !isGone && turn?.target !== undefined ? turn : undefined
    const canCheck = canDrive && (turn?.kind === 'request' || (turn?.kind === 'finished' && canFinish))
    const done = async (): Promise<void> => {
        setIsBusy(true)
        setProblem(null)
        try {
            await finish([turn!])
        } catch (error) {
            setProblem(said(error))
        } finally {
            setIsBusy(false)
            onChanged()
        }
    }
    const url = turn?.kind === 'request' ? turn.url : undefined
    const words = turn ? turn.text.replace(/^API Error:\s*/, '') || (turn.kind === 'error' ? 'Turn failed' : 'Finished — not viewed yet') : 'Your reply has not been sent'
    return (
        <PhoneWorkLine
            kind="turn" sessionId={session.id} press={turn ? nameOf(turn) : ''} turnKind={turn?.kind} tone={!turn ? 'idle' : turn.kind === 'request' ? 'waiting' : turn.kind === 'error' ? 'error' : 'done'}
            name={session.name} by={session.bot ? 'Bot' : leadOf(session.id) ?? session.workspaceName} ago={turn && turn.at > 0 ? formatAgo(turn.at, now) : undefined}
            words={words} hasDraft={hasDraft} isOpen={open.key === rowKey} onToggle={() => open.toggle(rowKey)}
            action={canCheck && (
                <button key={nameOf(turn!)} type="button" className="phone-work-check" disabled={isBusy} aria-label={`Done: ${session.name}`} title="Done" data-acts data-testid="phone-work-done" onClick={() => void done()}>
                    <Check size={18} aria-hidden="true" />
                </button>
            )}
            below={problem && <p className="phone-work-problem" role="alert">{problem}</p>}
        >
            <p className={`phone-work-whole${turn?.kind === 'error' ? ' phone-row-error' : ''}`} data-testid="phone-work-words">{words}</p>
            {turn?.kind === 'request' && turn.linkHidden && <p className="phone-work-note">It has a link that opens only on the Mac.</p>}
            {url && (
                <a className="phone-work-action" href={url} target="_blank" rel="noopener noreferrer" data-testid="phone-work-link">
                    <ExternalLink size={14} aria-hidden="true" /> {shortLink(url)}
                </a>
            )}
            {(replyTo || hasDraft) && <ReplyBox draftKey={rowKey} turn={replyTo} session={session} canFinish={canFinish} run={props.run} onClose={() => open.close(rowKey)} onChanged={onChanged} />}
            <button type="button" className="phone-work-action" data-testid="phone-work-open" onClick={() => onOpen(session)}>
                Open session <ChevronRight size={14} aria-hidden="true" />
            </button>
        </PhoneWorkLine>
    )
}

type YourTurnProps = TurnsProps & { open: OpenLine }

export function PhoneYourTurn({ turns, unavailableDraftKeys, section, ...props }: YourTurnProps & {
    turns: readonly PhoneWorkTurn[]
    unavailableDraftKeys: readonly string[]
    section: (name: string, title: string, count: number, children: ReactNode) => ReactNode
}) {
    const drafts = useWorkDrafts()
    const rows = new Map<string, { sessionId: string; turn?: PhoneWorkTurn }>(turns.map((turn) => [turn.key, { sessionId: turn.sessionId, turn }]))
    // a question's words are kept by its own row
    for (const [key, { text, context }] of drafts) if (props.canDrive && text.trim() && context && !key.startsWith('screen:') && !rows.has(key)) rows.set(key, { sessionId: context.sessionId })
    const shown = [...rows].flatMap(([key, { sessionId, turn }]) => {
        const session = props.sessions.get(sessionId)
        return session ? [<TurnRow key={key} {...props} rowKey={key} turn={turn} session={session} />] : []
    })
    shown.push(...unavailableDraftKeys.map((key) => <PhoneUnavailableWorkDraft key={key} draftKey={key} />))
    return shown.length > 0 ? <>{section('your-turn', 'Your turn', shown.length, shown)}</> : null
}

const FINISHED_OPEN_KEY = 'phone-work-finished-open'
function readFinishedOpen(): boolean {
    try {
        return localStorage.getItem(FINISHED_OPEN_KEY) === 'true'
    } catch {
        return false
    }
}

export function PhoneFinished({ turns, sessions, now, canDrive, onOpen, onChanged }: Omit<TurnsProps, 'leadOf' | 'canFinish'> & { turns: readonly PhoneFinishedTurn[] }) {
    const [isOpen, setIsOpen] = useState(readFinishedOpen)
    const [problem, setProblem] = useState<string | null>(null)
    if (turns.length === 0) return null
    const toggle = (): void => {
        setIsOpen(!isOpen)
        try {
            localStorage.setItem(FINISHED_OPEN_KEY, String(!isOpen))
        } catch {
            // the choice is lost with the page
        }
    }
    const clear = async (): Promise<void> => {
        setProblem(null)
        await finish(turns).catch((error: unknown) => setProblem(said(error)))
        onChanged()
    }
    const Arrow = isOpen ? ChevronDown : ChevronRight
    return (
        <section className="phone-work-section" data-testid="phone-work-section" data-section="finished">
            <div className="phone-work-fold-head">
                <button type="button" className="phone-work-fold" aria-expanded={isOpen} data-testid="phone-work-finished-toggle" onClick={toggle}>
                    <Arrow size={14} aria-hidden="true" /> Finished {turns.length} <span className="phone-work-by">· automated or over 24h old</span>
                </button>
                {canDrive && <button type="button" className="phone-work-action" data-testid="phone-work-finished-clear" onClick={() => void clear()}>Clear</button>}
            </div>
            {problem && <p className="phone-work-problem" role="alert">{problem}</p>}
            {isOpen && turns.map((turn) => {
                const session = sessions.get(turn.sessionId)
                return session && (
                    <button key={turn.key} type="button" className="phone-work-turn-open" data-testid="phone-work-finished" data-session-id={session.id} onClick={() => onOpen(session)}>
                        <PhoneBotFace bot={session.bot} fallback={<span className="phone-dot phone-dot-done" aria-hidden="true" />} />
                        <span className="phone-row-text">
                            <TurnHead session={session} by={turn.source ? `after ${turn.source}` : ''} at={turn.at} now={now} />
                            {turn.text && <span className="phone-work-words phone-work-words-quiet">{turn.text}</span>}
                        </span>
                    </button>
                )
            })}
        </section>
    )
}
