import type { PhoneDockResponse, PhoneMe, PhonePairResult, PhonePushSubscription, PhoneSessionsResponse, PhoneTestPushResult } from '../../../shared/phone'
import { PHONE_API } from '../../../shared/phone'

/**
 * The phone page's calls to the Mac. Same origin as the page (the phone server, behind
 * `tailscale serve`), so the paired-device cookie rides along by itself.
 */

export class PhoneApiError extends Error {
    constructor(readonly status: number, readonly code: string, message: string) {
        super(message)
    }
}

async function exchange(path: string, init?: RequestInit): Promise<{ ok: boolean; status: number; body: unknown }> {
    const response = await fetch(path, { credentials: 'same-origin', ...init })
    return { ok: response.ok, status: response.status, body: await response.json().catch(() => null) }
}

async function request<T>(path: string, init?: RequestInit, reads = false): Promise<T> {
    const { ok, status, body } = await exchange(path, init)
    if (!ok && !(body && typeof body === 'object' && 'status' in body && !(reads && status === 401))) {
        const code = (body as { error?: string } | null)?.error ?? 'error'
        const message = (body as { message?: string } | null)?.message ?? `${status} ${code}`
        throw new PhoneApiError(status, code, message)
    }
    return body as T
}

/** A phone between networks gets its buttons back after this; an older browser has no such limit. */
export const writeLimit = (): AbortSignal | undefined => AbortSignal.timeout?.(20_000)

const posted = (body: unknown): RequestInit => ({ method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) })

export const postJson = <T>(path: string, body: unknown, init?: RequestInit): Promise<T> => request<T>(path, { ...init, ...posted(body) })

export const MAY_HAVE_ARRIVED = 'No answer from the Mac — this may have arrived. Look at the chat before you send it again.'

/** What the Mac did with what was sent. Null: not known — no answer, one cut short, or none of its own. */
export async function sendToMac<T extends { status: string }>(path: string, body: unknown, taken: ReadonlyArray<T['status']>): Promise<T | { status: 'rejected'; reason: 'not_running'; message: string } | null> {
    const sent = await Promise.resolve().then(() => exchange(path, { ...posted(body), signal: writeLimit() })).catch(() => null)
    // a proxy's 5xx in the Mac's place says nothing of what the Mac did
    if (!sent || sent.status >= 500) return null
    const answer = sent.body as (T & { error?: unknown; message?: unknown; notice?: unknown }) | null
    if (!sent.ok || answer?.status === 'rejected') {
        const message = typeof answer?.message === 'string' ? answer.message : sent.ok ? null : answer?.error === 'unknown_session' ? 'That session is gone from the Mac.' : `${sent.status} error`
        return message === null ? null : { reason: 'not_running', ...answer, status: 'rejected', message }
    }
    if (!answer || !taken.includes(answer.status)) return null
    return typeof answer.notice === 'string' ? answer : { ...answer, notice: undefined }
}

/** A device disconnected while the Mac was reading gets a 401 with a `status`: an error here, not what was asked for. */
export const getJson = <T>(path: string, init?: RequestInit): Promise<T> => request<T>(path, init, true)

export const getMe = (): Promise<PhoneMe> => getJson<PhoneMe>(PHONE_API.me)

export const pair = (code: string, label: string): Promise<PhonePairResult> => postJson<PhonePairResult>(PHONE_API.pair, { code, label })

export function getSessions({ remoteBots = false, work = false } = {}): Promise<PhoneSessionsResponse> {
    const asks = [...(remoteBots ? ['remoteBots=1'] : []), ...(work ? ['work=1'] : [])]
    return getJson<PhoneSessionsResponse>(asks.length > 0 ? `${PHONE_API.sessions}?${asks.join('&')}` : PHONE_API.sessions)
}

export async function getDock(): Promise<PhoneDockResponse> {
    const list = await getJson<PhoneDockResponse>(PHONE_API.dock)
    if (!Array.isArray(list?.open) || !Array.isArray(list?.closed)) throw new PhoneApiError(401, 'not_a_list', 'The Mac did not send a Dock list.')
    return list
}

export const subscribePush = (subscription: PhonePushSubscription): Promise<unknown> => postJson(PHONE_API.pushSubscribe, { subscription })

export const unsubscribePush = (endpoint: string): Promise<unknown> => postJson(PHONE_API.pushUnsubscribe, { endpoint })

export const testPush = (): Promise<PhoneTestPushResult> => postJson<PhoneTestPushResult>(PHONE_API.pushTest, {})

export const chatPath = (sessionId: string, action: string): string => `${PHONE_API.chat}/${encodeURIComponent(sessionId)}/${action}`

/** ws:// or wss:// on this page's own host. */
export function socketUrl(path: string): string {
    const scheme = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    return `${scheme}//${window.location.host}${path}`
}
