import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { CalendarClock, Play, Pause, Plus, Trash2, Pencil, ExternalLink, FolderOpen, MessageSquareText, PanelLeft, Repeat } from 'lucide-react'
import { botOfCron, changedCronWords, type CronInput, type CronRun, type CronSaveResult, type CronState, type CronView } from '../../../../shared/autocron'
import { aboutCron, CRON_SUMMARY_MAX } from '../../../../shared/cronSummary'
import { DEFAULT_MISSED, MissedPolicy, nextRun, parseCron, WITHIN_MINUTES_MAX } from '../../../../shared/cron'
import type { LoopProject } from '../../../../shared/types'
import { AutocronChat, useOpenSessionIds } from './AutocronChat'
import { jobMatches } from './jobSearch'
import { otherLayerOpen } from '../../utils/pageEscapeLayers'
import { hasPrimaryModifier } from '../../utils/platform'
import { useLoopPageActive } from './loopPageActive'
import type { LoopLayout } from './loopLayout'
import { NarrowListDrawer } from './NarrowListDrawer'
import { AutocronBotField } from './AutocronBotField'
import { AutocronOwnerBotField, ownerBotWords } from './AutocronOwnerBotField'
import { CronAgentCommand } from './CronAgentCommand'
import { ownerMacName, type OwnerCronChoices, type OwnerCronDetail, type OwnerMac } from '../../../../shared/sharedCrons'
import { Button, FindField, Input, ListRow } from '../ui'
import { OwnerCronDetailView, OwnerCronRow, OwnerMacFilter } from './OwnerCrons'
import { ownerCronKey, useSharedCrons } from '../../hooks/useSharedCrons'

/**
 * Loop tab › Autocron: jobs CLI Manager starts on a schedule — open a new agent session,
 * or type into a promoted /loop. Same jobs as the Control API `/v1/crons`.
 */

const FORM_LABELS = new Map(Object.entries({
    name: 'Name', summary: 'Summary', prompt: 'Prompt', schedule: 'When', agent: 'Agent', template: 'Template', cwd: 'Folder', loopProjectId: 'Loop', bot: 'Bot', ownerBot: 'Belongs to'
}))

const FORM_NEEDS = new Map([
    ['a "new" job needs agent (e.g. "claude") or template', 'A new session needs an agent, like claude, or a template'],
    ['a "new" job needs cwd (the folder to open the session in)', 'A new session needs a folder to open in'],
    ['an "attach" job needs loopProjectId (a project in the Loop Dashboard)', 'Pick the loop to type into'],
    ['a "bot" job needs bot (a bot\'s name: lowercase letters, digits and dashes)', 'Pick the bot to wake']
])

