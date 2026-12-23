import type { OwnerAnswer } from '../shared/sharedCrons'
import type { OwnerLoopAction } from '../shared/sharedLoops'
import type { OwnerCallResult, OwnerRequest } from './OwnerCalls'

const ID = /^[A-Za-z0-9_-]{1,64}$/
const PROMPT_MAX = 20_000
const NOT_A_LOOP: { ok: false; message: string } = { ok: false, message: 'Not a loop.' }

const REQUESTS: Record<OwnerLoopAction, (path: string) => OwnerRequest> = {
    start: (path) => ({ method: 'POST', path: `${path}/start` }),
    restart: (path) => ({ method: 'POST', path: `${path}/restart` }),
    remove: (path) => ({ method: 'DELETE', path })
}

/** Another Mac's loops, made, started and removed from here: each asked of the Mac they run on (decision 0034 slice 5). */
export class SharedLoops {
    constructor(private readonly deps: { ask(macId: string, request: OwnerRequest): Promise<OwnerCallResult> }) {}

    async act(macId: unknown, loopId: unknown, action: unknown, rev: unknown): Promise<OwnerAnswer<null>> {
        if (!isId(macId) || !isId(loopId) || typeof action !== 'string' || !Object.hasOwn(REQUESTS, action)) return NOT_A_LOOP
        return this.answer(await this.deps.ask(macId, { ...REQUESTS[action as OwnerLoopAction](`/v1/loops/${loopId}`), ...(typeof rev === 'string' && rev ? { rev } : {}) }))
    }

    async create(macId: unknown, input: unknown): Promise<OwnerAnswer<null>> {
        const { project, prompt } = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>
        if (!isId(macId) || typeof project !== 'string' || !project.trim() || (prompt !== undefined && typeof prompt !== 'string')) return NOT_A_LOOP
        if (prompt && prompt.length > PROMPT_MAX) return { ok: false, message: 'That prompt is too long.' }
        return this.answer(await this.deps.ask(macId, { method: 'POST', path: '/v1/loops', body: { project, ...(prompt ? { prompt } : {}) } }))
    }

    private answer(result: OwnerCallResult): OwnerAnswer<null> {
        return result.ok ? { ok: true, value: null } : { ok: false, message: result.message, ...(result.why === 'changed' ? { changed: true as const } : {}) }
    }
}

const isId = (value: unknown): value is string => typeof value === 'string' && ID.test(value)
