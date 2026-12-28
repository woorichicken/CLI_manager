import React, { useEffect, useState } from 'react'
import { Copy, CornerDownRight, Plus, Trash2, Undo2 } from 'lucide-react'
import { textHookTargetLabels, TEXT_HOOKS_FOR_AGENT, type TextHookResult, type TextHookView } from '../../../../shared/textHooks'
import { Button, SwitchControl } from '../ui'
import { useTextHooks } from '../../hooks/useTextHooks'
import { OtherMacsHooks } from './OtherMacsHooks'
import { TextHookForm, type OpenTextHookForm } from './TextHookForm'
import { addedWords, changeWords, hookTextPieces, noRoomWords, whenWords } from './textHookWords'

type Ask = (call: Promise<TextHookResult>) => void

function HookRow({ hook, onEdit, ask }: { hook: TextHookView; onEdit: () => void; ask: Ask }): React.ReactElement {
    const removed = hook.change.what === 'removed'
    const changed = changeWords(hook)
    const broken = hook.tooLong ? undefined : hook.files.find((file) => file.problem)
    const noRoom = noRoomWords(hook)
    return (
        <div className={`rounded border border-ds-line p-3 space-y-1 ${removed ? 'opacity-60' : ''}`} data-text-hook={hook.id} data-removed={removed ? 'true' : undefined}>
            <div className="flex items-start justify-between gap-3">
                <button type="button" onClick={onEdit} disabled={removed} className="ds-focus min-w-0 text-left group" title={removed ? undefined : 'Change this hook'} data-text-hook-open>
                    <span className="block text-ds-label text-ds-ink truncate group-enabled:group-hover:underline" data-text-hook-name>{hook.name}</span>
                    <span className="block text-ds-ink-2 break-words" data-text-hook-rule>{whenWords(hook.when)} → <span className="text-ds-ink">{textHookTargetLabels(hook.target).join(', ')}</span></span>
                </button>
                {!removed && (
                    <span className="flex items-center gap-2 shrink-0">
                        <Button iconOnly variant="danger" onClick={() => ask(window.api.removeTextHook(hook.id))} title={`Remove ${hook.name}`} aria-label={`Remove ${hook.name}`} data-text-hook-remove><Trash2 /></Button>
                        <SwitchControl
                            checked={hook.enabled} aria-label={hook.name} data-text-hook-switch
                            onClick={() => ask(window.api.saveTextHook(hook.id, { enabled: !hook.enabled }))}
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
                    {hook.canUndo && <button type="button" onClick={() => ask(window.api.undoTextHook(hook.id))} className="ds-focus ml-2 inline-flex items-center gap-1 underline hover:text-white" data-text-hook-undo><Undo2 size={11} /> Undo</button>}
                </p>
            )}
        </div>
    )
}

interface TextHooksSettingsProps {
    openForm: React.MutableRefObject<OpenTextHookForm | null>
    /** A form is open: Settings keeps this tab mounted behind the others, so what is written stays. */
    onFormOpen: (open: boolean) => void
}

/** Settings › Hooks (decision 0040): a text added to conversations when a session starts and after a compaction. Changes apply at once. */
export function TextHooksSettings({ openForm, onFormOpen }: TextHooksSettingsProps): React.ReactElement {
    const { state, failed } = useTextHooks()
    const [editing, setEditing] = useState<TextHookView | 'new' | null>(null)
    const [problem, setProblem] = useState<string | null>(null)
    const [copied, setCopied] = useState<boolean | null>(null)
    const hasForm = editing !== null
    useEffect(() => {
        onFormOpen(hasForm)
    }, [hasForm, onFormOpen])

    const ask: Ask = (call) => {
        setProblem(null)
        call.then((result) => { if (!result.ok) setProblem(result.message) }).catch(() => setProblem('It could not be changed.'))
    }

    if (editing) return <section className="text-ds-control text-ds-ink"><TextHookForm hook={editing === 'new' ? null : editing} onDone={() => setEditing(null)} open={openForm} /></section>
    return (
        <section className="text-ds-control text-ds-ink space-y-4" data-testid="text-hooks-settings">
            <div>
                <h3 className="text-ds-label font-semibold text-ds-ink flex items-center gap-2"><CornerDownRight size={14} className="text-emerald-400" /> Hooks</h3>
                <p className="text-ds-ink-2 mt-1">Adds your text to a session&apos;s conversation when it starts, and again after a compaction. Changes apply at once.</p>
            </div>
            {state?.problem && <p role="alert" className="text-ds-warning break-words" data-testid="text-hooks-problem">{state.problem}</p>}
            {problem && <p role="alert" className="text-ds-danger break-words">{problem}</p>}
            {failed && <p role="alert" className="text-ds-danger">The hooks could not be read.</p>}
            {state && state.hooks.length === 0 && <p className="text-ds-ink-2">No hooks yet.</p>}
            {state?.hooks.map((hook) => <HookRow key={hook.id} hook={hook} onEdit={() => setEditing(hook)} ask={ask} />)}
            <div className="flex gap-2">
                <Button onClick={() => setEditing('new')} data-testid="text-hook-new"><Plus /> New hook</Button>
                <Button
                    data-testid="text-hooks-copy" title="How an agent lists, adds and changes hooks"
                    onClick={() => void navigator.clipboard.writeText(TEXT_HOOKS_FOR_AGENT).then(() => setCopied(true), () => setCopied(false))}
                ><Copy /> {copied ? 'Copied' : copied === false ? 'Not copied' : 'Copy for agent'}</Button>
            </div>
            <p className="text-ds-ink-2">
                For Claude Code sessions opened in CLI Manager on this Mac. Codex and other agents do not get it. While a hook is on, two lines stand under SessionStart in ~/.claude/settings.json; a Claude with a settings file of its own (CLAUDE_CONFIG_DIR) does not read them.
            </p>
            <OtherMacsHooks />
        </section>
    )
}
