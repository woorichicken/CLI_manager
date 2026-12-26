import React, { useEffect, useState } from 'react'
import { CalendarClock, ChevronDown, ChevronRight, Pause, Pencil, Play, Plus, Sparkles } from 'lucide-react'
import type { BotCronView } from '../../../../shared/remoteBots'
import { describeSchedule } from '../../../../shared/cron'
import { cronRuns } from '../../../../shared/autocron'
import { formatWhen, RunStatus } from '../LoopDashboard/AutocronPanel'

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

const BUTTON = 'inline-flex items-center gap-1 px-2 py-1 rounded border border-white/10 text-[11px] text-gray-300 hover:text-white hover:border-white/25 disabled:opacity-40 disabled:hover:text-gray-300 disabled:hover:border-white/10 whitespace-nowrap'

/** The grey words of a job's next run: paused, waiting for the Control API, or when. */
function nextWords(cron: BotCronView): string {
    if (!cron.enabled) return 'paused'
    if (cron.apiOff) return 'waits for the Control API'
    return cron.nextRunAt ? formatWhen(cron.nextRunAt) : 'no next run'
}

function LastRun({ cron }: { cron: BotCronView }): React.ReactElement {
    const run = cron.lastRun
    if (!run) return <span className="text-gray-600" data-bot-cron-last="never">never ran</span>
    const color = run.status === 'started' ? 'text-green-400' : run.status === 'missed' ? 'text-amber-400' : 'text-red-400'
    const word = run.status === 'started' ? (run.trigger === 'caught-up' ? 'caught up' : 'ran') : run.status
    return (
        <span className="min-w-0 break-words" data-bot-cron-last={run.status}>
            <span className={color}>{word}</span>
            <span className="text-gray-500"> {formatWhen(run.at)}{run.trigger === 'manual' ? ' · manual' : ''}</span>
            {run.note && <span className="text-gray-400" data-bot-cron-note> — {run.note}</span>}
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
                <h3 className="text-[11px] uppercase tracking-wide text-gray-500">Autocron</h3>
                <div className="flex flex-wrap gap-1.5" title={onNew ? undefined : editWhy}>
                    <button type="button" className={BUTTON} disabled={!onNew} onClick={() => startNew('prompt')} data-bot-cron-new="prompt">
                        <Plus size={11} /> New job that wakes {bot}
                    </button>
                    <button type="button" className={BUTTON} disabled={!onNew} onClick={() => startNew('tidy')} data-bot-cron-new="tidy">
                        <Sparkles size={11} /> New tidy-up job
                    </button>
                </div>
            </div>
            {problem && <p className="text-xs text-amber-300" data-bot-cron-problem>{problem}</p>}
            {crons === null && !problem && <p className="text-xs text-gray-600">Reading…</p>}
            {crons !== null && crons.length === 0 && (
                <p className="text-xs text-gray-500" data-bot-cron-empty>No Autocron job for {bot}. A job wakes it on a schedule with a line of work, or asks it to tidy its memory. A job that runs something else shows here too once «Belongs to» names {bot}.</p>
            )}
            {crons !== null && crons.length > 0 && (
                <div className="divide-y divide-white/5 border-y border-white/5" data-bot-crons>
                    {crons.map((cron) => {
                        const why = cron.stoppedReason ?? cron.problem
                        const runs = cronRuns(cron)
                        const expanded = opened === cron.id
                        const schedule = describeSchedule(cron.schedule)
                        const Chevron = expanded ? ChevronDown : ChevronRight
                        return (
                            <div key={cron.id} className="text-xs" data-bot-cron={cron.id} data-enabled={cron.enabled ? 'true' : 'false'}>
                                <button type="button" data-bot-cron-summary aria-expanded={expanded}
                                    onClick={() => setOpened(expanded ? null : cron.id)}
                                    className="flex h-[38px] w-full items-center gap-2 px-2 text-left hover:bg-white/5">
                                    <CalendarClock size={12} className={cron.enabled ? 'text-purple-400 shrink-0' : 'text-gray-600 shrink-0'} />
                                    <span className={`truncate text-[13px] ${cron.enabled ? 'text-gray-200' : 'text-gray-500'}`} title={cron.name} data-bot-cron-name>{cron.name}</span>
                                    {cron.task === 'tidy' && <span className="shrink-0 text-[10px] text-gray-500 border border-white/10 rounded px-1">tidy-up</span>}
                                    {runs.kind !== 'bot' && (
                                        <span className="shrink-0 text-[10px] text-sky-300 border border-sky-400/30 rounded px-1" title={`Does not wake ${bot} by itself`} data-bot-cron-kind={runs.kind}>{runs.kind}</span>
                                    )}
                                    <span className="flex-1" />
                                    {cron.stoppedReason ? <span className="shrink-0 text-red-400" title={cron.stoppedReason}>stopped</span>
                                        : !cron.enabled ? <span className="shrink-0 text-gray-400">paused</span>
                                        : cron.apiOff && <span className="shrink-0 text-amber-300">waiting for API</span>}
                                    {cron.lastRun && cron.lastRun.status !== 'started' && <span className="shrink-0"><RunStatus run={cron.lastRun} /></span>}
                                    <span className="max-w-[49%] truncate text-gray-400" title={schedule} data-bot-cron-words>{schedule}</span>
                                    <Chevron size={13} className="shrink-0 text-gray-500" />
                                </button>
                                {expanded && <div className="bg-white/[0.03] py-3 pl-7 pr-3 space-y-2 text-gray-300">
                                    <dl className="grid grid-cols-[66px_minmax(0,1fr)] gap-x-3 gap-y-2 break-words">
                                        <dt className="text-gray-500">Next</dt>
                                        <dd className={cron.enabled && cron.apiOff ? 'text-amber-400' : undefined} title={cron.schedule} data-bot-cron-next>{nextWords(cron)}</dd>
                                        <dt className="text-gray-500">Last</dt><dd><LastRun cron={cron} /></dd>
                                        <dt className="text-gray-500">Action</dt>
                                        <dd data-bot-cron-runs title={cron.agent ?? cron.template}>
                                            {runs.kind === 'bot' ? (cron.task === 'tidy' ? 'Tidy memory' : `Wake ${bot}`)
                                                : runs.kind === 'loop' ? 'Types into a loop' : <>Runs <span className="font-mono">{runs.words}</span></>}
                                        </dd>
                                        {cron.task !== 'tidy' && cron.prompt && <>
                                            <dt className="text-gray-500">Prompt</dt>
                                            <dd className="whitespace-pre-wrap">{cron.prompt}</dd>
                                        </>}
                                    </dl>
                                    {why && <p className="text-red-400 break-words" data-bot-cron-why>{why}</p>}
                                    <div className="pt-1 flex flex-wrap gap-1.5">
                                        <button type="button" className={BUTTON} disabled={busy !== null} onClick={() => void act(cron, 'run')} data-bot-cron-run>
                                            <Play size={11} /> {busy === `${cron.id}:run` ? 'Starting…' : 'Run now'}
                                        </button>
                                        <button type="button" className={BUTTON} disabled={busy !== null} onClick={() => void act(cron, cron.enabled ? 'pause' : 'resume')} data-bot-cron-toggle>
                                            {cron.enabled ? <><Pause size={11} /> Pause</> : <><Play size={11} /> Resume</>}
                                        </button>
                                        <span title={onEdit ? undefined : editWhy}>
                                            <button type="button" className={BUTTON} disabled={!onEdit || busy !== null} onClick={() => void edit(cron)} data-bot-cron-edit>
                                                <Pencil size={11} /> Edit
                                            </button>
                                        </span>
                                        <button type="button" disabled={!onAllRuns} title={onAllRuns ? undefined : editWhy}
                                            onClick={() => onAllRuns?.(cron)} className="px-1 text-purple-300 hover:text-purple-200 disabled:opacity-40" data-bot-cron-all>All runs</button>
                                    </div>
                                    {messages[cron.id] && <p className="text-red-300 break-words" role="alert" data-bot-cron-message>{messages[cron.id]}</p>}
                                </div>}
                            </div>
                        )
                    })}
                </div>
            )}
        </section>
    )
}
