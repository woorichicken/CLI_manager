import React, { useMemo, useState } from 'react'
import clsx from 'clsx'
import type { NoticeDraft, NoticeMacs, NoticeTarget, SessionFolder } from '../../../../shared/types'
import { SESSION_WORK_ROLES, SESSION_WORK_ROLE_LABELS, type SessionWorkRole } from '../../../../shared/sessionLabels'
import { previewPrefix, todayKey, untilForDays } from './noticeFormat'

/** A session the form can pick, as the page lists them. */
export interface NoticePickSession {
    id: string
    name: string
    workspaceName: string
    tags: string[]
    agent: boolean
}

type Who = 'all' | 'sessions' | 'folders' | 'tags' | 'roles'
type Length = 'today' | 'days' | 'released'

const WHO_LABELS: Record<Who, string> = { all: 'All sessions', sessions: 'Sessions', folders: 'Session folder', tags: 'Tag', roles: 'Role' }
const DEFAULT_DAYS = 3
const MAX_DAYS = 366

const choiceClass = (chosen: boolean): string =>
    clsx('h-7 px-2.5 rounded text-xs border transition-colors', chosen ? 'border-blue-400/60 bg-blue-500/15 text-blue-100' : 'border-white/10 text-gray-400 hover:bg-white/5')

interface NoticeFormProps {
    sessions: NoticePickSession[]
    folders: SessionFolder[]
    /** The other Macs a notice can go to; none: the choice is not shown. */
    macs: Array<{ id: string; name: string }>
    /** They are the person's group (decision 0035). */
    grouped: boolean
    onPost: (draft: NoticeDraft) => Promise<string | null>
    onCancel: () => void
}

