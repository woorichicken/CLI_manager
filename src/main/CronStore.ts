import { randomUUID } from 'crypto'
import { CronBotTask, CronInput, CronJob, CronMissed, CronMode, CronRun } from '../shared/autocron'
import { DEFAULT_MISSED, MISSED_POLICIES, MissedPolicy, parseCron, WITHIN_MINUTES_MAX } from '../shared/cron'
import { CRON_SUMMARY_MAX } from '../shared/cronSummary'
import { isBotName } from '../shared/bots'

export const CRONS_KEY = 'autocrons'
export const CRON_RUNS_KEY = 'autocronRuns'
/** End of the last scheduler tick, per job (ms). Missing = the job's createdAt / when it was switched on. */
export const CRON_CHECKED_KEY = 'autocronCheckedAt'

export const CRON_NAME_MAX = 80
export const CRON_PROMPT_MAX = 4000
/** Jobs kept at once — a guard against a runaway client, not a product limit. */
export const CRONS_MAX = 100
/** Run records kept, all jobs together; the oldest go first. */
export const CRON_RUNS_MAX = 500
// the limit lives in shared/cron so the form can name it in hours; kept exported here for the tests
export { WITHIN_MINUTES_MAX }

export type Checked<T> = ({ ok: true } & T) | { ok: false; message: string }

interface Store {
    get(key: string): unknown
    set(key: string, value: unknown): void
}

function text(value: unknown, field: string, max: number, required: boolean): Checked<{ value?: string }> {
    if (value === undefined || value === null || value === '') {
        return required ? { ok: false, message: `${field} is required` } : { ok: true, value: undefined }
    }
    if (typeof value !== 'string') return { ok: false, message: `${field} must be a string` }
    const trimmed = value.trim()
    if (!trimmed) return required ? { ok: false, message: `${field} is required` } : { ok: true, value: undefined }
    if (trimmed.length > max) return { ok: false, message: `${field} is limited to ${max} characters` }
    return { ok: true, value: trimmed }
}

function checkMissed(value: unknown, base: CronMissed): Checked<{ missed: CronMissed }> {
    if (typeof value !== 'object' || value === null) return { ok: false, message: 'missed must be { policy, withinMinutes }' }
    const raw = value as { policy?: unknown; withinMinutes?: unknown }
    const policy = raw.policy ?? base.policy
    if (typeof policy !== 'string' || !(MISSED_POLICIES as readonly string[]).includes(policy)) {
        return { ok: false, message: `missed.policy must be one of ${MISSED_POLICIES.join(', ')}` }
    }
    const within = raw.withinMinutes ?? base.withinMinutes
    if (typeof within !== 'number' || !Number.isInteger(within) || within < 1 || within > WITHIN_MINUTES_MAX) {
        return { ok: false, message: `missed.withinMinutes must be a whole number 1-${WITHIN_MINUTES_MAX}` }
    }
    return { ok: true, missed: { policy: policy as MissedPolicy, withinMinutes: within } }
}

/**
 * A job as sent (window form or Control API). On create every required field must be
 * there; on edit only what is sent is checked and the result is merged over `base`.
 * The merged job must still make sense — a `new` job needs an agent or template and a
 * folder, an `attach` job needs a loop project.
 */
