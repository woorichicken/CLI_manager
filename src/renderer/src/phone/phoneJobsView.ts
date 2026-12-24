import { PHONE_JOBS_HERE, type PhoneJob, type PhoneJobRun } from '../../../shared/phoneJobs'

export interface PhoneJobGroup {
    key: string
    /** Null: the phone's own Mac has every job there is, so its name says nothing. */
    title: string | null
    /** «as of 9:04 PM» and the like, while that Mac does not answer. */
    note: string | null
    jobs: PhoneJob[]
}

export const macKeyOf = (job: Pick<PhoneJob, 'mac'>): string => job.mac?.id ?? PHONE_JOBS_HERE
export const jobKeyOf = (job: Pick<PhoneJob, 'mac' | 'id'>): string => `${encodeURIComponent(macKeyOf(job))}/${encodeURIComponent(job.id)}`

/** A job a person should look at: it cannot run, Autocron switched it off, or its last run failed while it is on. */
export function needsLook(job: PhoneJob): boolean {
    return job.problem !== null || (job.enabled && job.lastRun?.status === 'failed')
}

const rank = (job: PhoneJob): number => (needsLook(job) ? 0 : job.enabled ? 1 : 2)

function byUrgency(a: PhoneJob, b: PhoneJob): number {
    return rank(a) - rank(b) || (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity) || a.name.localeCompare(b.name) || 0
}

/** The phone's own Mac first, then the others in the order they came; in each, trouble, then the next to run, then the paused ones. */
export function jobGroups(jobs: readonly PhoneJob[], macName: string): PhoneJobGroup[] {
    const groups = new Map<string, PhoneJob[]>()
    for (const job of jobs) groups.set(macKeyOf(job), [...(groups.get(macKeyOf(job)) ?? []), job])
    const alone = groups.size === 1 && groups.has(PHONE_JOBS_HERE)
    return [...groups]
        .sort(([a], [b]) => Number(b === PHONE_JOBS_HERE) - Number(a === PHONE_JOBS_HERE))
        .map(([key, rows]) => ({
            key,
            title: alone ? null : rows[0].mac?.name ?? macName,
            note: rows[0].mac?.readOnly ?? null,
            jobs: [...rows].sort(byUrgency)
        }))
}

const startOfDay = (at: number): number => new Date(at).setHours(0, 0, 0, 0)

/** Written the way `describeSchedule` writes a time: «today 08:00», «tomorrow 08:00», «Mon 08:00», «Dec 30 08:00». */
export function whenWords(at: number, now: number = Date.now()): string {
    const time = new Date(at).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    const days = Math.round((startOfDay(at) - startOfDay(now)) / 86_400_000)
    if (days === 0) return `today ${time}`
    if (days === 1) return `tomorrow ${time}`
    if (days === -1) return `yesterday ${time}`
    const day = Math.abs(days) < 7 ? { weekday: 'short' as const } : { month: 'short' as const, day: 'numeric' as const }
    return `${new Date(at).toLocaleDateString('en-US', day)} ${time}`
}

export const capital = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)

export function nextWords(job: PhoneJob, now?: number): string {
    if (!job.enabled) return 'Paused'
    if (job.mac && !job.mac.reachable) return `Waits for ${job.mac.name}`
    return job.nextRunAt === null ? 'No next run' : `Next ${whenWords(job.nextRunAt, now)}`
}

const RUN_WORDS: Record<PhoneJobRun['status'], string> = { started: 'Ran', failed: 'Failed', missed: 'Missed' }

export const runWord = (run: PhoneJobRun): string => (run.status === 'started' && run.trigger === 'caught-up' ? 'Ran late' : RUN_WORDS[run.status])

export function whatStarts(job: PhoneJob): string {
    if (job.mode === 'attach') return 'Types into a loop'
    if (job.mode === 'bot') return `${job.tidy ? 'Tidies the memory of the bot' : 'Wakes the bot'} ${job.runs}`
    return `Starts a new ${job.runs} session`
}

/** The run a press of «Run now» made: the manual one that was not there before it. */
export function runSince(before: ReadonlySet<string>, history: readonly PhoneJobRun[] | null): PhoneJobRun | null {
    return history?.find((run) => run.trigger === 'manual' && run.id !== null && !before.has(run.id)) ?? null
}
