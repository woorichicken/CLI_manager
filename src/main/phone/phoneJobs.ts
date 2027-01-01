import type http from 'http'
import type { CronMode, CronRun, CronRunStatus, CronView } from '../../shared/autocron'
import { cannotReachWords } from '../../shared/hostCatalog'
import { PHONE_API } from '../../shared/phone'
import type { PhoneOwnerMac } from '../../shared/phoneInbox'
import {
    PHONE_JOBS_HERE,
    type PhoneJob,
    type PhoneJobAction,
    type PhoneJobActed,
    type PhoneJobDetail,
    type PhoneJobMac,
    type PhoneJobRun,
    type PhoneJobRunSession,
    type PhoneJobsResponse
} from '../../shared/phoneJobs'
import type { OwnerAnswer, OwnerCronDetail, OwnerMac, SharedWorkState } from '../../shared/sharedCrons'
import type { SharedCron, SharedCronRun } from '../../shared/sharedWork'
import type { PhoneApiDeps } from './phoneApi'
import { askedByThePage, decodedSegment, readJson, refuseRevoked, send } from './phoneHttp'

/** Autocron as the Loop tab has it (CronService and SharedCrons). `macId` null: this Mac. */
export interface PhoneJobsSource {
    own(): CronView[]
    others(): SharedWorkState<'cron'>
    detail(macId: string | null, jobId: string): Promise<OwnerAnswer<OwnerCronDetail>>
    act(macId: string | null, jobId: string, action: PhoneJobAction, rev: string | null): Promise<OwnerAnswer<null>>
}

/** What the rows need besides the jobs, read once for one answer. */
export interface PhoneJobsAround {
    /** Sessions the phone's list has. */
    listed: ReadonlySet<string>
    /** Every session this Mac keeps, drawn or not. */
    stored: ReadonlySet<string>
    macOf(owner: OwnerMac): PhoneOwnerMac
}

export interface PhoneJobsDeps extends PhoneJobsSource {
    around(): PhoneJobsAround
}

export const PHONE_JOB_RUNS_MAX = 50
const PRESSES_KEPT = 200
const PRESS = /^[A-Za-z0-9-]{8,64}$/
const JOB_ROUTE = new RegExp(`^${PHONE_API.jobs}/([^/]+)/([^/]+)(?:/(run|pause|resume))?$`)
const MODES: readonly CronMode[] = ['new', 'attach', 'bot']
const STATUSES: readonly CronRunStatus[] = ['started', 'failed', 'missed']
const DONE_WORDS: Record<PhoneJobAction, string> = { run: 'ran its Autocron job now', pause: 'paused its Autocron job', resume: 'resumed its Autocron job' }

type KnownJob = { mac: null; job: CronView } | { mac: OwnerMac; job: SharedCron }

interface Reading extends PhoneJobsAround {
    maskLine(text: string): string
}

const presses = new Map<string, Promise<OwnerAnswer<null>>>()

/** Does one press once: Chrome sends a POST again by itself when a kept connection dies before the answer. */
function oncePerPress(key: string, act: () => Promise<OwnerAnswer<null>>): Promise<OwnerAnswer<null>> {
    const taken = presses.get(key)
    if (taken) return taken
    const answer = act()
    presses.set(key, answer)
    if (presses.size > PRESSES_KEPT) presses.delete(presses.keys().next().value!)
    return answer
}

const reading = (jobs: PhoneJobsDeps, deps: PhoneApiDeps): Reading => ({ ...jobs.around(), maskLine: deps.maskLine })

function readOnlyWhy(mac: OwnerMac, name: string): string | null {
    if (!mac.reachable) return `${cannotReachWords(name, mac.asOf)}. Its jobs can only be looked at until it answers.`
    if (mac.older) return `${name} runs an older CLI Manager. Update it to change its jobs from here.`
    if (!mac.direct) return `${name} is known here only through another Mac. Add it in Settings › Remote hosts on this Mac to change its jobs.`
    return null
}

function phoneMac(mac: OwnerMac, { macOf }: Reading): PhoneJobMac {
    const owner = macOf(mac)
    return { ...owner, readOnly: readOnlyWhy(mac, owner.name) }
}

/** A session another Mac runs in its terminal host is in this Mac's list too, under the same id. */
function runSession(run: Pick<CronRun, 'sessionId' | 'closedAt'>, mode: string, mac: OwnerMac | null, { listed, stored }: Reading): PhoneJobRunSession | null {
    // a loop's terminal is no session of the list
    if (!run.sessionId || mode === 'attach') return null
    const where = run.closedAt !== undefined ? 'closed' : listed.has(run.sessionId) ? 'here' : mac ? 'there' : stored.has(run.sessionId) ? 'unlisted' : 'closed'
    return { id: run.sessionId, where }
}

