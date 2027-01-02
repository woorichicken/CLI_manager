import { CRON_OWNER_BOT_FEATURE, type CronRun, type CronView } from '../shared/autocron'
import { CRON_SUMMARY_FEATURE } from '../shared/cronSummary'
import type { OwnerAnswer, OwnerCronAction, OwnerCronChoices, OwnerCronDetail } from '../shared/sharedCrons'
import type { OwnerCallResult, OwnerRequest } from './OwnerCalls'
import { cronAboutThere } from './cronAbout'
import { cronRev } from './sharedWorkRows'

const ID = /^[A-Za-z0-9_-]{1,64}$/
const RUNS_MAX = 200
const CHOICES_MAX = 500
const CARRIED_BY_NEWER_APPS = [
    { field: 'ownerBot', feature: CRON_OWNER_BOT_FEATURE, words: 'which bot a job belongs to. Nothing was saved — update it, or set «Belongs to» to None.' },
    { field: 'summary', feature: CRON_SUMMARY_FEATURE, words: 'a job’s summary. Nothing was saved — update it, or save without changing «Summary».' }
] as const
const PATHS: Record<OwnerCronAction, (path: string) => Pick<OwnerRequest, 'method' | 'path' | 'body'>> = {
    // started there: how it went is its run row, not this answer — an agent can take a minute to come up
    run: (path) => ({ method: 'POST', path: `${path}/run`, body: { wait: false } }),
    pause: (path) => ({ method: 'POST', path: `${path}/pause` }),
    resume: (path) => ({ method: 'POST', path: `${path}/resume` }),
    remove: (path) => ({ method: 'DELETE', path })
}

export interface SharedCronsDeps {
    ask(macId: string, request: OwnerRequest): Promise<OwnerCallResult>
    read(macId: string, path: string): Promise<OwnerCallResult>
    /** Waits until a session that runs on that Mac is in the list here; false when it does not come. */
    show(macId: string, sessionId: string): Promise<boolean>
    nameOf(macId: string): string
}

const record = (value: unknown): Record<string, unknown> => (value && typeof value === 'object' ? (value as Record<string, unknown>) : {})
const text = (value: unknown, max: number): string | undefined => (typeof value === 'string' ? value.slice(0, max) : undefined)
const time = (value: unknown): number | undefined => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)

/** A job as its Mac's API gave it, or null when it is not one: the form and `cronRev` read every field. */
export function readOwnerCron(value: unknown): CronView | null {
    const raw = record(value)
    const missed = record(raw.missed)
    const mode = raw.mode
    if (typeof raw.id !== 'string' || !ID.test(raw.id) || typeof raw.name !== 'string' || typeof raw.schedule !== 'string' || typeof raw.enabled !== 'boolean') return null
    if (mode !== 'new' && mode !== 'attach' && mode !== 'bot') return null
    if (missed.policy !== 'once' && missed.policy !== 'skip' && missed.policy !== 'notify') return null
    const optional = Object.fromEntries((['summary', 'agent', 'template', 'cwd', 'loopProjectId', 'bot', 'ownerBot', 'problem', 'stoppedReason'] as const).flatMap((key) => {
        const kept = text(raw[key], 4_000)
        return kept === undefined ? [] : [[key, kept]]
    }))
    const prompt = text(raw.prompt, 100_000) ?? ''
    const task = raw.task === 'tidy' ? { task: 'tidy' as const } : {}
    return {
        ...cronAboutThere(raw.about, { ...optional, ...task, mode, prompt }),
        ...optional,
        id: raw.id, name: raw.name, schedule: raw.schedule, enabled: raw.enabled, mode, prompt,
        missed: { policy: missed.policy, withinMinutes: time(missed.withinMinutes) ?? 0 },
        createdAt: time(raw.createdAt) ?? 0, updatedAt: time(raw.updatedAt) ?? 0, createdBy: text(raw.createdBy, 200) ?? '',
        nextRunAt: time(raw.nextRunAt) ?? null, lastRun: readOwnerRun(raw.lastRun),
        ...task, ...(raw.apiOff === true ? { apiOff: true } : {}),
        ...(raw.ownerBotMissing === true ? { ownerBotMissing: true } : {})
    }
}

