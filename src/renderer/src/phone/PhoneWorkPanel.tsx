import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, LayoutGrid, Search, X } from 'lucide-react'
import type { PhoneRemoteBot, PhoneRole, PhoneSession, PhoneSessionsResponse } from '../../../shared/phone'
import { botTitle } from '../../../shared/bots'
import type { BotItemsPart } from '../../../shared/botItems'
import { drivesChat } from '../../../shared/conversation'
import type { Droplet } from './droplets'
import { QUESTIONS_SHOWN, type WorkScope } from '../utils/work'
import { workView, type WorkView } from '../utils/workViews'
import { PhoneBotQuestionsSheet } from './PhoneBotQuestionsSheet'
import { PhoneBotsGroup } from './PhoneBotsGroup'
import { PhoneWorkQuestionLine } from './PhoneRowAnswers'
import { countWords, phoneWorkModel, workTreeLines, type PhoneWorkModel, type PhoneWorkQuestion } from './phoneWork'
import type { OpenLine } from './PhoneWorkLine'
import { PhoneWorkTeams, PhoneWorkTree, WorkSessionRow } from './PhoneWorkRows'
import { useWorkDrafts } from './PhoneWorkDraft'
import { PhoneFinished, PhoneYourTurn } from './PhoneWorkTurns'
import { usePhoneBotPress } from './usePhoneBotPress'
import { usePressGuard } from './usePressGuard'
import './phone-dock.css'
import './phone-bots.css'
import './phone-work.css'

const VIEW_KEY = 'phone-work-view'
const SCOPE_KEY = 'phone-work-scope'
const FOLDS_KEY = 'phone-work-folds'
const MAX_FOLDS = 500
const NOTICE_MS = 6_000
const NO_LOGOS: Readonly<Record<string, string>> = {}

const VIEWS: ReadonlyArray<{ view: WorkView; label: string }> = [{ view: 'list', label: 'List' }, { view: 'tree', label: 'Tree' }, { view: 'teams', label: 'Teams' }]

function readKept(key: string): string | null {
    try {
        return localStorage.getItem(key)
    } catch {
        return null
    }
}

function keep(key: string, value: string): void {
    try {
        localStorage.setItem(key, value)
    } catch {
        // the choice is lost with the page
    }
}

function readFolds(): ReadonlySet<string> {
    try {
        const saved: unknown = JSON.parse(readKept(FOLDS_KEY) ?? '[]')
        return new Set(Array.isArray(saved) ? saved.filter((key): key is string => typeof key === 'string').slice(-MAX_FOLDS) : [])
    } catch {
        return new Set()
    }
}

const toggled = (keys: ReadonlySet<string>, key: string): Set<string> => {
    const next = new Set(keys)
    if (!next.delete(key)) next.add(key)
    return next
}

const section = (name: string, title: string, count: number, children: ReactNode): ReactNode => (
    <section className="phone-work-section" data-testid="phone-work-section" data-section={name}>
        <h2 className="phone-work-title">{title} <span data-testid="phone-work-count">{count}</span></h2>
        {children}
    </section>
)

/** Kept while the page lives: Back from a session finds the row it was opened from unfolded. */
let lastOpenLine: string | null = null

function useOpenLine(isThere: (key: string) => boolean): OpenLine {
    const [key, setKey] = useState(lastOpenLine)
    const isGone = key !== null && !isThere(key)
    useEffect(() => {
        // the next question of that session comes folded
        if (isGone) setKey(null)
    }, [isGone])
    useEffect(() => {
        lastOpenLine = key
    }, [key])
    return {
        key,
        toggle: (pressed) => setKey(pressed === key ? null : pressed),
        close: (closed) => setKey((now) => (now === closed ? null : now))
    }
}

const LEGIBLE_PX = 40

/** Whether Work has on the screen, there to be read now, the words the banner would say. */
export function isOnWorkCard({ sessionId, kind }: Droplet): boolean {
    const row = document.querySelector(`${kind === 'waiting' ? '[data-testid="phone-work-question"]' : ':is([data-turn-kind="finished"], [data-turn-kind="error"])'}[data-session-id="${CSS.escape(sessionId)}"]`)
    const words = row?.querySelector('[data-testid="phone-work-question-text"], [data-testid="phone-work-words"]')
    const list = row?.closest('.phone-dock-list')
    if (!words || !list) return false
    const [at, within] = [words.getBoundingClientRect(), list.getBoundingClientRect()]
    const end = at.top + Math.min(at.height, LEGIBLE_PX)
    // a sheet or the tabs can lie over them; the banner itself, over the first line, goes
    const topmost = document.elementsFromPoint(at.left + at.width / 2, (at.top + end) / 2).find((el) => !el.closest('[data-testid="phone-droplet"]'))
    return at.top >= within.top && end <= within.bottom && topmost !== undefined && words.contains(topmost)
}

