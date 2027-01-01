import React, { useEffect, useState } from 'react'
import { Copy, CornerDownRight, Plus, Trash2, Undo2 } from 'lucide-react'
import { textHookTargetLabels, TEXT_HOOKS_FOR_AGENT, type TextHookResult, type TextHooksState, type TextHookView } from '../../../../shared/textHooks'
import { Button, Switch, SwitchControl } from '../ui'
import { useTextHooks } from '../../hooks/useTextHooks'
import { GroupHookRow } from './GroupHook'
import { OtherMacsHooks } from './OtherMacsHooks'
import { TextHookForm, type OpenTextHookForm } from './TextHookForm'
import { addedWords, changeWords, hookTextPieces, noRoomWords, whenWords } from './textHookWords'

type Ask = (call: Promise<TextHookResult>) => void

function RecoverHooks({ recovery, ask }: { recovery: NonNullable<TextHooksState['recovery']>; ask: Ask }) {
    const [confirming, setConfirming] = useState(false)
    const [pending, setPending] = useState(false)
    const { count, token } = recovery
    const confirm = () => {
        setPending(true)
        ask(window.api.recoverTextHooks(token).finally(() => {
            setPending(false)
            setConfirming(false)
        }))
    }
    if (!confirming) return <Button onClick={() => setConfirming(true)}>Use the list on this Mac</Button>
    return (
        <div data-testid="text-hooks-recovery" className="flex flex-wrap items-center justify-between gap-2">
            <span>{count === 0
                ? 'Remove all copies of this Mac’s hooks from other Macs?'
                : `Resend ${count} shared hook${count === 1 ? '' : 's'} and remove outdated copies?`}</span>
            <div className="flex gap-2">
                <Button disabled={pending} onClick={() => setConfirming(false)}>Cancel</Button>
                <Button disabled={pending} variant="danger" confirming onClick={confirm}>Use this list</Button>
            </div>
        </div>
    )
}

function HookRow({ hook, grouped, onEdit, ask }: { hook: TextHookView; grouped: boolean; onEdit: () => void; ask: Ask }): React.ReactElement {
    const removed = hook.change.what === 'removed'
    const changed = changeWords(hook)
    const broken = hook.tooLong ? undefined : hook.files.find((file) => file.problem)
    const noRoom = noRoomWords(hook)
    return (
        <div className={`rounded border border-ds-line p-3 space-y-1 ${removed ? 'opacity-60' : ''}`} data-text-hook={hook.id} data-removed={removed ? 'true' : undefined}>
            <div className="flex items-start justify-between gap-3">
                <button type="button" onClick={onEdit} disabled={removed} className="ds-focus min-w-0 text-left group" title={removed ? undefined : 'Change this hook'} data-text-hook-open>
                    <span className="flex items-baseline gap-2.5">
                        <span className="text-ds-label text-ds-ink truncate group-enabled:group-hover:underline" data-text-hook-name>{hook.name}</span>
                        {grouped && <span className="text-ds-ink-2 shrink-0">This Mac only</span>}
                    </span>
                    <span className="block text-ds-ink-2 break-words" data-text-hook-rule>{whenWords(hook.when)} → <span className="text-ds-ink">{textHookTargetLabels(hook.target).join(', ')}</span></span>
                </button>
                {!removed && (
                    <span className="flex items-center gap-2 shrink-0">
                        <Button iconOnly variant="danger" onClick={() => ask(window.api.removeTextHook(hook.id, hook.ownerId, hook.rev))} title={`Remove ${hook.name}`} aria-label={`Remove ${hook.name}`} data-text-hook-remove><Trash2 /></Button>
                        <SwitchControl
                            checked={hook.enabled} aria-label={hook.name} data-text-hook-switch
                            onClick={() => ask(window.api.saveTextHook(hook.id, { enabled: !hook.enabled }, hook.ownerId, hook.rev))}
                        />
                    </span>
                )}
            </div>
            <p className="text-ds-ink-2 truncate">{hookTextPieces(hook.text).map((piece, index) => <span key={index} className={piece.file ? 'text-blue-300' : undefined}>{piece.text}</span>)}</p>
            {!removed && <p className="text-ds-ink-2 break-words" data-text-hook-added>{addedWords(hook)}</p>}
            {broken && <p className="text-ds-warning break-words" data-text-hook-warning>{broken.path} {broken.problem}: the rest of the text is still added.</p>}
            {noRoom && <p className="text-ds-warning break-words" data-text-hook-warning>{noRoom}</p>}
            {changed && (
                <p className="text-ds-ink break-words" data-text-hook-change>
                    {changed}
                    {hook.canUndo && <button type="button" onClick={() => ask(window.api.undoTextHook(hook.id, hook.ownerId, hook.rev))} className="ds-focus ml-2 inline-flex items-center gap-1 underline hover:text-white" data-text-hook-undo><Undo2 size={11} /> Undo</button>}
                </p>
            )}
        </div>
    )
}

interface TextHooksSettingsProps {
    openForm: React.MutableRefObject<OpenTextHookForm | null>
    /** A form is open: Settings keeps this tab mounted behind the others, so what is written stays. */
    onFormOpen: (open: boolean) => void
    onFormSaving?: (saving: boolean) => void
}