function readOwnerRun(value: unknown): CronRun | null {
    const raw = record(value)
    if (typeof raw.id !== 'string' || typeof raw.cronId !== 'string') return null
    if (raw.status !== 'started' && raw.status !== 'failed' && raw.status !== 'missed') return null
    const sessionId = text(raw.sessionId, 64)
    const note = text(raw.note, 2_000)
    const closedAt = time(raw.closedAt)
    return {
        id: raw.id.slice(0, 64), cronId: raw.cronId.slice(0, 64), plannedAt: time(raw.plannedAt) ?? 0, at: time(raw.at) ?? 0,
        trigger: raw.trigger === 'manual' || raw.trigger === 'caught-up' ? raw.trigger : 'scheduled', status: raw.status, missedCount: time(raw.missedCount) ?? 0,
        ...(sessionId ? { sessionId } : {}), ...(note ? { note } : {}), ...(closedAt ? { closedAt } : {})
    }
}

/**
 * Another Mac's Autocron jobs, looked at and changed from here (decision 0034 slice 3). Everything is asked of the Mac
 * that owns the job; nothing here is a job, so nothing here can run one.
 */
export class SharedCrons {
    constructor(private readonly deps: SharedCronsDeps) {}

    async detail(macId: unknown, cronId: unknown): Promise<OwnerAnswer<OwnerCronDetail>> {
        const ids = this.ids(macId, cronId)
        if (!ids) return NOT_A_JOB
        const path = `/v1/crons/${ids.cronId}`
        const [job, runs] = await Promise.all([this.deps.read(ids.macId, path), this.deps.read(ids.macId, `${path}/runs`)])
        if (!job.ok) return { ok: false, message: job.message }
        const cron = readOwnerCron(record(job.body).cron)
        if (!cron) return { ok: false, message: `${this.deps.nameOf(ids.macId)} answered something that is not a job.` }
        const listed = runs.ok ? record(runs.body).runs : null
        const kept = Array.isArray(listed) ? listed.slice(0, RUNS_MAX).map(readOwnerRun).filter((run): run is CronRun => !!run) : null
        return { ok: true, value: { cron, runs: kept, rev: cronRev(cron) } }
    }

    async act(macId: unknown, cronId: unknown, action: unknown, rev: unknown): Promise<OwnerAnswer<null>> {
        const ids = this.ids(macId, cronId)
        if (!ids || typeof action !== 'string' || !Object.hasOwn(PATHS, action)) return NOT_A_JOB
        const result = await this.deps.ask(ids.macId, { ...PATHS[action as OwnerCronAction](`/v1/crons/${ids.cronId}`), ...(typeof rev === 'string' && rev ? { rev } : {}) })
        return result.ok ? { ok: true, value: null } : refusal(result)
    }

    /** `cronId` null: a new job on that Mac. */
    async save(macId: unknown, cronId: unknown, input: unknown, rev: unknown): Promise<OwnerAnswer<OwnerCronDetail>> {
        const ids = this.ids(macId, cronId === null ? 'new' : cronId)
        if (!ids) return NOT_A_JOB
        const { ownerBot, summary } = record(input)
        const carried = { ownerBot: !!ownerBot, summary: summary !== undefined }
        const sent = CARRIED_BY_NEWER_APPS.filter(({ field }) => carried[field])
        if (sent.length) {
            const health = await this.deps.read(ids.macId, '/v1/health')
            if (!health.ok) return { ok: false, message: health.message }
            const features = record(health.body).features
            const missing = sent.find(({ feature }) => !Array.isArray(features) || !features.includes(feature))
            if (missing) return { ok: false, message: `${this.deps.nameOf(ids.macId)} runs an older CLI Manager that cannot keep ${missing.words}` }
        }
        const result = await this.deps.ask(ids.macId, {
            method: 'POST', path: cronId === null ? '/v1/crons' : `/v1/crons/${ids.cronId}`, body: record(input), ...(cronId !== null && typeof rev === 'string' ? { rev } : {})
        })
        if (!result.ok) return refusal(result)
        const answered = record(record(result.body).cron)
        const cron = readOwnerCron(answered)
        if (!cron) return { ok: false, unknown: true, message: `${this.deps.nameOf(ids.macId)} took it and answered something else. Look at the list.` }
        // its app can be replaced by an older one between the two calls: that one gives no `about`, and back any summary it finds kept
        const left = summary ? !answered.about : summary === null && !!cron.summary
        if (left) return { ok: false, unknown: true, message: `${this.deps.nameOf(ids.macId)} saved the job but left its summary as it was: its app is older. Update it, then save again.` }
        return { ok: true, value: { cron, runs: cronId === null ? [] : null, rev: cronRev(cron) } }
    }

