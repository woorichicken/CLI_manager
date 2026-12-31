import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, FilePlus2, X } from 'lucide-react'
import {
    textHookFiles,
    TEXT_HOOK_MAX_CHARACTERS,
    TEXT_HOOK_NAME_MAX,
    TEXT_HOOK_WHENS,
    type TextHookInput,
    type TextHookMacs,
    type TextHookResult,
    type TextHooksState,
    type TextHookTarget,
    type TextHookView,
    type TextHookWhen
} from '../../../../shared/textHooks'
import { SESSION_WORK_ROLES, SESSION_WORK_ROLE_LABELS, type SessionWorkRole } from '../../../../shared/sessionLabels'
import { Button, Field, Input, ListRow, Select, TextArea } from '../ui'
import { fileMentionAt, offeredFiles, withFileMention, type FileMention } from './fileMention'
import { HookMacsPicker, ReviewHookChanges } from './GroupHook'
import { WHEN_LABELS } from './textHookWords'

type ListKey = 'bots' | 'roles' | 'tags' | 'sessionIds'
interface Chip {
    key: 'all' | ListKey
    value: string
    label: string
}

const LABELS: Record<ListKey, (value: string) => string> = {
    bots: (bot) => `${bot} (bot)`,
    roles: (role) => `${SESSION_WORK_ROLE_LABELS[role as SessionWorkRole] ?? role} (role)`,
    tags: (tag) => `#${tag}`,
    sessionIds: (id) => `session ${id.slice(0, 8)}`
}

const chip = (key: ListKey, value: string): Chip => ({ key, value, label: LABELS[key](value) })
const ALL: Chip = { key: 'all', value: 'all', label: 'All sessions' }
const sameChip = (a: Chip, b: Chip): boolean => a.key === b.key && a.value.toLowerCase() === b.value.toLowerCase()

function chipsOf(target: TextHookTarget): Chip[] {
    if (target.all) return [ALL]
    return (['bots', 'roles', 'tags', 'sessionIds'] as const).flatMap((key) => (target[key] ?? []).map((value) => chip(key, value)))
}

function targetOf(chips: readonly Chip[]): TextHookTarget {
    if (chips.some((one) => one.key === 'all')) return { all: true }
    const values = (key: ListKey): string[] => chips.filter((one) => one.key === key).map((one) => one.value)
    return { bots: values('bots'), roles: values('roles') as SessionWorkRole[], tags: values('tags'), sessionIds: values('sessionIds') }
}

function useChoices(): Chip[] {
    const [choices, setChoices] = useState<Chip[]>([])
    useEffect(() => {
        let alive = true
        void Promise.all([window.api.listBots().catch(() => null), window.api.getWorkspaces().catch(() => [])]).then(([bots, workspaces]) => {
            if (!alive) return
            const sessions = workspaces.flatMap((w) => w.sessions ?? [])
            const tags = new Map(sessions.flatMap((s) => s.tags ?? []).map((tag) => [tag.toLowerCase(), tag]))
            setChoices([
                ALL,
                ...(bots?.bots ?? []).map((bot) => chip('bots', bot.name)),
                ...SESSION_WORK_ROLES.map((role) => chip('roles', role)),
                ...[...tags.values()].sort((a, b) => a.localeCompare(b)).map((tag) => chip('tags', tag)),
                ...sessions.filter((s) => !s.remote).map((s) => ({ ...chip('sessionIds', s.id), label: s.name || s.id.slice(0, 8) }))
            ])
        })
        return () => {
            alive = false
        }
    }, [])
    return choices
}

/** The form that is open now, for Settings' own Save: what is written in it is saved with the rest, not lost. */
export interface OpenTextHookForm {
    changed: () => boolean
    save: () => Promise<boolean>
}

interface TextHookFormProps {
    hook: TextHookView | null
    latest?: TextHookView
    macGroup?: TextHooksState['group']
    refresh: () => void
    onDone: () => void
    /** A save waits for the hook's files: until it is answered this form, and what it stands in, stays. */
    onSaving?: (saving: boolean) => void
    open?: React.MutableRefObject<OpenTextHookForm | null>
}

