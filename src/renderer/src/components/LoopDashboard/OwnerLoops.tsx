import React, { useEffect, useRef, useState } from 'react'
import { Play, RotateCcw, Trash2 } from 'lucide-react'
import { Button, CopyButton, ListRow } from '../ui'
import type { LoopStatus } from '../../../../shared/types'
import { asOfWords } from '../../../../shared/hostCatalog'
import { ownerMacName, type OwnerCronChoices, type OwnerMac } from '../../../../shared/sharedCrons'
import type { OwnerLoopAction } from '../../../../shared/sharedLoops'
import type { OwnerCopy } from '../../hooks/useSharedCrons'
import { formatRelativeTime } from '../../utils/loopTime'
import { StatusDot } from './LoopListItem'
import { OwnerMacMark } from './OwnerCrons'

export type OwnerLoop = OwnerCopy<'loop'>

const FIELD = 'w-full bg-white/5 border border-ds-line rounded px-2 py-1.5 text-sm text-ds-ink focus:outline-none focus:border-ds-focus'
const LABEL = 'block text-ds-meta uppercase tracking-wide text-ds-ink-2 mb-1'

/** The loop's own word for how it is; a loop whose shell is not up is stopped whatever it said last. */
const statusOf = ({ copy, mac }: OwnerLoop): LoopStatus | undefined =>
    !mac.reachable ? undefined : !copy.running ? 'stopped' : copy.status === 'running' || copy.status === 'ready' ? copy.status : 'stopped'

const STATUS_WORDS: Record<LoopStatus, string> = { running: 'Working', ready: 'Waiting for its next round', stopped: 'Stopped' }

export function OwnerLoopRow({ loop, selected, onPick }: { loop: OwnerLoop; selected: boolean; onPick: () => void }): React.ReactElement {
    const { copy, mac } = loop
    return (
        <ListRow
            onClick={onPick}
            selected={selected}
            className={mac.reachable ? undefined : 'opacity-60'}
            data-testid="loop-owner-item"
            data-owner={mac.id}
            leading={<StatusDot status={statusOf(loop)} />}
            secondary={<>
                <span className="truncate">#{copy.loopCount} · {mac.reachable ? formatRelativeTime(copy.lastLoopAt) : "can't be reached"}</span>
                <OwnerMacMark mac={mac} plain />
            </>}
        >
            {copy.name}
        </ListRow>
    )
}

function whyReadOnly(mac: OwnerMac): string | null {
    const macName = ownerMacName(mac)
    if (mac.older) return `${macName} runs an older CLI Manager — update it to change its loops from here.`
    if (!mac.reachable) return `Can't reach ${macName}${mac.asOf ? ` · as of ${asOfWords(mac.asOf)}` : ''}. It can't be changed from here meanwhile.`
    if (!mac.direct) return `${macName} is known here only through another Mac. Add it in Settings › Remote hosts to change its loops from here.`
    return null
}

/** A loop of another Mac: how it goes, and what can be asked of it. Its terminal is on that Mac. */
export function OwnerLoopDetail({ loop }: { loop: OwnerLoop }): React.ReactElement {
    const { copy, mac } = loop
    const macName = ownerMacName(mac)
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
        ['Runs on', <span className="flex items-center gap-1"><span className="min-w-0">{macName}</span><CopyButton className="-my-1.5" label="Mac name" value={macName} /></span>],
        ['Folder', copy.folder && copy.folder !== '—' ? <span className="flex items-center gap-1"><span className="min-w-0">{copy.folder}</span><CopyButton className="-my-1.5" label="folder" value={copy.folder} /></span> : '—'],
        ['Now', !mac.reachable ? 'not known' : STATUS_WORDS[status ?? 'stopped']],
        ['Rounds', String(copy.loopCount)],
        ['Last round', copy.lastLoopAt ? formatRelativeTime(copy.lastLoopAt) : 'none yet']
    ]
    return (
        <div className="absolute inset-0 overflow-y-auto p-4" data-testid="loop-owner-detail" data-owner={mac.id}>
            <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
                <div className="flex items-center gap-2 min-w-0 max-w-full min-h-7">
                    <h2 className="text-ds-detail-title font-semibold text-ds-ink truncate" title={copy.name}>{copy.name}</h2>
                    <CopyButton label="loop name" value={copy.name} />
                    <OwnerMacMark mac={mac} plain />
                </div>
                <div className="flex flex-wrap gap-2 shrink-0" title={readOnly ?? undefined}>
                    {copy.running ? (
                        <Button disabled={off} onClick={() => confirmed(`Restart "${copy.name}" on ${macName}? What it is doing now is stopped.`, 'restart')} data-testid="loop-owner-restart"><RotateCcw size={14} /> {busy === 'restart' ? 'Restarting…' : 'Restart'}</Button>
                    ) : (
                        <Button disabled={off} onClick={() => void act('start')} data-testid="loop-owner-start"><Play size={14} /> {busy === 'start' ? 'Starting…' : 'Start'}</Button>
                    )}
                    <Button disabled={off} onClick={() => confirmed(`Remove "${copy.name}" from the loops on ${macName}? What runs in it is ended; its folder stays.`, 'remove')} iconOnly variant="danger" aria-label="Remove" title="Remove" data-testid="loop-owner-remove"><Trash2 size={14} /></Button>
                </div>
            </div>
            {readOnly && <p className="mt-3 text-ds-control text-ds-warning" data-testid="loop-owner-readonly">{readOnly}</p>}
            {copy.problem && <p className="mt-3 text-ds-control text-ds-danger" data-testid="loop-owner-problem">{copy.problem}</p>}
            {message && <p className="mt-3 text-ds-control text-ds-warning" role="alert" data-testid="loop-owner-message">{message}</p>}
            <dl className="grid grid-cols-[76px_minmax(0,1fr)] gap-x-4 gap-y-1.5 mt-4 text-ds-control">
                {rows.map(([name, value]) => (
                    <React.Fragment key={name}>
                        <dt className="text-ds-ink-2 whitespace-nowrap">{name}</dt>
                        <dd className="text-ds-ink min-w-0 break-words">{value}</dd>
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
            <h2 className="text-sm font-semibold text-ds-ink mb-4">New loop on another Mac</h2>
            <div className="grid gap-4 max-w-xl">
                <label>
                    <span className={LABEL}>On which Mac</span>
                    <select className={FIELD} value={macId} onChange={(event) => { setMacId(event.target.value); setFolder(''); setError(null) }} data-testid="loop-form-mac">
                        {!macId && <option value="">Pick a Mac…</option>}
                        {macs.map((entry) => <option key={entry.id} value={entry.id} disabled={!entry.reachable || entry.older}>{ownerMacName(entry)}{!entry.reachable ? ' — can\'t be reached' : entry.older ? ' — runs an older CLI Manager' : ''}</option>)}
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
                    <span className="mt-1 block text-ds-meta text-ds-ink-2">Claude Code starts in that folder{mac ? ` on ${ownerMacName(mac)}` : ''}, and this is typed once it is up.</span>
                </label>
                {error && <p className="text-ds-control text-ds-danger" role="alert" data-testid="loop-form-error">{error}</p>}
                <div className="flex gap-2">
                    <Button type="submit" variant="primary" disabled={saving || !folder || !macId} data-testid="loop-form-save">{saving ? 'Starting…' : 'Start loop'}</Button>
                    <Button onClick={onDone}>Cancel</Button>
                </div>
            </div>
        </form>
    )
}
