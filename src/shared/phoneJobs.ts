import type { CronMode, CronRunStatus } from './autocron'
import type { PhoneOwnerMac } from './phoneInbox'

export interface PhoneJobMac extends PhoneOwnerMac {
    /** Why its jobs can only be looked at from here; null when they can be changed. */
    readOnly: string | null
    /** What a tap on one of its sessions says when `url` is null. */
    urlNote: string
}

/**
 * The session a run started. `here`: in this Mac's list, so it opens on this page · `there`: on the job's own Mac ·
 * `closed`: ended, or not in the list any more.
 */
export interface PhoneJobRunSession {
    id: string
    where: 'here' | 'there' | 'closed'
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
