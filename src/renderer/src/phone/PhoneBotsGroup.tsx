import { useState } from 'react'
import { Bot, ChevronDown, ChevronRight, ListTodo, MessageCircleQuestionMark, Moon } from 'lucide-react'
import type { BotItemsPart } from '../../../shared/botItems'
import { PHONE_API, type PhoneBot, type PhoneBotOpenResponse, type PhoneRemoteBot, type PhoneSessionsResponse } from '../../../shared/phone'
import { remoteBotKey } from '../../../shared/remoteBots'
import { botTitle } from '../../../shared/bots'
import { PhoneHostTag } from './SessionRow'
import { PhoneBotFace } from './PhoneBotFace'
import './phone-bots.css'
import { PhoneApiError, postJson } from './api'


const STATE_WORDS: Partial<Record<NonNullable<PhoneBot['state']>, string>> = {
    working: 'Working…',
    waiting: 'Waiting for you',
    error: 'Turn failed',
    done: 'Finished — not viewed yet',
    exited: 'Exited',
    stopped: 'Not running'
}

/**
 * What the person looks at: the session, as PhoneApp writes it in the address, and the view or sheet over it, which each
 * keep a history entry of their own. Known here also after the list has closed.
 */
const whatIsOnScreen = (): string => JSON.stringify([new URLSearchParams(window.location.search).get('session'), window.history.state])

const FOLDED_KEY = 'phone-bots-collapsed'

function readFolded(): boolean {
    try {
        return localStorage.getItem(FOLDED_KEY) === 'true'
    } catch {
        return false
    }
}

const UNAVAILABLE = { offline: 'Offline', asleep: 'Asleep', not_shown: 'Not shown here' }

function RemoteBotRow({ bot, activeId, onOpened }: {
    bot: PhoneRemoteBot
    activeId: string | null
    onOpened: (id: string) => void
}) {
    const { sessionId, hostId, hostName, state, unavailable, needsYou } = bot
    const words = unavailable ? UNAVAILABLE[unavailable] : (state && STATE_WORDS[state]) || 'Idle'
    return (
        <button
            type="button"
            className="phone-row phone-bot-row phone-bot-remote"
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
                <span className="phone-row-meta phone-bot-sub">{words}</span>
            </span>
            {needsYou > 0 && (
                <span className="phone-bot-count" aria-label={`${needsYou} waiting for you`}>
                    <MessageCircleQuestionMark size={12} aria-hidden="true" />{needsYou}
                </span>
            )}
            <PhoneHostTag host={hostName} state={unavailable === 'offline' ? 'failing' : undefined} />
        </button>
    )
}

