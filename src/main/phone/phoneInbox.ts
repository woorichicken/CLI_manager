import type http from 'http'
import { PHONE_API, type PhoneBotAnswerResponse } from '../../shared/phone'
import type { PhoneInboxRequest, PhoneInboxResponse, PhoneUndeliveredAnswer } from '../../shared/phoneInbox'
import type { ReadRequest } from '../../shared/sharedInbox'
import { visitUrl } from '../browser/BrowserVisits'
import { askedByThePage, refuseRevoked, type PhoneApiDeps } from './phoneApi'
import { ADDRESS } from './PhonePush'
import { readJson, send } from './PhoneServer'

type Mask = Pick<PhoneApiDeps, 'maskLine' | 'maskLines'>
/** More than the inbox ever lists. */
const READS_MAX = 1_000

export function maskSentAnswer<T extends PhoneUndeliveredAnswer>(row: T, mask: Mask): T {
    const lines = (text: string): string => (mask.maskLines?.(text.split('\n')) ?? text.split('\n').map(mask.maskLine)).join('\n')
    return { ...row, checklistTitle: mask.maskLine(row.checklistTitle), text: mask.maskLine(row.text), answer: lines(row.answer), note: row.note === null ? null : lines(row.note) }
}

const MAC_ITSELF = /^(?:(?:.+\.)?localhost|127(?:\.\d+){3}|0\.0\.0\.0|\[::1?\]|.+\.local)\.?$/

/** `visitUrl` judges an address without its login and what follows `#`: one that has either may sign someone in too. */
function maySignIn(address: string): boolean {
    if (!URL.canParse(address)) return true
    const { username, password, hash } = new URL(address)
    return !!(username || password || hash) || visitUrl(address) === null
}

const withoutSignIns = (text: string): string =>
    text.replace(ADDRESS, (found) => (maySignIn(`https://${found.replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')}`) ? '(link)' : found))

/** The words of a request, a question or an answer as this device may read them: a view-only one gets no address that may sign it in. */
export function maskFor(deps: Mask & Pick<PhoneApiDeps, 'access'>): Mask {
    if (deps.access.role === 'drive') return deps
    const line = (text: string): string => withoutSignIns(deps.maskLine(text))
    return { maskLine: line, maskLines: (lines) => deps.maskLines?.(lines).map(withoutSignIns) ?? lines.map(line) }
}

/** The link as this phone gets it, or null: `localhost` on a phone is the phone. */
export function linkFor(url: string, { access, maskLine }: Pick<PhoneApiDeps, 'access' | 'maskLine'>): string | null {
    if (!URL.canParse(url)) return null
    const { protocol, hostname } = new URL(url)
    if (!/^https?:$/.test(protocol) || MAC_ITSELF.test(hostname) || maskLine(url) !== url) return null
    return access.role === 'drive' || !maySignIn(url) ? url : null
}

function maskRequest({ url, linkHidden, ...request }: PhoneInboxRequest, mask: Mask, deps: PhoneApiDeps): PhoneInboxRequest {
    const link = url === undefined ? null : linkFor(url, deps)
    return {
        ...request, sessionName: request.sessionName === null ? null : mask.maskLine(request.sessionName), text: mask.maskLine(request.text),
        ...(link !== null ? { url: link } : url !== undefined || linkHidden ? { linkHidden: true as const } : {})
    }
}

function readRequests(raw: unknown): ReadRequest[] | null {
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > READS_MAX) return null
    const requests = raw.flatMap((entry): ReadRequest[] => {
        const { id, seenAt, clear } = (entry ?? {}) as Record<string, unknown>
        return typeof id === 'string' && id && Number.isFinite(seenAt) ? [{ id, seenAt: seenAt as number, ...(clear === true ? { clear } : {}) }] : []
    })
    return requests.length === raw.length ? requests : null
}

/** The inbox routes; false when the path is none of them. */
export async function handlePhoneInbox(req: http.IncomingMessage, res: http.ServerResponse, path: string, method: string, deps: PhoneApiDeps): Promise<boolean> {
    const inbox = deps.inbox
    if (!inbox) return false
    if (path === PHONE_API.inbox && method === 'GET') {
        if (!askedByThePage(req)) send(res, 403, { error: 'cross_site' })
        else if (!deps.stillAllowed()) refuseRevoked(res)
        else {
            const { requests, undelivered, pending } = inbox.read()
            const mask = maskFor(deps)
            const reply: PhoneInboxResponse = {
                requests: requests.map((request) => maskRequest(request, mask, deps)),
                undelivered: undelivered.map((row) => maskSentAnswer(row, mask)),
                ...(pending ? { pending: pending.map((row) => maskSentAnswer(row, mask)) } : {})
            }
            send(res, 200, reply)
        }
        return true
    }

    const action = method === 'POST' ? (path === `${PHONE_API.inbox}/read` ? 'read' : path === `${PHONE_API.inbox}/send-again` ? 'send-again' : null) : null
    if (!action) return false
    if (deps.access.role !== 'drive') {
        send(res, 403, { error: 'view_only', message: `This device can only watch. Pair it again with "Can type" to ${action === 'read' ? 'mark requests read' : 'send an answer again'}.` })
        return true
    }
    const body = await readJson(req)
    if (!deps.stillAllowed()) {
        refuseRevoked(res)
        return true
    }
    if (action === 'read') {
        const requests = readRequests(body?.requests)
        if (!requests) {
            send(res, 400, { error: 'bad_request', message: 'Send requests: a list of { id, seenAt, clear? }.' })
            return true
        }
        inbox.markSeen(requests)
        send(res, 200, { status: 'read' })
        return true
    }

    const id = (key: string): string | undefined => (typeof body?.[key] === 'string' && body[key] ? (body[key] as string) : undefined)
    const checklistId = id('checklistId')
    const itemId = id('itemId')
    if (!checklistId || !itemId || (body?.answerId !== undefined && !id('answerId'))) {
        send(res, 400, { error: 'bad_request', message: 'Send checklistId and itemId (and answerId, when the answer had one).' })
        return true
    }
    const sent = inbox.sendAgain(checklistId, itemId, id('answerId'))
    if ('refused' in sent) {
        send(res, sent.refused.status, { error: sent.refused.code, message: sent.refused.message })
        return true
    }
    const detail = `sent the answer to ${sent.bot}'s question again (item #${sent.n})`
    if (sent.sessionId) deps.recordPhoneInput(sent.sessionId, detail)
    else console.log(`[phone] ${detail}`)
    const reply: PhoneBotAnswerResponse = { status: sent.status }
    send(res, 200, reply)
    return true
}
