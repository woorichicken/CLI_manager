import type http from 'http'
import { PHONE_API, type PhoneBotAnswerResponse } from '../../shared/phone'
import type { PhoneInboxRequest, PhoneInboxResponse, PhoneUndeliveredAnswer } from '../../shared/phoneInbox'
import { askedByThePage, refuseRevoked, type PhoneApiDeps } from './phoneApi'
import { readJson, send } from './PhoneServer'

type Mask = Pick<PhoneApiDeps, 'maskLine' | 'maskLines'>

export function maskSentAnswer<T extends PhoneUndeliveredAnswer>(row: T, mask: Mask): T {
    const lines = (text: string): string => (mask.maskLines?.(text.split('\n')) ?? text.split('\n').map(mask.maskLine)).join('\n')
    return { ...row, checklistTitle: mask.maskLine(row.checklistTitle), text: mask.maskLine(row.text), answer: lines(row.answer), note: row.note === null ? null : lines(row.note) }
}

const isWebAddress = (url: string): boolean => /^https?:$/.test(URL.canParse(url) ? new URL(url).protocol : '')

function maskRequest({ url, linkHidden, ...request }: PhoneInboxRequest, mask: Mask): PhoneInboxRequest {
    const link = url !== undefined && isWebAddress(url) && mask.maskLine(url) === url ? url : undefined
    return {
        ...request, sessionName: request.sessionName === null ? null : mask.maskLine(request.sessionName), text: mask.maskLine(request.text),
        ...(link !== undefined ? { url: link } : url !== undefined || linkHidden ? { linkHidden: true as const } : {})
    }
}

/** The inbox routes; false when the path is none of them. */
export async function handlePhoneInbox(req: http.IncomingMessage, res: http.ServerResponse, path: string, method: string, deps: PhoneApiDeps): Promise<boolean> {
    const inbox = deps.inbox
    if (!inbox) return false
    const answerInbox = (): void => {
        const { requests, undelivered, pending } = inbox.read()
        const reply: PhoneInboxResponse = {
            requests: requests.map((request) => maskRequest(request, deps)),
            undelivered: undelivered.map((row) => maskSentAnswer(row, deps)),
            ...(pending ? { pending: pending.map((row) => maskSentAnswer(row, deps)) } : {})
        }
        send(res, 200, reply)
    }

    if (path === PHONE_API.inbox && method === 'GET') {
        if (!askedByThePage(req)) send(res, 403, { error: 'cross_site' })
        else if (!deps.stillAllowed()) refuseRevoked(res)
        else answerInbox()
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
    const id = (key: string): string | undefined => (typeof body?.[key] === 'string' && body[key] ? (body[key] as string) : undefined)

    if (action === 'read') {
        const asked = [id('id') !== undefined, body?.all === true, body?.clear === true].filter(Boolean).length
        if (asked !== 1) {
            send(res, 400, { error: 'bad_request', message: 'Send one of id, all: true or clear: true.' })
            return true
        }
        if (body?.all === true) inbox.markAllRead()
        else if (body?.clear === true) inbox.clearRead()
        else if (!inbox.markRead(id('id')!)) {
            send(res, 404, { error: 'unknown_request', message: 'That request is gone.' })
            return true
        }
        answerInbox()
        return true
    }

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
