import { useRef, useState } from 'react'
import { Bot, ChevronDown, ChevronRight, ListTodo, MessageCircleQuestionMark, Moon } from 'lucide-react'
import type { BotItemsPart } from '../../../shared/botItems'
import type { PhoneSession, PhoneBot, PhoneRemoteBot, PhoneSessionsResponse } from '../../../shared/phone'
import { remoteBotKey } from '../../../shared/remoteBots'
import { botTitle } from '../../../shared/bots'
import { useBotsView } from '../hooks/useBotsView'
import { SESSION_ROLE_ICONS } from '../components/Sidebar/SessionRoleIcon'
import { usePressGuard } from './usePressGuard'
import { PhoneHostTag } from './SessionRow'
import { PhoneBotFace } from './PhoneBotFace'
import './phone-bots.css'
import { isBotListed, unreadOf } from '../utils/bots'
import { usePhoneBotPress } from './usePhoneBotPress'
import { usePhoneChatSettings } from './phoneChatSettings'

const STATE_WORDS: Partial<Record<NonNullable<PhoneBot['state']>, string>> = {
    working: 'Working…',
    waiting: 'Waiting for you',
    error: 'Turn failed',
    done: 'Finished — not viewed yet',
    exited: 'Exited',
    stopped: 'Not running'
}

const FOLDED_KEY = 'phone-bots-collapsed'

function readFolded(): boolean {
    try {
        return localStorage.getItem(FOLDED_KEY) === 'true'
    } catch {
        return false
    }
}

const UNAVAILABLE = { offline: 'Offline', asleep: 'Asleep', not_shown: 'Not shown here' }

function PhoneLeads({ rows, macName, activeId, onOpen }: {
    rows: Array<{ session: PhoneSession; below: number }>
    macName?: string
    activeId: string | null
    onOpen: (session: PhoneSession) => void
}) {
    const list = useRef<HTMLDivElement>(null)
    const guard = usePressGuard(list)
    const Flag = SESSION_ROLE_ICONS.lead
    return (
        <div ref={list} {...guard}>
            {!rows.length && <div className="phone-row phone-row-text">
                <span className="phone-row-name">No leads yet</span>
                <span className="phone-row-meta">On the Mac: session menu › Role › Lead</span>
            </div>}
            {rows.map(({ session, below }) => {
                const host = session.host || macName
                const { state } = session
                return (
                    <button key={session.id} type="button" className="phone-row" data-phone-lead={session.id}
                        data-press={session.id} data-acts aria-current={session.id === activeId || undefined} onClick={() => onOpen(session)}>
                        <span className={`phone-dot phone-dot-${state}`} aria-hidden="true" />
                        <Flag size={14} className="phone-row-icon phone-row-role-lead" aria-hidden="true" />
                        <span className="phone-row-text">
                            <span className="phone-row-name">{session.name}</span>
                            <span className="phone-row-meta phone-bot-sub">
                                {host && <PhoneHostTag host={host} state={session.hostState} />}
                                <span className="phone-row-meta">{STATE_WORDS[state] || 'Idle'}</span>
                                {below > 0 && <span className="phone-lead-below">{' · '}{below} below</span>}
                            </span>
                        </span>
                    </button>
                )
            })}
        </div>
    )
}

function RemoteBotRow({ bot, activeId, onOpened, inList }: {
    inList: boolean
    bot: PhoneRemoteBot
    activeId: string | null
    onOpened: (id: string) => void
}) {
    const { sessionId, hostId, hostName, state, unavailable, needsYou } = bot
    const unread = unreadOf(bot)
    const host = hostName && <PhoneHostTag host={hostName} state={unavailable === 'offline' ? 'failing' : undefined} />
    const words = unavailable ? UNAVAILABLE[unavailable] : (state && STATE_WORDS[state]) || 'Idle'
    return (
        <button
            type="button"
            className="phone-row phone-bot-row phone-bot-remote"
            data-press={remoteBotKey(hostId, bot.name)}
            data-acts="open"
            data-testid="phone-bot-row"
            data-bot={bot.name}
            data-host-id={hostId}
            aria-current={sessionId && sessionId === activeId ? 'true' : undefined}
            disabled={!sessionId}
            onClick={() => sessionId && onOpened(sessionId)}
        >
            <span className={`phone-dot phone-dot-${state ?? 'idle'}`} aria-hidden="true" />
            <Bot size={14} className="phone-row-icon phone-bot-icon" aria-hidden="true" />
            <span className="phone-row-text">
                <span className="phone-row-name" title={bot.name}>{botTitle(bot)}</span>
                <span className="phone-row-meta phone-bot-sub">
                    {inList ? <>{host}<span className="phone-row-meta">{words}</span></> : words}
                </span>
            </span>
            {needsYou > 0 && (
                <span className="phone-bot-count" data-read={unread === 0 ? 'true' : undefined} aria-label={unread > 0 ? `${unread} waiting for you` : `${needsYou} read, not answered`}>
                    <MessageCircleQuestionMark size={12} aria-hidden="true" />{unread || needsYou}
                </span>
            )}
            {!inList && host}
        </button>
    )
}

