import { useState } from 'react'
import { Bot, ListTodo, MessageCircleQuestionMark, Moon } from 'lucide-react'
import type { BotItemsPart } from '../../../shared/botItems'
import { PHONE_API, type PhoneBot, type PhoneBotOpenResponse } from '../../../shared/phone'
import { botTitle } from '../../../shared/bots'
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

export function PhoneBotsGroup({
    bots,
    activeId,
    canDrive,
    onOpened,
    onItems
}: {
    bots: PhoneBot[]
    /** the session on screen: its bot's row is drawn as selected */
    activeId: string | null
    canDrive: boolean
    /** the bot's session to show in Chat — already there, or just opened by the Mac */
    onOpened: (sessionId: string) => void
    /** a count's tap: the bot's sheet, at that part */
    onItems: (bot: string, part: BotItemsPart) => void
}) {
    const [opening, setOpening] = useState<string | null>(null)
    const [problem, setProblem] = useState<{ bot: string; text: string } | null>(null)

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
            <div className="phone-list-folder phone-bots-head">
                <Bot size={12} aria-hidden="true" />
                <span>Bots</span>
            </div>
            {bots.map((bot) => {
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
        </section>
    )
}
