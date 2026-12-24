import type { CronMode, CronRunStatus } from './autocron'
import type { PhoneOwnerMac } from './phoneInbox'

export interface PhoneJobRun {
    id: string | null
    at: number
    status: CronRunStatus
    trigger: 'scheduled' | 'caught-up' | 'manual'
    note: string | null
    sessionId: string | null
}

/** An Autocron job. `mac` null: a job of the Mac this phone is on. */
export interface PhoneJob {
    id: string
    mac: PhoneOwnerMac | null
    name: string
    enabled: boolean
    schedule: string
    mode: CronMode
    /** What it starts: the agent's command, the bot, or the loop. */
    runs: string
    nextRunAt: number | null
    lastRun: PhoneJobRun | null
    problem: string | null
}

/** GET /api/phone/jobs */
export interface PhoneJobsResponse {
    jobs: PhoneJob[]
}

/** GET /api/phone/jobs/<mac id, or `here`>/<job id> */
export interface PhoneJobDetail {
    job: PhoneJob
    prompt: string
    /** Null: the job was read and its runs were not. */
    history: PhoneJobRun[] | null
    /** Sent back with an action: refused when the job changed since. */
    rev: string
}

export type PhoneJobAction = 'run' | 'pause' | 'resume'

/** POST /api/phone/jobs/<mac id, or `here`>/<job id>/<action> */
export interface PhoneJobActed {
    status: 'done'
}

export const PHONE_JOBS_HERE = 'here'