/** A new notice: the words, who gets them, and how long they last. Posting hands it to main; nothing is typed here. */
export function NoticeForm({ sessions, folders, macs, grouped, onPost, onCancel }: NoticeFormProps): React.ReactElement {
    const [text, setText] = useState('')
    const [who, setWho] = useState<Who>('all')
    const [picked, setPicked] = useState<Set<string>>(new Set())
    const [query, setQuery] = useState('')
    const [onMacs, setOnMacs] = useState<NoticeMacs>('all')
    const [length, setLength] = useState<Length>('today')
    const [daysText, setDaysText] = useState(String(DEFAULT_DAYS))
    const [error, setError] = useState<string | null>(null)
    const [posting, setPosting] = useState(false)

    const tags = useMemo(() => {
        const seen = new Map<string, string>()
        for (const session of sessions) for (const tag of session.tags) if (!seen.has(tag.toLowerCase())) seen.set(tag.toLowerCase(), tag)
        return [...seen.values()].sort((a, b) => a.localeCompare(b))
    }, [sessions])

    const choices: Array<{ id: string; label: string; hint?: string }> = useMemo(() => {
        if (who === 'sessions') {
            const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
            return sessions
                .filter((s) => words.every((w) => `${s.name} ${s.workspaceName}`.toLowerCase().includes(w)))
                .map((s) => ({ id: s.id, label: s.name, hint: s.agent ? s.workspaceName : `${s.workspaceName} · shell, skipped` }))
        }
        if (who === 'folders') return folders.map((f) => ({ id: f.id, label: f.name }))
        if (who === 'tags') return tags.map((t) => ({ id: t, label: `#${t}` }))
        if (who === 'roles') return SESSION_WORK_ROLES.map((r) => ({ id: r, label: SESSION_WORK_ROLE_LABELS[r] }))
        return []
    }, [who, query, sessions, folders, tags])

    const days = /^\d+$/.test(daysText.trim()) ? Number(daysText) : NaN
    const daysValid = days >= 1 && days <= MAX_DAYS
    const until = length === 'released' ? null : length === 'today' ? todayKey() : daysValid ? untilForDays(days) : null

    // chosen sessions already say which Macs; session folders exist on this one only
    const asksMacs = macs.length > 0 && who !== 'folders' && who !== 'sessions'
    const chosenMacs = Array.isArray(onMacs) ? onMacs : []
    const toggleMac = (id: string): void => {
        const next = chosenMacs.includes(id) ? chosenMacs.filter((mac) => mac !== id) : [...chosenMacs, id]
        setOnMacs(next.length ? next : 'all')
    }

    const chooseWho = (next: Who): void => {
        setWho(next)
        setPicked(new Set())
        setQuery('')
    }
    const toggle = (id: string): void => {
        setPicked((current) => {
            const next = new Set(current)
            if (next.has(id)) next.delete(id)
            else next.add(id)
            return next
        })
    }

    const target = (): NoticeTarget | null => {
        if (who === 'all') return { all: true }
        const ids = [...picked]
        if (ids.length === 0) return null
        if (who === 'sessions') return { sessionIds: ids }
        if (who === 'folders') return { folderIds: ids }
        if (who === 'tags') return { tags: ids }
        return { roles: ids as SessionWorkRole[] }
    }

    const post = async (): Promise<void> => {
        const to = target()
        if (!text.trim()) return setError('Write what the sessions should know.')
        if (!to) return setError(`Pick at least one ${WHO_LABELS[who].toLowerCase()}.`)
        if (length === 'days' && !daysValid) return setError(`Days must be a whole number from 1 (today only) to ${MAX_DAYS}.`)
        setPosting(true)
        setError(null)
        const refused = await onPost({ text, target: to, until, ...(asksMacs ? { macs: onMacs } : {}) })
        setPosting(false)
        if (refused) setError(refused)
    }

    return (
        <div data-notice-form className="rounded-lg border border-white/10 bg-white/[0.03] p-3 space-y-3">
            <textarea
                data-notice-text
                autoFocus
                value={text}
                onChange={(event) => setText(event.target.value)}
                placeholder="What every session should know — e.g. Today Claude runs on the work account."
                rows={3}
                className="w-full resize-y rounded bg-black/30 border border-white/10 px-2 py-1.5 text-sm text-gray-100 placeholder:text-gray-500 outline-none focus:border-blue-400/60"
            />
            <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="Who gets it">
                <span className="text-[11px] uppercase tracking-wider text-gray-500 mr-1">To</span>
                {(Object.keys(WHO_LABELS) as Who[]).map((option) => (
                    <button
                        key={option}
                        type="button"
                        role="radio"
                        aria-checked={who === option}
                        data-notice-who={option}
                        onClick={() => chooseWho(option)}
                        className={choiceClass(who === option)}
                    >
                        {WHO_LABELS[option]}
                    </button>
                ))}
            </div>
            {who !== 'all' && (
                <div className="rounded border border-white/10 bg-black/20">
                    {who === 'sessions' && (
                        <input
                            data-notice-session-search
                            value={query}
                            onChange={(event) => setQuery(event.target.value)}
                            placeholder="Filter sessions"
                            className="w-full bg-transparent border-b border-white/10 px-2 py-1.5 text-xs text-gray-200 placeholder:text-gray-500 outline-none"
                        />
                    )}
                    <div className="max-h-44 overflow-y-auto py-1">
                        {choices.length === 0 && <p className="px-2 py-2 text-xs text-gray-500">Nothing to pick.</p>}
                        {choices.map((choice) => (
                            <label key={choice.id} data-notice-choice={choice.id} className="flex items-center gap-2 px-2 py-1 text-xs text-gray-200 hover:bg-white/5 cursor-pointer">
                                <input type="checkbox" checked={picked.has(choice.id)} onChange={() => toggle(choice.id)} />
                                <span className="truncate">{choice.label}</span>
                                {choice.hint && <span className="ml-auto truncate text-[10px] text-gray-500">{choice.hint}</span>}
                            </label>
                        ))}
                    </div>
                </div>
            )}
            {asksMacs && (
                <div data-notice-macs className="flex flex-wrap items-center gap-1.5" role="group" aria-label="On which Macs">
                    <span className="text-[11px] uppercase tracking-wider text-gray-500 mr-1">On</span>
                    {([['all', grouped ? 'Whole group' : 'All Macs'], ['this', 'This Mac']] as const).map(([option, label]) => (
                        <button key={option} type="button" aria-pressed={onMacs === option} data-notice-mac={option} onClick={() => setOnMacs(option)} className={choiceClass(onMacs === option)}>{label}</button>
                    ))}
                    {macs.map((mac) => (
                        <button key={mac.id} type="button" aria-pressed={chosenMacs.includes(mac.id)} data-notice-mac={mac.id} onClick={() => toggleMac(mac.id)} className={choiceClass(chosenMacs.includes(mac.id))}>{mac.name}</button>
                    ))}
                    {chosenMacs.length > 0 && <span className="text-[11px] text-gray-500">and this Mac</span>}
                </div>
            )}
            {who === 'folders' && macs.length > 0 && <p data-notice-folder-local className="text-[11px] text-gray-500">Session folders differ between Macs, so this goes to this Mac only.</p>}
            <div className="flex flex-wrap items-center gap-1.5" role="radiogroup" aria-label="How long">
                <span className="text-[11px] uppercase tracking-wider text-gray-500 mr-1">For</span>
                {([['today', 'Today'], ['days', 'Days'], ['released', 'Until released']] as Array<[Length, string]>).map(([option, label]) => (
                    <button
                        key={option}
                        type="button"
                        role="radio"
                        aria-checked={length === option}
                        data-notice-length={option}
                        onClick={() => setLength(option)}
                        className={choiceClass(length === option)}
                    >
                        {label}
                    </button>
                ))}
                {length === 'days' && (
                    <input
                        data-notice-days
                        type="number"
                        min={1}
                        max={MAX_DAYS}
                        value={daysText}
                        onChange={(event) => setDaysText(event.target.value)}
                        aria-invalid={!daysValid}
                        aria-label="Days, today included"
                        className="h-7 w-16 rounded bg-black/30 border border-white/10 px-2 text-xs text-gray-100 outline-none focus:border-blue-400/60"
                    />
                )}
                <span data-notice-preview className="ml-auto text-[11px] text-gray-500 font-mono">{length === 'days' && !daysValid ? '' : previewPrefix(until)}</span>
            </div>
            <div className="p-3 bg-blue-500/10 border border-blue-500/20 rounded">
                <p className="text-xs text-blue-200">
                    <strong>Tip:</strong> Each agent session gets it once, typed while it rests — never over a question or text in its input box, never into a shell. Sessions opened while it lasts get it too.{macs.length > 0 && ' Each Mac types into its own sessions; one that is off gets it when it answers.'}
                </p>
            </div>
            {error && <p data-notice-error className="text-xs text-red-300">{error}</p>}
            <div className="flex justify-end gap-2">
                <button type="button" onClick={onCancel} className="h-7 px-3 rounded text-xs text-gray-300 hover:bg-white/10">Cancel</button>
                <button
                    type="button"
                    data-notice-post
                    disabled={posting}
                    onClick={() => void post()}
                    className="h-7 px-3 rounded text-xs bg-blue-500/80 text-white hover:bg-blue-500 disabled:opacity-50"
                >
                    Post notice
                </button>
            </div>
        </div>
    )
}
