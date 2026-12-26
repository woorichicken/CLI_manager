import { useSyncExternalStore } from 'react'
import type { ChatStars } from '../../../shared/conversation'
import type { StarMiss, StarPick, StarReach, StarredMessage } from '../../../shared/stars'

/** Longer than a reopened agent's conversation takes to be linked and read. */
const WANTED_MS = 20_000

type Listener = () => void

let stars: readonly StarredMessage[] = []
const starListeners = new Set<Listener>()
let following = false

function publish(next: readonly StarredMessage[]): void {
    stars = next
    if (picking && !next.some((star) => star.id === picking?.starId)) setPicking(null)
    for (const listener of [...starListeners]) listener()
}

function follow(): void {
    if (following) return
    following = true
    let changed = false
    window.api.onStarsChanged((next) => {
        changed = true
        publish(next)
    })
    window.api.listStars().then((first) => { if (!changed) publish(first) }).catch((error) => console.error('[stars] could not read the list', error))
}

function subscribe(listener: Listener): () => void {
    follow()
    starListeners.add(listener)
    return () => { starListeners.delete(listener) }
}

export function useStarredMessages(): readonly StarredMessage[] {
    return useSyncExternalStore(subscribe, () => stars)
}

interface MadeMove {
    kind: 'latest' | 'picked'
    canUndo: boolean
    first: StarredMessage
}

export type StarMove = MadeMove | { kind: 'refused'; message: string; after?: MadeMove }

let moves: ReadonlyMap<string, StarMove> = new Map()
const moveListeners = new Set<Listener>()

function setMove(starId: string, move: StarMove | null): void {
    const next = new Map(moves)
    if (move) next.set(starId, move)
    else next.delete(starId)
    moves = next
    for (const listener of [...moveListeners]) listener()
}

const madeMove = (starId: string): MadeMove | undefined => {
    const move = moves.get(starId)
    return move?.kind === 'refused' ? move.after : move
}

const messageOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))
const refuse = (starId: string, message: string): void => setMove(starId, { kind: 'refused', message, after: madeMove(starId) })

export function useStarMoves(): ReadonlyMap<string, StarMove> {
    return useSyncExternalStore((listener) => {
        moveListeners.add(listener)
        return () => { moveListeners.delete(listener) }
    }, () => moves)
}

let listVisit = 0

export function forgetStarMoves(): void {
    listVisit++
    setPicking(null)
    for (const starId of moves.keys()) setMove(starId, null)
}

let picking: StarPick | null = null
const pickListeners = new Set<Listener>()

function setPicking(next: StarPick | null): void {
    picking = next
    for (const listener of [...pickListeners]) listener()
}

const readPicking = (): StarPick | null => picking
const subscribePicking = (listener: Listener): (() => void) => {
    pickListeners.add(listener)
    return () => { pickListeners.delete(listener) }
}

export const useStarPicking = (): StarPick | null => useSyncExternalStore(subscribePicking, readPicking)

export function endPickingOutside(sessionId: string | null): void {
    if (sessionId !== null && picking && picking.sessionId !== sessionId) setPicking(null)
}

export function startPicking(star: StarredMessage, sessionId: string): void {
    setPicking({ starId: star.id, sessionId, first: madeMove(star.id)?.first ?? star })
}

export async function moveStarToLatest(star: StarredMessage, sessionId: string | null): Promise<void> {
    const starId = star.id
    const visit = listVisit
    try {
        const result = await window.api.moveStar(starId, sessionId, madeMove(starId) !== undefined)
        if (visit !== listVisit) return
        if (result.ok) setMove(starId, { kind: 'latest', canUndo: result.canUndo, first: result.first })
        else refuse(starId, result.message)
    } catch (error) {
        if (visit === listVisit) refuse(starId, messageOf(error))
    }
}

export async function undoStarMove(starId: string, sessionId: string | null): Promise<void> {
    const visit = listVisit
    try {
        const result = await window.api.undoStarMove(starId, sessionId)
        if (visit !== listVisit) return
        if (result.ok) setMove(starId, null)
        else refuse(starId, result.message)
    } catch (error) {
        if (visit === listVisit) refuse(starId, messageOf(error))
    }
}

export type StarWindow =
    | { kind: 'reopen'; star: StarredMessage; sessionMovedOn: boolean }
    | { kind: 'kept'; star: StarredMessage; why: Exclude<StarReach, 'closed'> | StarMiss }

let starWindow: StarWindow | null = null
const windowListeners = new Set<Listener>()

export function showStarWindow(next: StarWindow | null): void {
    starWindow = next
    for (const listener of [...windowListeners]) listener()
}

export function useStarWindow(): StarWindow | null {
    return useSyncExternalStore((listener) => {
        windowListeners.add(listener)
        return () => { windowListeners.delete(listener) }
    }, () => starWindow)
}

const wanted = new Map<string, { star: StarredMessage; until: number }>()
const wantedListeners = new Map<string, Set<Listener>>()

/** The session's Chat goes to this star, now or when it is next on screen within a short while. */
export function goToStar(sessionId: string, star: StarredMessage): void {
    wanted.set(sessionId, { star, until: Date.now() + WANTED_MS })
    for (const listener of wantedListeners.get(sessionId) ?? []) listener()
}

export const chatStars: ChatStars = {
    list: () => stars,
    subscribe,
    star: (sessionId, turn) => window.api.starMessage(sessionId, turn),
    unstar: (starId) => window.api.unstarMessage(starId),
    note: (starId, text) => window.api.noteStar(starId, text),
    wanted: (sessionId) => {
        const request = wanted.get(sessionId)
        if (request && request.until < Date.now()) wanted.delete(sessionId)
        return wanted.get(sessionId)?.star ?? null
    },
    subscribeWanted: (sessionId, onChange) => {
        const listeners = wantedListeners.get(sessionId) ?? new Set()
        wantedListeners.set(sessionId, listeners.add(onChange))
        return () => {
            listeners.delete(onChange)
            if (listeners.size === 0) wantedListeners.delete(sessionId)
        }
    },
    settle: (starId, miss) => {
        const star = [...wanted].find(([, request]) => request.star.id === starId)
        if (!star) return
        wanted.delete(star[0])
        if (miss) showStarWindow({ kind: 'kept', star: star[1].star, why: miss })
    },
    picking: readPicking,
    subscribePicking,
    pick: async (turn) => {
        const asked = picking
        if (!asked) return { ok: false, message: 'No star is being moved.' }
        const visit = listVisit
        const result = await window.api.moveStar(asked.starId, asked.sessionId, true, turn)
        if (result.ok && visit === listVisit) {
            setMove(asked.starId, { kind: 'picked', canUndo: result.canUndo, first: result.first })
            if (picking === asked) setPicking(null)
        }
        return result
    },
    endPicking: (sessionId) => {
        if (picking?.sessionId === sessionId) setPicking(null)
    }
}
