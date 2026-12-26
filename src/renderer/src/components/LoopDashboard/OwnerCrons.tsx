import React, { useCallback, useLayoutEffect, useRef, useState } from 'react'
import { CalendarClock, ExternalLink, Pause, Pencil, Play, Trash2 } from 'lucide-react'
import clsx from 'clsx'
import { asOfWords } from '../../../../shared/hostCatalog'
import type { OwnerCronAction, OwnerCronDetail, OwnerMac } from '../../../../shared/sharedCrons'
import { useOwnerCron, type OwnerCron } from '../../hooks/useSharedCrons'
import { screenChoiceCount } from '../../utils/screenChoice'
import { ownerBotWords } from './AutocronOwnerBotField'
import { formatWhen, MISSED_LABELS, runDetail, RunStatus } from './AutocronPanel'
import { useLoopPageActive } from './loopPageActive'

/** The Mac a job is on; grey, with the time it last answered, while it does not. */
export function OwnerMacMark({ mac }: { mac: OwnerMac }): React.ReactElement {
    return (
        <span
            data-owner-mac={mac.id}
            data-reachable={mac.reachable ? 'true' : 'false'}
            title={mac.reachable ? `On ${mac.name}` : `Can't reach ${mac.name}${mac.asOf ? ` · as of ${asOfWords(mac.asOf)}` : ''}`}
            className={clsx('shrink-0 max-w-[96px] truncate rounded px-1 text-[10px] border', mac.reachable ? 'border-sky-400/30 text-sky-300' : 'border-dashed border-white/20 text-gray-500')}
        >
            {mac.name}
        </span>
    )
}

export function OwnerMacFilter({ macs, value, onChange }: { macs: OwnerMac[]; value: string | null; onChange: (value: string | null) => void }): React.ReactElement {
    return (
        <div className="min-w-0 flex-1">
            <select
                aria-label="Which Mac's jobs"
                className="w-full bg-white/5 border border-white/10 rounded px-1.5 py-1 text-xs text-gray-300 focus:outline-none focus:border-purple-400/60"
                value={value ?? ''}
                onChange={(event) => onChange(event.target.value || null)}
                data-testid="autocron-mac-filter"
            >
                <option value="">All Macs</option>
                <option value="this">This Mac</option>
                {macs.map((mac) => <option key={mac.id} value={mac.id}>{mac.name}</option>)}
            </select>
        </div>
    )
}

export function OwnerCronRow({ cron: { mac, copy }, selected, onPick }: { cron: OwnerCron; selected: boolean; onPick: () => void }): React.ReactElement {
    return (
        <button
            onClick={onPick}
            className={clsx('w-full text-left px-3 py-2 border-b border-white/5', selected ? 'bg-blue-500/20' : 'hover:bg-white/[0.03]', !mac.reachable && 'opacity-60')}
            data-testid="autocron-owner-item"
            data-owner={mac.id}
        >
            <div className="flex items-center gap-2">
                <CalendarClock size={12} className={copy.enabled && mac.reachable ? 'text-purple-400 shrink-0' : 'text-gray-600 shrink-0'} />
                <span className={`flex-1 min-w-0 text-sm truncate ${copy.enabled ? 'text-gray-200' : 'text-gray-500'}`}>{copy.name}</span>
            </div>
            <div className="flex items-center justify-between gap-1 text-[11px] mt-0.5 pl-5">
                <span className="truncate text-gray-500">{!mac.reachable ? 'can\'t be reached' : !copy.enabled ? 'paused' : `next ${formatWhen(copy.nextRunAt)}`}</span>
                {copy.lastRun && copy.lastRun.status !== 'started' && <span className="shrink-0"><RunStatus run={copy.lastRun} /></span>}
                <OwnerMacMark mac={mac} />
            </div>
        </button>
    )
}

/** What this Mac cannot do about the job, and why; null when it can. */
function whyReadOnly(mac: OwnerMac): string | null {
    if (!mac.reachable) return `Can't reach ${mac.name}${mac.asOf ? ` · as of ${asOfWords(mac.asOf)}` : ''}. If it is off, this job does not run until it is on again. It can't be changed from here meanwhile.`
    if (mac.older) return `${mac.name} runs an older CLI Manager — update it to change its jobs from here.`
    if (!mac.direct) return `${mac.name} is known here only through another Mac. Add it in Settings › Remote hosts to change its jobs from here.`
    return null
}

