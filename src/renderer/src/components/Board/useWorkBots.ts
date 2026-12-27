import { useCallback, useEffect, useMemo, useState } from 'react'
import type { ChecklistItemAsk, TerminalSession } from '../../../../shared/types'
import { useBots } from '../../hooks/useBots'
import { useChecklists } from '../../hooks/useChecklists'
import type { BotFaceInfo, BotFaces } from '../../hooks/useBotFaces'
import { botItems, botSessionId, needsYouRows, openItemCount, sidebarBots } from '../../utils/bots'
import { botsElsewhere } from '../../utils/work'
import type { PanelNow } from './useBoardPeek'
import type { WorkQuestion } from './WorkQuestions'

export interface WorkBot {
    key: string
    face: BotFaceInfo
    /** null while it sleeps, or its session is not in this window's list */
    sessionId: string | null
    /** its open checklist items */
    toDo: number
}

interface WorkBotsInput {
    active: boolean
    showBots: boolean
    hiddenBots: readonly string[]
    sessions: readonly TerminalSession[]
    botFaces: BotFaces
}

interface WorkBots {
    /** awake ones first, each group in the sidebar's order; another Mac's bots while their session is open here */
    bots: WorkBot[]
    isBot: (id: string) => boolean
    /** their checklist items marked «needs you» */
    itemQuestions: Array<Extract<WorkQuestion, { kind: 'item' }>>
}

export function useWorkBots({ active, showBots, hiddenBots, sessions, botFaces }: WorkBotsInput): WorkBots {
    const { bots: known } = useBots(active && showBots)
    const checklists = useChecklists()
    const bots = useMemo((): WorkBot[] => {
        if (!showBots) return []
        const items = botItems(checklists)
        const own = sidebarBots(known ?? [], hiddenBots).map((bot): WorkBot => ({
            key: bot.name,
            face: { name: bot.name, displayName: bot.displayName, picture: bot.picture, hostId: null },
            sessionId: botSessionId(bot.name, sessions),
            toDo: openItemCount(items, bot.name)
        }))
        const elsewhere = botsElsewhere(sessions, botFaces.faceOf, hiddenBots).map((bot): WorkBot => ({ ...bot, toDo: 0 }))
        return [...own, ...elsewhere].sort((a, b) => Number(b.sessionId !== null) - Number(a.sessionId !== null))
    }, [showBots, known, hiddenBots, sessions, botFaces, checklists])
    const botIds = useMemo(() => new Set(bots.map(bot => bot.sessionId)), [bots])
    const isBot = useCallback((id: string) => botIds.has(id), [botIds])
    const itemQuestions = useMemo(() => {
        const faces = new Map(bots.filter(bot => bot.face.hostId === null).map(bot => [bot.face.name, bot.face]))
        const asks = new Map<string, ChecklistItemAsk | undefined>(checklists.flatMap(list => list.items.map(item => [`${list.id}:${item.id}`, item.ask] as const)))
        return needsYouRows(checklists).flatMap((row): Array<Extract<WorkQuestion, { kind: 'item' }>> => {
            const face = faces.get(row.bot)
            const ask = asks.get(row.key)
            return face && ask ? [{ kind: 'item', key: `item:${row.key}`, face, row, ask }] : []
        })
    }, [bots, checklists])
    return { bots, isBot, itemQuestions }
}

interface Woken {
    sessionId: string
    /** `PanelNow.leaves` when its bot was pressed */
    leaves: number
}

/**
 * Wakes a sleeping bot, then hands its session over once the window has it — only to an empty place beside the list: a
 * panel that is open may hold words being written, and one closed meanwhile was closed on purpose.
 */
export function useWakeBot(isListed: (id: string) => boolean, panelNow: () => PanelNow, onAwake: (id: string) => void): { waking: string | null; problem: { key: string; text: string } | null; wake: (bot: WorkBot) => void } {
    const [waking, setWaking] = useState<string | null>(null)
    const [problem, setProblem] = useState<{ key: string; text: string } | null>(null)
    const [woken, setWoken] = useState<readonly Woken[]>([])
    const wake = (bot: WorkBot): void => {
        if (waking) return
        const { leaves } = panelNow()
        setWaking(bot.key)
        setProblem(null)
        window.api.openBot(bot.face.name)
            .then(result => (result.ok ? setWoken(all => [...all, { sessionId: result.sessionId, leaves }]) : setProblem({ key: bot.key, text: result.message })))
            .catch(() => setProblem({ key: bot.key, text: 'Could not wake it.' }))
            .finally(() => setWaking(null))
    }
    useEffect(() => {
        const here = woken.filter(bot => isListed(bot.sessionId))
        if (here.length === 0) return
        setWoken(all => all.filter(bot => !here.includes(bot)))
        for (const bot of here) {
            const panel = panelNow()
            if (!panel.open && panel.leaves === bot.leaves) onAwake(bot.sessionId)
        }
    }, [woken, isListed, panelNow, onAwake])
    return { waking, problem, wake }
}
