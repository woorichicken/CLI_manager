import type { HostSessionsHost } from './HostSessions'
import { remoteAnswerError, RemoteApiError } from './RemoteControlApi'

/** The name the owner sees in `X-Client-Name` (`shared@<this Mac>`). */
export const OWNER_CALLS_CLIENT = 'shared'
/** The owner's item differs from the one the edit was made from. */
export const ITEM_CHANGED_CODE = 'changed_since'

export interface OwnerRequest {
    method: 'POST' | 'DELETE'
    /** The owner's own path, `/v1/…`. */
    path: string
    body?: unknown
    /** The item's `rev` as the person saw it; leave it out when no earlier view is being edited (a new item). */
    rev?: string
    /** Who asked, when it was someone other than the person at this Mac's window. */
    client?: string
}

export type OwnerCallResult =
    | { ok: true; body: unknown }
    | {
          ok: false
          /**
           * refused: the owner said no · changed: the item is not the one the person saw · unreachable: nothing was sent ·
           * unknown: sent, and no answer came back — it may have been done.
           */
          why: 'refused' | 'changed' | 'unreachable' | 'unknown'
          code?: string
          /** The owner's own HTTP status, when it answered. */
          status?: number
          message: string
      }

export interface OwnerCallsDeps {
    /** The Remote hosts entry that reaches this Mac, whether it answered on the last look, and whether its app is too old to be asked; null when none does. */
    hostOf(macId: string): { host: HostSessionsHost; reachable: boolean; older: boolean } | null
    nameOf(macId: string): string | undefined
    /** This Mac's Control API is on. Off, no other Mac is reached (decision 0005). */
    apiOn(): boolean
    call(host: HostSessionsHost, request: { method: string; path: string; body?: Buffer; client?: string }): Promise<{ status: number; body: Buffer }>
    /** Reads that Mac again, so its row here is the owner's own. */
    readAgain(hostId: string): Promise<unknown>
}

function parsed(body: Buffer): unknown {
    try {
        return JSON.parse(body.toString('utf-8'))
    } catch {
        return null
    }
}

const unknown = (name: string): OwnerCallResult => ({
    ok: false, why: 'unknown', message: `No answer came back from ${name} — it may or may not have been changed there. Look at it before trying again.`
})

/** A refusal the owner's API worded itself, as opposed to one that broke while doing it. */
const isRefusal = (status: number, code: string): boolean => status < 500 || (code !== '' && code !== 'internal')

/**
 * An edit of another Mac's job, checklist, loop or inbox request (decision 0034): asked of the Mac that owns it, once.
 * A lost answer is never followed by a second request — the row is read again instead, and says what happened.
 */
export class OwnerCalls {
    constructor(private readonly deps: OwnerCallsDeps) {}

    async ask(macId: string, request: OwnerRequest): Promise<OwnerCallResult> {
        const name = this.deps.nameOf(macId) ?? 'That Mac'
        const unreachable = (message: string): OwnerCallResult => ({ ok: false, why: 'unreachable', message })
        if (!this.deps.apiOn()) return unreachable('This Mac\'s Control API is off (Settings › Agents), so other Macs are not reached. Nothing was changed.')
        const target = this.deps.hostOf(macId)
        if (!target) return unreachable(`${name} is not in Settings › Remote hosts here, so it can only be looked at. Nothing was changed.`)
        if (!target.reachable) return unreachable(`${name} can't be reached — nothing was changed.`)

        // an app from before 0034 would take the edit without looking at `rev`
        if (target.older) return unreachable(`${name} runs an older CLI Manager — update it to change this from here. Nothing was changed.`)

        const { host } = target
        let answer: { status: number; body: Buffer }
        try {
            answer = await this.deps.call(host, {
                method: request.method,
                path: request.rev === undefined ? request.path : `${request.path}${request.path.includes('?') ? '&' : '?'}rev=${encodeURIComponent(request.rev)}`,
                ...(request.client ? { client: request.client } : {}),
                ...(request.body === undefined ? {} : { body: Buffer.from(JSON.stringify(request.body)) })
            })
        } catch (error) {
            if (error instanceof RemoteApiError && !error.mayHaveReached) return unreachable(`${name} can't be reached — nothing was changed. ${error.message}`)
            await this.readAgain(host)
            return unknown(name)
        }
        // whatever the owner said, its rows are read again: a refusal too can come from an item that is no longer as shown here
        await this.readAgain(host)
        if (answer.status >= 200 && answer.status < 300) return { ok: true, body: parsed(answer.body) }
        const { code, message } = remoteAnswerError(answer.body, answer.status)
        if (!isRefusal(answer.status, code)) return unknown(name)
        if (code !== ITEM_CHANGED_CODE) return { ok: false, why: 'refused', code, status: answer.status, message: `${name}: ${message}` }
        return { ok: false, why: 'changed', code, status: answer.status, message: `It was changed on ${name} meanwhile. What it says now is shown — look, then try again.` }
    }

    /** Reads something of that Mac's, whole. Nothing is changed by it, so a lost answer is just that. */
    async read(macId: string, path: string): Promise<OwnerCallResult> {
        const name = this.deps.nameOf(macId) ?? 'That Mac'
        const failed = (why: 'unreachable' | 'refused', message: string, code?: string, status?: number): OwnerCallResult => ({ ok: false, why, message, ...(code ? { code, status } : {}) })
        if (!this.deps.apiOn()) return failed('unreachable', 'This Mac\'s Control API is off (Settings › Agents), so other Macs are not reached.')
        const target = this.deps.hostOf(macId)
        if (!target) return failed('unreachable', `${name} is not in Settings › Remote hosts here, so only this copy is shown.`)
        if (!target.reachable) return failed('unreachable', `${name} can't be reached.`)
        try {
            const answer = await this.deps.call(target.host, { method: 'GET', path })
            if (answer.status === 200) return { ok: true, body: parsed(answer.body) }
            const { code, message } = remoteAnswerError(answer.body, answer.status)
            return failed('refused', `${name}: ${message}`, code, answer.status)
        } catch (error) {
            return failed('unreachable', `${name} did not answer. ${error instanceof Error ? error.message : ''}`.trim())
        }
    }

    private async readAgain(host: HostSessionsHost): Promise<void> {
        await this.deps.readAgain(host.hostId).catch((error) => console.warn('[owner-calls] could not read the row again:', error))
    }
}
