import React, { useEffect, useState } from 'react'
import { ChevronDown, ChevronRight, Pause, Pencil, Play, Plus, Sparkles } from 'lucide-react'
import { Button, ListRow } from '../ui'
import type { BotCronView } from '../../../../shared/remoteBots'
import { describeSchedule } from '../../../../shared/cron'
import { cronRuns } from '../../../../shared/autocron'
import { formatWhen } from '../LoopDashboard/AutocronPanel'

export type BotCronAction = 'run' | 'pause' | 'resume'

interface BotCronSectionProps {
    bot: string
    /** Null while the first read is out. */
    crons: BotCronView[] | null
    /** Why the jobs could not be read (another Mac's API), else null. */
    problem: string | null
    onAllRuns?: (cron: BotCronView) => void
    onAction: (cron: BotCronView, action: BotCronAction) => Promise<string | null>
    /** Opens the Autocron form; answers why it could not. Absent with `editWhy` saying why. */
    onEdit?: (cron: BotCronView) => void | Promise<string | null>
    /** «New job that wakes it» (a prompt job) and «New tidy-up job». */
    onNew?: (task: 'prompt' | 'tidy') => void
    /** Why Edit and New are off (its Mac cannot be asked). */
    editWhy?: string
    /** Said about one job by the form it was saved in. */
    message?: { cronId: string; message: string } | null
}

/** The grey words of a job's next run: paused, waiting for the Control API, or when. */
function nextWords(cron: BotCronView): string {
    if (!cron.enabled) return 'paused'
    if (cron.apiOff) return 'waits for the Control API'
    return cron.nextRunAt ? formatWhen(cron.nextRunAt) : 'no next run'
}

function runColor(status: NonNullable<BotCronView['lastRun']>['status']) {
    return status === 'started' ? 'text-ds-success' : status === 'missed' ? 'text-ds-warning' : 'text-ds-danger'
}

function LastRun({ cron }: { cron: BotCronView }): React.ReactElement {
    const run = cron.lastRun
    if (!run) return <span className="text-ds-ink-2" data-bot-cron-last="never">never ran</span>
    const word = run.status === 'started' ? (run.trigger === 'caught-up' ? 'caught up' : 'ran') : run.status
    return (
        <span className="min-w-0 break-words" data-bot-cron-last={run.status}>
            <span className={runColor(run.status)}>{word}</span>
            <span className="text-ds-ink-2"> {formatWhen(run.at)}{run.trigger === 'manual' ? ' · manual' : ''}</span>
            {run.note && <span className="text-ds-ink-2" data-bot-cron-note> — {run.note}</span>}
        </span>
    )
}

/**
 * The Autocron jobs of one bot (decision 0027, 2026-12-22) — those that wake it, and those put under it — on the bot screen: the schedule in words, the next
 * run, the last result and why it failed — with Run now, Pause / Resume and Edit, and a new job made for this bot.
 */
