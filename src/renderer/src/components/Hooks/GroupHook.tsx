import React from 'react'
import { mentionFile, textHookParts, textHookTargetLabels, type TextHookChange, type TextHookResult, type TextHooksState, type TextHookView } from '../../../../shared/textHooks'
import { Button } from '../ui'
import { formatAgo } from '../../utils/board'
import { addedWords, noRoomWords, whenWords } from './textHookWords'

type Group = NonNullable<TextHooksState['group']>
type Macs = NonNullable<TextHookView['macs']>

function macName(group: Group, id: string): string {
    return group.macs.find((mac) => mac.id === id)?.name ?? id
}

function scope(group: Group, macs: Macs, ownerId: string): string {
    if (Array.isArray(macs)) return macs.map((id) => macName(group, id)).join(', ')
    if (macs === 'group') return 'All Macs in group'
    return ownerId === group.me ? 'This Mac only' : `${macName(group, ownerId)} only`
}

interface PickerProps {
    group: Group
    ownerId?: string
    value: Macs
    onChange: (macs: Macs) => void
    hasSession: boolean
}

export function HookMacsPicker({ group, ownerId = group.me, value, onChange, hasSession }: PickerProps) {
    const label = ({ name, id }: Group['macs'][number]) => id === group.me ? `${name} (this Mac)` : name
    const choices = [
        { text: 'All Macs in group', macs: 'group' },
        { text: scope(group, 'local', ownerId), macs: 'local' },
        { text: 'Choose Macs', macs: Array.isArray(value) ? value : [group.me] }
    ] as const
    return (
        <fieldset className="min-w-0">
            <legend className="text-ds-ink-2">On which Macs</legend>
            <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-2">
                {choices.map(({ text, macs }) => (
                    <label key={text} className="flex items-center gap-2">
                        <input type="radio" name="hook-macs" className="accent-ds-focus" checked={value === macs}
                            disabled={hasSession && macs !== 'local'} onChange={() => onChange(macs)} />
                        {text}
                    </label>
                ))}
            </div>
            {Array.isArray(value) ? (
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-2">
                    {group.macs.map((mac) => (
                        <label key={mac.id} className="flex items-center gap-2 min-w-0">
                            <input type="checkbox" checked={value.includes(mac.id)}
                                onChange={(event) => onChange(event.target.checked ? [...value, mac.id] : value.filter((id) => id !== mac.id))} />
                            <span className="break-words min-w-0">{label(mac)}</span>
                        </label>
                    ))}
                </div>
            ) : (
                <p className="mt-1 text-ds-ink-2 break-words">
                    {hasSession ? 'Remove individual sessions to share this hook.' : value === 'group'
                        ? `${group.macs.map(label).join(', ')} and any Mac that joins later.`
                        : `Only Claude Code sessions on ${macName(group, ownerId)} get this hook.`}
                </p>
            )}
        </fieldset>
    )
}

interface ReviewProps {
    group: Group
    latest: TextHookView
    resolve: (keepDraft: boolean) => void
}

export function ReviewHookChanges({ group, latest, resolve }: ReviewProps) {
    const [expanded, setExpanded] = React.useState(false)
    const owner = latest.ownerId ?? group.me
    return (
        <div className="text-ds-warning break-words" role="alert">
            Changed on {macName(group, latest.change.macId ?? owner)}. Your draft is here.{' '}
            <button type="button" className="ds-focus underline" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>Review changes</button>
            {expanded && (
                <div className="rounded border border-ds-line p-3 mt-2 space-y-2 text-ds-ink">
                    <p>Latest version · {latest.name} · {latest.enabled ? 'On' : 'Off'} · {scope(group, latest.macs ?? 'local', owner)}</p>
                    <p>{whenWords(latest.when)} → {textHookTargetLabels(latest.target).join(', ')}</p>
                    <p className="whitespace-pre-wrap select-text max-h-36 overflow-y-auto">{latest.text}</p>
                    <div className="flex gap-2">
                        <Button onClick={() => resolve(false)}>Use latest</Button>
                        <Button onClick={() => resolve(true)}>Keep my edits</Button>
                    </div>
                </div>
            )}
        </div>
    )
}

const ago = (at: number): string => {
    const elapsed = formatAgo(at, Date.now())
    return elapsed === 'now' ? 'just now' : `${elapsed} ago`
}
const author = (change?: TextHookChange) => !change ? 'unknown' : change.via === 'app' ? 'you' : `${change.by ?? 'unknown'} (agent)`