/** One hook, new or being changed. */
export function TextHookForm({ hook, latest, macGroup, refresh, onDone, onSaving, open }: TextHookFormProps): React.ReactElement {
    const [base, setBase] = useState(hook)
    const initialGroup = useRef(macGroup?.id)
    const [macs, setMacs] = useState<TextHookMacs>(hook?.macs ?? (!hook && macGroup ? 'group' : 'local'))
    const [name, setName] = useState(hook?.name ?? '')
    const [when, setWhen] = useState<TextHookWhen[]>(hook?.when ?? [...TEXT_HOOK_WHENS])
    const [chips, setChips] = useState<Chip[]>(() => (hook ? chipsOf(hook.target) : []))
    const [text, setText] = useState(hook?.text ?? '')
    const [problem, setProblem] = useState<string | null>(null)
    const [busy, setBusy] = useState(false)
    const [mention, setMention] = useState<FileMention | null>(null)
    const [answer, setAnswer] = useState<{ from: number; paths: string[] }>({ from: -1, paths: [] })
    const [pickedAt, setPicked] = useState(0)
    const area = useRef<HTMLTextAreaElement>(null)
    const focusedBefore = useRef<Element | null>(null)
    const choices = useChoices()
    const atFirst = useRef([name, when, chips, text, macs] as const)
    const shared = macs !== 'local' || (base?.macs ?? 'local') !== 'local' || (latest?.macs ?? 'local') !== 'local'
    const changed = shared && !!base && !!latest && base.rev !== latest.rev
    const hasSession = chips.some((one) => one.key === 'sessionIds')
    const blocked = base && (!latest || latest.change.what === 'removed') ? 'This hook is no longer available. Your draft is here.'
        : latest?.offline ? 'The Mac that owns this hook is offline. Your draft is here.'
        : shared && (!macGroup || macGroup.id !== initialGroup.current) ? 'Your Mac group changed. Reopen this form.'
        : Array.isArray(macs) && !macs.some((id) => macGroup?.macs.some((mac) => mac.id === id)) ? 'Choose at least one Mac.'
        : null
    const files = useMemo(() => textHookFiles(text).filter((path) => !path.endsWith('/')), [text])

    useEffect(() => {
        if (!mention) return
        let alive = true
        window.api.suggestTextHookFiles(mention.typed).then((paths) => {
            if (!alive) return
            setAnswer({ from: mention.from, paths })
            setPicked(0)
        }).catch(() => undefined)
        return () => {
            alive = false
        }
    }, [mention])

    const found = mention ? offeredFiles(answer, mention) : []
    // typing on leaves fewer of them before the next answer is here
    const picked = Math.max(0, Math.min(pickedAt, found.length - 1))
    const insert = (path: string, from: number, to: number): void => {
        const next = withFileMention(text, from, to, path)
        setText(next.text)
        setMention(path.endsWith('/') ? fileMentionAt(next.text, next.caret) : null)
        requestAnimationFrame(() => {
            area.current?.focus()
            area.current?.setSelectionRange(next.caret, next.caret)
        })
    }
    const take = (path: string): void => {
        if (mention) insert(path, mention.from, mention.to)
    }
    /** The caret may have moved without a key: the menu is only for the `@…` it stands at. */
    const followCaret = (): void => {
        const at = area.current
        const now = at && at.selectionStart === at.selectionEnd ? fileMentionAt(at.value, at.selectionStart) : null
        setMention((was) => (was && now?.from === was.from && now.typed === was.typed ? was : was ? now : was))
    }
    const chooseFile = async (): Promise<void> => {
        const at = area.current?.selectionStart ?? text.length
        const path = await window.api.pickTextHookFile()
        if (path) insert(path, at, at)
    }

    /** What was changed here: an agent may have changed the rest since the form was opened. */
    const changedOnly = (): TextHookInput => {
        const [oldName, oldWhen, oldChips, oldText, oldMacs] = atFirst.current
        return {
            ...(JSON.stringify(macs) !== JSON.stringify(oldMacs) ? { macs } : {}),
            ...(name !== oldName ? { name } : {}),
            ...(when.join() !== oldWhen.join() ? { when } : {}),
            ...(JSON.stringify(chips) !== JSON.stringify(oldChips) ? { for: targetOf(chips) } : {}),
            ...(text !== oldText ? { text } : {})
        }
    }

    const resolveConflict = (keepDraft: boolean) => {
        if (!latest) return
        const edits = keepDraft ? changedOnly() : {}
        const targets = chipsOf(latest.target)
        const scope = latest.macs ?? 'local'
        atFirst.current = [latest.name, latest.when, targets, latest.text, scope]
        setBase(latest)
        setName(edits.name ?? latest.name)
        setWhen(edits.when ?? latest.when)
        setChips(edits.for ? chips : targets)
        setText(edits.text ?? latest.text)
        setMacs(edits.macs ?? scope)
        setMention(null)
        setProblem(null)
    }

    const save = async (): Promise<boolean> => {
        if (busy || changed || blocked) return false
        focusedBefore.current = document.activeElement
        const wait = (waits: boolean): void => {
            setBusy(waits)
            onSaving?.(waits)
        }
        wait(true)
        setProblem(null)
        const input = base ? changedOnly() : { name, when, for: targetOf(chips), text, macs }
        const result = await window.api.saveTextHook(base?.id ?? null, input, base?.ownerId, shared ? base?.rev : undefined)
            .catch((): TextHookResult => ({ ok: false, message: 'It could not be saved.' }))
        wait(false)
        if (result.ok) onDone()
        else {
            setProblem(result.message)
            if (result.status === 409) refresh()
        }
        return result.ok
    }

    // what was off while it saved lost the keyboard
    useEffect(() => {
        const before = focusedBefore.current
        if (!busy && before instanceof HTMLElement && document.activeElement === document.body) before.focus()
    }, [busy])

    const written = JSON.stringify([name, when, chips, text, macs])
    useEffect(() => {
        if (!open) return
        open.current = { changed: () => written !== JSON.stringify(atFirst.current), save }
        return () => {
            open.current = null
        }
    })

    const allowSessions = macs === 'local' && (!macGroup || !base?.ownerId || base.ownerId === macGroup.me)
    const left = choices.filter((choice) => (choice.key !== 'sessionIds' || allowSessions) && !chips.some((one) => sameChip(one, choice)))
    const canAddTarget = left.length > 0 && !chips.includes(ALL)
    const group = (label: string, key: Chip['key']): React.ReactElement | null => {
        const options = left.filter((choice) => choice.key === key)
        return options.length > 0 ? <optgroup label={label}>{options.map((choice) => <option key={choice.value} value={`${key}:${choice.value}`}>{choice.label}</option>)}</optgroup> : null
    }

    return (
        <form
            data-testid="text-hook-form"
            onSubmit={(event) => {
                event.preventDefault()
                void save()
            }}
            onKeyDown={(event) => {
                if (event.key !== 'Escape' || event.nativeEvent.isComposing) return
                // Settings (useModalKeyboard) leaves an Esc someone took
                event.preventDefault()
                event.stopPropagation()
                if (mention && found.length > 0) setMention(null)
                else if (!busy) onDone()
            }}
        >
            <fieldset disabled={busy} className="min-w-0 space-y-3">
                <Button onClick={onDone} data-testid="text-hook-back">
                    <ChevronLeft /> Hooks
                </Button>
                <Field label="Name" htmlFor="text-hook-name">
                    <Input id="text-hook-name" autoFocus value={name} maxLength={TEXT_HOOK_NAME_MAX} onChange={(event) => setName(event.target.value)} placeholder="Before asking" data-testid="text-hook-name" />
                </Field>
                {macGroup && (
                    <div>
                        <HookMacsPicker group={macGroup} ownerId={base?.ownerId} value={macs} onChange={setMacs} hasSession={hasSession} />
                        {changed && latest && (
                            <div className="mt-2">
                                <ReviewHookChanges key={latest.rev} group={macGroup} latest={latest} resolve={resolveConflict} />
                            </div>
                        )}
                    </div>
                )}
                {blocked && <p role="alert" className="text-ds-warning">{blocked}</p>}
                <div className="grid grid-cols-2 gap-3">
                    <fieldset>
                        <legend className="text-ds-ink-2">When</legend>
                        <div className="mt-2 space-y-2">
                            {TEXT_HOOK_WHENS.map((one) => (
                                <label key={one} className="flex items-center gap-2">
                                    <input type="checkbox" checked={when.includes(one)} onChange={(event) => setWhen(TEXT_HOOK_WHENS.filter((other) => (other === one ? event.target.checked : when.includes(other))))} data-testid={`text-hook-when-${one}`} />
                                    {WHEN_LABELS[one]}
                                </label>
                            ))}
                        </div>
                    </fieldset>
                    <Field label="For" htmlFor={canAddTarget ? 'text-hook-add-for' : undefined}>
                        <div className="flex flex-wrap items-center gap-1.5" data-testid="text-hook-for">
                            {chips.map((one) => (
                                <span key={`${one.key}:${one.value}`} data-text-hook-for={`${one.key}:${one.value}`} className="inline-flex items-center gap-1 rounded border border-ds-line bg-white/10 px-2 py-0.5 text-ds-ink max-w-full">
                                    <span className="truncate">{one.label}</span>
                                    <button type="button" aria-label={`Remove ${one.label}`} title={`Remove ${one.label}`} className="ds-focus text-ds-ink-2 hover:text-white" onClick={() => setChips(chips.filter((other) => other !== one))}><X size={11} /></button>
                                </span>
                            ))}
                            {canAddTarget && (
                                <Select
                                    id="text-hook-add-for"
                                    value=""
                                    aria-label="Add who it is for"
                                    data-testid="text-hook-add-for"
                                    className="!w-auto max-w-full"
                                    onChange={(event) => {
                                        const choice = left.find((one) => `${one.key}:${one.value}` === event.target.value)
                                        if (choice) setChips(choice.key === 'all' ? [choice] : [...chips.filter((one) => one.key !== 'all'), choice])
                                    }}
                                >
                                    <option value="">+ Add</option>
                                    <option value="all:all">All sessions</option>
                                    {group('Bots', 'bots')}
                                    {group('Roles', 'roles')}
                                    {group('Tags', 'tags')}
                                    {group('Sessions', 'sessionIds')}
                                </Select>
                            )}
                        </div>
                    </Field>
                </div>
                <div>
                    <div className="flex items-center justify-between gap-2">
                        <label htmlFor="text-hook-text" className="text-ds-control text-ds-ink-2">Text to add — type @ to add a file</label>
                        <Button onClick={() => void chooseFile()} data-testid="text-hook-choose-file"><FilePlus2 /> Choose file…</Button>
                    </div>
                    <TextArea
                        id="text-hook-text"
                        ref={area}
                        value={text}
                        rows={macGroup ? 2 : 5}
                        data-testid="text-hook-text"
                        className="mt-1 !resize-y"
                        onChange={(event) => {
                            setText(event.target.value)
                            setMention(fileMentionAt(event.target.value, event.target.selectionStart))
                        }}
                        onSelect={followCaret}
                        onKeyDown={(event) => {
                            if (!mention || found.length === 0 || event.nativeEvent.isComposing) return
                            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                                event.preventDefault()
                                setPicked((picked + (event.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length)
                            } else if (event.key === 'Enter' || event.key === 'Tab') {
                                event.preventDefault()
                                take(found[picked])
                            }
                        }}
                    />
                    {mention && found.length > 0 && (
                        <ul className="mt-1 rounded border border-ds-line bg-ds-fill overflow-hidden" role="listbox" aria-label="Files" data-testid="text-hook-files-menu">
                            {found.map((path, index) => (
                                <li key={path} role="option" aria-selected={index === picked}>
                                    <ListRow selected={index === picked} aria-pressed={undefined} className="px-2.5 font-mono"
                                        onMouseDown={(event) => event.preventDefault()} onClick={() => take(path)}>
                                        <span className="truncate">{path}</span>
                                    </ListRow>
                                </li>
                            ))}
                        </ul>
                    )}
                </div>
                {files.length > 0 && (
                    <div className="space-y-1" data-testid="text-hook-files">
                        <p className="text-ds-ink-2">{macs === 'local' ? 'Files — read again each time the text is added' : 'Each Mac reads its own files under ~/ when the text is added.'}</p>
                        {files.map((path) => {
                            const saved = base?.files.find((file) => file.path === path)
                            return (
                                <p key={path} className="flex items-center justify-between gap-3 rounded border border-ds-line px-3 py-1.5">
                                    <span className="truncate text-blue-300" title={path}>{path}</span>
                                    {saved && <span className={`shrink-0 ${saved.problem ? 'text-ds-warning' : 'text-ds-ink-2'}`}>{saved.problem ?? `${saved.characters!.toLocaleString('en-US')} characters`}</span>}
                                </p>
                            )
                        })}
                    </div>
                )}
                {problem && <p role="alert" className="text-ds-danger break-words" data-testid="text-hook-problem">{problem}</p>}
                <div className="flex items-center justify-between gap-2">
                    <span className="text-ds-ink-2">{TEXT_HOOK_MAX_CHARACTERS.toLocaleString('en-US')} characters at most, files included</span>
                    <span className="flex gap-2">
                        <Button onClick={onDone}>Cancel</Button>
                        <Button type="submit" variant="primary" disabled={changed || !!blocked || !name.trim() || !text.trim() || when.length === 0 || chips.length === 0} data-testid="text-hook-save">{busy ? 'Saving…' : hook ? 'Save hook' : 'Add hook'}</Button>
                    </span>
                </div>
            </fieldset>
        </form>
    )
}