/** Settings › Hooks (decision 0040): a text added to conversations when a session starts and after a compaction. Changes apply at once. */
export function TextHooksSettings({ openForm, onFormOpen, onFormSaving }: TextHooksSettingsProps): React.ReactElement {
    const [read, setRead] = useState(0)
    const refresh = () => setRead((version) => version + 1)
    const { state, failed } = useTextHooks(true, read)
    const [editing, setEditing] = useState<TextHookView | 'new' | null>(null)
    const [problem, setProblem] = useState<string | null>(null)
    const [copied, setCopied] = useState<boolean | null>(null)
    const hasForm = editing !== null
    useEffect(() => {
        onFormOpen(hasForm)
    }, [hasForm, onFormOpen])

    const ask: Ask = (call) => {
        setProblem(null)
        call.then((result) => {
            if (result.ok) return
            setProblem(result.message)
            if (result.status === 409) refresh()
        }).catch(() => setProblem('It could not be changed.'))
    }

    const group = state?.group
    if (editing) {
        const hook = editing === 'new' ? null : editing
        const latest = hook ? state?.hooks.find((item) => item.id === hook.id && item.ownerId === hook.ownerId) : undefined
        return (
            <section className="text-ds-control text-ds-ink">
                <TextHookForm hook={hook} latest={latest} macGroup={group} refresh={refresh} onDone={() => setEditing(null)} onSaving={onFormSaving} open={openForm} />
            </section>
        )
    }
    const receiving = state?.receiving !== false
    const actions = (
        <div className="flex gap-2">
            <Button disabled={!state} onClick={() => setEditing('new')} data-testid="text-hook-new"><Plus /> New hook</Button>
            <Button
                data-testid="text-hooks-copy" title="How an agent lists, adds and changes hooks"
                onClick={() => void navigator.clipboard.writeText(TEXT_HOOKS_FOR_AGENT).then(() => setCopied(true), () => setCopied(false))}
            ><Copy /> {copied ? 'Copied' : copied === false ? 'Not copied' : 'Copy for agent'}</Button>
        </div>
    )
    return (
        <section className="text-ds-control text-ds-ink space-y-4" data-testid="text-hooks-settings">
            <div className={group && 'flex items-center justify-between gap-2 flex-wrap'}>
                <h3 className="text-ds-label font-semibold text-ds-ink flex items-center gap-2"><CornerDownRight size={14} className="text-emerald-400" /> Hooks</h3>
                {group ? actions : <p className="text-ds-ink-2 mt-1">Adds your text to a session&apos;s conversation when it starts, and again after a compaction. Changes apply at once.</p>}
            </div>
            {group && (
                <Switch label="Receive hooks from other Macs" checked={receiving}
                    description={receiving ? 'On by default for My Macs. People and agents can add text to sessions here.' : 'Only hooks created on this Mac can run here.'}
                    more="Turning this off removes the copies on this Mac. Turn it on to get the latest hooks from your group."
                    onClick={() => ask(window.api.receiveTextHooks(!receiving))} />
            )}
            {state?.problem && <p role="alert" className="text-ds-warning break-words" data-testid="text-hooks-problem">{state.problem}</p>}
            {state?.recovery && <RecoverHooks key={state.recovery.token} recovery={state.recovery} ask={ask} />}
            {problem && <p role="alert" className="text-ds-danger break-words">{problem}</p>}
            {failed && <p role="alert" className="text-ds-danger">The hooks could not be read.</p>}
            {state && state.hooks.length === 0 && <p className="text-ds-ink-2">No hooks yet.</p>}
            {state?.hooks.map((hook) => {
                const props = { hook, onEdit: () => setEditing(hook), ask }
                const key = `${hook.ownerId ?? group?.me}:${hook.id}`
                if (hook.groupId && hook.groupId !== group?.id) {
                    return (
                        <div key={key} className="rounded border border-ds-line p-3 space-y-2 break-words">
                            <p>{hook.name} · Previous group · Off</p>
                            {hook.change.what !== 'removed' && <div className="flex gap-2">
                                <Button onClick={() => ask(window.api.saveTextHook(hook.id, { macs: 'local', enabled: false }, hook.ownerId, hook.rev))}>Keep on this Mac</Button>
                                <Button variant="danger" onClick={() => ask(window.api.removeTextHook(hook.id, hook.ownerId, hook.rev))}>Delete</Button>
                            </div>}
                        </div>
                    )
                }
                return group && hook.macs && hook.macs !== 'local'
                    ? <GroupHookRow key={key} group={group} {...props} />
                    : <HookRow key={key} grouped={!!group} {...props} />
            })}
            {!group && actions}
            <p className="text-ds-ink-2">
                For Claude Code sessions opened in CLI Manager {group ? 'on the selected Macs' : 'on this Mac'}. Codex and other agents do not get it. While a hook is on, two lines stand under SessionStart in ~/.claude/settings.json; a Claude with a settings file of its own (CLAUDE_CONFIG_DIR) does not read them.
            </p>
            <OtherMacsHooks shown={state} />
        </section>
    )
}