interface RowProps {
    group: Group
    hook: TextHookView
    ask: (call: Promise<TextHookResult>) => void
    onEdit: () => void
}

export function GroupHookRow({ group, hook, ask, onEdit }: RowProps) {
    const { id, rev, change, muted, offline } = hook
    const owner = hook.ownerId ?? group.me
    const removed = change.what === 'removed'
    const created = hook.createdBy ?? (change.what === 'added' ? change : undefined)
    const macs = hook.macs ?? 'group'
    const included = !Array.isArray(macs) || macs.includes(group.me)
    const noRoom = noRoomWords(hook)
    const alerts = [
        !removed && !hook.enabled && 'Off for all Macs',
        !removed && muted && 'Off on this Mac',
        offline && `${macName(group, owner)} is off${hook.checkedAt ? ` — last checked ${ago(hook.checkedAt)}` : ''}`
    ].filter(Boolean)
    return (
        <div data-text-hook={id} data-removed={removed || undefined} className="rounded border border-ds-line p-3 space-y-2 break-words">
            <div className="flex justify-between items-start gap-3">
                <span className="text-ds-label font-medium min-w-0" data-text-hook-name>{hook.name}</span>
                <span className="text-ds-ink-2 min-w-0 text-right">{scope(group, macs, owner)}</span>
            </div>
            {!removed && <p className="text-ds-ink-2" data-text-hook-rule>{whenWords(hook.when)} → <span className="text-ds-ink">{textHookTargetLabels(hook.target).join(', ')}</span></p>}
            {!!hook.text && <p className="whitespace-pre-wrap select-text rounded-[5px] bg-black/25 p-2 max-h-48 overflow-y-auto">
                {textHookParts(hook.text).map((piece, index) => 'file' in piece ? <span className="text-blue-300" key={index}>{mentionFile(piece.file)}</span> : piece.text)}
            </p>}
            <p className="text-ds-ink-2" data-text-hook-change>
                Created by <span className="text-ds-ink">{author(created)}</span> on <span className="text-ds-ink">{macName(group, created?.macId ?? owner)}</span>
                {change.what !== 'added' && ` · ${removed ? 'Deleted' : change.what === 'undone' ? 'Undone' : 'Edited'} by ${author(change)} on ${macName(group, change.macId ?? owner)}`}
                {' · '}{ago(change.at)}
            </p>
            {!removed && !!hook.delivery?.length && (
                <div className="space-y-1 border-t border-ds-line pt-2">
                    {hook.delivery.map(({ id: macId, status }) => (
                        <div key={macId} className="flex justify-between gap-3">
                            <span className="min-w-0">{macName(group, macId)}{macId === group.me && ' · This Mac'}</span>
                            <span className={status === 'Added' ? '' : 'text-ds-warning'}>{status}</span>
                        </div>
                    ))}
                </div>
            )}
            {!removed && hook.added.last && <p className="text-ds-ink-2" data-text-hook-added>{addedWords(hook)}</p>}
            {!removed && !hook.tooLong && hook.files.filter((file) => file.problem).map(({ path, problem }) => (
                <p className="text-ds-warning" key={path} data-text-hook-warning>{path} — {problem === 'is not there' ? 'this file is not on this Mac' : `this file ${problem}`}. The rest is added.</p>
            ))}
            {!removed && noRoom && <p className="text-ds-warning" data-text-hook-warning>{noRoom}</p>}
            {!!alerts.length && <p className="text-ds-warning">{alerts.join(' · ')}</p>}
            <div className="flex flex-wrap items-center gap-2 pt-1">
                {!removed && included && <>
                    <Button onClick={() => ask(window.api.muteTextHook(id, owner, !muted))}>{muted ? 'Turn on here' : 'Turn off here'}</Button>
                    <span className="h-4 mx-0.5 border-l border-white/20" />
                </>}
                {!removed && <>
                    <Button disabled={offline} onClick={onEdit} data-text-hook-open>Edit</Button>
                    <Button disabled={offline} onClick={() => ask(window.api.saveTextHook(id, { enabled: !hook.enabled }, hook.ownerId, rev))}>{hook.enabled ? 'Turn off for all' : 'Turn on for all'}</Button>
                </>}
                <Button disabled={offline || !hook.canUndo} onClick={() => ask(window.api.undoTextHook(id, hook.ownerId, rev))} data-text-hook-undo>Undo</Button>
                {!removed && <Button variant="danger" disabled={offline} onClick={() => ask(window.api.removeTextHook(id, hook.ownerId, rev))} data-text-hook-remove>Delete for all</Button>}
            </div>
        </div>
    )
}