    async choices(macId: unknown): Promise<OwnerAnswer<OwnerCronChoices>> {
        if (typeof macId !== 'string' || !ID.test(macId)) return NOT_A_JOB
        const [workspaces, bots, loops] = await Promise.all(['/v1/workspaces', '/v1/bots', '/v1/loops'].map((path) => this.deps.read(macId, path)))
        if (!workspaces.ok) return { ok: false, message: workspaces.message }
        const list = (result: OwnerCallResult, key: string): Record<string, unknown>[] | null => {
            const value = result.ok ? record(result.body)[key] ?? result.body : null
            return Array.isArray(value) ? value.slice(0, CHOICES_MAX).map(record) : null
        }
        const named = (entry: Record<string, unknown>, key: string): string | null => text(entry[key], 1_000) || null
        return {
            ok: true,
            value: {
                folders: (list(workspaces, 'workspaces') ?? []).flatMap((entry) => {
                    const [name, path] = [named(entry, 'name'), named(entry, 'path')]
                    return name && path ? [{ name, path }] : []
                }),
                bots: list(bots, 'bots')?.flatMap((entry) => named(entry, 'name') ?? []) ?? null,
                loops: list(loops, 'projects')?.flatMap((entry) => {
                    const [id, name] = [named(entry, 'id'), named(entry, 'name')]
                    return id && name ? [{ id, name }] : []
                }) ?? null
            }
        }
    }

    /** A run's session, shown here. One Autocron closed when it was done is opened again there first. */
    async openRun(macId: unknown, cronId: unknown, runId: unknown): Promise<OwnerAnswer<string>> {
        const ids = this.ids(macId, cronId)
        if (!ids || typeof runId !== 'string' || !ID.test(runId)) return NOT_A_JOB
        const name = this.deps.nameOf(ids.macId)
        const result = await this.deps.ask(ids.macId, { method: 'POST', path: `/v1/crons/${ids.cronId}/open`, body: { runId } })
        if (!result.ok) return { ok: false, message: result.message }
        const opened = record(result.body).sessionId
        if (typeof opened !== 'string' || !ID.test(opened)) return { ok: false, message: `That session is closed on ${name}.` }
        return (await this.deps.show(ids.macId, opened))
            ? { ok: true, value: opened }
            : { ok: false, message: `It is open on ${name}, but does not run in CLI Manager's terminal host there, so it cannot be shown here — turn on Settings › Terminal › Keep Sessions Across Restarts on ${name}.` }
    }

    private ids(macId: unknown, cronId: unknown): { macId: string; cronId: string } | null {
        return typeof macId === 'string' && ID.test(macId) && typeof cronId === 'string' && ID.test(cronId) ? { macId, cronId } : null
    }
}

const refusal = (result: Extract<OwnerCallResult, { ok: false }>): { ok: false; message: string; changed?: true; unknown?: true } =>
    ({ ok: false, message: result.message, ...(result.why === 'changed' ? { changed: true as const } : {}), ...(result.why === 'unknown' ? { unknown: true as const } : {}) })

const NOT_A_JOB: { ok: false; message: string } = { ok: false, message: 'Not a job.' }
