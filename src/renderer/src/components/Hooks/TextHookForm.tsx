import React, { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronLeft, FilePlus2, X } from 'lucide-react'
import {
    textHookFiles,
    TEXT_HOOK_MAX_CHARACTERS,
    TEXT_HOOK_NAME_MAX,
    TEXT_HOOK_WHENS,
    type TextHookInput,
    type TextHookTarget,
    type TextHookView,
    type TextHookWhen
} from '../../../../shared/textHooks'
import { SESSION_WORK_ROLES, SESSION_WORK_ROLE_LABELS, type SessionWorkRole } from '../../../../shared/sessionLabels'
import { fileMentionAt, offeredFiles, withFileMention, type FileMention } from './fileMention'
import { WHEN_LABELS } from './textHookWords'

const FIELD = 'w-full rounded bg-black/30 border border-white/10 px-2 py-1.5 text-xs text-white focus:outline-none focus:border-emerald-500/60'
const BUTTON = 'inline-flex items-center gap-1 rounded bg-white/10 px-2 py-1 text-xs hover:bg-white/20 disabled:opacity-40'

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
            const tags = new Map(workspaces.flatMap((w) => w.sessions ?? []).flatMap((s) => s.tags ?? []).map((tag) => [tag.toLowerCase(), tag]))
            setChoices([
                ALL,
                ...(bots?.bots ?? []).map((bot) => chip('bots', bot.name)),
                ...SESSION_WORK_ROLES.map((role) => chip('roles', role)),
                ...[...tags.values()].sort((a, b) => a.localeCompare(b)).map((tag) => chip('tags', tag))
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
    onDone: () => void
    open?: React.MutableRefObject<OpenTextHookForm | null>
}

/** One hook, new or being changed. */
export function TextHookForm({ hook, onDone, open }: TextHookFormProps): React.ReactElement {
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
    const choices = useChoices()
    const atFirst = useRef([name, when, chips, text] as const)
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
        const [oldName, oldWhen, oldChips, oldText] = atFirst.current
        return {
            ...(name !== oldName ? { name } : {}),
            ...(when.join() !== oldWhen.join() ? { when } : {}),
            ...(JSON.stringify(chips) !== JSON.stringify(oldChips) ? { for: targetOf(chips) } : {}),
            ...(text !== oldText ? { text } : {})
        }
    }

    const save = async (): Promise<boolean> => {
        if (busy) return false
        setBusy(true)
        setProblem(null)
        const result = await window.api.saveTextHook(hook?.id ?? null, hook ? changedOnly() : { name, when, for: targetOf(chips), text }).catch(() => ({ ok: false as const, message: 'It could not be saved.' }))
        setBusy(false)
        if (result.ok) onDone()
        else setProblem(result.message)
        return result.ok
    }

    const written = JSON.stringify([name, when, chips, text])
    useEffect(() => {
        if (!open) return
        open.current = { changed: () => written !== JSON.stringify(atFirst.current), save }
        return () => {
            open.current = null
        }
    })

    const left = choices.filter((choice) => !chips.some((one) => sameChip(one, choice)))
    const group = (label: string, key: Chip['key']): React.ReactElement | null => {
        const options = left.filter((choice) => choice.key === key)
        return options.length > 0 ? <optgroup label={label}>{options.map((choice) => <option key={choice.value} value={`${key}:${choice.value}`}>{choice.label}</option>)}</optgroup> : null
    }

    return (
        <form
            className="space-y-3"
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
                else onDone()
            }}
        >
            <button type="button" onClick={onDone} className="inline-flex items-center gap-1 text-gray-400 hover:text-white" data-testid="text-hook-back">
                <ChevronLeft size={12} /> Hooks
            </button>
            <label className="block">
                Name
                <input autoFocus value={name} maxLength={TEXT_HOOK_NAME_MAX} onChange={(event) => setName(event.target.value)} placeholder="Before asking" className={`${FIELD} mt-1`} data-testid="text-hook-name" />
            </label>
            <div className="grid grid-cols-2 gap-3">
                <fieldset>
                    <legend>When</legend>
                    <div className="mt-2 space-y-2">
                        {TEXT_HOOK_WHENS.map((one) => (
                            <label key={one} className="flex items-center gap-2">
                                <input type="checkbox" checked={when.includes(one)} onChange={(event) => setWhen(TEXT_HOOK_WHENS.filter((other) => (other === one ? event.target.checked : when.includes(other))))} data-testid={`text-hook-when-${one}`} />
                                {WHEN_LABELS[one]}
                            </label>
                        ))}
                    </div>
                </fieldset>
                <div>
                    For
                    <div className="mt-2 flex flex-wrap gap-1.5" data-testid="text-hook-for">
                        {chips.map((one) => (
                            <span key={`${one.key}:${one.value}`} data-text-hook-for={`${one.key}:${one.value}`} className="inline-flex items-center gap-1 rounded border border-white/10 bg-white/10 px-2 py-0.5 text-gray-200 max-w-full">
                                <span className="truncate">{one.label}</span>
                                <button type="button" aria-label={`Remove ${one.label}`} title={`Remove ${one.label}`} className="text-gray-500 hover:text-white" onClick={() => setChips(chips.filter((other) => other !== one))}><X size={11} /></button>
                            </span>
                        ))}
                        {left.length > 0 && !chips.includes(ALL) && (
                            <select
                                value=""
                                aria-label="Add who it is for"
                                data-testid="text-hook-add-for"
                                className="rounded bg-white/10 px-1.5 py-0.5 text-xs text-gray-200"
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
                            </select>
                        )}
                    </div>
                </div>
            </div>
            <div>
                <div className="flex items-center justify-between gap-2">
                    <label htmlFor="text-hook-text">Text to add <span className="text-gray-500">— type @ to add a file</span></label>
                    <button type="button" className={BUTTON} onClick={() => void chooseFile()} data-testid="text-hook-choose-file"><FilePlus2 size={11} /> Choose file…</button>
                </div>
                <textarea
                    id="text-hook-text"
                    ref={area}
                    value={text}
                    rows={5}
                    data-testid="text-hook-text"
                    className={`${FIELD} mt-1 resize-y leading-relaxed`}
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
                    <ul className="mt-1 rounded border border-white/10 bg-[#26262a] overflow-hidden" role="listbox" aria-label="Files" data-testid="text-hook-files-menu">
                        {found.map((path, index) => (
                            <li key={path} role="option" aria-selected={index === picked}>
                                <button type="button" onMouseDown={(event) => event.preventDefault()} onClick={() => take(path)} className={`block w-full text-left truncate px-2.5 py-1 font-mono text-gray-200 ${index === picked ? 'bg-blue-500/20' : 'hover:bg-white/5'}`}>{path}</button>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
            {files.length > 0 && (
                <div className="space-y-1" data-testid="text-hook-files">
                    <p className="text-gray-400">Files <span className="text-gray-500">— read again each time the text is added</span></p>
                    {files.map((path) => {
                        const saved = hook?.files.find((file) => file.path === path)
                        return (
                            <p key={path} className="flex items-center justify-between gap-3 rounded border border-white/10 px-3 py-1.5">
                                <span className="truncate text-blue-300" title={path}>{path}</span>
                                {saved && <span className={`shrink-0 ${saved.problem ? 'text-amber-400' : 'text-gray-500'}`}>{saved.problem ?? `${saved.characters!.toLocaleString('en-US')} characters`}</span>}
                            </p>
                        )
                    })}
                </div>
            )}
            {problem && <p role="alert" className="text-red-400 break-words" data-testid="text-hook-problem">{problem}</p>}
            <div className="flex items-center justify-between gap-2">
                <span className="text-gray-500">{TEXT_HOOK_MAX_CHARACTERS.toLocaleString('en-US')} characters at most, files included</span>
                <span className="flex gap-2">
                    <button type="button" className={BUTTON} onClick={onDone}>Cancel</button>
                    <button type="submit" disabled={busy || !name.trim() || !text.trim() || when.length === 0 || chips.length === 0} className="rounded bg-emerald-600 px-3 py-1 text-xs text-white hover:bg-emerald-500 disabled:opacity-40" data-testid="text-hook-save">{hook ? 'Save hook' : 'Add hook'}</button>
                </span>
            </div>
        </form>
    )
}
