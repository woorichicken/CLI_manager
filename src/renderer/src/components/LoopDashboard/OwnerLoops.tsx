import React, { useEffect, useRef, useState } from 'react'
import { Play, RotateCcw, Trash2 } from 'lucide-react'
import clsx from 'clsx'
import type { LoopStatus } from '../../../../shared/types'
import { asOfWords } from '../../../../shared/hostCatalog'
import type { OwnerCronChoices, OwnerMac } from '../../../../shared/sharedCrons'
import type { OwnerLoopAction } from '../../../../shared/sharedLoops'
import type { OwnerCopy } from '../../hooks/useSharedCrons'
import { formatRelativeTime } from '../../utils/loopTime'
import { StatusDot } from './LoopListItem'
import { OwnerMacMark } from './OwnerCrons'

export type OwnerLoop = OwnerCopy<'loop'>

const BUTTON = 'flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-white/10 text-xs text-gray-300 hover:text-white hover:border-white/25 disabled:opacity-40 whitespace-nowrap'
const FIELD = 'w-full bg-white/5 border border-white/10 rounded px-2 py-1.5 text-sm text-gray-200 focus:outline-none focus:border-purple-400/60'
const LABEL = 'block text-[11px] uppercase tracking-wide text-gray-500 mb-1'

/** The loop's own word for how it is; a loop whose shell is not up is stopped whatever it said last. */
const statusOf = ({ copy, mac }: OwnerLoop): LoopStatus | undefined =>
    !mac.reachable ? undefined : !copy.running ? 'stopped' : copy.status === 'running' || copy.status === 'ready' ? copy.status : 'stopped'

const STATUS_WORDS: Record<LoopStatus, string> = { running: 'Working', ready: 'Waiting for its next round', stopped: 'Stopped' }

export function OwnerLoopRow({ loop, selected, onPick }: { loop: OwnerLoop; selected: boolean; onPick: () => void }): React.ReactElement {
    const { copy, mac } = loop
    return (
        <button
            type="button"
            onClick={onPick}
            className={clsx('w-full flex items-center gap-2 px-3 py-2.5 rounded-lg text-left transition-colors outline-none focus-visible:ring-1 focus-visible:ring-purple-400/70', selected ? 'bg-white/10 text-white' : 'text-gray-300 hover:bg-white/5 hover:text-white', !mac.reachable && 'opacity-60')}
            data-testid="loop-owner-item"
            data-owner={mac.id}
        >
            <StatusDot status={statusOf(loop)} />
            <span className="flex-1 min-w-0">
                <span className="flex items-center gap-1.5">
                    <span className="text-sm font-medium truncate">{copy.name}</span>
                    <span className="text-xs text-gray-500 font-mono shrink-0">#{copy.loopCount}</span>
                </span>
                <span className="block text-xs text-gray-500 mt-0.5 truncate">{mac.reachable ? formatRelativeTime(copy.lastLoopAt) : 'can\'t be reached'}</span>
            </span>
            <OwnerMacMark mac={mac} />
        </button>
    )
}

function whyReadOnly(mac: OwnerMac): string | null {
    if (mac.older) return `${mac.name} runs an older CLI Manager — update it to change its loops from here.`
    if (!mac.reachable) return `Can't reach ${mac.name}${mac.asOf ? ` · as of ${asOfWords(mac.asOf)}` : ''}. It can't be changed from here meanwhile.`
    if (!mac.direct) return `${mac.name} is known here only through another Mac. Add it in Settings › Remote hosts to change its loops from here.`
    return null
}

/** A loop of another Mac: how it goes, and what can be asked of it. Its terminal is on that Mac. */
export function OwnerLoopDetail({ loop }: { loop: OwnerLoop }): React.ReactElement {
    const { copy, mac } = loop
    const [busy, setBusy] = useState<OwnerLoopAction | null>(null)
    const [message, setMessage] = useState<string | null>(null)
    const readOnly = whyReadOnly(mac)
    const off = readOnly !== null || busy !== null
    const status = statusOf(loop)
    const act = async (action: OwnerLoopAction): Promise<void> => {
        setBusy(action)
        setMessage(null)
        const answer = await window.api.actOnOwnerLoop(mac.id, copy.id, action, copy.rev)
        setBusy(null)
        if (!answer.ok) setMessage(answer.message)
    }
    const confirmed = (question: string, action: OwnerLoopAction): void => {
        if (window.confirm(question)) void act(action)
    }
    const rows: Array<[string, React.ReactNode]> = [
        ['Runs on', mac.name],
        ['Folder', copy.folder ?? '—'],
        ['Now', !mac.reachable ? 'not known' : STATUS_WORDS[status ?? 'stopped']],
        ['Rounds', String(copy.loopCount)],
        ['Last round', copy.lastLoopAt ? formatRelativeTime(copy.lastLoopAt) : 'none yet']
    ]
    return (
        <div className="absolute inset-0 overflow-y-auto p-4" data-testid="loop-owner-detail" data-owner={mac.id}>
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <div className="flex items-center gap-2 min-w-0 max-w-full">
                    <h2 className="text-base font-semibold text-gray-100 truncate">{copy.name}</h2>
                    <OwnerMacMark mac={mac} />
                </div>
                <div className="flex flex-wrap gap-2 shrink-0" title={readOnly ?? undefined}>
                    {copy.running ? (
                        <button className={BUTTON} disabled={off} onClick={() => confirmed(`Restart "${copy.name}" on ${mac.name}? What it is doing now is stopped.`, 'restart')} data-testid="loop-owner-restart"><RotateCcw size={12} /> {busy === 'restart' ? 'Restarting…' : 'Restart'}</button>
                    ) : (
                        <button className={BUTTON} disabled={off} onClick={() => void act('start')} data-testid="loop-owner-start"><Play size={12} /> {busy === 'start' ? 'Starting…' : 'Start'}</button>
                    )}
                    <button className={BUTTON} disabled={off} onClick={() => confirmed(`Remove "${copy.name}" from the loops on ${mac.name}? What runs in it is ended; its folder stays.`, 'remove')} title="Remove" data-testid="loop-owner-remove"><Trash2 size={12} /></button>
                </div>
            </div>
            {readOnly && <p className="mt-3 text-xs text-amber-300" data-testid="loop-owner-readonly">{readOnly}</p>}
            {copy.problem && <p className="mt-3 text-xs text-red-400" data-testid="loop-owner-problem">{copy.problem}</p>}
            {message && <p className="mt-3 text-xs text-amber-400" role="alert" data-testid="loop-owner-message">{message}</p>}
            <dl className="grid grid-cols-[minmax(76px,auto)_1fr] gap-x-4 gap-y-1.5 mt-4 text-xs">
                {rows.map(([name, value]) => (
                    <React.Fragment key={name}>
                        <dt className="text-gray-500 whitespace-nowrap">{name}</dt>
                        <dd className="text-gray-300 min-w-0 break-words">{value}</dd>
                    </React.Fragment>
                ))}
            </dl>
        </div>
    )
}

