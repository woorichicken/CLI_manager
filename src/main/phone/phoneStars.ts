import type http from 'http'
import { CHAT_AGENT_NAMES } from '../../shared/conversation'
import { cutText } from '../../shared/cutText'
import { PHONE_API } from '../../shared/phone'
import type { PhoneStar, PhoneStarsResponse, PhoneStarText } from '../../shared/phoneStars'
import { conversationOf, isSameConversation, type StarredMessage } from '../../shared/stars'
import type { TerminalSession } from '../../shared/types'
import { maskOneLine, maskText } from '../maskText'
import { starPreview } from '../StarredMessages'
import { askedByThePage, decodedSegment, refuseRevoked, type PhoneApiDeps } from './phoneApi'
import { maskFor } from './phoneInbox'
import { send } from './PhoneServer'

/** The stars as this Mac keeps them (StarredMessages), newest first. No way to change one: the phone only reads. */
export interface PhoneStarsSource {
    list(): StarredMessage[]
    text(id: string): string | null
}

/** What the phone's own list shows, read once for one answer. */
export interface PhoneStarsAround {
    /** Every session this Mac keeps, those whose end can still be undone too. */
    stored: TerminalSession[]
    /** The names of the sessions that are rows of the phone's list, by id. */
    listed: ReadonlyMap<string, { sessionName: string; workspaceName: string }>
    /** The ids of the workspaces whose sessions that list draws. */
    workspaces: ReadonlySet<string>
}

export interface PhoneStarsDeps extends PhoneStarsSource {
    around(): PhoneStarsAround
}

/** One answer's worth of the list. */
export const PHONE_STARS_MAX = 200
/** The app keeps no more of one message than this, its own «(cut)» included; a file changed by hand might. */
export const PHONE_STAR_TEXT_MAX = 20_100
/** Masking long messages for the first time gives way to the terminals after this long. */
const MASKING_SLICE_MS = 8

const STAR_ROUTE = new RegExp(`^${PHONE_API.stars}/([^/]+)$`)

/**
 * The session a star may be shown under, or null. A phone is given a star in two cases: a session that holds its conversation is a
 * row of the phone's list, or none holds it and it is on record that it closed as one, in a workspace that list still draws.
 */
function shownUnder(star: StarredMessage, { stored, listed, workspaces }: PhoneStarsAround): Pick<PhoneStar, 'sessionId' | 'sessionName' | 'workspaceName'> | null {
    const holding = stored.filter((session) => {
        const held = conversationOf(session)
        return held !== undefined && isSameConversation(held, star)
    })
    const open = holding.find((session) => listed.has(session.id))
    if (open) return { sessionId: open.id, ...listed.get(open.id)! }
    const closedAsListed = holding.length === 0 && !star.remoteHost && star.listedWhenClosed && star.workspaceId !== undefined && workspaces.has(star.workspaceId)
    return closedAsListed ? { sessionId: null, sessionName: star.sessionName, workspaceName: star.workspaceName } : null
}

const maskOf = (deps: PhoneApiDeps): ((lines: string[]) => string[]) => {
    const { maskLine, maskLines } = maskFor(deps)
    return (lines) => maskLines?.(lines) ?? lines.map(maskLine)
}

interface MaskedStar {
    /** the kept words these are of: a star can be moved to another message, or to the same words said by someone else */
    of: string
    text: string
    preview: string
}

/** The list is asked for every few seconds: a star's words are masked once for each kind of device, and again only when others are kept. */
const maskedStars = new WeakMap<PhoneStarsDeps, Map<string, MaskedStar>>()

