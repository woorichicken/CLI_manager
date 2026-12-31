import { useMemo, useRef, useState } from 'react'
import { Plus, X } from 'lucide-react'
import { MAX_TAGS_PER_SESSION, normalizeTag, normalizeTags, splitTagInput, tagsInUse } from '../../../../shared/sessionLabels'
import type { Checklist, Workspace } from '../../../../shared/types'
import type { ChecklistOps } from '../../utils/checklistOps'
import { Button } from '../ui/Button'
import { Input } from '../ui/Field'

interface ChecklistTagsProps {
    tags: string[]
    lists: Checklist[]
    workspaces: Workspace[]
    ops: ChecklistOps
    disabled: boolean
}

const SUGGESTIONS_PER_GROUP = 6

export function ChecklistTags({ tags, lists, workspaces, ops, disabled }: ChecklistTagsProps) {
    const [editing, setEditing] = useState<{ rev?: string } | null>(null)
    const [text, setText] = useState('')
    const addRef = useRef<HTMLButtonElement>(null)
    const full = tags.length >= MAX_TAGS_PER_SESSION
    const close = (): void => {
        setEditing(null)
        setText('')
    }
    const add = (names: string[]): void => {
        if (!editing || disabled || full || !names.length) return
        const next = normalizeTags([...tags, ...names])
        if (next.length !== tags.length) void ops.update({ tags: next }, editing.rev)
        close()
        addRef.current?.focus()
    }

    const checklistTags = useMemo(() => tagsInUse(lists), [lists])
    const sessionTags = useMemo(() => {
        if (!editing) return []
        const known = new Set(checklistTags.map((tag) => tag.toLowerCase()))
        return tagsInUse(workspaces.flatMap((workspace) => workspace.sessions ?? [])).filter((tag) => !known.has(tag.toLowerCase()))
    }, [checklistTags, editing, workspaces])
    const have = new Set(tags.map((tag) => tag.toLowerCase()))
    const query = normalizeTag(text).toLowerCase()
    const suggestions = (label: string, names: string[]) => {
        const matches = names.filter((name) => !have.has(name.toLowerCase()) && name.toLowerCase().includes(query)).slice(0, SUGGESTIONS_PER_GROUP)
        if (!matches.length) return null
        return (
            <div className="mt-3">
                <p className="mb-1.5 text-ds-control text-ds-ink-2">{label}</p>
                <div className="flex flex-wrap gap-2">
                    {matches.map((name) => (
                        <Button key={name} title={name} disabled={disabled} className="max-w-full bg-white/5" onClick={() => add([name])}>
                            <span className="truncate">#{name}</span>
                        </Button>
                    ))}
                </div>
            </div>
        )
    }

    return (
        <div
            data-testid="checklist-tags"
            className="m-2 p-1 scroll-p-1 max-h-[48%] overflow-y-auto shrink-0"
            onKeyDown={(event) => {
                if (!editing || event.key !== 'Escape' || event.nativeEvent.isComposing) return
                event.stopPropagation()
                event.preventDefault()
                close()
                addRef.current?.focus()
            }}
        >
            <div className="flex flex-wrap items-center gap-1.5">
                {tags.map((tag) => (
                    <span key={tag} className="flex max-w-full items-center rounded-[5px] border border-ds-line bg-white/5 pl-1.5 text-ds-control">
                        <span className="break-all">#{tag}</span>
                        <button
                            type="button"
                            aria-label={`Remove #${tag}`}
                            disabled={disabled}
                            className="ds-focus shrink-0 p-1.5 text-ds-ink-2 hover:text-white disabled:opacity-40"
                            onClick={() => {
                                close()
                                void ops.update({ tags: tags.filter((name) => name !== tag) }, ops.headSeen())
                            }}
                        >
                            <X size={11} />
                        </button>
                    </span>
                ))}
                <Button
                    ref={addRef}
                    disabled={disabled || full}
                    title={full ? `Up to ${MAX_TAGS_PER_SESSION} tags` : disabled ? 'Tags need a current copy from an up-to-date Mac.' : undefined}
                    aria-expanded={!!editing}
                    className={editing ? 'bg-ds-selected !border-blue-400/40 !text-blue-200' : ''}
                    onClick={() => editing ? close() : setEditing({ rev: ops.headSeen() })}
                >
                    <Plus /> Add tag
                </Button>
            </div>
            {editing && !full && (
                <div className="mt-2 max-w-[320px] rounded-lg border border-ds-line bg-ds-surface p-3 shadow-lg">
                    <Input
                        autoFocus
                        aria-label="Find or create a tag"
                        placeholder="Find or create a tag"
                        disabled={disabled}
                        value={text}
                        onChange={(event) => setText(event.target.value)}
                        onKeyDown={(event) => {
                            if (event.nativeEvent.isComposing || event.key !== 'Enter') return
                            event.preventDefault()
                            add(splitTagInput(text))
                        }}
                    />
                    {query && (
                        <p className="mt-1.5 text-ds-meta text-ds-ink-2">Press Enter to add. Separate tags with commas.</p>
                    )}
                    {suggestions('Checklist tags', checklistTags)}
                    {suggestions('From sessions', sessionTags)}
                </div>
            )}
        </div>
    )
}