function inFormWords(error: string, macName: string): string {
    const fromMac = macName && error.startsWith(`${macName}: `) ? `${macName}: ` : ''
    const refusal = error.slice(fromMac.length)
    const needs = FORM_NEEDS.get(refusal)
    if (needs) return fromMac + needs
    const missing = /^cwd: there is no folder (.*) on this Mac$/s.exec(refusal)
    if (missing) return `Folder: there is no ${missing[1]} on ${macName || 'this Mac'}`
    const field = /^(\w+)(?=: | is required(?:$| \()| is limited to \d+ characters$)/.exec(refusal)?.[1] ?? ''
    const label = FORM_LABELS.get(field)
    return label ? fromMac + label + refusal.slice(field.length) : error
}

const PRESETS: Array<{ label: string; schedule: string }> = [
    { label: 'Every day 08:00', schedule: '0 8 * * *' },
    { label: 'Weekdays 09:00', schedule: '0 9 * * 1-5' },
    { label: 'Every hour', schedule: '0 * * * *' },
    { label: 'Every 30 minutes', schedule: '*/30 * * * *' },
    { label: 'Mondays 10:00', schedule: '0 10 * * 1' }
]


export const MISSED_LABELS: Record<MissedPolicy, string> = {
    once: 'Run once when back',
    skip: 'Skip to the next time',
    notify: 'Do not run — notify me'
}

function useCrons() {
    const [state, setState] = useState<CronState>({ crons: [], runs: [] })
    // read afresh each time the Loop tab comes to the front; nothing while it is behind
    const active = useLoopPageActive()
    useEffect(() => {
        if (!active) return
        let cancelled = false
        window.api.listCrons().then((r) => {
            if (!cancelled && r.success && r.data) setState(r.data)
        }).catch(() => {})
        const off = window.api.onCronState((s) => setState(s))
        return () => {
            cancelled = true
            off()
        }
    }, [active])
    return state
}

export function formatWhen(ms: number | null | undefined): string {
    if (!ms) return '—'
    const d = new Date(ms)
    const sameDay = d.toDateString() === new Date().toDateString()
    const time = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    return sameDay ? `Today ${time}` : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })} ${time}`
}

/** The grey line beside a run: how it was triggered, what was folded in, and the note — joined with « · ». */
export function runDetail(run: CronRun): string {
    return [
        run.trigger === 'manual' ? 'manual' : run.trigger === 'caught-up' ? `late, ran at ${formatWhen(run.at)}` : '',
        run.missedCount > 0 ? `${run.missedCount} earlier folded in` : '',
        run.note ?? '',
        run.closedAt === undefined ? '' : run.status === 'failed'
            ? `closed, ${formatWhen(run.closedAt)} — Resume reopens the failed conversation`
            : `closed when done, ${formatWhen(run.closedAt)} — Resume opens the conversation again`
    ].filter(Boolean).join(' · ')
}

export function RunStatus({ run }: { run: { status: string; trigger: string } | null }) {
    if (!run) return <span className="text-gray-600">never ran</span>
    const color = run.status === 'started' ? 'text-ds-success' : run.status === 'missed' ? 'text-ds-warning' : 'text-ds-danger'
    const label = run.status === 'started' ? (run.trigger === 'caught-up' ? 'caught up' : 'ran') : run.status
    return <span className={color}>{label}</span>
}

// -------------------------------------------------------
// Edit form
// -------------------------------------------------------

/** A new job's first values — the bot screen's «New job that wakes it» starts as a bot job for that bot. */
export interface CronFormDefaults {
    name?: string
    mode?: 'new' | 'attach' | 'bot'
    bot?: string
    task?: 'prompt' | 'tidy'
    prompt?: string
}

interface FormProps {
    initial?: CronView
    defaults?: CronFormDefaults
    loopProjects: LoopProject[]
    onCancel: () => void
    /** `runNow`: the person chose «Save & run now» — the detail view runs the job once. `macId`: it was saved on that Mac. */
    onSaved: (cron: CronView, runNow: boolean, there?: { macId: string; detail: OwnerCronDetail; problem?: string }) => void
    /** Macs a new job can be made on, besides this one. */
    macs?: OwnerMac[]
    /** The job lives on this other Mac (or is to be made there): it is saved there, its folders and bots are that Mac's. */
    owner?: { mac: Pick<OwnerMac, 'id' | 'name' | 'displayName'>; rev?: string }
}

const asIs = (line: string): string => line

/** CronStore's own words for a job that is not there. */
const NO_SUCH_JOB = 'no such job'

export function CronForm({ initial: asked, defaults, loopProjects: ownLoops, onCancel, onSaved, macs = [], owner }: FormProps) {
    // the job the form was opened on, also when it leaves the list meanwhile: Save must not make it anew
    const [initial] = useState(asked)
    const [macId, setMacId] = useState<string | null>(owner?.mac.id ?? null)
    const mac = macs.find((entry) => entry.id === macId) ?? owner?.mac ?? null
    // the Mac picked as it was last listed: gone from the list, its folders and bots are still the ones to pick from, not this Mac's
    const lastListed = useRef(mac)
    if (mac) lastListed.current = mac
    const picked = macId ? lastListed.current : null
    const pickedName = picked ? ownerMacName(picked) : ''
    const [read, setThere] = useState<{ macId: string; choices: OwnerCronChoices } | null>(null)
    // another Mac's choices are never this one's, not even for one render
    const there = read && read.macId === macId ? read.choices : null
    const [rev, setRev] = useState(owner?.rev)
    const [base, setBase] = useState(initial)
    // cancelled or replaced while its Mac was asked: the answer is not about what is on screen any more
    const closed = useRef(false)
    useEffect(() => {
        closed.current = false
        return () => {
            closed.current = true
        }
    }, [])
    const loopProjects: Array<Pick<LoopProject, 'id' | 'name'>> = macId ? there?.loops ?? [] : ownLoops
    const [name, setName] = useState(initial?.name ?? defaults?.name ?? '')
    const [summary, setSummary] = useState(initial?.summary ?? '')
    /** A save that carried the summary may have gone through, and what the job says now was not read since. */
    const [summaryUnread, setSummaryUnread] = useState(false)
    const [mode, setMode] = useState(initial?.mode ?? defaults?.mode ?? 'new')
    const [agentKind, setAgentKind] = useState<'command' | 'template'>(initial?.template ? 'template' : 'command')
    const [agent, setAgent] = useState(initial?.agent ?? 'claude')
    const [template, setTemplate] = useState(initial?.template ?? '')
    const [cwd, setCwd] = useState(initial?.cwd ?? '')
    const [loopProjectId, setLoopProjectId] = useState(initial?.loopProjectId ?? loopProjects[0]?.id ?? '')
    const [bot, setBot] = useState(initial?.bot ?? defaults?.bot ?? '')
    // a bot job turned into another kind stays with the bot it woke, unless the person picks otherwise
    const [ownerBot, setOwnerBot] = useState((initial ? botOfCron(initial) : defaults?.bot) ?? '')
    const [ownerBotWhenOpened] = useState((initial?.mode !== 'bot' && initial?.ownerBot) || '')
    const [task, setTask] = useState<'prompt' | 'tidy'>(initial ? (initial.task === 'tidy' ? 'tidy' : 'prompt') : defaults?.task ?? 'prompt')
    const [prompt, setPrompt] = useState(initial?.prompt ?? defaults?.prompt ?? '')
    const [schedule, setSchedule] = useState(initial?.schedule ?? '0 8 * * *')
    const [policy, setPolicy] = useState<MissedPolicy>(initial?.missed.policy ?? DEFAULT_MISSED.policy)
    const [withinHours, setWithinHours] = useState(String((initial?.missed.withinMinutes ?? DEFAULT_MISSED.withinMinutes) / 60))
    const [error, setError] = useState<string | null>(null)
    const [saving, setSaving] = useState(false)

    // the folders, bots and loops to choose from are those of the Mac the job is made on
    useEffect(() => {
        setThere(null)
        if (!macId) return undefined
        let alive = true
        void window.api.getOwnerCronChoices(macId).then((answer) => {
            if (!alive) return
            if (answer.ok) setThere({ macId, choices: answer.value })
            else setError(answer.message)
        })
        return () => {
            alive = false
        }
    }, [macId])
    const firstLoop = loopProjects[0]?.id
    const chooseMac = (id: string | null) => {
        setMacId(id)
        setCwd('')
        setBot('')
        setOwnerBot('')
        setLoopProjectId(id ? '' : ownLoops[0]?.id ?? '')
    }
    useEffect(() => {
        if (!loopProjectId && firstLoop) setLoopProjectId(firstLoop)
    }, [firstLoop, loopProjectId])

    const preview = useMemo(() => {
        const parsed = parseCron(schedule)
        if (!parsed.ok) return { ok: false, text: parsed.message }
        return { ok: true, text: `Next: ${formatWhen(nextRun(parsed.schedule, Date.now()))}` }
    }, [schedule])

    // The box asks in hours; the server's own message speaks minutes and field names (QA 12-03 04340d89)
    // The box only shows (and only counts) with «once»: for skip / notify what is left in it is not sent.
    const typedMinutes = Math.round(Number(withinHours) * 60)
    const withinProblem = policy === 'once' && (!withinHours.trim() || !Number.isFinite(typedMinutes) || typedMinutes < 1 || typedMinutes > WITHIN_MINUTES_MAX)
        ? `"If within" must be between 1 and ${WITHIN_MINUTES_MAX / 60} hours.`
        : undefined
    const input: CronInput = {
        name,
        mode,
        schedule,
        ...(mode === 'bot' && task === 'tidy' ? {} : { prompt }),
        missed: { policy, withinMinutes: policy === 'once' ? typedMinutes : (initial?.missed.withinMinutes ?? DEFAULT_MISSED.withinMinutes) },
        ...(mode === 'new'
            ? { cwd, ...(agentKind === 'template' ? { template, agent: '' } : { agent, template: '' }) }
            : mode === 'attach' ? { loopProjectId } : { bot, task }),
        // sent only when changed here: the job's digest does not cover these, so an untouched one must not go over another's
        ...(summaryUnread || summary.trim() !== (base?.summary ?? '') ? { summary: summary.trim() || null } : {}),
        ...(mode !== 'bot' && ownerBot !== ownerBotWhenOpened ? { ownerBot: ownerBot || null } : {})
    }

    const summaryNow = useRef(summary)
    summaryNow.current = summary
    /** The job as it is by now, and words for the form. A summary that still says what was last read was not changed here: the one there is shown. */
    const readAgain = (now: CronView): string => {
        setBase(now)
        setSummaryUnread(false)
        const [seen, there] = [base?.summary ?? '', now.summary ?? '']
        if (there === seen || summary.trim() !== seen || summaryNow.current !== summary) return ''
        setSummary(there)
        return ' Its summary is now the one in the form.'
    }

    const save = async (runNow: boolean) => {
        setError(null)
        if (withinProblem) {
            setError(withinProblem)
            return
        }
        // picked, and gone from the list since: what is in the form is about that Mac, never made on this one
        if (macId && !mac) {
            setError('The Mac picked is not listed any more — nothing was saved. Pick where the job runs.')
            return
        }
        setSaving(true)
        if (mac) {
            const seen = base && 'summary' in input ? { summarySeen: base.summary ?? null } : {}
            const answer = await window.api.saveOwnerCron(mac.id, initial?.id ?? null, { ...input, ...seen }, rev)
            if (closed.current) return
            if (!answer.ok) {
                const now = answer.changed && initial ? await window.api.getOwnerCron(mac.id, initial.id) : null
                if (closed.current) return
                setSaving(false)
                if (!now?.ok || !base) {
                    if ('summary' in input && (answer.changed || answer.unknown)) setSummaryUnread(true)
                    return setError(answer.message)
                }
                setRev(now.value.rev)
                const shown = readAgain(now.value.cron)
                return setError(`On ${pickedName}, ${changedCronWords(base, now.value.cron)} meanwhile. Save again to put yours over it, or Cancel to look at it.${shown}`)
            }
            // run as it was saved, now — not whenever its row is next looked at
            const ran = runNow ? await window.api.actOnOwnerCron(mac.id, answer.value.cron.id, 'run', answer.value.rev) : null
            if (closed.current) return
            setSaving(false)
            onSaved(answer.value.cron, runNow, { macId: mac.id, detail: answer.value, ...(ran && !ran.ok ? { problem: `Saved. Run now: ${ran.message}` } : {}) })
            return
        }
        if ('summary' in input) setSummaryUnread(true)
        const result: CronSaveResult = initial ? await window.api.updateCron(initial.id, input, base) : await window.api.createCron(input)
        setSaving(false)
        if (result.changed && base) {
            const shown = readAgain(result.changed)
            return setError(`Meanwhile, ${changedCronWords(base, result.changed)}. Save again to put yours over it, or Cancel to look at it.${shown}`)
        }
        // nothing runs unless the save went through — a bad form keeps its error and stays open
        if (result.success && result.data) onSaved(result.data, runNow)
        else setError(result.error === NO_SUCH_JOB ? 'This job was deleted meanwhile — nothing was saved.' : result.error ?? 'Could not save')
    }

    const label = 'block text-ds-meta uppercase tracking-wide text-ds-ink-2 mb-1'
    const box = 'bg-white/5 border border-white/10 rounded px-2 py-1.5 text-sm text-gray-200 focus:outline-none focus:border-purple-400/60'
    const field = `w-full ${box}`

    return (
        <div className="flex-1 min-w-0 overflow-y-auto p-5" data-testid="autocron-form">
            <h2 className="text-sm font-semibold text-gray-200 mb-4">{initial ? 'Edit job' : 'New job'}{owner ? ` on ${pickedName}` : ''}</h2>
            {/* what Save said goes once a person changes a field (6cb4e8d5) — not when the first loop or bot is filled in by itself */}
            <div className="grid gap-4 max-w-xl" onChange={() => setError(null)}>
                {!owner && !initial && (macs.length > 0 || macId) && (
                    <div>
                        <span className={label}>On which Mac</span>
                        <select className={field} value={macId ?? ''} onChange={(e) => chooseMac(e.target.value || null)} data-testid="autocron-mac">
                            <option value="">This Mac</option>
                            {macId && !mac && <option value={macId}>A Mac that is not listed any more</option>}
                            {macs.map((entry) => (
                                <option key={entry.id} value={entry.id} disabled={!entry.reachable || entry.older}>{ownerMacName(entry)}{!entry.reachable ? ' — can\'t be reached' : entry.older ? ' — runs an older CLI Manager' : ''}</option>
                            ))}
                        </select>
                        {mac && <p className="mt-1 text-ds-meta text-gray-500">It runs on {pickedName} only, in a folder there — not while {pickedName} is off.</p>}
                    </div>
                )}
                <div>
                    <span className={label}>Name</span>
                    <input className={field} value={name} onChange={(e) => setName(e.target.value)} placeholder="Morning plan" data-testid="autocron-name" />
                </div>
                <div>
                    <span className={label}>Summary</span>
                    <Input className="!h-auto py-1.5 text-sm" value={summary} maxLength={CRON_SUMMARY_MAX} aria-label="Summary" onChange={(e) => setSummary(e.target.value)} placeholder={aboutCron({ mode, agent, prompt, ...(mode === 'bot' && task === 'tidy' ? { task } : {}), ...(agentKind === 'template' && template ? { template } : {}) }, asIs) || 'What this job does, in one line'} data-testid="autocron-summary" />
                </div>

                <div>
                    <span className={label}>What runs</span>
                    <div className="flex flex-wrap gap-2">
                        {(['new', 'attach', 'bot'] as const).map((m) => (
                            <Button
                                key={m}
                                type="button"
                                onClick={() => {
                                    setError(null)
                                    setMode(m)
                                }}
                                aria-pressed={mode === m}
                                className={mode === m ? 'bg-ds-selected' : undefined}
                                data-testid={`autocron-mode-${m}`}
                            >
                                {m === 'new' ? 'New session each time' : m === 'attach' ? 'Type into a loop' : 'Wake a bot'}
                            </Button>
                        ))}
                    </div>
                </div>

                {mode === 'new' ? (
                    <>
                        <div>
                            <span className={label}>Agent</span>
                            <div className="flex flex-wrap gap-2">
                                <select className={`${box} w-36 shrink-0`} value={agentKind} onChange={(e) => setAgentKind(e.target.value as 'command' | 'template')}>
                                    <option value="command">Command</option>
                                    <option value="template">Template</option>
                                </select>
                                {agentKind === 'command' ? (
                                    <input className={`${box} flex-1 min-w-[140px]`} value={agent} onChange={(e) => setAgent(e.target.value)} placeholder="claude" list="autocron-agents" data-testid="autocron-agent" />
                                ) : (
                                    <input className={`${box} flex-1 min-w-[140px]`} value={template} onChange={(e) => setTemplate(e.target.value)} placeholder="Template name" />
                                )}
                                <datalist id="autocron-agents">
                                    <option value="claude" />
                                    <option value="codex" />
                                </datalist>
                            </div>
                        </div>
                        <div>
                            <span className={label}>Folder</span>
                            <div className="flex gap-2">
                                <input className={field} value={cwd} onChange={(e) => setCwd(e.target.value)} placeholder="/Users/you/project" data-testid="autocron-cwd" />
                                {picked && (
                                    <select
                                        aria-label={`Folders on ${pickedName}`}
                                        className={`${box} w-40 shrink-0`}
                                        value={there?.folders.some((entry) => entry.path === cwd) ? cwd : ''}
                                        onChange={(e) => e.target.value && setCwd(e.target.value)}
                                        data-testid="autocron-folders"
                                    >
                                        <option value="">{there ? `Folders on ${pickedName}…` : 'Reading…'}</option>
                                        {there?.folders.map((entry) => <option key={entry.path} value={entry.path} title={entry.path}>{entry.name}</option>)}
                                    </select>
                                )}
                                {!picked && <Button
                                    type="button"
                                    iconOnly aria-label="Choose folder"
                                    title="Choose folder"
                                    className="!h-auto"
                                    onClick={async () => {
                                        const dir = await window.api.selectDirectory()
                                        if (!dir) return
                                        setError(null)
                                        setCwd(dir)
                                    }}
                                >
                                    <FolderOpen size={14} />
                                </Button>}
                            </div>
                        </div>
                    </>
                ) : mode === 'bot' ? (
                    <AutocronBotField value={bot} onChange={setBot} task={task} onTask={setTask} label={label} field={field} elsewhere={picked ? there?.bots ?? null : undefined} unread={picked && there && !there.bots ? `${pickedName} did not say which bots it has.` : undefined} />
                ) : (
                    <div>
                        <span className={label}>Loop</span>
                        {picked && there && !there.loops ? (
                            <p className="text-xs text-ds-warning">{pickedName} did not say which loops it has.</p>
                        ) : loopProjects.length === 0 ? (
                            <p className="text-xs text-gray-500">No loop projects yet — promote a workspace to Loop first.</p>
                        ) : (
                            <select className={field} value={loopProjectId} onChange={(e) => setLoopProjectId(e.target.value)} data-testid="autocron-loop">
                                {loopProjectId && !loopProjects.some((p) => p.id === loopProjectId) && <option value={loopProjectId}>Removed loop — pick another</option>}
                                {loopProjects.map((p) => (
                                    <option key={p.id} value={p.id}>{p.name}</option>
                                ))}
                            </select>
                        )}
                    </div>
                )}

                {mode !== 'bot' && <AutocronOwnerBotField value={ownerBot} onChange={setOwnerBot} label={label} field={field} elsewhere={picked ? { name: pickedName, bots: there ? there.bots : undefined } : undefined} />}

                {!(mode === 'bot' && task === 'tidy') && (
                    <div>
                        <span className={label}>Prompt</span>
                        <textarea className={`${field} h-24 font-mono`} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="/content-plan work next" data-testid="autocron-prompt" />
                    </div>
                )}

                <div>
                    <span className={label}>When</span>
                    <div className="flex flex-wrap gap-2">
                        <select className={`${box} w-44 shrink-0`} value={PRESETS.find((p) => p.schedule === schedule)?.schedule ?? ''} onChange={(e) => e.target.value && setSchedule(e.target.value)}>
                            <option value="">Custom</option>
                            {PRESETS.map((p) => (
                                <option key={p.schedule} value={p.schedule}>{p.label}</option>
                            ))}
                        </select>
                        <input className={`${box} flex-1 min-w-[140px] font-mono`} value={schedule} onChange={(e) => setSchedule(e.target.value)} data-testid="autocron-schedule" />
                    </div>
                    <p className={`text-xs mt-1 ${preview.ok ? 'text-gray-500' : 'text-ds-danger'}`} data-testid="autocron-schedule-preview">{preview.text}</p>
                </div>

                <div>
                    <span className={label}>If it could not run on time (Mac off, asleep, app closed)</span>
                    <div className="flex flex-wrap gap-2 items-center">
                        <select className={`${box} flex-1 min-w-[180px]`} value={policy} onChange={(e) => setPolicy(e.target.value as MissedPolicy)} data-testid="autocron-missed">
                            {(Object.keys(MISSED_LABELS) as MissedPolicy[]).map((p) => (
                                <option key={p} value={p}>{MISSED_LABELS[p]}</option>
                            ))}
                        </select>
                        {policy === 'once' && (
                            <span className="inline-flex items-center gap-2 shrink-0">
                                <span className="text-xs text-gray-500 whitespace-nowrap">if within</span>
                                <input className={`${box} w-16 shrink-0`} type="number" min={1} max={WITHIN_MINUTES_MAX / 60} value={withinHours} onChange={(e) => setWithinHours(e.target.value)} />
                                <span className="text-xs text-gray-500">h</span>
                            </span>
                        )}
                    </div>
                </div>

                {error && <p className="text-xs text-ds-danger" data-testid="autocron-error">{inFormWords(error, pickedName)}</p>}
                <div className="flex flex-wrap gap-2">
                    {/* A new job is saved and run once by default, so the person sees it work before
                        the first scheduled time. Editing is not a reason to run again — Save only. */}
                    {!initial && (
                        <Button type="button" disabled={saving} onClick={() => save(true)} variant="primary" data-testid="autocron-save-run">
                            {saving ? 'Saving…' : 'Save & run now'}
                        </Button>
                    )}
                    {/* the second press of a double click, or a key held down, is no answer to «Save again» */}
                    <Button
                        type="button"
                        disabled={saving}
                        onClick={(e) => (e.detail < 2 ? save(false) : undefined)}
                        onKeyDown={(e) => { if (e.repeat) e.preventDefault() }}
                        variant={initial ? 'primary' : 'default'}
                        data-testid="autocron-save"
                    >
                        {saving && initial ? 'Saving…' : 'Save'}
                    </Button>
                    <Button type="button" onClick={onCancel}>Cancel</Button>
                </div>
            </div>
            {!initial && !macId && <CronAgentCommand input={input} problem={preview.ok ? withinProblem : 'The schedule is not a cron expression.'} />}
        </div>
    )
}

// -------------------------------------------------------
// Detail: one job and its runs
// -------------------------------------------------------

interface DetailProps {
    cron: CronView
    runs: CronRun[]
    onEdit: () => void
    /** the job was just made with «Save & run now»: run it once as soon as the detail shows */
    runOnOpen: boolean
    onRanOnOpen: () => void
    /** an attach job's loop: talking to it happens in the Loops tab's terminal */
    onShowLoop: (loopProjectId: string) => void
}

/** The run «Chat» opens on by default: the newest one whose session is still open (any, before the first read), a failed one resumed included. */
export function newestSessionRun(runs: CronRun[], openSessionIds: Set<string> | null): CronRun | undefined {
    return runs.find((run) => (run.status === 'started' || run.conversation) && run.sessionId && (!openSessionIds || openSessionIds.has(run.sessionId)))
}

function CronDetail({ cron, runs, onEdit, runOnOpen, onRanOnOpen, onShowLoop }: DetailProps) {
    const [busy, setBusy] = useState(false)
    const [message, setMessage] = useState<string | null>(null)
    const [view, setView] = useState<'details' | 'chat'>('details')
    // null = follow the newest run with a session; a run's «Talk here» pins one
    const [chatSessionId, setChatSessionId] = useState<string | null>(null)

    const runNow = useCallback(async () => {
        setBusy(true)
        setMessage(null)
        const r = await window.api.runCron(cron.id)
        setBusy(false)
        if (!r.success) setMessage(r.error ?? 'Could not run')
    }, [cron.id])

    // a ref, not only the parent's flag: React may run this effect twice for one mount (StrictMode),
    // and a second Run now would open a second session
    const ranOnOpen = useRef(false)
    useEffect(() => {
        if (!runOnOpen || ranOnOpen.current) return
        ranOnOpen.current = true
        onRanOnOpen()
        void runNow()
    }, [runOnOpen, onRanOnOpen, runNow])

    const talkHere = (sessionId: string) => {
        setChatSessionId(sessionId)
        setView('chat')
    }
    const toggle = () => window.api.updateCron(cron.id, { enabled: !cron.enabled })
    const remove = async () => {
        if (window.confirm(`Delete "${cron.name}" and its run history?`)) await window.api.removeCron(cron.id)
    }
    const open = async (sessionId: string, terminal?: { command?: string }) => {
        const r = await window.api.openCronSession(sessionId, terminal)
        if (!r.success) setMessage(r.error ?? 'Could not open that session.')
        else if (!r.data) setMessage('That session is closed.')
    }

    // a pinned run («Talk here») stays even when its session closed — that run's notice says so
    const openSessionIds = useOpenSessionIds()
    const chatSession = chatSessionId ?? newestSessionRun(runs, openSessionIds)?.sessionId ?? null
    const tabClass = (active: boolean) => `px-2 py-0.5 rounded text-xs ${active ? 'bg-white/10 text-gray-200' : 'text-gray-500 hover:text-gray-300'}`

    const what = cron.mode === 'new'
        ? `New ${cron.template ? `"${cron.template}"` : cron.agent} session in ${cron.cwd}`
        : cron.mode === 'bot' ? (cron.task === 'tidy' ? `Tidies the memory of the bot "${cron.bot}"` : `Wakes the bot "${cron.bot}"`) : 'Types into a loop'

    // the job's name, buttons, problem line and the Details · Chat switch — shown above either view
    const header = (
        <div>
            {/* wraps: the Loop tab beside an open sidebar can be ~320–600px wide (fb-1204 · fb-1205b bae0d852) */}
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <div className="min-w-0 max-w-full">
                    <h2 className="text-ds-detail-title font-semibold text-ds-ink truncate">{cron.name}</h2>
                    {cron.summary && <p className="text-ds-control text-ds-ink mt-0.5 break-words" data-testid="autocron-about">{cron.about}</p>}
                    <p className="text-ds-control text-ds-ink-2 mt-0.5 truncate">{what}</p>
                </div>
                <div className="flex flex-wrap gap-2 max-w-full">
                    <Button disabled={busy} onClick={runNow} data-testid="autocron-run-now"><Play size={14} /> {busy ? 'Starting…' : 'Run now'}</Button>
                    <Button onClick={toggle} data-testid="autocron-toggle">{cron.enabled ? <><Pause size={14} /> Pause</> : <><Play size={14} /> Resume</>}</Button>
                    <Button onClick={onEdit}><Pencil size={14} /> Edit</Button>
                    <Button iconOnly variant="danger" aria-label="Delete" onClick={remove} title="Delete"><Trash2 size={14} /></Button>
                </div>
            </div>

            {cron.problem && <p className="mt-3 text-xs text-ds-danger" data-testid="autocron-problem">{cron.problem}</p>}
            {message && <p className="mt-3 text-xs text-ds-warning">{message}</p>}

            {/* An attach job types into a loop; that loop's terminal in the Loops tab is where to talk. */}
            {cron.mode === 'new' && (
                <div className="flex gap-1 mt-4" role="tablist">
                    <button role="tab" aria-selected={view === 'details'} className={tabClass(view === 'details')} onClick={() => setView('details')} data-testid="autocron-view-details">Details</button>
                    <button role="tab" aria-selected={view === 'chat'} className={tabClass(view === 'chat')} onClick={() => setView('chat')} data-testid="autocron-view-chat">
                        <span className="inline-flex items-center gap-1"><MessageSquareText size={11} /> Chat</span>
                    </button>
                </div>
            )}
            {cron.mode === 'attach' && cron.loopProjectId && (
                <button className="mt-4 inline-flex items-center gap-1 text-xs text-purple-300 hover:text-purple-200" onClick={() => onShowLoop(cron.loopProjectId!)} data-testid="autocron-show-loop">
                    <Repeat size={11} /> Talk in the loop&apos;s terminal
                </button>
            )}
        </div>
    )

    if (view === 'chat' && cron.mode === 'new') {
        return (
            <div className="flex flex-col flex-1 min-h-0 min-w-0" data-testid="autocron-detail">
                <div className="p-4 pb-3 shrink-0">{header}</div>
                <AutocronChat sessionId={chatSession} onOpenInMain={(id, terminal) => void open(id, terminal)} />
            </div>
        )
    }

    return (
        <div className="flex-1 min-w-0 overflow-y-auto p-4" data-testid="autocron-detail">
            {header}

            <dl className="grid grid-cols-[minmax(76px,auto)_1fr] gap-x-4 gap-y-1.5 mt-4 text-xs">
                <dt className="text-gray-500 whitespace-nowrap">Schedule</dt><dd className="text-gray-300 font-mono min-w-0 break-words">{cron.schedule}</dd>
                <dt className="text-gray-500 whitespace-nowrap">Next run</dt><dd className="text-gray-300 min-w-0 break-words" data-testid="autocron-next">{!cron.enabled ? 'paused' : cron.apiOff ? 'waits for the Control API' : formatWhen(cron.nextRunAt)}</dd>
                <dt className="text-gray-500 whitespace-nowrap">If missed</dt><dd className="text-gray-300 min-w-0 break-words">{MISSED_LABELS[cron.missed.policy]}{cron.missed.policy === 'once' ? ` (within ${cron.missed.withinMinutes / 60} h)` : ''}</dd>
                {cron.mode !== 'bot' && cron.ownerBot && (
                    <><dt className="text-gray-500 whitespace-nowrap">Belongs to</dt><dd className={`min-w-0 break-words ${cron.ownerBotMissing ? 'text-ds-warning' : 'text-gray-300'}`} data-testid="autocron-owner-bot-line">{ownerBotWords(cron.ownerBot, cron.ownerBotMissing)}</dd></>
                )}
                <dt className="text-gray-500 whitespace-nowrap">Made by</dt>
                <dd className="text-gray-300 min-w-0 break-words" data-testid="autocron-made-by">
                    {cron.createdBy === 'app' ? 'This app' : `Control API client "${cron.createdBy}" — runs only while the API is on`}
                </dd>
                <dt className="text-gray-500 whitespace-nowrap">Prompt</dt><dd className="text-gray-300 font-mono min-w-0 whitespace-pre-wrap break-words">{cron.task === 'tidy' ? 'Tidy memory — the tidy-up request' : cron.prompt}</dd>
            </dl>

            <h3 className="mt-6 mb-2 text-ds-meta uppercase tracking-wide text-ds-ink-2">Runs</h3>
            {runs.length === 0 ? (
                <p className="text-xs text-gray-600">No runs yet.</p>
            ) : (
                <div className="divide-y divide-white/5 border-t border-white/5 text-xs" data-testid="autocron-runs">
                    {runs.map((run) => {
                        const detail = runDetail(run)
                        return (
                            <div key={run.id} className="py-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
                                <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 min-w-0">
                                    <span className="text-gray-400 whitespace-nowrap">{formatWhen(run.plannedAt)}</span>
                                    <span className="whitespace-nowrap"><RunStatus run={run} /></span>
                                    {detail && <span className="text-gray-500 break-words">{detail}</span>}
                                </div>
                                {run.sessionId && (
                                    <span className="inline-flex items-center gap-3 shrink-0 ml-auto">
                                        {cron.mode === 'new' && (
                                            <button className="inline-flex items-center gap-1 whitespace-nowrap text-purple-300 hover:text-purple-200" onClick={() => talkHere(run.sessionId!)} data-testid="autocron-talk-here">
                                                <MessageSquareText size={11} className="shrink-0" /> Talk here
                                            </button>
                                        )}
                                        <button className="inline-flex items-center gap-1 whitespace-nowrap text-purple-300 hover:text-purple-200" onClick={() => open(run.sessionId!)} data-testid="autocron-open-session">
                                            <ExternalLink size={11} className="shrink-0" /> {run.closedAt !== undefined ? 'Resume' : 'Open session'}
                                        </button>
                                    </span>
                                )}
                            </div>
                        )
                    })}
                </div>
            )}
        </div>
    )
}

// -------------------------------------------------------
// Panel
// -------------------------------------------------------

const SEARCH_THRESHOLD = 8

export function AutocronPanel({ layout, loopProjects, onShowLoop, requestedJob }: { requestedJob?: { key: string } | null; layout: LoopLayout; loopProjects: LoopProject[]; onShowLoop: (loopProjectId: string) => void }) {
    const active = useLoopPageActive()
    const inFront = useRef(active)
    inFront.current = active
    const { crons, runs } = useCrons()
    const others = useSharedCrons(active)
    // null: every Mac · 'this': this one
    const [pickedMac, setOnMac] = useState<string | null>(null)
    // a Mac that left the list takes its filter along
    const onMac = pickedMac === 'this' ? (others.macs.length > 0 ? 'this' : null) : others.macs.some((mac) => mac.id === pickedMac) ? pickedMac : null
    const olderMac = others.macs.find((mac) => mac.id === onMac && mac.older)
    const root = useRef<HTMLDivElement>(null)
    const find = useRef<HTMLInputElement>(null)
    const [query, setQuery] = useState('')
    const [here, setHere] = useState('')
    const total = crons.length + others.crons.length
    const searchable = total > SEARCH_THRESHOLD
    const words = searchable ? query.trim() : ''
    useEffect(() => {
        if (!active || !searchable) return
        let cancelled = false
        window.api.getResourceMacs().then(({ here }) => {
            if (!cancelled) setHere(here)
        }).catch(() => undefined)
        return () => { cancelled = true }
    }, [active, searchable])
    const ownShown = onMac === null || onMac === 'this'
        ? crons.filter(c => !words || jobMatches(words, c.name, c.prompt, botOfCron(c), `This Mac ${here}`, c.about)) : []
    const othersShown = others.crons.filter(({ mac, copy }) => (onMac === null || mac.id === onMac)
        && (!words || jobMatches(words, copy.name, copy.prompt, copy.mode === 'bot' ? copy.runs : copy.ownerBot, ownerMacName(mac), copy.about)))
    const shown = ownShown.length + othersShown.length
    const [selectedId, setSelectedId] = useState<string | null>(null)
    const [editing, setEditing] = useState<'new' | string | null>(null)
    const [editingThere, setEditingThere] = useState<{ cron: CronView; rev: string; mac: OwnerMac } | null>(null)
    // the job «Save & run now» just made — its detail runs it once, then clears this
    const [runOnOpenId, setRunOnOpenId] = useState<string | null>(null)
    // a job just made on another Mac: picked before its row is here
    const [awaitedId, setAwaitedId] = useState<string | null>(null)
    const [listDrawerOpen, setListDrawerOpen] = useState(false)
    const listToggleRef = useRef<HTMLButtonElement>(null)
    const clearRunOnOpen = useCallback(() => setRunOnOpenId(null), [])
    const closeListDrawer = useCallback((restoreFocus: boolean) => {
        setListDrawerOpen(false)
        if (restoreFocus) {
            window.requestAnimationFrame(() => listToggleRef.current?.focus())
        }
    }, [])

    useEffect(() => {
        if (selectedId && selectedId !== awaitedId && !crons.some((c) => c.id === selectedId) && !others.crons.some((c) => c.key === selectedId)) setSelectedId(null)
        if (!selectedId && editing === null) setSelectedId(crons[0]?.id ?? others.crons[0]?.key ?? null)
        if (awaitedId && (others.crons.some(c => c.key === awaitedId) || crons.some(c => c.id === awaitedId))) {
            setAwaitedId(null)
            setRequestedKey(null)
        }
    }, [crons, others.crons, selectedId, editing, awaitedId])

    useEffect(() => {
        if (layout.mode !== 'collapsed' || !active) setListDrawerOpen(false)
    }, [layout.mode, active])

    // the job as its Mac took it: shown (and acted on) until it is read again
    const [savedThere, setSavedThere] = useState<{ key: string; detail: OwnerCronDetail; problem?: string } | null>(null)
    const selected = crons.find((c) => c.id === selectedId) ?? null
    const selectedThere = others.crons.find((c) => c.key === selectedId) ?? null
    const pick = (id: string) => {
        setSelectedId(id)
        setSavedThere(null)
        setEditing(null)
        if (collapsed) closeListDrawer(true)
    }
    const handled = useRef<typeof requestedJob>(null)
    const [requestedKey, setRequestedKey] = useState<string | null>(null)
    const [detailVersion, setDetailVersion] = useState(0)
    useEffect(() => {
        if (!active || !requestedJob || handled.current === requestedJob) return
        handled.current = requestedJob
        if (editing !== null && !window.confirm('Discard the open job form to see all runs?')) return
        setEditing(null)
        setOnMac(null)
        setQuery('')
        setSavedThere(null)
        setListDrawerOpen(false)
        setRequestedKey(requestedJob.key)
        setAwaitedId(requestedJob.key)
        setSelectedId(requestedJob.key)
        setDetailVersion(version => version + 1)
    }, [requestedJob, active, editing])

    const runsFor = useCallback((id: string) => runs.filter((r) => r.cronId === id), [runs])
    const collapsed = layout.mode === 'collapsed'

    useEffect(() => {
        if (!active || !searchable) return
        let frame = 0
        const onKeyDown = (event: KeyboardEvent): void => {
            if (event.defaultPrevented || event.isComposing || !hasPrimaryModifier(event) || event.shiftKey || event.altKey || event.code !== 'KeyF') return
            const page = root.current?.closest<HTMLElement>('[data-loop-page]') ?? root.current
            const target = event.target as Node | null
            if (!page || (target && target !== document.body && !page.contains(target)) || otherLayerOpen(page)) return
            event.preventDefault()
            event.stopPropagation()
            if (collapsed) setListDrawerOpen(true)
            frame = window.requestAnimationFrame(() => {
                find.current?.focus()
                find.current?.select()
            })
        }
        window.addEventListener('keydown', onKeyDown)
        return () => {
            window.cancelAnimationFrame(frame)
            window.removeEventListener('keydown', onKeyDown)
        }
    }, [active, searchable, collapsed])

    const jobsList = (
        <>
            <div className="flex items-center justify-between px-3 py-2 border-b border-white/5 shrink-0">
                <span className="text-ds-meta uppercase tracking-wide text-ds-ink-2">Jobs</span>
                <Button
                    onClick={() => {
                        setEditing('new')
                        closeListDrawer(false)
                    }}
                    data-testid={collapsed ? undefined : 'autocron-new'}
                >
                    <Plus size={14} /> New
                </Button>
            </div>
            {(searchable || others.macs.length > 0) && (
                <div className={`flex gap-2 px-3 py-2 border-b border-ds-line shrink-0 ${layout.mode === 'wide' ? '' : 'flex-col'}`}>
                    {searchable && (
                        <div className={layout.mode === 'wide' && others.macs.length > 0 ? 'w-[152px] shrink-0' : 'w-full'}>
                            <FindField ref={find} label="Find jobs" shortcut value={query} onChange={setQuery} matches={shown} total={total} />
                        </div>
                    )}
                    {others.macs.length > 0 && <OwnerMacFilter macs={others.macs} value={onMac} onChange={setOnMac} />}
                </div>
            )}
            <div className="flex-1 overflow-y-auto">
                {shown === 0 && <p className="px-3 py-4 text-xs text-gray-400 break-words">{words ? `No job matches “${words}”` : olderMac ? `${ownerMacName(olderMac)} runs an older CLI Manager — its jobs show here once it is updated.` : 'No jobs yet.'}</p>}
                {ownShown.map((c) => (
                    <ListRow
                        key={c.id}
                        onClick={() => pick(c.id)}
                        selected={c.id === selectedId && editing === null}
                        title={c.about}
                        data-testid="autocron-item"
                        secondary={<>
                            <span className={`truncate ${c.enabled && c.apiOff ? 'text-ds-warning' : ''}`}>
                                {!c.enabled ? 'paused' : c.apiOff ? 'waits for the Control API' : `next ${formatWhen(c.nextRunAt)}`}
                            </span>
                            {c.lastRun && c.lastRun.status !== 'started' && <span className="shrink-0"><RunStatus run={c.lastRun} /></span>}
                        </>}
                    >
                        <span className={c.enabled ? undefined : 'text-ds-ink-2'}>{c.name}</span>
                    </ListRow>
                ))}
                {othersShown.map((entry) => (
                    <OwnerCronRow key={entry.key} cron={entry} selected={entry.key === selectedId && editing === null} onPick={() => pick(entry.key)} />
                ))}
            </div>
        </>
    )

    return (
        <div ref={root} className="flex flex-1 min-h-0 min-w-0 relative" data-testid="autocron-panel">
            {!collapsed && (
                <div className="flex flex-col border-r border-white/10 bg-black/30 shrink-0 overflow-hidden" style={{ width: layout.listWidth }}>
                    {jobsList}
                </div>
            )}

            <NarrowListDrawer
                open={collapsed && listDrawerOpen}
                label="Autocron jobs"
                kind="autocron"
                onClose={closeListDrawer}
            >
                {jobsList}
            </NarrowListDrawer>

            <div className="flex flex-col flex-1 min-h-0 min-w-0" inert={collapsed && listDrawerOpen}>
                {collapsed && (
                    <div className="h-8 flex items-center justify-between gap-2 px-3 border-b border-white/5 bg-black/20 shrink-0">
                        <button
                            ref={listToggleRef}
                            type="button"
                            onClick={() => setListDrawerOpen((open) => !open)}
                            aria-expanded={listDrawerOpen}
                            className="flex items-center gap-1.5 text-xs text-gray-300 hover:text-white min-w-0"
                            data-autocron-list-toggle
                        >
                            <PanelLeft size={13} className="shrink-0 text-purple-400" />
                            <span className="truncate">{selected?.name ?? selectedThere?.copy.name ?? 'Jobs'}</span>
                            <span className="text-gray-500 font-mono shrink-0">({crons.length + others.crons.length})</span>
                        </button>
                        <Button
                            type="button"
                            onClick={() => {
                                setEditing('new')
                                setListDrawerOpen(false)
                            }}
                            data-testid="autocron-new"
                        >
                            <Plus size={14} /> New
                        </Button>
                    </div>
                )}

                {editing !== null ? (
                    <CronForm
                        key={editing}
                        initial={editing === 'new' ? undefined : editing === 'there' ? editingThere?.cron : crons.find((c) => c.id === editing)}
                        owner={editing === 'there' && editingThere ? editingThere : undefined}
                        macs={others.macs.filter((mac) => mac.direct)}
                        loopProjects={loopProjects}
                        onCancel={() => setEditing(null)}
                        onSaved={(cron, runNow, there) => {
                            const id = there ? ownerCronKey(there.macId, cron.id) : cron.id
                            setEditing(null)
                            setSelectedId(id)
                            if (there) setAwaitedId(id)
                            setSavedThere(there ? { key: id, detail: there.detail, problem: there.problem } : null)
                            if (!runNow || there) return
                            if (inFront.current) setRunOnOpenId(id)
                            // behind the Loops tab no detail opens to run it: now, not whenever its row is looked at
                            else void window.api.runCron(id)
                        }}
                    />
                ) : selected ? (
                    <CronDetail
                        key={`${selected.id}:${detailVersion}`}
                        cron={selected}
                        runs={runsFor(selected.id)}
                        onEdit={() => setEditing(selected.id)}
                        runOnOpen={runOnOpenId === selected.id}
                        onRanOnOpen={clearRunOnOpen}
                        onShowLoop={onShowLoop}
                    />
                ) : selectedThere ? (
                    <OwnerCronDetailView
                        key={`${selectedThere.key}:${detailVersion}`}
                        cron={selectedThere}
                        saved={savedThere?.key === selectedThere.key ? savedThere : null}
                        onEdit={(detail) => {
                            setEditingThere({ ...detail, mac: selectedThere.mac })
                            setEditing('there')
                        }}
                    />
                ) : awaitedId && awaitedId === selectedId ? (
                    <p className="flex-1 p-5 text-xs text-gray-500" data-testid="autocron-awaited">{requestedKey === awaitedId ? 'Waiting for the job to appear…' : 'Saved. Waiting for its Mac to list it…'}{savedThere?.problem ? ` ${savedThere.problem}` : ''}</p>
                ) : (
                    <div className="flex-1 flex flex-col items-center justify-center gap-3 text-center px-6">
                        <CalendarClock size={36} className="text-purple-400/40" />
                        <p className="text-sm text-gray-400">Run an agent on a schedule</p>
                        <p className="text-xs text-gray-600 max-w-xs">Open a new Claude or Codex session with a prompt, or type into a loop — every day, every hour, on weekdays.</p>
                        <Button className="mt-2" onClick={() => setEditing('new')}>New job</Button>
                    </div>
                )}
            </div>
        </div>
    )
}