function Questions({ questions, canDrive, open, onOpen, onItems }: {
    questions: readonly PhoneWorkQuestion[]
    canDrive: boolean
    open: OpenLine
    onOpen: (session: PhoneSession) => void
    onItems: (bot: string) => void
}) {
    const [isWhole, setIsWhole] = useState(false)
    if (questions.length === 0) return null
    const shown = isWhole ? questions : questions.slice(0, QUESTIONS_SHOWN)
    return section('waiting', 'Waiting for you', questions.length, <>
        {shown.map((question) => {
            if (question.kind === 'items') {
                const { bot } = question
                return (
                    <div key={question.key} className="phone-work-item phone-work-line">
                        <button type="button" className="phone-work-line-open" aria-haspopup="dialog" data-testid="phone-work-items" data-bot={bot.name} onClick={() => onItems(bot.name)}>
                            <span className="phone-dot phone-dot-waiting" aria-hidden="true" />
                            <span className="phone-row-name">{botTitle(bot)}</span>
                            <span className="phone-work-line-words">{bot.needsYou} {bot.needsYou === 1 ? 'question' : 'questions'}</span>
                            <ChevronRight size={14} aria-hidden="true" />
                        </button>
                    </div>
                )
            }
            const { session, by } = question
            const canRead = drivesChat(session.agent)
            return <PhoneWorkQuestionLine key={question.key} draftKey={question.key} session={session} by={by} canRead={canRead} canAnswer={canDrive && canRead} isOpen={open.key === question.key} onToggle={() => open.toggle(question.key)} onOpen={() => onOpen(session)} />
        })}
        {!isWhole && questions.length > shown.length && (
            <button type="button" className="phone-work-bundle" data-testid="phone-work-all-questions" onClick={() => setIsWhole(true)}>
                Show all {questions.length}
            </button>
        )}
    </>)
}

/** The other Macs' bots whose session is in this phone's list: what the Mac's Work shows of them. */
function botsElsewhere(model: PhoneWorkModel): PhoneRemoteBot[] {
    return [...model.bots.values()].flatMap(({ face, sessionId }) => {
        if (face.hostId === null || sessionId === null) return []
        const { state, host = '' } = model.sessions.get(sessionId)!
        return [{ name: face.name, displayName: face.displayName, sessionId, state, needsYou: 0, todo: 0, hostId: host, hostName: host }]
    })
}

/**
 * The Mac's Work screen on the phone, over the chat like the Dock and Usage: what waits on the person first, then the
 * sessions as List, Tree or Teams. ✕ or Back closes it; a tap opens that session, and Back comes back here.
 */