export function checkCronInput(input: CronInput, base?: CronJob): Checked<{ job: Omit<CronJob, 'id' | 'createdAt' | 'updatedAt' | 'createdBy'> }> {
    const creating = base === undefined
    const pick = <K extends keyof CronInput>(key: K): unknown => (key in input ? input[key] : undefined)

    const name = text(pick('name'), 'name', CRON_NAME_MAX, creating)
    if (!name.ok) return name
    const summary = input.summary === undefined
        ? ({ ok: true, value: base?.summary } as const)
        : text(typeof input.summary === 'string' ? input.summary.replace(/\s+/g, ' ') : input.summary, 'summary', CRON_SUMMARY_MAX, false)
    if (!summary.ok) return summary

    let task: CronBotTask | undefined = base?.task
    if (input.task !== undefined) {
        if (input.task === null || input.task === '' || input.task === 'prompt') task = undefined
        else if (input.task === 'tidy') task = 'tidy'
        else return { ok: false, message: 'task must be "tidy" or "prompt"' }
    }
    const modeAfter = input.mode !== undefined ? input.mode : (base?.mode ?? 'new')
    const tidy = task === 'tidy' && modeAfter === 'bot'
    const prompt = tidy ? ({ ok: true, value: '' } as const) : text(pick('prompt'), 'prompt', CRON_PROMPT_MAX, creating || (base?.task === 'tidy' && !base.prompt))
    if (!prompt.ok) return prompt

    let schedule = base?.schedule
    if (input.schedule !== undefined || creating) {
        if (typeof input.schedule !== 'string') return { ok: false, message: 'schedule is required (five-field cron, e.g. "0 8 * * *")' }
        const parsed = parseCron(input.schedule)
        if (!parsed.ok) return { ok: false, message: `schedule: ${parsed.message}` }
        schedule = input.schedule.trim().replace(/\s+/g, ' ')
    }

    let mode: CronMode = base?.mode ?? 'new'
    if (input.mode !== undefined) {
        if (input.mode !== 'new' && input.mode !== 'attach' && input.mode !== 'bot') return { ok: false, message: 'mode must be "new", "attach" or "bot"' }
        mode = input.mode
    }

    const optional = (key: 'agent' | 'template' | 'cwd' | 'loopProjectId' | 'bot', max: number): Checked<{ value?: string }> => {
        if (!(key in input) || input[key] === undefined) return { ok: true, value: base?.[key] }
        return text(input[key], key, max, false)
    }
    const agent = optional('agent', 200)
    if (!agent.ok) return agent
    const template = optional('template', 200)
    if (!template.ok) return template
    const cwd = optional('cwd', 1000)
    if (!cwd.ok) return cwd
    const loopProjectId = optional('loopProjectId', 200)
    if (!loopProjectId.ok) return loopProjectId
    const bot = optional('bot', 40)
    if (!bot.ok) return bot
    const ownerBot = input.ownerBot === undefined
        ? ({ ok: true, value: base?.mode === 'bot' ? undefined : base?.ownerBot } as const)
        : text(input.ownerBot, 'ownerBot', 40, false)
    if (!ownerBot.ok) return ownerBot
    if (input.ownerBot !== undefined && ownerBot.value && !isBotName(ownerBot.value)) {
        return { ok: false, message: 'ownerBot must be a bot\'s name (lowercase letters, digits and dashes), or null for none' }
    }
    if (mode === 'bot' && input.ownerBot !== undefined && ownerBot.value) {
        return { ok: false, message: 'a "bot" job belongs to the bot it wakes: ownerBot is for "new" and "attach" jobs' }
    }

    let missed = base?.missed ?? { ...DEFAULT_MISSED }
    if (input.missed !== undefined) {
        const checked = checkMissed(input.missed, missed)
        if (!checked.ok) return checked
        missed = checked.missed
    }

    let enabled = base?.enabled ?? true
    if (input.enabled !== undefined) {
        if (typeof input.enabled !== 'boolean') return { ok: false, message: 'enabled must be true or false' }
        enabled = input.enabled
    }

    if (mode === 'new') {
        if (!agent.value && !template.value) return { ok: false, message: 'a "new" job needs agent (e.g. "claude") or template' }
        if (agent.value && template.value) return { ok: false, message: 'pass either agent or template, not both' }
        if (!cwd.value) return { ok: false, message: 'a "new" job needs cwd (the folder to open the session in)' }
    } else if (mode === 'attach') {
        if (!loopProjectId.value) return { ok: false, message: 'an "attach" job needs loopProjectId (a project in the Loop Dashboard)' }
    } else if (!bot.value || !isBotName(bot.value)) {
        return { ok: false, message: 'a "bot" job needs bot (a bot\'s name: lowercase letters, digits and dashes)' }
    }
    if (task === 'tidy' && mode !== 'bot') {
        if (input.task === 'tidy') return { ok: false, message: 'task "tidy" is for a "bot" job' }
        task = undefined
    }

    return {
        ok: true,
        job: {
            name: name.value ?? base!.name,
            ...(summary.value ? { summary: summary.value } : {}),
            enabled,
            schedule: schedule!,
            mode,
            ...(mode === 'new'
                ? { ...(agent.value ? { agent: agent.value } : {}), ...(template.value ? { template: template.value } : {}), cwd: cwd.value }
                : mode === 'attach' ? { loopProjectId: loopProjectId.value } : { bot: bot.value, ...(tidy ? { task: 'tidy' as const } : {}) }),
            ...(mode !== 'bot' && ownerBot.value ? { ownerBot: ownerBot.value } : {}),
            prompt: tidy ? '' : (prompt.value ?? base!.prompt),
            missed
        }
    }
}

