import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft, ExternalLink, Pause, Play } from 'lucide-react'
import { PHONE_API } from '../../../shared/phone'
import { PHONE_JOBS_HERE, type PhoneJob, type PhoneJobAction, type PhoneJobActed, type PhoneJobActRequest, type PhoneJobDetail, type PhoneJobRun } from '../../../shared/phoneJobs'
import { describeSchedule } from '../../../shared/cron'
import { getJson, PhoneApiError, postJson } from './api'
import { fallbackTargetUrl, probeMacImage } from './macFallback'
import { capital, nextWords, runSince, runWord, whatStarts, whenWords } from './phoneJobsView'
import { usePolled } from './usePolled'

const POLL_MS = 4_000
const FOLLOW_POLL_MS = 1_500
/** Each read of another Mac's job is two ssh connections to it. */
const FAR_POLL_MS = 30_000
const FAR_FOLLOW_POLL_MS = 3_000
/** An agent can take a minute to come up. */
const FOLLOW_MAX_MS = 180_000
const CONFIRM_MS = 4_000
const ACT_TIMEOUT_MS = 45_000
const RUNS_SHOWN = 5

/** `far`: a job of another Mac that answers; while one does not, a read costs nothing there. */
function pollEvery(far: boolean, following: boolean): number {
    if (far) return following ? FAR_FOLLOW_POLL_MS : FAR_POLL_MS
    return following ? FOLLOW_POLL_MS : POLL_MS
}

interface Notice {
    tone: 'plain' | 'warn' | 'error'
    text: string
}

const TRIGGER_WORDS: Partial<Record<PhoneJobRun['trigger'], string>> = { manual: 'by hand' }

function RunRow({ run, job, onOpenSession }: { run: PhoneJobRun; job: PhoneJob; onOpenSession: (sessionId: string) => void }) {
    const [said, setSaid] = useState<string | null>(null)
    const [asking, setAsking] = useState(false)
    const { session } = run
    const opens = session?.where === 'here' || session?.where === 'there'
    const open = async (): Promise<void> => {
        if (!session) return
        if (session.where === 'here') return onOpenSession(session.id)
        const mac = job.mac
        if (!mac) return
        if (!mac.url) return setSaid(mac.why ?? `This session runs on ${mac.name}. Open it there.`)
        setAsking(true)
        const answers = await probeMacImage(mac.url)
        setAsking(false)
        if (answers) window.location.assign(fallbackTargetUrl(mac.url, `?session=${encodeURIComponent(session.id)}&view=chat`))
        else setSaid(`${mac.name} does not answer this phone.`)
    }
    return (
        <li className="phone-job-run" data-testid="phone-job-run" data-run-id={run.id ?? undefined} data-status={run.status}>
            <span className="phone-job-run-line">
                <span className="phone-job-run-when">
                    <strong data-status={run.status}>{runWord(run)}</strong> {whenWords(run.at)}
                    {TRIGGER_WORDS[run.trigger] && ` · ${TRIGGER_WORDS[run.trigger]}`}
                </span>
                {session && !opens && <span className="phone-job-run-closed" data-testid="phone-job-run-closed">{session.where === 'closed' ? 'Closed' : 'Not in the list'}</span>}
                {session && opens && (
                    <button type="button" className="phone-job-run-open" data-testid="phone-job-run-open" disabled={asking} onClick={() => void open()}>
                        {session.where === 'there' && <ExternalLink size={13} aria-hidden="true" />}
                        {asking ? 'Opening…' : 'Open session'}
                    </button>
                )}
            </span>
            {run.note && <span className="phone-job-run-note">{run.note}</span>}
            {said && <span className="phone-job-run-note" role="status" data-testid="phone-job-run-said">{said}</span>}
        </li>
    )
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
    return (
        <>
            <dt>{name}</dt>
            <dd>{children}</dd>
        </>
    )
}