export function PhoneWorkPanel({ data, role, onClose, onOpen, onOpenBotSession, onChanged }: {
    data: PhoneSessionsResponse | null
    role: PhoneRole
    onClose: () => void
    onOpen: (session: PhoneSession) => void
    /** a bot's session, which may not be in the list yet */
    onOpenBotSession: (sessionId: string) => void
    /** read the list again now */
    onChanged: () => void
}) {
    const canDrive = role === 'drive'
    const [view, setView] = useState<WorkView>(() => workView(readKept(VIEW_KEY)))
    const [savedScope, setSavedScope] = useState(() => readKept(SCOPE_KEY))
    const [folds, setFolds] = useState(readFolds)
    const [openTeams, setOpenTeams] = useState<ReadonlySet<string>>(new Set())
    /** null: the find box is closed */
    const [query, setQuery] = useState<string | null>(null)
    const [items, setItems] = useState<{ bot: string; part: BotItemsPart } | null>(null)
    const [notice, setNotice] = useState<string | null>(null)
    const list = useRef<HTMLDivElement>(null)
    const guard = usePressGuard(list)
    const bots = usePhoneBotPress(canDrive, onOpenBotSession)

    const isFinding = (query ?? '').trim() !== ''
    const model = useMemo(() => (data ? phoneWorkModel(data, { view, scope: savedScope, query: query ?? '' }) : null), [data, view, savedScope, query])
    const drafts = useWorkDrafts()
    const unavailableDraftKeys = model && canDrive ? [...drafts].flatMap(([key, { text, status, context }]) =>
        context && (text.trim() || status.state === 'sending') && !model.sessions.has(context.sessionId) ? [key] : []) : []
    const openLine = useOpenLine((key) => !model || drafts.has(key) || model.questions.some((question) => question.key === key) || model.turns.some((turn) => turn.key === key))
    // the times are as old as the list they came with
    const now = useMemo(() => Date.now(), [data])
    const attention = useMemo(() => new Set(model ? [
        ...model.questions.flatMap((question) => (question.kind === 'screen' ? [question.session.id] : question.bot.sessionId ? [question.bot.sessionId] : [])),
        ...model.turns.map((turn) => turn.sessionId)
    ] : []), [model])
    const lines = useMemo(() => (model && view === 'tree' ? workTreeLines(model.forest, attention, folds, isFinding) : []), [model, view, attention, folds, isFinding])

    useEffect(() => {
        if (!notice) return
        const timer = window.setTimeout(() => setNotice(null), NOTICE_MS)
        return () => window.clearTimeout(timer)
    }, [notice])

    const pickView = (next: WorkView): void => {
        setView(next)
        keep(VIEW_KEY, next)
        list.current?.scrollTo(0, 0)
    }
    const pickScope = (next: WorkScope): void => {
        setSavedScope(next)
        keep(SCOPE_KEY, next)
        list.current?.scrollTo(0, 0)
    }
    const fold = (key: string): void => {
        const next = new Set([...toggled(folds, key)].slice(-MAX_FOLDS))
        setFolds(next)
        keep(FOLDS_KEY, JSON.stringify([...next]))
    }
    const changed = useCallback((said?: string) => {
        if (said) setNotice(said)
        onChanged()
    }, [onChanged])

    const rowProps = model && { model, logos: data?.templateLogos ?? NO_LOGOS, attention, bots, canDrive, onOpen }
    const rows = (sessions: readonly PhoneSession[], withBelow = false): ReactNode => rowProps && sessions.map((session) => {
        const under = withBelow ? rowProps.model.below(session.id) : []
        return <div key={session.id} data-press={session.id}><WorkSessionRow {...rowProps} session={session} words={under.length > 0 ? countWords(under, 'below', rowProps.model.sessions) : undefined} /></div>
    })
    const part = (name: string, title: string, sessions: readonly PhoneSession[], withBelow = false): ReactNode =>
        sessions.length > 0 && section(name, title, sessions.length, rows(sessions, withBelow))
    const askedBot = items && data?.bots?.find((bot) => bot.name === items.bot)
    const isNothing = model !== null && unavailableDraftKeys.length === 0 && model.pinned.length + model.questions.length + model.turns.length + model.finished.length + model.leads.length + model.loose.length
        + (model.found?.length ?? 0) + model.asleep.length + model.forest.length === 0 && (isFinding || view !== 'list' || !model.hasBots)

    return (
        <section className="phone-dock-panel phone-board-panel" data-testid="phone-board-panel" data-work-view={view} data-work-scope={model?.scope} aria-label="Work">
            <header className="phone-work-head">
                <LayoutGrid size={16} aria-hidden="true" />
                <span className="phone-dock-title">Work</span>
                <div className="phone-work-segment" role="group" aria-label="View">
                    {VIEWS.map((entry) => (
                        <button key={entry.view} type="button" aria-pressed={view === entry.view} data-testid={`phone-work-view-${entry.view}`} onClick={() => pickView(entry.view)}>{entry.label}</button>
                    ))}
                </div>
                <div className="phone-work-tools">
                    <button type="button" className="phone-icon-button" aria-label="Find" aria-expanded={query !== null} data-testid="phone-work-find" onClick={() => setQuery(query === null ? '' : null)}>
                        <Search size={18} />
                    </button>
                    <button type="button" className="phone-icon-button" aria-label="Close work" data-testid="phone-board-close" onClick={onClose}>
                        <X size={18} />
                    </button>
                </div>
            </header>
            {query !== null && (
                <div className="phone-work-find">
                    <input autoFocus type="search" value={query} placeholder="Name, lead, #tag or link" aria-label="Find in Work" data-testid="phone-work-find-input" onChange={(event) => setQuery(event.target.value)} />
                </div>
            )}
            {model?.hasBots && (
                <div className="phone-work-scope">
                    <div className="phone-work-segment" role="group" aria-label="Show">
                        <button type="button" aria-pressed={model.scope === 'bots'} data-testid="phone-work-scope-bots" onClick={() => pickScope('bots')}>Bots</button>
                        <button type="button" aria-pressed={model.scope === 'all'} data-testid="phone-work-scope-all" onClick={() => pickScope('all')}>
                            Everything
                            {model.outside > 0 && <span className="phone-work-outside" data-testid="phone-work-outside" aria-label={`${model.outside} waiting outside the bots`}>{model.outside}</span>}
                        </button>
                    </div>
                </div>
            )}
            {notice && <p className="phone-work-sent" role="status" data-testid="phone-work-notice">{notice}</p>}
            <div className="phone-dock-list" ref={list} data-testid="phone-board-list" {...guard}>
                {!model || !rowProps ? <p className="phone-work-empty">Reading…</p> : (
                    <>
                        {part('pinned', 'Pinned', model.pinned)}
                        <Questions questions={model.questions} canDrive={canDrive} open={openLine} onOpen={onOpen} onItems={(bot) => setItems({ bot, part: 'needs-you' })} />
                        <PhoneYourTurn turns={model.turns} unavailableDraftKeys={unavailableDraftKeys} sessions={model.sessions} leadOf={model.leadOf} now={now} canDrive={canDrive} canFinish={!model.isOlderMac} run={data?.work?.run} open={openLine} onOpen={onOpen} onChanged={changed} section={section} />
                        {model.checking !== 0 && <p className="phone-work-empty" role="status" data-testid="phone-work-checking">Checking finished turns…</p>}
                        <PhoneFinished turns={model.finished} sessions={model.sessions} now={now} canDrive={canDrive} onOpen={onOpen} onChanged={changed} />
                        {view === 'list' && data && (model.found ? (
                            <>
                                {part('found', 'Found', model.found, true)}
                                {model.asleep.length > 0 && <PhoneBotsGroup listsAsleep data={{ ...data, bots: model.asleep, remoteBots: undefined, remoteBotProblems: undefined, remoteBotsApiOff: undefined }} activeId={null} canDrive={canDrive} onOpened={onOpenBotSession} onItems={(bot, at) => setItems({ bot, part: at })} />}
                            </>
                        ) : (
                            <>
                                <PhoneBotsGroup
                                    data={{ ...data, remoteBots: botsElsewhere(model), remoteBotProblems: undefined, remoteBotsApiOff: undefined }}
                                    activeId={null}
                                    canDrive={canDrive}
                                    onOpened={onOpenBotSession}
                                    onItems={(bot, at) => setItems({ bot, part: at })}
                                    belowWords={(id) => (model.below(id).length > 0 ? countWords(model.below(id), 'below', model.sessions) : null)}
                                />
                                {part('leads', 'Leads', model.leads, true)}
                            </>
                        ))}
                        {view === 'tree' && model.forest.length > 0 && <PhoneWorkTree {...rowProps} lines={lines} onFold={fold} />}
                        {view === 'teams' && model.forest.length > 0 && <PhoneWorkTeams {...rowProps} isFinding={isFinding} openTeams={openTeams} onOpenTeam={(key) => setOpenTeams(toggled(openTeams, key))} />}
                        {!model.found && part('loose', model.leads.length + model.forest.length > 0 || model.hasBots ? 'Other sessions' : 'Sessions', model.loose)}
                        {isNothing && <p className="phone-work-empty" data-testid="phone-board-empty">{model.isEmpty ? 'No sessions on the Mac.' : isFinding ? 'Nothing matches.' : 'Nothing here.'}</p>}
                    </>
                )}
            </div>
            {items && (
                <PhoneBotQuestionsSheet
                    bot={items.bot}
                    title={askedBot ? botTitle(askedBot) : items.bot}
                    openedAt={items.part}
                    canAnswer={canDrive}
                    onClose={() => setItems(null)}
                    onAnswered={onChanged}
                />
            )}
        </section>
    )
}