/** Names are compared the way `get` finds them: case and outer spaces ignored. */
function sameName(a: string, b: string): boolean {
    return a.trim().toLowerCase() === b.trim().toLowerCase()
}

/**
 * Jobs, their run records and the scheduler's bookmark, in the app store.
 * Pure bookkeeping: no timers, no sessions — CronService does those.
 */
export class CronStore {
    constructor(
        private readonly store: Store,
        private readonly onChange: () => void = () => {}
    ) {}

    list(): CronJob[] {
        return (this.store.get(CRONS_KEY) as CronJob[] | undefined) ?? []
    }

    /**
     * By id, else by name (case and outer spaces ignored). A name that two jobs share — only
     * possible for jobs made before names had to differ — picks neither, so an API call by name
     * (DELETE, run) can never land on a job the caller did not mean.
     */
    get(ref: string): CronJob | undefined {
        const all = this.list()
        const byId = all.find((j) => j.id === ref)
        if (byId) return byId
        const named = all.filter((j) => sameName(j.name, ref))
        return named.length === 1 ? named[0] : undefined
    }

    /** The job (other than `exceptId`) already using this name, if any. */
    private nameTaken(name: string, exceptId?: string): CronJob | undefined {
        return this.list().find((j) => j.id !== exceptId && sameName(j.name, name))
    }

    create(input: CronInput, createdBy: string, now = Date.now()): Checked<{ job: CronJob }> {
        const all = this.list()
        if (all.length >= CRONS_MAX) return { ok: false, message: `at most ${CRONS_MAX} jobs` }
        const checked = checkCronInput(input)
        if (!checked.ok) return checked
        if (this.nameTaken(checked.job.name)) return { ok: false, message: `a job named "${checked.job.name}" already exists` }
        const job: CronJob = { id: randomUUID(), ...checked.job, createdAt: now, updatedAt: now, createdBy }
        this.store.set(CRONS_KEY, [...all, job])
        this.setCheckedAt(job.id, now)
        this.onChange()
        return { ok: true, job }
    }

    /** The job as `update` would save it; nothing is written. */
    edited(before: CronJob, input: CronInput, now = Date.now()): Checked<{ job: CronJob }> {
        const checked = checkCronInput(input, before)
        if (!checked.ok) return checked
        // Only a new name is checked: pausing one of two old same-name jobs must still work.
        if (!sameName(checked.job.name, before.name) && this.nameTaken(checked.job.name, before.id)) return { ok: false, message: `a job named "${checked.job.name}" already exists` }
        const job: CronJob = { ...before, ...checked.job, updatedAt: Math.max(now, before.updatedAt + 1) }
        if (!checked.job.summary) delete job.summary
        if (!checked.job.task) delete job.task
        if (!checked.job.ownerBot) delete job.ownerBot
        if (job.enabled) delete job.stoppedReason
        if (!before.enabled && job.enabled) job.failuresCountFrom = now
        // checkCronInput returns only the fields the job keeps, so anything else from `before` goes:
        // the other mode's fields, and the agent or template the form switched away from.
        if (job.mode === 'new') {
            delete job.loopProjectId
            delete job.bot
            if (!checked.job.agent) delete job.agent
            if (!checked.job.template) delete job.template
        } else {
            delete job.agent; delete job.template; delete job.cwd
            if (job.mode === 'attach') delete job.bot
            else delete job.loopProjectId
        }
        return { ok: true, job }
    }

