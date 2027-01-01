import type { CronMode, CronRunStatus } from './autocron'
import type { PhoneOwnerMac } from './phoneInbox'

export interface PhoneJobMac extends PhoneOwnerMac {
    /** Why its jobs can only be looked at from here; null when they can be changed. */
    readOnly: string | null
}

/**
 * The session a run started. `here`: in this Mac's list, so it opens on this page · `there`: on the job's own Mac ·
 * `unlisted`: open on this Mac, whose sidebar leaves it out (Show Worktrees or Show Playground off) · `closed`: ended.
 */
export interface PhoneJobRunSession {
    id: string
    where: 'here' | 'there' | 'unlisted' | 'closed'
}

export interface PhoneJobRun {
    id: string | null
    at: number
    status: CronRunStatus
    trigger: 'scheduled' | 'caught-up' | 'manual'
    note: string | null
    session: PhoneJobRunSession | null
}

/** An Autocron job. `mac` null: a job of the Mac this phone is on. */
export interface PhoneJob {
    id: string
    mac: PhoneJobMac | null
    name: string
    /** What it does, in one line (`CronView.about`); null when nothing says it. */
    about: string | null
    enabled: boolean
    schedule: string
    mode: CronMode
    /** What it starts: the agent's command or template, or the bot. Empty for a loop. */
    runs: string
    /** A bot job that asks for a memory tidy-up instead of its own prompt. */
    tidy: boolean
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
    /** `job.about` is a summary someone wrote, not the start of the prompt. */
    summarized: boolean
    /** Newest first. Null: the runs were not read. */
    history: PhoneJobRun[] | null
    /** Sent back with an action: refused when the job changed since. */
    rev: string
    /** Its Mac did not give the whole job: this is the copy kept here (the prompt may be cut), and why. */
    copyOnly: string | null
}

export type PhoneJobAction = 'run' | 'pause' | 'resume'

/** POST /api/phone/jobs/<mac id, or `here`>/<job id>/<action> */
export interface PhoneJobActRequest {
    rev: string
    /** One press of the button: the same one arriving twice is done once. */
    press: string
}

export interface PhoneJobActed {
    status: 'done'
}

export const PHONE_JOBS_HERE = 'here'