/** One job: what it does, Run now and Pause, its runs as they come, its prompt. */
export function PhoneJobDetailView({ jobKey, listed, canAct, onBack, onChanged, onOpenSession }: {
    /** `<mac>/<job>`, as the routes take it */
    jobKey: string
    /** the list's row, shown until the job itself is read */
    listed: PhoneJob | null
    canAct: boolean
    onBack: () => void
    onChanged: () => void
    onOpenSession: (sessionId: string) => void
}) {
    const address = `${PHONE_API.jobs}/${jobKey}`
    const [follow, setFollow] = useState<{ before: ReadonlySet<string>; since: number } | null>(null)
    const [away, setAway] = useState(listed?.mac?.reachable === false)
    const { value: detail, failed, reload } = usePolled(useCallback((signal: AbortSignal) => getJson<PhoneJobDetail>(address, { signal }), [address]), pollEvery(!jobKey.startsWith(`${PHONE_JOBS_HERE}/`) && !away, follow !== null))
    const [busy, setBusy] = useState<PhoneJobAction | null>(null)
    const pressed = useRef(false)
    const [confirming, setConfirming] = useState(false)
    const [notice, setNotice] = useState<Notice | null>(null)
    const [allRuns, setAllRuns] = useState(false)
    const job = detail?.job ?? listed
    const reachable = job?.mac?.reachable
    useEffect(() => setAway(reachable === false), [reachable])
    const gone = failed instanceof PhoneApiError && failed.status === 404
    const history = detail?.history ?? null
    const readOnly = detail?.copyOnly ?? job?.mac?.readOnly ?? null

    useEffect(() => {
        if (!confirming) return undefined
        const timer = window.setTimeout(() => setConfirming(false), CONFIRM_MS)
        return () => window.clearTimeout(timer)
    }, [confirming])

    useEffect(() => {
        if (!follow) return
        const run = runSince(follow.before, history)
        if (run) {
            setFollow(null)
            setNotice(run.status === 'started' ? { tone: 'plain', text: 'It started.' } : { tone: 'error', text: 'It did not start. The run below says why.' })
            onChanged()
        } else if (Date.now() - follow.since > FOLLOW_MAX_MS) {
            setFollow(null)
            setNotice({ tone: 'warn', text: 'No result yet. The run is listed below when it comes.' })
        }
    }, [follow, history, failed, onChanged])

    const act = async (action: PhoneJobAction): Promise<void> => {
        if (!detail || pressed.current) return
        pressed.current = true
        setConfirming(false)
        setBusy(action)
        setNotice(null)
        const watch = action === 'run' && detail.history ? { before: new Set(detail.history.flatMap((run) => run.id ?? [])), since: Date.now() } : null
        try {
            const body: PhoneJobActRequest = { rev: detail.rev, press: crypto.randomUUID() }
            await postJson<PhoneJobActed>(`${address}/${action}`, body, { signal: AbortSignal.timeout(ACT_TIMEOUT_MS) })
            if (watch) setFollow(watch)
            else if (action === 'run') setNotice({ tone: 'plain', text: 'It was told to run. Its runs could not be read.' })
        } catch (error) {
            if (error instanceof PhoneApiError && error.status < 500) setNotice({ tone: 'warn', text: error.message })
            else if (watch) {
                setFollow(watch)
                setNotice({ tone: 'warn', text: 'No answer came back, so it may or may not have started. If it did, the run shows below.' })
            } else setNotice({ tone: 'warn', text: 'No answer came back, so it may or may not have been changed. What it says now is shown.' })
        }
        await reload()
        onChanged()
        pressed.current = false
        setBusy(null)
    }

    const off = !detail || readOnly !== null || busy !== null || follow !== null
    const shownRuns = history && (allRuns ? history : history.slice(0, RUNS_SHOWN))

    return (
        <div className="phone-job-detail" data-testid="phone-job-detail" data-job={jobKey}>
            <header className="phone-dock-head">
                <button type="button" className="phone-icon-button" aria-label="Back to the jobs" data-testid="phone-job-back" onClick={onBack}>
                    <ChevronLeft size={20} />
                </button>
                <span className="phone-dock-title">Autocron job</span>
                <span className="phone-dock-order phone-job-mac">{job?.mac?.name ?? ''}</span>
            </header>
            {failed !== null && !gone && <div className="phone-offline" role="status">{detail ? 'Reconnecting to the Mac…' : 'Could not read the job. Trying again…'}</div>}
            {gone && <p className="phone-job-empty" data-testid="phone-job-gone">{failed.message}</p>}
            {!gone && !job && failed === null && <p className="phone-job-empty">Reading…</p>}
            {!gone && job && (
                <div className="phone-dock-list phone-job-body">
                    <h2 className="phone-job-title">{job.name}</h2>
                    {detail?.summarized && <p className="phone-job-summary" data-testid="phone-job-summary">{job.about}</p>}
                    <p className="phone-job-what">{whatStarts(job)}</p>
                    {readOnly && <p className="phone-job-note" data-tone="warn" data-testid="phone-job-readonly">{readOnly}</p>}
                    {job.problem && <p className="phone-job-note" data-tone="error" data-testid="phone-job-problem">{capital(job.problem)}</p>}
                    <dl className="phone-job-facts">
                        <Fact name="Schedule">{describeSchedule(job.schedule)}</Fact>
                        <Fact name="Next run"><span data-testid="phone-job-detail-next">{capital(nextWords(job).replace(/^Next /, ''))}</span></Fact>
                    </dl>
                    {canAct ? (
                        <div className="phone-job-actions">
                            <button type="button" className="phone-job-button" data-confirming={confirming ? 'true' : undefined} data-testid="phone-job-run-now" disabled={off} onClick={() => (confirming ? void act('run') : setConfirming(true))}>
                                <Play size={15} aria-hidden="true" /> {busy === 'run' || follow ? 'Starting…' : confirming ? 'Tap again to run' : 'Run now'}
                            </button>
                            <button type="button" className="phone-job-button" data-testid="phone-job-toggle" disabled={off} onClick={() => void act(job.enabled ? 'pause' : 'resume')}>
                                {job.enabled ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />} {job.enabled ? 'Pause' : 'Resume'}
                            </button>
                        </div>
                    ) : (
                        <p className="phone-job-what">This device can only watch.</p>
                    )}
                    {(notice || follow) && (
                        <p className="phone-job-note" data-tone={notice?.tone ?? 'plain'} role="status" data-testid="phone-job-notice">
                            {notice?.text ?? 'Starting it. The run shows below when it is up.'}
                        </p>
                    )}
                    <h3 className="phone-job-heading">Runs</h3>
                    {!history && (
                        <p className="phone-job-what">{!detail ? 'Reading…' : job.lastRun ? `Last: ${runWord(job.lastRun).toLowerCase()} ${whenWords(job.lastRun.at)}. The rest could not be read.` : 'Its runs could not be read.'}</p>
                    )}
                    {history?.length === 0 && <p className="phone-job-what" data-testid="phone-job-no-runs">It has not run yet.</p>}
                    {shownRuns && shownRuns.length > 0 && (
                        <ul className="phone-job-runs" data-testid="phone-job-runs">
                            {shownRuns.map((run) => <RunRow key={run.id ?? run.at} run={run} job={job} onOpenSession={onOpenSession} />)}
                        </ul>
                    )}
                    {history && !allRuns && history.length > RUNS_SHOWN && (
                        <button type="button" className="phone-job-more" data-testid="phone-job-all-runs" onClick={() => setAllRuns(true)}>
                            Show {history.length - RUNS_SHOWN} more runs
                        </button>
                    )}
                    <h3 className="phone-job-heading">Prompt</h3>
                    {!detail && <p className="phone-job-what">Reading…</p>}
                    {detail && (
                        <p className="phone-job-prompt" data-testid="phone-job-prompt">
                            {job.tidy ? 'Autocron writes this one itself: a request to tidy the bot’s memory.' : detail.prompt}
                            {detail.copyOnly && !job.tidy && ' …'}
                        </p>
                    )}
                </div>
            )}
        </div>
    )
}
