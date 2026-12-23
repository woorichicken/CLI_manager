import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react'
import { botSessionTitle, isGifUrl, type BotView } from '../../../shared/bots'
import type { TerminalSession } from '../../../shared/types'
import { ensureBotsRead, useKnownBot, useKnownBots } from './useBots'
import { useReducedMotion, useStillPicture } from './useStillPicture'
import { remoteBotOfSession, useRemoteBotOf, useRemoteBotSessionIds, type RemoteBotMark } from './useRemoteBots'

/** A bot as it is drawn: its real name, the shown one, and where its picture is read. */
export interface BotFaceInfo {
    name: string
    displayName?: string
    /** the picture's version */
    picture?: string
    /** null: this Mac's bot */
    hostId: string | null
    hostName?: string
}

export type FacedSession = Pick<TerminalSession, 'id' | 'name' | 'bot' | 'remote'>

const localFace = (name: string, bot: BotView | undefined): BotFaceInfo => ({ name, displayName: bot?.displayName, picture: bot?.picture, hostId: null })

function faceOf(session: FacedSession, bots: readonly BotView[] | null, marks: ReadonlyMap<string, RemoteBotMark>): BotFaceInfo | undefined {
    return session.bot ? localFace(session.bot, bots?.find((entry) => entry.name === session.bot)) : remoteBotOfSession(marks, session)
}

export interface BotFaces {
    /** The bot a session is, this Mac's or another's; undefined for any other session. */
    faceOf: (session: FacedSession) => BotFaceInfo | undefined
    /** The name to draw for a session: its own, or its bot's shown name while it still goes by the bot's name. */
    titleOf: (session: FacedSession) => string
}

/** For lists and headers that name many sessions. The functions change only when a bot does. */
export function useBotFaces(): BotFaces {
    const bots = useKnownBots()
    const marks = useRemoteBotSessionIds()
    const face = useCallback((session: FacedSession) => faceOf(session, bots, marks), [bots, marks])
    const titleOf = useCallback((session: FacedSession) => botSessionTitle(session.name, faceOf(session, bots, marks)), [bots, marks])
    return useMemo(() => ({ faceOf: face, titleOf }), [face, titleOf])
}

export function useBotFaceOf(session: FacedSession): BotFaceInfo | undefined {
    const local = useKnownBot(session.bot)
    const remote = useRemoteBotOf(session)
    const isLocalBot = Boolean(session.bot)
    useEffect(() => {
        if (isLocalBot) ensureBotsRead()
    }, [isLocalBot])
    return session.bot ? localFace(session.bot, local) : remote
}

/** Pictures by bot and version: read once each while the app runs. */
const pictures = new Map<string, string | null>()
const asked = new Set<string>()
const listeners = new Set<() => void>()

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => listeners.delete(listener)
}

function readPicture(key: string, hostId: string | null, name: string): void {
    if (asked.has(key)) return
    asked.add(key)
    window.api.botPicture(hostId, name)
        .then((picture) => {
            pictures.set(key, picture)
            // another Mac that did not answer: asked again the next time the bot is drawn
            if (picture === null) asked.delete(key)
            for (const listener of listeners) listener()
        })
        .catch(() => asked.delete(key))
}

/** What to draw for a picture: a GIF as its first frame where it does not move, or under «Reduce motion». */
export function useShownPicture(source: string | undefined, moves: boolean): string | undefined {
    const reduced = useReducedMotion()
    const held = source !== undefined && isGifUrl(source) && (!moves || reduced) ? source : null
    const still = useStillPicture(held)
    return held ? still : source
}

/** The bot's picture as a data URL; undefined without one, or until it is read. */
export function useBotPicture(bot: Pick<BotFaceInfo, 'name' | 'picture' | 'hostId'>, moves: boolean): string | undefined {
    const key = bot.picture ? `${bot.hostId ?? ''}\n${bot.name}\n${bot.picture}` : null
    useEffect(() => {
        if (key) readPicture(key, bot.hostId, bot.name)
    }, [key, bot.hostId, bot.name])
    const source = useSyncExternalStore(subscribe, () => (key ? pictures.get(key) ?? undefined : undefined))
    return useShownPicture(source, moves)
}