function maskedStar(stars: PhoneStarsDeps, star: StarredMessage, deps: PhoneApiDeps): { value: MaskedStar | null; fresh: boolean } {
    const kept = maskedStars.get(stars) ?? new Map<string, MaskedStar>()
    maskedStars.set(stars, kept)
    const key = `${deps.access.role} ${star.id}`
    const words = stars.text(star.id)
    if (words === null) return { value: null, fresh: false }
    const known = kept.get(key)
    if (known?.of === words) return { value: known, fresh: false }
    // the whole of it first: what is cut before it is masked can end in half a secret, which reads like none
    const text = maskText(words, maskOf(deps))
    const value = { of: words, text: cutText(text, PHONE_STAR_TEXT_MAX), preview: starPreview(text) }
    kept.set(key, value)
    return { value, fresh: true }
}

function forgetOthers(stars: PhoneStarsDeps, all: StarredMessage[]): void {
    const kept = maskedStars.get(stars)
    if (!kept) return
    const now = new Set(all.map(({ id }) => id))
    for (const key of kept.keys()) if (!now.has(key.slice(key.indexOf(' ') + 1))) kept.delete(key)
}

function givenStars(stars: PhoneStarsDeps): Array<{ star: StarredMessage; under: NonNullable<ReturnType<typeof shownUnder>> }> {
    const around = stars.around()
    return stars.list().flatMap((star) => {
        const under = shownUnder(star, around)
        return under ? [{ star, under }] : []
    })
}

async function listStars(stars: PhoneStarsDeps, deps: PhoneApiDeps): Promise<PhoneStarsResponse> {
    const mask = maskOf(deps)
    const line = (text: string): string => maskOneLine(text, mask)
    let since = performance.now()
    for (const { star } of givenStars(stars).slice(0, PHONE_STARS_MAX)) {
        if (!maskedStar(stars, star, deps).fresh || performance.now() - since < MASKING_SLICE_MS) continue
        await new Promise((resolve) => setImmediate(resolve))
        since = performance.now()
    }
    // read after the waiting: what was hidden or taken off meanwhile is not in the answer
    const all = stars.list()
    const given = givenStars(stars)
    forgetOthers(stars, all)
    return {
        stars: given.slice(0, PHONE_STARS_MAX).map(({ star, under }) => ({
            id: star.id,
            by: line(star.role === 'user' ? star.from ?? 'You' : CHAT_AGENT_NAMES[star.agent]),
            saidAt: star.saidAt ? Date.parse(star.saidAt) : star.starredAt,
            preview: maskedStar(stars, star, deps).value?.preview ?? '',
            note: star.note ? line(star.note) : null,
            sessionId: under.sessionId,
            sessionName: line(under.sessionName),
            workspaceName: line(under.workspaceName)
        })),
        older: Math.max(0, given.length - PHONE_STARS_MAX),
        macOnly: all.length - given.length
    }
}

function sendText(res: http.ServerResponse, stars: PhoneStarsDeps, id: string | null, deps: PhoneApiDeps): void {
    const star = stars.list().find((entry) => entry.id === id)
    const masked = star && shownUnder(star, stars.around()) && maskedStar(stars, star, deps).value
    // one answer for both: that there is a star it is not given is not told either
    if (!masked) return send(res, 404, { error: 'unknown_star', message: 'This phone is not given this message any more.' })
    send(res, 200, { text: masked.text } satisfies PhoneStarText)
}

/** The starred messages' routes; false when the path is none of them. */
export async function handlePhoneStars(req: http.IncomingMessage, res: http.ServerResponse, path: string, method: string, deps: PhoneApiDeps): Promise<boolean> {
    const { stars } = deps
    const one = STAR_ROUTE.exec(path)
    if (!stars || (path !== PHONE_API.stars && !one)) return false
    if (method !== 'GET') send(res, 403, { error: 'read_only', message: 'Stars are made and changed on the Mac.' })
    else if (!askedByThePage(req)) send(res, 403, { error: 'cross_site' })
    else if (!deps.stillAllowed()) refuseRevoked(res)
    else if (one) sendText(res, stars, decodedSegment(one[1]), deps)
    else {
        const list = await listStars(stars, deps)
        if (deps.stillAllowed()) send(res, 200, list)
        else refuseRevoked(res)
    }
    return true
}
