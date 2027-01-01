import { useCallback, useEffect, useMemo, useState } from 'react'
import { CalendarClock, X } from 'lucide-react'
import { PHONE_API, type PhoneRole } from '../../../shared/phone'
import type { PhoneJob, PhoneJobsResponse } from '../../../shared/phoneJobs'
import { getJson } from './api'
import { PhoneJobDetailView } from './PhoneJobDetail'
import { capital, jobGroups, jobKeyOf, needsLook, nextWords, runWord, whenWords } from './phoneJobsView'
import { usePolled } from './usePolled'
import { describeSchedule } from '../../../shared/cron'
import './phone-dock.css'
import './phone-jobs.css'

const LIST_POLL_MS = 5_000
export const JOBS_ENTRY = 'phone-jobs'
const JOB_ENTRY_PREFIX = `${JOBS_ENTRY}:`

/** The job a history entry is on; null on the list's own entry. */
export const jobOfEntry = (state: unknown): string | null => (typeof state === 'string' && state.startsWith(JOB_ENTRY_PREFIX) ? state.slice(JOB_ENTRY_PREFIX.length) : null)
export const isJobsEntry = (state: unknown): boolean => state === JOBS_ENTRY || jobOfEntry(state) !== null

function dotOf(job: PhoneJob): string {
    if (needsLook(job)) return 'error'
    return job.enabled ? 'idle' : 'stopped'
}

function JobRow({ job, onOpen }: { job: PhoneJob; onOpen: (key: string) => void }) {
    const last = job.lastRun
    const trouble = needsLook(job) ? job.problem ?? last?.note ?? null : null
    const ran = last ? `${runWord(last)} ${whenWords(last.at)}` : 'Never ran'
    return (
        <button type="button" className="phone-job-row" data-testid="phone-job-row" data-job-id={job.id} data-enabled={job.enabled} data-trouble={needsLook(job) ? 'true' : undefined} onClick={() => onOpen(jobKeyOf(job))}>
            <span className={`phone-dot phone-dot-${dotOf(job)}`} aria-hidden="true" />
            <span className="phone-row-text">
                <span className="phone-job-name">{job.name}</span>
                {job.about && <span className="phone-job-about" data-testid="phone-job-about">{job.about}</span>}
                <span className="phone-job-meta" data-testid="phone-job-schedule">{describeSchedule(job.schedule)}</span>
                <span className="phone-job-meta">
                    <span data-testid="phone-job-next">{nextWords(job)}</span> · <span data-testid="phone-job-last" data-status={last?.status}>{ran}</span>
                </span>
                {trouble && <span className="phone-job-trouble" data-testid="phone-job-trouble">{capital(trouble)}</span>}
            </span>
        </button>
    )
}

/**
 * Autocron on the phone (decision 0009 amendment 2026-12-24): every Mac's jobs, and one job over them. The job is a
 * history entry of its own, so Back goes job → list → where the panel was opened, and a session opened from a run
 * comes back to that job.
 */
export function PhoneJobsPanel({ role, macName, onClose, onOpenSession }: { role: PhoneRole; macName: string; onClose: () => void; onOpenSession: (sessionId: string) => void }) {
    const [opened, setOpened] = useState<string | null>(() => jobOfEntry(window.history.state))
    const { value, failed, reload } = usePolled(useCallback((signal: AbortSignal) => getJson<PhoneJobsResponse>(PHONE_API.jobs, { signal }), []), opened ? null : LIST_POLL_MS)
    const jobs = value?.jobs ?? null
    const groups = useMemo(() => (jobs ? jobGroups(jobs, macName) : null), [jobs, macName])
    const troubled = jobs?.filter(needsLook).length ?? 0

    useEffect(() => {
        const pop = (): void => setOpened(jobOfEntry(window.history.state))
        window.addEventListener('popstate', pop)
        return () => window.removeEventListener('popstate', pop)
    }, [])
    const open = useCallback((key: string): void => {
        window.history.pushState(`${JOB_ENTRY_PREFIX}${key}`, '', window.location.href)
        setOpened(key)
    }, [])

    return (
        <section className="phone-dock-panel phone-jobs-panel" data-testid="phone-jobs-panel" aria-label="Autocron">
            <header className="phone-dock-head" inert={opened !== null}>
                <CalendarClock size={16} aria-hidden="true" />
                <span className="phone-dock-title">Autocron</span>
                <span className="phone-dock-order" data-testid="phone-jobs-count">
                    {jobs && jobs.length > 0 ? `${jobs.length} job${jobs.length === 1 ? '' : 's'}${troubled ? ` · ${troubled} to look at` : ''}` : ''}
                </span>
                <button type="button" className="phone-icon-button" aria-label="Close Autocron" data-testid="phone-jobs-close" onClick={onClose}>
                    <X size={18} />
                </button>
            </header>
            {failed !== null && !opened && <div className="phone-offline" role="status">{jobs ? 'Reconnecting to the Mac…' : 'Could not read the jobs. Trying again…'}</div>}
            <div className="phone-dock-list" data-testid="phone-jobs-list" inert={opened !== null}>
                {!jobs && failed === null && <p className="phone-job-empty">Reading…</p>}
                {jobs?.length === 0 && (
                    <p className="phone-job-empty" data-testid="phone-jobs-empty">
                        No scheduled jobs yet. Make one on the Mac: Loop › Autocron.
                    </p>
                )}
                {groups?.map((group) => (
                    <div key={group.key} className="phone-job-group" data-testid="phone-job-group" data-mac={group.key} data-unreachable={group.jobs[0].mac?.reachable === false ? 'true' : undefined}>
                        {group.title && <h3 className="phone-dock-section-title" data-testid="phone-job-group-title">{group.title}</h3>}
                        {group.note && <p className="phone-job-group-note" data-testid="phone-job-group-note">{group.note}</p>}
                        {group.jobs.map((job) => <JobRow key={jobKeyOf(job)} job={job} onOpen={open} />)}
                    </div>
                ))}
            </div>
            {opened && (
                <PhoneJobDetailView
                    key={opened}
                    jobKey={opened}
                    listed={jobs?.find((job) => jobKeyOf(job) === opened) ?? null}
                    canAct={role === 'drive'}
                    onBack={() => window.history.back()}
                    onChanged={reload}
                    onOpenSession={onOpenSession}
                />
            )}
        </section>
    )
}