/** A loop on another Mac. On this one, a workspace's right-click «Promote to Loop» makes it. */
export function NewLoopForm({ macs, onDone }: { macs: OwnerMac[]; onDone: () => void }): React.ReactElement {
    const usable = macs.filter((mac) => mac.reachable && !mac.older)
    const [macId, setMacId] = useState(usable[0]?.id ?? '')
    const [read, setRead] = useState<{ macId: string; folders: OwnerCronChoices['folders'] } | null>(null)
    const [folder, setFolder] = useState('')
    const [prompt, setPrompt] = useState('')
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const mac = macs.find((entry) => entry.id === macId)
    const folders = read?.macId === macId ? read.folders : null
    const closed = useRef(false)
    useEffect(() => {
        closed.current = false
        return () => {
            closed.current = true
        }
    }, [])
    useEffect(() => {
        if (!macId) return undefined
        let alive = true
        void window.api.getOwnerCronChoices(macId).then((answer) => {
            if (!alive) return
            if (answer.ok) setRead({ macId, folders: answer.value.folders })
            else setError(answer.message)
        })
        return () => {
            alive = false
        }
    }, [macId])
    const save = async (event: React.FormEvent): Promise<void> => {
        event.preventDefault()
        setSaving(true)
        setError(null)
        const answer = await window.api.createOwnerLoop(macId, { project: folder, ...(prompt.trim() ? { prompt } : {}) })
        if (closed.current) return
        setSaving(false)
        if (answer.ok) onDone()
        else setError(answer.message)
    }
    return (
        <form onSubmit={(event) => void save(event)} className="absolute inset-0 overflow-y-auto p-5" data-testid="loop-form">
            <h2 className="text-sm font-semibold text-gray-200 mb-4">New loop on another Mac</h2>
            <div className="grid gap-4 max-w-xl">
                <label>
                    <span className={LABEL}>On which Mac</span>
                    <select className={FIELD} value={macId} onChange={(event) => { setMacId(event.target.value); setFolder(''); setError(null) }} data-testid="loop-form-mac">
                        {!macId && <option value="">Pick a Mac…</option>}
                        {macs.map((entry) => <option key={entry.id} value={entry.id} disabled={!entry.reachable || entry.older}>{entry.name}{!entry.reachable ? ' — can\'t be reached' : entry.older ? ' — runs an older CLI Manager' : ''}</option>)}
                    </select>
                </label>
                <label>
                    <span className={LABEL}>Workspace</span>
                    <select className={FIELD} value={folder} onChange={(event) => { setFolder(event.target.value); setError(null) }} data-testid="loop-form-folder">
                        <option value="">{folders ? 'Pick a workspace…' : 'Reading…'}</option>
                        {folders?.map((entry) => <option key={entry.path} value={entry.path} title={entry.path}>{entry.name}</option>)}
                    </select>
                </label>
                <label>
                    <span className={LABEL}>First prompt</span>
                    <textarea className={`${FIELD} h-24 font-mono`} value={prompt} onChange={(event) => { setPrompt(event.target.value); setError(null) }} placeholder="/loop 10m look at the queue and work on the next one" data-testid="loop-form-prompt" />
                    <span className="mt-1 block text-[11px] text-gray-500">Claude Code starts in that folder{mac ? ` on ${mac.name}` : ''}, and this is typed once it is up.</span>
                </label>
                {error && <p className="text-xs text-red-400" role="alert" data-testid="loop-form-error">{error}</p>}
                <div className="flex gap-2">
                    <button type="submit" disabled={saving || !folder || !macId} className="px-3 py-1.5 rounded bg-purple-500/80 hover:bg-purple-500 text-xs text-white disabled:opacity-50" data-testid="loop-form-save">{saving ? 'Starting…' : 'Start loop'}</button>
                    <button type="button" onClick={onDone} className="px-3 py-1.5 rounded text-xs text-gray-400 hover:text-gray-200">Cancel</button>
                </div>
            </div>
        </form>
    )
}
