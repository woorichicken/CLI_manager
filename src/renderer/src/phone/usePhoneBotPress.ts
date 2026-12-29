import { useRef, useState } from 'react'
import { PHONE_API, type PhoneBotOpenResponse } from '../../../shared/phone'
import { PhoneApiError, postJson } from './api'

/**
 * What the person looks at: the session, as PhoneApp writes it in the address, and the view or sheet over it, which each
 * keep a history entry of their own. Known here also after the list has closed.
 */
const whatIsOnScreen = (): string => JSON.stringify([new URLSearchParams(window.location.search).get('session'), window.history.state])

export interface PhoneBotPress {
    /** the bot being woken */
    opening: string | null
    problem: { bot: string; text: string } | null
    stayHere: () => void
    press: (bot: { name: string; sessionId: string | null }) => Promise<void>
}

/** A tap on a bot: its session, opened on the Mac first while it sleeps. */
export function usePhoneBotPress(canDrive: boolean, onOpened: (sessionId: string) => void): PhoneBotPress {
    const [opening, setOpening] = useState<string | null>(null)
    const [problem, setProblem] = useState<{ bot: string; text: string } | null>(null)
    const follow = useRef(false)
    const press: PhoneBotPress['press'] = async (bot) => {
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
        follow.current = true
        setOpening(bot.name)
        const before = whatIsOnScreen()
        try {
            const opened = await postJson<PhoneBotOpenResponse>(`${PHONE_API.bots}/${encodeURIComponent(bot.name)}/open`, {})
            // another session, a view or a bot's questions opened while the bot woke up stay on screen, as on the Mac
            if (follow.current && whatIsOnScreen() === before) onOpened(opened.sessionId)
        } catch (failure) {
            setProblem({ bot: bot.name, text: failure instanceof PhoneApiError ? failure.message : "Couldn't wake it — the Mac did not answer." })
        } finally {
            setOpening(null)
        }
    }
    return { opening, problem, press, stayHere: () => { follow.current = false } }
}
