import { useCallback, useEffect, useRef, useState } from 'react'
import { Bot, Check, CheckCheck, ChevronDown, ChevronRight, ExternalLink, Trash2, X } from 'lucide-react'
import { PHONE_API, type PhoneBot, type PhoneRole } from '../../../shared/phone'
import type { PhoneInboxReadRequest, PhoneInboxRequest, PhoneInboxResponse, PhoneSentAnswer } from '../../../shared/phoneInbox'
import { botTitle } from '../../../shared/bots'
import { isAboutMac } from '../../../shared/sharedInbox'
import { formatInboxAge, INBOX_KIND_META, shortLink } from '../components/Inbox/inboxFormat'
import { AlertsMenu } from './AlertsMenu'
import { getJson, PhoneApiError, postJson } from './api'
import { fallbackTargetUrl, probeMacImage } from './macFallback'
import { PhoneAnswerDelivery } from './PhoneAnswerDelivery'
import { PhoneBotFace } from './PhoneBotFace'
import { PhoneBotQuestionsSheet } from './PhoneBotQuestionsSheet'
import { usePolled } from './usePolled'
import './phone-dock.css'
import './phone-inbox.css'

const POLL_MS = 4_000
/** While an answer sent from here is on its way. */
const SENDING_POLL_MS = 1_000
/** A phone between networks gets its buttons back after this. */
const WRITE_TIMEOUT_MS = 20_000

const NOT_LISTED = 'This session is not in the list: Show Worktrees or Show Playground is off on the Mac (Settings › Sidebar).'

const answerKey = (row: { itemId: string; answerId?: string }): string => `${row.itemId}/${row.answerId ?? ''}`
const NO_BOTS: PhoneBot[] = []

function RequestRow({ request, busy, isHere, onOpenSession, onRead }: {
    request: PhoneInboxRequest
    busy: boolean
    /** the phone's list has the session, whichever Mac it runs on */
    isHere: boolean
    onOpenSession: (sessionId: string) => void
    /** absent: read already, or a view-only device */
    onRead?: () => void
}) {
    const [said, setSaid] = useState<string | null>(null)
    const [asking, setAsking] = useState(false)
    const shown = useRef(true)
    useEffect(() => {
        shown.current = true
        return () => void (shown.current = false)
    }, [])
    const kind = INBOX_KIND_META[request.kind]
    const Icon = kind.icon
    const { mac } = request

    const open = async (): Promise<void> => {
        if (isHere) return onOpenSession(request.sessionId)
        if (said) return setSaid(null)
        if (!mac) return setSaid(NOT_LISTED)
        if (!mac.url) return setSaid(mac.why ?? `This phone cannot open sessions on ${mac.name}.`)
        setAsking(true)
        const answers = await probeMacImage(mac.url)
        if (!shown.current) return
        setAsking(false)
        if (answers) window.location.assign(fallbackTargetUrl(mac.url, `?session=${encodeURIComponent(request.sessionId)}&view=chat`))
        else setSaid(`${mac.name} does not answer this phone.`)
    }

    const words = (
        <>
            <Icon size={16} className="phone-inbox-kind-icon" aria-hidden="true" />
            <span className="phone-inbox-text">
                <span className="phone-inbox-who">
                    <span className="phone-inbox-name">{request.sessionName ?? 'A session'}</span>
                    {mac && <span className="phone-host-tag phone-other-tag" data-testid="phone-inbox-mac">{mac.name}</span>}
                </span>
                <span className="phone-inbox-meta">
                    <span className="phone-inbox-kind">{kind.label}</span> · {formatInboxAge(request.at)}
                </span>
                <span className="phone-inbox-words" data-testid="phone-inbox-words">{request.text}</span>
            </span>
        </>
    )

    return (
        <article className="phone-inbox-row" data-testid="phone-inbox-row" data-request-id={request.id} data-kind={request.kind} data-read={request.readAt ? 'true' : undefined}>
            {isAboutMac(request) ? <div className="phone-inbox-open phone-inbox-said" data-testid="phone-inbox-about-mac">{words}</div> : <button type="button" className="phone-inbox-open" data-testid="phone-inbox-open" disabled={asking} {...(!isHere ? { 'aria-expanded': said !== null } : {})} onClick={() => void open()}>
                {words}
            </button>}
            {onRead && (
                <button type="button" className="phone-inbox-check" aria-label="Mark as read" data-testid="phone-inbox-mark-read" disabled={busy} onClick={onRead}>
                    <Check size={18} />
                </button>
            )}
            {(request.url || request.linkHidden || said || asking) && (
                <div className="phone-inbox-under">
                    {request.url && (
                        <a className="phone-inbox-link" data-testid="phone-inbox-link" href={request.url} target="_blank" rel="noopener noreferrer">
                            <ExternalLink size={14} aria-hidden="true" />
                            <span>{shortLink(request.url)}</span>
                        </a>
                    )}
                    {request.linkHidden && <p data-testid="phone-inbox-link-hidden">It has a link that opens only on {mac?.name ?? 'the Mac'}.</p>}
                    {asking && <p role="status">Opening on {mac?.name}…</p>}
                    {said && <p role="status" data-testid="phone-inbox-said">{said}</p>}
                </div>
            )}
        </article>
    )
}