export function BotCronSection({ bot, crons, problem, onAllRuns, onAction, onEdit, onNew, editWhy, message }: BotCronSectionProps): React.ReactElement {
    const [opened, setOpened] = useState<string | null>(null)
    const [busy, setBusy] = useState<string | null>(null)
    const [messages, setMessages] = useState<Record<string, string>>({})
    useEffect(() => {
        if (!message) return
        setOpened(message.cronId)
        setMessages((current) => ({ ...current, [message.cronId]: message.message }))
    }, [message])
    const say = (cron: BotCronView, failed: string | null | void): void => {
        if (failed) setOpened(cron.id)
        setMessages((current) => {
            const next = { ...current }
            if (failed) next[cron.id] = failed
            else delete next[cron.id]
            return next
        })
    }
    const act = async (cron: BotCronView, action: BotCronAction): Promise<void> => {
        setBusy(`${cron.id}:${action}`)
        const failed = await onAction(cron, action).catch(() => 'Could not reach the job.')
        setBusy(null)
        say(cron, failed)
    }
    const edit = async (cron: BotCronView): Promise<void> => {
        const reading = `${cron.id}:edit`
        setBusy(reading)
        say(cron, null)
        const failed = await Promise.resolve(onEdit?.(cron)).catch(() => 'Could not read the job.')
        setBusy((current) => (current === reading ? null : current))
        if (failed) say(cron, failed)
    }
    /** A new job instead: an Edit still being read is not waited for any more. */
    const startNew = (task: 'prompt' | 'tidy'): void => {
        setBusy((current) => (current?.endsWith(':edit') ? null : current))
        onNew?.(task)
    }
    return (
        <section data-bot-section="crons" className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-ds-meta uppercase tracking-wide text-ds-ink-2">Autocron</h3>
                <div className="flex min-w-0 flex-wrap gap-2" title={onNew ? undefined : editWhy}>
                    <Button className="max-w-full" disabled={!onNew} onClick={() => startNew('prompt')} data-bot-cron-new="prompt">
                        <Plus size={14} className="shrink-0" /><span className="truncate">New job that wakes {bot}</span>
                    </Button>
                    <Button disabled={!onNew} onClick={() => startNew('tidy')} data-bot-cron-new="tidy">
                        <Sparkles size={14} /> New tidy-up job
                    </Button>
                </div>
            </div>
            {problem && <p className="text-ds-control text-ds-warning" data-bot-cron-problem>{problem}</p>}
            {crons === null && !problem && <p className="text-ds-control text-ds-ink-2">Reading…</p>}
            {crons !== null && crons.length === 0 && (
                <p className="text-ds-control text-ds-ink-2" data-bot-cron-empty>No Autocron job for {bot}. A job wakes it on a schedule with a line of work, or asks it to tidy its memory. A job that runs something else shows here too once «Belongs to» names {bot}.</p>
            )}
            {crons !== null && crons.length > 0 && (
                <div className="divide-y divide-ds-line border-y border-ds-line" data-bot-crons>
                    {crons.map((cron) => {
                        const why = cron.stoppedReason ?? cron.problem
                        const runs = cronRuns(cron)
                        const expanded = opened === cron.id
                        const schedule = describeSchedule(cron.schedule)
                        const Chevron = expanded ? ChevronDown : ChevronRight
                        return (
                            <div key={cron.id} className="text-ds-control" data-bot-cron={cron.id} data-enabled={cron.enabled ? 'true' : 'false'}>
                                <ListRow selected={expanded} data-bot-cron-summary aria-expanded={expanded}
                                    onClick={() => setOpened(expanded ? null : cron.id)}
                                    className="-mx-2 !w-[calc(100%+16px)] rounded-sm px-2" data-bot-cron-row>
                                    <span className="flex min-w-0 flex-1" data-bot-cron-says>
                                        <span className="flex min-w-0 items-center gap-2">
                                            <span className={`truncate text-ds-label font-medium ${cron.enabled ? 'text-ds-ink' : 'text-ds-ink-2'}`} title={cron.name} data-bot-cron-name>{cron.name}</span>
                                            {cron.task === 'tidy' && cron.summary && <span className="shrink-0 text-ds-ink-2" data-bot-cron-tidy>tidy-up</span>}
                                            {runs.kind !== 'bot' && (
                                                <span className="shrink-0 text-ds-ink-2" title={`Does not wake ${bot} by itself`} data-bot-cron-kind={runs.kind}>{runs.kind}</span>
                                            )}
                                        </span>
                                        {cron.about && <span className="min-w-0 truncate text-ds-ink-2" title={cron.about} data-bot-cron-about>{cron.about}</span>}
                                    </span>
                                    <span className="flex shrink-0 gap-2 empty:hidden" data-bot-cron-state>
                                        {cron.stoppedReason ? <span className="shrink-0 text-ds-danger" title={cron.stoppedReason}>stopped</span>
                                            : !cron.enabled ? <span className="shrink-0 text-ds-ink-2">paused</span>
                                            : cron.apiOff && <span className="shrink-0 text-ds-warning">waiting for API</span>}
                                        {cron.lastRun && cron.lastRun.status !== 'started' && <span className={`shrink-0 ${runColor(cron.lastRun.status)}`}>{cron.lastRun.status}</span>}
                                    </span>
                                    <span className="w-[max(34%,10rem)] max-w-[49%] shrink-0 truncate text-right text-ds-ink-2" title={schedule} data-bot-cron-words>{schedule}</span>
                                    <Chevron size={14} className="shrink-0 text-ds-ink-2" data-bot-cron-chevron />
                                </ListRow>
                                {expanded && <div className="py-3 space-y-2 text-ds-ink">
                                    <dl className="grid grid-cols-[66px_minmax(0,1fr)] gap-x-3 gap-y-2 break-words">
                                        {cron.summary && <><dt className="text-ds-ink-2">Summary</dt><dd>{cron.about}</dd></>}
                                        <dt className="text-ds-ink-2">Next</dt>
                                        <dd className={cron.enabled && cron.apiOff ? 'text-ds-warning' : undefined} title={cron.schedule} data-bot-cron-next>{nextWords(cron)}</dd>
                                        <dt className="text-ds-ink-2">Last</dt><dd><LastRun cron={cron} /></dd>
                                        <dt className="text-ds-ink-2">Action</dt>
                                        <dd data-bot-cron-runs title={cron.agent ?? cron.template}>
                                            {runs.kind === 'bot' ? (cron.task === 'tidy' ? 'Tidy memory' : `Wake ${bot}`)
                                                : runs.kind === 'loop' ? 'Types into a loop' : <>Runs <span className="font-mono">{runs.words}</span></>}
                                        </dd>
                                        {cron.task !== 'tidy' && cron.prompt && <>
                                            <dt className="text-ds-ink-2">Prompt</dt>
                                            <dd className="whitespace-pre-wrap">{cron.prompt}</dd>
                                        </>}
                                    </dl>
                                    {why && <p className="text-ds-danger break-words" data-bot-cron-why>{why}</p>}
                                    <div className="pt-1 flex flex-wrap gap-2">
                                        <Button disabled={busy !== null} onClick={() => void act(cron, 'run')} data-bot-cron-run>
                                            <Play size={14} /> {busy === `${cron.id}:run` ? 'Starting…' : 'Run now'}
                                        </Button>
                                        <Button disabled={busy !== null} onClick={() => void act(cron, cron.enabled ? 'pause' : 'resume')} data-bot-cron-toggle>
                                            {cron.enabled ? <><Pause size={14} /> Pause</> : <><Play size={14} /> Resume</>}
                                        </Button>
                                        <span className="inline-flex" title={onEdit ? undefined : editWhy}>
                                            <Button disabled={!onEdit || busy !== null} onClick={() => void edit(cron)} data-bot-cron-edit>
                                                <Pencil size={14} /> Edit
                                            </Button>
                                        </span>
                                        <Button disabled={!onAllRuns} title={onAllRuns ? undefined : editWhy}
                                            onClick={() => onAllRuns?.(cron)} data-bot-cron-all>All runs</Button>
                                    </div>
                                    {messages[cron.id] && <p className="text-ds-danger break-words" role="alert" data-bot-cron-message>{messages[cron.id]}</p>}
                                </div>}
                            </div>
                        )
                    })}
                </div>
            )}
        </section>
    )
}