    update(id: string, input: CronInput, now = Date.now()): Checked<{ job: CronJob }> {
        const all = this.list()
        const index = all.findIndex((j) => j.id === id)
        if (index < 0) return { ok: false, message: 'no such job' }
        const before = all[index]
        const edited = this.edited(before, input, now)
        if (!edited.ok) return edited
        const { job } = edited
        const next = [...all]
        next[index] = job
        this.store.set(CRONS_KEY, next)
        // Switching on, or changing the schedule, starts counting from now — no surprise catch-up
        // of runs that belonged to the old schedule or to the time it was off.
        if ((!before.enabled && job.enabled) || before.schedule !== job.schedule) this.setCheckedAt(id, now)
        this.onChange()
        return { ok: true, job }
    }

    /** Switches a job off by Autocron's own decision, with why (shown as the job's problem until it is switched on). */
    stop(id: string, reason: string, now = Date.now()): CronJob | null {
        const all = this.list()
        const index = all.findIndex((j) => j.id === id)
        if (index < 0) return null
        const job: CronJob = { ...all[index], enabled: false, stoppedReason: reason, updatedAt: Math.max(now, all[index].updatedAt + 1) }
        const next = [...all]
        next[index] = job
        this.store.set(CRONS_KEY, next)
        this.onChange()
        return job
    }

    remove(id: string): boolean {
        const all = this.list()
        if (!all.some((j) => j.id === id)) return false
        this.store.set(CRONS_KEY, all.filter((j) => j.id !== id))
        this.store.set(CRON_RUNS_KEY, this.runs().filter((r) => r.cronId !== id))
        const checked = { ...this.checkedMap() }
        delete checked[id]
        this.store.set(CRON_CHECKED_KEY, checked)
        this.onChange()
        return true
    }

    /** Newest first. */
    runs(cronId?: string): CronRun[] {
        const all = (this.store.get(CRON_RUNS_KEY) as CronRun[] | undefined) ?? []
        return cronId ? all.filter((r) => r.cronId === cronId) : all
    }

    addRun(run: Omit<CronRun, 'id'>): CronRun {
        const record: CronRun = { id: randomUUID(), ...run }
        // The job was removed while this run was starting: its records went with it, so this one
        // would be an orphan row in the run list that no job owns.
        if (!this.list().some((j) => j.id === run.cronId)) return record
        this.store.set(CRON_RUNS_KEY, [record, ...this.runs()].slice(0, CRON_RUNS_MAX))
        this.onChange()
        return record
    }

    /**
     * Changes a run already recorded — a background session closed (closedAt · conversation) or resumed
     * in a new session (sessionId), or a tidy run's outcome (status · note). Null when the run is gone (its job removed, or cut at CRON_RUNS_MAX).
     */
    updateRun(id: string, patch: Partial<Pick<CronRun, 'sessionId' | 'closedAt' | 'conversation' | 'status' | 'note'>>): CronRun | null {
        const all = this.runs()
        const index = all.findIndex((r) => r.id === id)
        if (index < 0) return null
        const next: CronRun = { ...all[index], ...patch }
        if (patch.closedAt === undefined && 'closedAt' in patch) delete next.closedAt
        const updated = [...all]
        updated[index] = next
        this.store.set(CRON_RUNS_KEY, updated)
        this.onChange()
        return next
    }

    lastRun(cronId: string): CronRun | null {
        return this.runs(cronId)[0] ?? null
    }

    private checkedMap(): Record<string, number> {
        return (this.store.get(CRON_CHECKED_KEY) as Record<string, number> | undefined) ?? {}
    }

    checkedAt(job: CronJob): number {
        return this.checkedMap()[job.id] ?? job.createdAt
    }

    setCheckedAt(id: string, at: number): void {
        this.store.set(CRON_CHECKED_KEY, { ...this.checkedMap(), [id]: at })
    }
}