/**
 * The Mac's bell on the phone: answers that never reached their bot, what sessions of every Mac ask, and the bots'
 * questions. Read is what its check says, never a look at the session (report b165acc4).
 */
export function PhoneInboxPanel({ role, bots = NO_BOTS, pushKey, isHere, onClose, onOpenSession, onChanged }: {
    role: PhoneRole
    bots?: PhoneBot[]
    /** the Mac's alert key; absent: this Mac sends none */
    pushKey?: string
    isHere: (sessionId: string) => boolean
    onClose: () => void
    onOpenSession: (sessionId: string) => void
    /** the bell's count and the bots' counts changed with something done here */
    onChanged: () => void
}) {
    const [problem, setProblem] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)
    const [readShown, setReadShown] = useState(false)
    const [askedBot, setAskedBot] = useState<string | null>(null)
    /** answers sent again from here: followed until they arrive or it is clear that they may not have */
    const [resent, setResent] = useState<ReadonlySet<string>>(new Set())
    const canDrive = role === 'drive'

    const [sending, setSending] = useState(false)
    const read = useCallback((signal: AbortSignal) => getJson<PhoneInboxResponse>(PHONE_API.inbox, { signal }), [])
    const { value: inbox, failed, reload } = usePolled(read, sending ? SENDING_POLL_MS : POLL_MS)

    const followed = (inbox?.pending ?? []).filter((row) => resent.has(answerKey(row)))
    const onItsWay = followed.some((row) => row.state === 'sending')
    useEffect(() => setSending(onItsWay), [onItsWay])

    /** What the person has in front of them, and no more: a request that came since they last looked stays unread. */
    const mark = async (rows: PhoneInboxRequest[], clear?: true): Promise<void> => {
        if (busy) return
        setBusy(true)
        setProblem(null)
        const what: PhoneInboxReadRequest = { requests: rows.map(({ id, at }) => ({ id, seenAt: at, ...(clear ? { clear } : {}) })) }
        try {
            await postJson(`${PHONE_API.inbox}/read`, what, { signal: AbortSignal.timeout(WRITE_TIMEOUT_MS) })
        } catch (failure) {
            setProblem(failure instanceof PhoneApiError ? failure.message : 'That did not reach the Mac — it did not answer.')
        } finally {
            setBusy(false)
            void reload()
            onChanged()
        }
    }

    const answers: PhoneSentAnswer[] = [...followed, ...(inbox?.undelivered ?? []).map((row) => ({ ...row, state: 'undelivered' as const }))]
    const unread = (inbox?.requests ?? []).filter((request) => !request.readAt)
    const done = (inbox?.requests ?? []).filter((request) => request.readAt)
    const asking = bots.filter((bot) => bot.needsYou > 0)
    const botOf = (name: string): PhoneBot => bots.find((bot) => bot.name === name) ?? { name, sessionId: null, needsYou: 0, todo: 0 }
    const nothing = inbox !== null && answers.length === 0 && unread.length === 0 && asking.length === 0
    const closeSheet = useCallback(() => setAskedBot(null), [])

    const row = (request: PhoneInboxRequest) => (
        <RequestRow
            key={request.id}
            request={request}
            busy={busy}
            isHere={isHere(request.sessionId)}
            onOpenSession={onOpenSession}
            {...(canDrive && !request.readAt ? { onRead: () => void mark([request]) } : {})}
        />
    )

    return (
        <section className="phone-dock-panel phone-inbox-panel" data-testid="phone-inbox-panel" aria-label="Inbox">
            <header className="phone-dock-head">
                <span className="phone-dock-title">Inbox</span>
                <span className="phone-dock-order" />
                {pushKey && <AlertsMenu publicKey={pushKey} />}
                <button type="button" className="phone-icon-button" aria-label="Close Inbox" data-testid="phone-inbox-close" onClick={onClose}>
                    <X size={18} />
                </button>
            </header>
            {failed !== null && <p className="phone-dock-status" role="status" data-testid="phone-inbox-failed">Couldn't read the inbox — the Mac did not answer.{inbox ? ' This is the last list.' : ''}</p>}
            {problem && <p className="phone-dock-status" role="alert" data-testid="phone-inbox-problem">{problem}</p>}
            <div className="phone-dock-list" data-testid="phone-inbox-list">
                {!inbox && failed === null && <p className="phone-inbox-note">Loading…</p>}
                {answers.length > 0 && (
                    <section data-testid="phone-inbox-undelivered">
                        <h2 className="phone-inbox-section">Not delivered</h2>
                        {answers.map((answer) => {
                            const bot = botOf(answer.bot)
                            const { sessionId } = bot
                            return (
                                <PhoneAnswerDelivery
                                    key={answerKey(answer)}
                                    row={answer}
                                    title={botTitle(bot)}
                                    canSend={canDrive}
                                    onSent={() => {
                                        setResent((before) => new Set(before).add(answerKey(answer)))
                                        void reload()
                                        onChanged()
                                    }}
                                    {...(sessionId ? { onOpenChat: () => onOpenSession(sessionId) } : {})}
                                />
                            )
                        })}
                    </section>
                )}
                {unread.length > 0 && (
                    <section data-testid="phone-inbox-unread">
                        <div className="phone-inbox-section">
                            <h2>Requests ({unread.length})</h2>
                            {canDrive && (
                                <button type="button" className="phone-inbox-action" data-testid="phone-inbox-mark-all" disabled={busy} onClick={() => void mark(unread)}>
                                    <CheckCheck size={14} aria-hidden="true" /> Mark all read
                                </button>
                            )}
                        </div>
                        {unread.map(row)}
                    </section>
                )}
                {asking.length > 0 && (
                    <section data-testid="phone-inbox-bots">
                        <h2 className="phone-inbox-section">Bots ask</h2>
                        {asking.map((bot) => (
                            <button key={bot.name} type="button" className="phone-inbox-bot" data-testid="phone-inbox-bot" data-bot={bot.name} onClick={() => setAskedBot(bot.name)}>
                                <PhoneBotFace bot={bot} fallback={<Bot size={16} aria-hidden="true" />} />
                                <span className="phone-inbox-name">{botTitle(bot)}</span>
                                <span className="phone-inbox-bot-count">{bot.needsYou} {bot.needsYou === 1 ? 'question' : 'questions'}</span>
                                <ChevronRight size={16} aria-hidden="true" />
                            </button>
                        ))}
                    </section>
                )}
                {nothing && (
                    <p className="phone-inbox-note" data-testid="phone-inbox-empty">
                        {done.length ? 'No unread requests.' : 'No requests.'} An agent that needs you — a sign-in, a review, a decision — sends its request here. A session that asks on its own screen waits under Work.
                    </p>
                )}
                {done.length > 0 && (
                    <section className="phone-inbox-read" data-testid="phone-inbox-read">
                        <div className="phone-inbox-section">
                            <button type="button" className="phone-inbox-fold" aria-expanded={readShown} data-testid="phone-inbox-read-toggle" onClick={() => setReadShown((open) => !open)}>
                                {readShown ? <ChevronDown size={14} aria-hidden="true" /> : <ChevronRight size={14} aria-hidden="true" />} Read ({done.length})
                            </button>
                            {canDrive && (
                                <button type="button" className="phone-inbox-action" data-testid="phone-inbox-clear-read" disabled={busy} onClick={() => void mark(done, true)}>
                                    <Trash2 size={14} aria-hidden="true" /> Clear read
                                </button>
                            )}
                        </div>
                        {readShown && done.map(row)}
                    </section>
                )}
            </div>
            {askedBot && (
                <PhoneBotQuestionsSheet
                    bot={askedBot}
                    title={botTitle(botOf(askedBot))}
                    openedAt="needs-you"
                    canAnswer={canDrive}
                    onClose={closeSheet}
                    onAnswered={() => {
                        void reload()
                        onChanged()
                    }}
                />
            )}
        </section>
    )
}