function phoneRun(run: CronRun | SharedCronRun, mode: string, mac: OwnerMac | null, read: Reading): PhoneJobRun | null {
    const status = STATUSES.find((known) => known === run.status)
    if (!status) return null
    const ended = 'closedAt' in run ? run.closedAt : undefined
    return {
        id: 'id' in run ? run.id : null,
        at: run.at,
        status,
        trigger: run.trigger === 'manual' || run.trigger === 'caught-up' ? run.trigger : 'scheduled',
        note: run.note ? read.maskLine(run.note) : null,
        session: runSession({ ...(run.sessionId ? { sessionId: run.sessionId } : {}), ...(ended !== undefined ? { closedAt: ended } : {}) }, mode, mac, read)
    }
}

const isTidy = (job: CronView | SharedCron): boolean => ('tidy' in job ? job.tidy : (job as CronView).task === 'tidy')

const FOLDER_OF_PROGRAM = /^(['"]?)[~/]\S*\//

function whatRuns(job: CronView | SharedCron): string {
    const command = 'runs' in job ? job.runs : (job as CronView).template ?? (job as CronView).agent ?? (job as CronView).bot ?? ''
    return command.replace(FOLDER_OF_PROGRAM, '$1')
}

function phoneJob(job: CronView | SharedCron, mac: OwnerMac | null, read: Reading): PhoneJob {
    const { maskLine } = read
    const mode = MODES.find((known) => known === job.mode) ?? 'new'
    return {
        id: job.id,
        mac: mac && phoneMac(mac, read),
        name: maskLine(job.name),
        about: job.about ? maskLine(job.about) : null,
        enabled: job.enabled,
        schedule: job.schedule,
        mode,
        runs: mode === 'attach' ? '' : maskLine(whatRuns(job)),
        tidy: isTidy(job),
        nextRunAt: job.nextRunAt,
        lastRun: job.lastRun && phoneRun(job.lastRun, mode, mac, read),
        problem: job.problem ? maskLine(job.problem) : null
    }
}

/** By its own id only: CronService also takes a name, and a name is not what the phone was given. */
function findJob(jobs: PhoneJobsDeps, macId: string | null, jobId: string | null): KnownJob | null {
    if (macId === null || jobId === null) return null
    if (macId === PHONE_JOBS_HERE) {
        const job = jobs.own().find((entry) => entry.id === jobId)
        return job ? { mac: null, job } : null
    }
    const { macs, items } = jobs.others()
    const mac = macs.find((entry) => entry.id === macId)
    const item = items.find((entry) => entry.owner === macId && entry.item.id === jobId)?.item
    return mac && item ? { mac, job: item } : null
}

function listJobs(jobs: PhoneJobsDeps, deps: PhoneApiDeps): PhoneJobsResponse {
    const read = reading(jobs, deps)
    const { macs, items } = jobs.others()
    return {
        jobs: [
            ...jobs.own().map((job) => phoneJob(job, null, read)),
            ...macs.flatMap((mac) => items.filter((entry) => entry.owner === mac.id).map((entry) => phoneJob(entry.item, mac, read)))
        ]
    }
}

function maskText(text: string, deps: PhoneApiDeps): string {
    const lines = text.split('\n')
    return (deps.maskLines ? deps.maskLines(lines) : lines.map(deps.maskLine)).join('\n')
}

function wholeJob({ cron, runs, rev }: OwnerCronDetail, mac: OwnerMac | null, jobs: PhoneJobsDeps, deps: PhoneApiDeps): PhoneJobDetail {
    const read = reading(jobs, deps)
    const history = runs && runs.slice(0, PHONE_JOB_RUNS_MAX).flatMap((run) => phoneRun(run, cron.mode, mac, read) ?? [])
    return { job: phoneJob(cron, mac, read), prompt: maskText(cron.prompt, deps), summarized: !!cron.summary, history, rev, copyOnly: null }
}

/** The whole job from the Mac that has it; while that Mac does not give it, the copy kept here and why. Null: gone. */
async function jobDetail(jobs: PhoneJobsDeps, macId: string | null, jobId: string | null, deps: PhoneApiDeps): Promise<PhoneJobDetail | null> {
    if (macId === PHONE_JOBS_HERE) {
        const own = jobId === null ? null : await jobs.detail(null, jobId)
        return own?.ok && own.value.cron.id === jobId ? wholeJob(own.value, null, jobs, deps) : null
    }
    const known = findJob(jobs, macId, jobId)
    if (!known?.mac) return null
    const answer = known.mac.reachable ? await jobs.detail(known.mac.id, known.job.id) : null
    if (answer?.ok) return wholeJob(answer.value, known.mac, jobs, deps)
    const job = phoneJob(known.job, known.mac, reading(jobs, deps))
    const why = answer?.message ?? job.mac?.readOnly
    return { job, prompt: maskText(known.job.prompt, deps), summarized: known.job.summarized === true, history: null, rev: known.job.rev, copyOnly: why == null ? null : deps.maskLine(why) }
}

function sendGone(res: http.ServerResponse, jobs: PhoneJobsDeps, macId: string | null): void {
    if (macId === PHONE_JOBS_HERE) return send(res, 404, { error: 'unknown_job', message: 'This job was deleted on the Mac.' })
    const mac = jobs.others().macs.find((entry) => entry.id === macId)
    send(res, 404, {
        error: mac ? 'unknown_job' : 'unknown_mac',
        message: mac ? `This job is no longer in ${jobs.around().macOf(mac).name}'s list.` : 'This Mac no longer lists the Mac this job is on. The job may still run there.'
    })
}

async function actOnJob(req: http.IncomingMessage, res: http.ServerResponse, jobs: PhoneJobsDeps, ids: { mac: string | null; job: string | null }, action: PhoneJobAction, deps: PhoneApiDeps): Promise<void> {
    if (deps.access.role !== 'drive') {
        send(res, 403, { error: 'view_only', message: 'This device can only watch. Pair it again with "Can type" to run or pause a job.' })
        return
    }
    const body = await readJson(req)
    if (!deps.stillAllowed()) return refuseRevoked(res)
    const { rev, press } = body ?? {}
    if (typeof rev !== 'string' || !rev || typeof press !== 'string' || !PRESS.test(press)) {
        send(res, 400, { error: 'bad_request', message: 'Send rev and press.' })
        return
    }
    const known = findJob(jobs, ids.mac, ids.job)
    if (!known) return sendGone(res, jobs, ids.mac)
    const macId = known.mac?.id ?? null
    const answer = await oncePerPress([deps.owner, press, macId ?? PHONE_JOBS_HERE, known.job.id, action].join('\n'), async () => {
        const done = await jobs.act(macId, known.job.id, action, rev)
        if (done.ok) noteAction(known, action, deps)
        return done
    })
    if (answer.ok) {
        const reply: PhoneJobActed = { status: 'done' }
        send(res, 200, reply)
        return
    }
    const message = deps.maskLine(answer.message)
    if (answer.unknown) send(res, 504, { error: 'unknown', message })
    else send(res, 409, { error: answer.changed ? 'changed' : 'refused', message })
}

function noteAction(known: KnownJob, action: PhoneJobAction, deps: PhoneApiDeps): void {
    const sessionId = known.mac ? undefined : known.job.lastRun?.sessionId
    if (sessionId && deps.sessionExists(sessionId)) deps.recordPhoneInput(sessionId, DONE_WORDS[action])
    else console.log(`[phone] ${DONE_WORDS[action]} (${known.job.id.slice(0, 8)}${known.mac ? ' on another Mac' : ''})`)
}

/** The Autocron routes; false when the path is none of them. */
export async function handlePhoneJobs(req: http.IncomingMessage, res: http.ServerResponse, path: string, method: string, deps: PhoneApiDeps): Promise<boolean> {
    const jobs = deps.jobs
    if (!jobs) return false
    const route = JOB_ROUTE.exec(path)
    if (path !== PHONE_API.jobs && !route) return false

    if (route?.[3]) {
        if (method !== 'POST') return false
        await actOnJob(req, res, jobs, { mac: decodedSegment(route[1]), job: decodedSegment(route[2]) }, route[3] as PhoneJobAction, deps)
        return true
    }
    if (method !== 'GET') return false
    if (!askedByThePage(req)) {
        send(res, 403, { error: 'cross_site' })
        return true
    }
    if (!route) {
        send(res, 200, listJobs(jobs, deps))
        return true
    }
    const macId = decodedSegment(route[1])
    const detail = await jobDetail(jobs, macId, decodedSegment(route[2]), deps)
    if (!deps.stillAllowed()) {
        refuseRevoked(res)
        return true
    }
    if (detail) send(res, 200, detail)
    else sendGone(res, jobs, macId)
    return true
}