const BUTTON = 'flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-white/10 text-xs text-gray-300 hover:text-white hover:border-white/25 disabled:opacity-40 whitespace-nowrap'

/** A job of another Mac: its copy at once, the whole of it when that Mac answers; every change is asked of that Mac. */
export function OwnerCronDetailView({ cron, saved, onEdit }: { cron: OwnerCron; saved: { detail: OwnerCronDetail; problem?: string } | null; onEdit: (detail: OwnerCronDetail) => void }): React.ReactElement {
    const { mac, copy } = cron
    // this view stays drawn behind the Loops tab: there it is not what the person looks at
    const inFront = useLoopPageActive()
    const { detail, problem, settle } = useOwnerCron(cron, inFront, saved?.detail)
    const [busy, setBusy] = useState<string | null>(null)
    const [message, setMessage] = useState<string | null>(saved?.problem ?? null)
    const readOnly = whyReadOnly(mac)
    const whole = detail?.cron
    const rev = detail?.rev ?? copy.rev

    const act = useCallback(async (action: OwnerCronAction): Promise<void> => {
        setBusy(action)
        setMessage(null)
        const answer = await window.api.actOnOwnerCron(mac.id, copy.id, action, rev)
        if (!answer.ok) setMessage(answer.message)
        // the next press is about the job as it is now
        await settle()
        setBusy(null)
    }, [mac.id, copy.id, rev, settle])

    const shown = useRef(false)
    useLayoutEffect(() => {
        shown.current = inFront
        return () => {
            shown.current = false
        }
    }, [inFront])

    const remove = (): void => {
        if (window.confirm(`Delete "${copy.name}" and its run history on ${mac.name}?`)) void act('remove')
    }
    const open = async (runId: string): Promise<void> => {
        setBusy(runId)
        setMessage(null)
        const choices = screenChoiceCount()
        const answer = await window.api.openOwnerCronRun(mac.id, copy.id, runId)
        setBusy(null)
        if (!answer.ok) setMessage(answer.message)
        // it can take a while: someone who went on to something else is not taken away from it
        else if (shown.current && screenChoiceCount() === choices) await window.api.openCronSession(answer.value)
    }

    const what = copy.mode === 'new' ? `New ${copy.runs} session in ${whole?.cwd ?? copy.folder ?? 'a folder'}` : copy.mode === 'bot' ? (copy.tidy ? `Tidies the memory of the bot "${copy.runs}"` : `Wakes the bot "${copy.runs}"`) : 'Types into a loop'
    const off = readOnly !== null || busy !== null
    const enabled = whole?.enabled ?? copy.enabled
    const ownerBot = copy.mode === 'bot' ? undefined : whole ? whole.ownerBot : copy.ownerBot
    const rows: Array<[string, React.ReactNode]> = [
        ['Runs on', mac.name],
        ['Schedule', <span key="s" className="font-mono">{whole?.schedule ?? copy.schedule}</span>],
        ['Next run', !mac.reachable ? `not while ${mac.name} is off` : !enabled ? 'paused' : whole?.apiOff ? `waits for the Control API on ${mac.name}` : formatWhen(whole?.nextRunAt ?? copy.nextRunAt)],
        ...(whole ? [['If missed', `${MISSED_LABELS[whole.missed.policy]}${whole.missed.policy === 'once' ? ` (within ${whole.missed.withinMinutes / 60} h)` : ''}`] as [string, React.ReactNode]] : []),
        ...(ownerBot ? [['Belongs to', <span key="b" className={whole?.ownerBotMissing ? 'text-amber-300' : undefined} data-testid="autocron-owner-bot-line">{ownerBotWords(ownerBot, whole?.ownerBotMissing, mac.name)}</span>] as [string, React.ReactNode]] : []),
        ['Prompt', <span key="p" className="font-mono whitespace-pre-wrap">{copy.tidy ? 'Tidy memory — the tidy-up request' : whole?.prompt ?? `${copy.prompt}${copy.cut ? ' …' : ''}`}</span>]
    ]

    return (
        <div className="flex-1 min-w-0 overflow-y-auto p-4" data-testid="autocron-owner-detail" data-owner={mac.id}>
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <div className="min-w-0 max-w-full">
                    <div className="flex items-center gap-2 min-w-0">
                        <h2 className="text-base font-semibold text-gray-100 truncate">{copy.name}</h2>
                        <OwnerMacMark mac={mac} />
                    </div>
                    <p className="text-xs text-gray-500 mt-0.5 truncate">{what}</p>
                </div>
                <div className="flex flex-wrap gap-2 shrink-0" title={readOnly ?? undefined}>
                    <button className={BUTTON} disabled={off} onClick={() => void act('run')} data-testid="autocron-owner-run"><Play size={12} /> {busy === 'run' ? 'Starting…' : 'Run now'}</button>
                    <button className={BUTTON} disabled={off} onClick={() => void act(enabled ? 'pause' : 'resume')} data-testid="autocron-owner-toggle">{enabled ? <><Pause size={12} /> Pause</> : <><Play size={12} /> Resume</>}</button>
                    <button className={BUTTON} disabled={off || !detail} onClick={() => detail && onEdit(detail)} data-testid="autocron-owner-edit"><Pencil size={12} /> Edit</button>
                    <button className={BUTTON} disabled={off} onClick={remove} title="Delete" data-testid="autocron-owner-delete"><Trash2 size={12} /></button>
                </div>
            </div>
            {readOnly && <p className="mt-3 text-xs text-amber-300" data-testid="autocron-owner-readonly">{readOnly}</p>}
            {(whole?.problem ?? copy.problem) && <p className="mt-3 text-xs text-red-400">{whole?.problem ?? copy.problem}</p>}
            {(message ?? (readOnly ? null : problem)) && <p className="mt-3 text-xs text-amber-400" role="alert" data-testid="autocron-owner-message">{message ?? problem}</p>}

            <dl className="grid grid-cols-[minmax(76px,auto)_1fr] gap-x-4 gap-y-1.5 mt-4 text-xs">
                {rows.map(([name, value]) => (
                    <React.Fragment key={name}>
                        <dt className="text-gray-500 whitespace-nowrap">{name}</dt>
                        <dd className="text-gray-300 min-w-0 break-words">{value}</dd>
                    </React.Fragment>
                ))}
            </dl>

            <h3 className="mt-6 mb-2 text-[11px] uppercase tracking-wide text-gray-500">Runs</h3>
            {!detail ? (
                <p className="text-xs text-gray-500">{copy.lastRun ? <>Last: {formatWhen(copy.lastRun.at)} <RunStatus run={copy.lastRun} />{copy.lastRun.note ? ` · ${copy.lastRun.note}` : ''}</> : 'No runs yet.'}{!readOnly && !problem && ` Reading the rest from ${mac.name}…`}</p>
            ) : !detail.runs ? (
                <p className="text-xs text-amber-300">Its runs could not be read from {mac.name}.</p>
            ) : detail.runs.length === 0 ? (
                <p className="text-xs text-gray-600">No runs yet.</p>
            ) : (
                <div className="divide-y divide-white/5 border-t border-white/5 text-xs" data-testid="autocron-owner-runs">
                    {detail.runs.map((run) => (
                        <div key={run.id} className="py-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 min-w-0">
                                <span className="text-gray-400 whitespace-nowrap">{formatWhen(run.plannedAt)}</span>
                                <span className="whitespace-nowrap"><RunStatus run={run} /></span>
                                {runDetail(run) && <span className="text-gray-500 break-words">{runDetail(run)}</span>}
                            </div>
                            {run.sessionId && copy.mode !== 'attach' && (
                                <button className="inline-flex items-center gap-1 shrink-0 ml-auto whitespace-nowrap text-purple-300 hover:text-purple-200 disabled:opacity-40" disabled={off} onClick={() => void open(run.id)} data-testid="autocron-owner-open">
                                    <ExternalLink size={11} className="shrink-0" /> {busy === run.id ? 'Opening…' : run.closedAt !== undefined ? 'Resume' : 'Open session'}
                                </button>
                            )}
                        </div>
                    ))}
                </div>
            )}
        </div>
    )
}