export function PhoneBotsGroup({
    data,
    activeId,
    canDrive,
    onOpened,
    onItems
}: {
    data: PhoneSessionsResponse
    /** the session on screen: its bot's row is drawn as selected */
    activeId: string | null
    canDrive: boolean
    /** the bot's session to show in Chat — already there, or just opened by the Mac */
    onOpened: (sessionId: string) => void
    /** a count's tap: the bot's sheet, at that part */
    onItems: (bot: string, part: BotItemsPart) => void
}) {
    const [folded, setFolded] = useState(readFolded)
    const [opening, setOpening] = useState<string | null>(null)
    const [problem, setProblem] = useState<{ bot: string; text: string } | null>(null)

    const { bots = [], remoteBots = [], remoteBotsApiOff, remoteBotProblems = [], sessions } = data
    const count = bots.length + remoteBots.length
    if (!count && !remoteBotsApiOff && !remoteBotProblems.length) return null
    const sessionIds = new Set(remoteBots.length && !folded ? sessions.map((s) => s.id) : [])
    const waiting = [...bots, ...remoteBots].reduce((sum, bot) => sum + bot.needsYou, 0)
    const toggle = (): void => {
        setFolded(!folded)
        try {
            localStorage.setItem(FOLDED_KEY, String(!folded))
        } catch {
            return
        }
    }
    const press = async (bot: PhoneBot): Promise<void> => {
        if (opening) return
        setProblem(null)
        if (bot.sessionId) {
            onOpened(bot.sessionId)
            return
        }
        if (!canDrive) {
            setProblem({ bot: bot.name, text: 'This device can only watch — wake it from the Mac or a device that can type.' })
            return
        }
        setOpening(bot.name)
        const before = whatIsOnScreen()
        try {
            const opened = await postJson<PhoneBotOpenResponse>(`${PHONE_API.bots}/${encodeURIComponent(bot.name)}/open`, {})
            // another session, a view or a bot's questions opened while the bot woke up stay on screen, as on the Mac
            if (whatIsOnScreen() === before) onOpened(opened.sessionId)
        } catch (failure) {
            setProblem({ bot: bot.name, text: failure instanceof PhoneApiError ? failure.message : "Couldn't wake it — the Mac did not answer." })
        } finally {
            setOpening(null)
        }
    }

    return (
        <section className="phone-bots" data-testid="phone-bots" aria-label="Bots">
            <button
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
            </button>
            {!folded && bots.map((bot) => {
                const asleep = bot.sessionId === null
                const waking = opening === bot.name
                const words = waking ? 'Waking…' : asleep ? (canDrive ? 'Asleep — tap to talk' : 'Asleep') : bot.state ? STATE_WORDS[bot.state] : undefined
                return (
                    <div key={bot.name} className="phone-row-wrap phone-bot-wrap">
                        <button
                            type="button"
                            className="phone-row phone-bot-row"
                            data-testid="phone-bot-row"
                            data-bot={bot.name}
                            data-asleep={asleep ? 'true' : undefined}
                            data-state={bot.state ?? 'asleep'}
                            aria-current={!asleep && bot.sessionId === activeId ? 'true' : undefined}
                            aria-busy={waking || undefined}
                            disabled={waking}
                            onClick={() => void press(bot)}
                        >
                            {asleep ? (
                                <Moon size={10} className="phone-bot-moon" data-testid="phone-bot-asleep" aria-hidden="true" />
                            ) : (
                                <span className={`phone-dot phone-dot-${bot.state ?? 'idle'}`} aria-hidden="true" />
                            )}
                            <PhoneBotFace bot={bot} moves fallback={<Bot size={14} className="phone-row-icon phone-bot-icon" aria-hidden="true" />} />
                            <span className="phone-row-text">
                                <span className="phone-row-name" title={bot.name}>{botTitle(bot)}</span>
                                {words && <span className="phone-row-meta phone-bot-sub" data-testid="phone-bot-sub">{words}</span>}
                            </span>
                        </button>
                        {bot.needsYou > 0 && (
                            <button
                                type="button"
                                className="phone-bot-needs"
                                data-testid="phone-bot-needs"
                                data-count={bot.needsYou}
                                aria-label={`${bot.needsYou} waiting for you — ${canDrive ? 'answer' : 'read'}`}
                                onClick={() => onItems(bot.name, 'needs-you')}
                            >
                                <span className="phone-bot-count"><MessageCircleQuestionMark size={12} aria-hidden="true" />{bot.needsYou}</span>
                            </button>
                        )}
                        {(bot.needsYou > 0 || bot.todo > 0) && (
                            <button
                                type="button"
                                className="phone-bot-needs phone-bot-todo"
                                data-testid="phone-bot-todo"
                                data-count={bot.todo}
                                aria-label={`${bot.todo} to do — show`}
                                onClick={() => onItems(bot.name, 'up-next')}
                            >
                                <span className="phone-bot-count"><ListTodo size={12} aria-hidden="true" />{bot.todo}</span>
                            </button>
                        )}
                        {problem?.bot === bot.name && (
                            <p className="phone-bot-problem" role="alert" data-testid="phone-bot-problem">
                                {problem.text}
                            </p>
                        )}
                    </div>
                )
            })}
            {!folded && remoteBots.map((bot) => (
                <RemoteBotRow
                    key={remoteBotKey(bot.hostId, bot.name)}
                    bot={bot.sessionId && !sessionIds.has(bot.sessionId) ? { ...bot, sessionId: null, unavailable: 'not_shown' } : bot}
                    activeId={activeId}
                    onOpened={onOpened}
                />
            ))}
            {!folded && remoteBotsApiOff && (
                <p className="phone-bot-problem">This Mac’s Control API is off, so bots on other Macs are not read.</p>
            )}
            {!folded && remoteBotProblems.map(({ hostId, hostName }) => (
                <p key={hostId} className="phone-bot-problem">{hostName} — Offline</p>
            ))}
        </section>
    )
}
