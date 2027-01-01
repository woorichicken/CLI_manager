import type { ResourceAnswer, ResourceHistoryView, ResourcesAtView, ResourcesNow } from '../../shared/resources'
import { readAppVersion } from '../../shared/appVersion'
import type { OwnerCallResult } from '../OwnerCalls'

type Check = (value: unknown) => boolean
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
const number: Check = (value) => typeof value === 'number' && Number.isFinite(value)
const text: Check = (value) => typeof value === 'string' && value.length <= 2_000
const boolean: Check = (value) => typeof value === 'boolean'
const orNull = (check: Check): Check => (value) => value === null || check(value)
const optional = (check: Check): Check => (value) => value === undefined || check(value)
const oneOf = (...words: string[]): Check => (value) => typeof value === 'string' && words.includes(value)
const shape = (fields: Record<string, Check>): Check => (value) => record(value) && Object.entries(fields).every(([key, check]) => check(value[key]))
const listOf = (check: Check, max: number): Check => (value) => Array.isArray(value) && value.length <= max && value.every(check)

const pressure = oneOf('normal', 'warning', 'critical')
const memory = shape({ totalBytes: number, inUseBytes: number, compressedBytes: number, movedToDiskBytes: number, pressure })
const disk = shape({ freeBytes: number, totalBytes: number })
const recording = shape({ state: text, since: orNull(number), sizeBytes: number, keepDays: number })

const isNow = shape({
    mac: text, recording, status: oneOf('ok', 'memory-short', 'disk-low'), now: orNull(shape({ at: number, cpuPercent: number, cores: number, memory, disk })),
    corePercents: orNull(listOf(number, 1_024)),
    sessions: shape({ count: number, agents: number, working: number, waiting: number, unseen: number, memoryBytes: number })
})
const isHistory = shape({
    mac: text, from: number, to: number, stepMs: number, memoryTotalBytes: orNull(number), recording,
    points: listOf(shape({
        at: number, busiestAt: orNull(number), cpuPercent: orNull(number), cpuPeakPercent: orNull(number), inUseBytes: orNull(number), movedToDiskBytes: orNull(number),
        movedToDiskPeakBytes: orNull(number), pressure: orNull(pressure), diskFreeBytes: orNull(number)
    }), 2_000),
    events: listOf(shape({ at: number, until: optional(number), kind: text, title: text, detail: text, severe: boolean }), 10_000),
    gaps: listOf(shape({ from: number, to: number, why: text }), 10_000)
})
const isAt = shape({
    mac: text, asked: number, at: orNull(number), grewSince: orNull(number), totals: orNull(shape({ at: number, cpuPercent: number, memory, disk })),
    usersTotal: number,
    users: listOf(shape({
        kind: text, key: text, name: text, workspace: optional(text), programs: optional(text), processes: number, cpuPercent: orNull(number), cpuPeakPercent: orNull(number),
        memoryBytes: orNull(number), memoryPeakBytes: orNull(number), memoryKnown: oneOf('exact', 'recent', 'at-least'), grewBytes: orNull(number)
    }), 500)
})

export interface OtherMacResourcesDeps {
    read(macId: string, path: string): Promise<OwnerCallResult>
    nameOf(macId: string): string
}

/** Another Mac's resources, asked of its own Control API (`GET /v1/resources…`). Nothing of them is kept here. */
export class OtherMacResources {
    constructor(private readonly deps: OtherMacResourcesDeps) {}

    current(macId: string): Promise<ResourceAnswer<ResourcesNow>> {
        return this.ask(macId, '/v1/resources', isNow)
    }

    history(macId: string, from: number, to: number, points: number): Promise<ResourceAnswer<ResourceHistoryView>> {
        return this.ask(macId, `/v1/resources/history?from=${from}&to=${to}&points=${points}`, isHistory)
    }

    at(macId: string, time: number, limit: number): Promise<ResourceAnswer<ResourcesAtView>> {
        return this.ask(macId, `/v1/resources/at?time=${time}&limit=${limit}`, isAt)
    }

    /** Its health says so in every version, also one from before resources were recorded. */
    async appVersion(macId: string): Promise<string | null> {
        const answer = await this.deps.read(macId, '/v1/health')
        return answer.ok && record(answer.body) ? readAppVersion(answer.body.version) : null
    }

    private async ask<T>(macId: string, path: string, check: Check): Promise<ResourceAnswer<T>> {
        const name = this.deps.nameOf(macId)
        const answer = await this.deps.read(macId, path)
        if (!answer.ok) return { ok: false, message: answer.code === 'no_route' ? `CLI Manager on ${name} is from before resources were recorded — update it there.` : answer.message }
        return check(answer.body) ? { ok: true, value: answer.body as T } : { ok: false, message: `${name} answered something this version cannot read.` }
    }
}