export function PhoneBotsGroup({
    data,
    activeId,
    canDrive,
    onOpened,
    onItems,
    macName,
    onLead,
    belowWords,
    listsAsleep = false
}: {
    data: PhoneSessionsResponse
    macName?: string
    onLead?: (session: PhoneSession) => void
    /** the session on screen: its bot's row is drawn as selected */
    activeId: string | null
    canDrive: boolean
    /** the bot's session to show in Chat — already there, or just opened by the Mac */
    onOpened: (sessionId: string) => void
    /** a count's tap: the bot's sheet, at that part */
    onItems: (bot: string, part: BotItemsPart) => void
    /** what is under a bot's session, on its second line (the Work screen) */
    belowWords?: (sessionId: string) => string | null
    listsAsleep?: boolean
}) {
    const { view, select } = useBotsView('phone-bots-view')
    const [folded, setFolded] = useState(readFolded)
    const { opening, problems, woken, press, stayHere } = usePhoneBotPress(canDrive, onOpened)
    const { showAsleepBots } = usePhoneChatSettings()

    const { bots = [], remoteBots = [], remoteBotsApiOff, remoteBotProblems = [], sessions } = data
    const count = bots.length + remoteBots.length
    const byId = new Map(sessions.map(session => [session.id, session]))
    const leads = onLead ? (data.leads ?? []).flatMap(({ id, below }) => {
        const session = byId.get(id)
        return session && !session.thread && !session.putAway && !session.bot ? [{ session, below }] : []
    }) : []
    if (!count && !leads.length && !remoteBotsApiOff && !remoteBotProblems.length) return null
    const showBots = !folded && (!onLead || view === 'bots')
    const showsAsleep = listsAsleep || showAsleepBots
    const shownBots = bots.filter(({ name, sessionId, needsYou }) => isBotListed({ isAsleep: sessionId === null, needsYou, isHeld: opening.has(name) || woken.has(name) || problems.has(name) }, showsAsleep))
    const shownRemoteBots = remoteBots.filter(({ unavailable, needsYou }) => isBotListed({ isAsleep: unavailable === 'asleep', needsYou, isHeld: false }, showsAsleep))
    const waiting = [...bots, ...remoteBots].reduce((sum, bot) => sum + unreadOf(bot), 0)
    const badges = { bots: waiting, leads: leads.filter(row => row.session.state === 'waiting').length }
    const toggle = (): void => {
        setFolded(!folded)
        try {
            localStorage.setItem(FOLDED_KEY, String(!folded))
        } catch {
            return
        }
    }
    return (
        <section className={onLead ? 'phone-bots phone-bots-list' : 'phone-bots'} data-testid="phone-bots" aria-label={onLead ? 'Bots and leads' : 'Bots'}>
            {onLead ? (
                <div className="phone-bots-switch">
                    <div className="phone-work-segment" role="group" aria-label="Show bots or leads">
                        {(['bots', 'leads'] as const).map(key => (
                            <button type="button" key={key} data-bots-view={key} aria-pressed={view === key} onClick={event => {
                                if (key === view) return
                                stayHere()
                                select(key, event)
                            }}>
                                {key === 'bots' ? 'Bots' : 'Leads'}
                                {badges[key] > 0 && (
                                    <span className="phone-work-outside" aria-label={`${badges[key]} waiting`}>{badges[key]}</span>
                                )}
                            </button>
                        ))}
                    </div>
                    <button type="button" data-testid="phone-bots-toggle" aria-expanded={!folded} onClick={toggle}
                        aria-label={folded ? 'Expand bots and leads' : 'Collapse bots and leads'}>
                        {folded ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                    </button>
                </div>
            ) : <button
                type="button"
                className="phone-list-folder phone-list-folder-toggle phone-bots-head"
                data-testid="phone-bots-toggle"
                data-count={count}
                aria-expanded={!folded}
                onClick={toggle}
            >
                {folded ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                <span>Bots</span>
                {waiting > 0 && <span className="phone-list-folder-waiting">· {waiting} waiting</span>}
            </button>}
            {onLead && !folded && view === 'leads' && (
                <PhoneLeads rows={leads} activeId={activeId} macName={macName} onOpen={onLead} />
            )}
            {showBots && shownBots.map((bot) => {
                const asleep = bot.sessionId === null
                const waking = opening.has(bot.name)
                const { state } = bot
                const unread = unreadOf(bot)
                const said = waking ? 'Waking…' : asleep ? (canDrive ? 'Asleep — tap to talk' : 'Asleep') : state ? STATE_WORDS[state] : undefined
                const words = [said, bot.sessionId && belowWords?.(bot.sessionId)].filter(Boolean).join(' · ')
                return (
                    <div key={bot.name} className="phone-row-wrap phone-bot-wrap" data-press={bot.name}>
                        <button
                            type="button"
                            className="phone-row phone-bot-row"
                            data-acts="open"
                            data-testid="phone-bot-row"
                            data-bot={bot.name}
                            data-asleep={asleep ? 'true' : undefined}
                            data-state={bot.state ?? (asleep ? 'asleep' : 'idle')}
                            aria-current={!asleep && bot.sessionId === activeId ? 'true' : undefined}
                            aria-busy={waking || undefined}
                            disabled={waking}
                            onClick={() => void press(bot)}
                        >
                            {asleep ? (
                                <Moon size={10} className="phone-bot-moon" data-testid="phone-bot-asleep" aria-hidden="true" />
                            ) : (
                                <span className={`phone-dot phone-dot-${state ?? 'idle'}`} aria-hidden="true" />
                            )}
                            <PhoneBotFace bot={bot} moves fallback={<Bot size={14} className="phone-row-icon phone-bot-icon" aria-hidden="true" />} />
                            <span className="phone-row-text">
                                <span className="phone-row-name" title={bot.name}>{botTitle(bot)}</span>
                                {macName ? <span className="phone-row-meta phone-bot-sub">
                                    <PhoneHostTag host={macName} />
                                    {words && <span className="phone-row-meta" data-testid="phone-bot-sub">{words}</span>}
                                </span> : words && <span className="phone-row-meta phone-bot-sub" data-testid="phone-bot-sub">{words}</span>}
                            </span>
                        </button>
                        {bot.needsYou > 0 && (
                            <button
                                type="button"
                                className="phone-bot-needs"
                                data-acts="open"
                                data-testid="phone-bot-needs"
                                data-count={unread || bot.needsYou}
                                data-read={unread === 0 ? 'true' : undefined}
                                aria-label={unread > 0 ? `${unread} waiting for you — ${canDrive ? 'answer' : 'read'}` : `${bot.needsYou} read, not answered — show`}
                                onClick={() => onItems(bot.name, 'needs-you')}
                            >
                                <span className="phone-bot-count"><MessageCircleQuestionMark size={12} aria-hidden="true" />{unread || bot.needsYou}</span>
                            </button>
                        )}
                        {(bot.needsYou > 0 || bot.todo > 0) && (
                            <button
                                type="button"
                                className="phone-bot-needs phone-bot-todo"
                                data-acts="open"
                                data-testid="phone-bot-todo"
                                data-count={bot.todo}
                                aria-label={`${bot.todo} to do — show`}
                                onClick={() => onItems(bot.name, 'up-next')}
                            >
                                <span className="phone-bot-count"><ListTodo size={12} aria-hidden="true" />{bot.todo}</span>
                            </button>
                        )}
                        {problems.has(bot.name) && (
                            <p className="phone-bot-problem" role="alert" data-testid="phone-bot-problem">
                                {problems.get(bot.name)}
                            </p>
                        )}
                    </div>
                )
            })}
            {showBots && shownRemoteBots.map((bot) => (
                <RemoteBotRow
                    key={remoteBotKey(bot.hostId, bot.name)}
                    inList={!!onLead}
                    bot={bot.sessionId && !byId.has(bot.sessionId) ? { ...bot, sessionId: null, unavailable: 'not_shown' } : bot}
                    activeId={activeId}
                    onOpened={onOpened}
                />
            ))}
            {showBots && count > 0 && shownBots.length + shownRemoteBots.length === 0 && (
                <div className="phone-row phone-row-text" data-testid="phone-bots-all-asleep">
                    <span className="phone-row-name">All bots here are asleep</span>
                    <span className="phone-row-meta">Phone settings › Show bots that are asleep</span>
                </div>
            )}
            {showBots && remoteBotsApiOff && (
                <p className="phone-bot-problem">This Mac’s Control API is off, so bots on other Macs are not read.</p>
            )}
            {showBots && remoteBotProblems.map(({ hostId, hostName }) => (
                <p key={hostId} className="phone-bot-problem">{hostName} — Offline</p>
            ))}
        </section>
    )
}
