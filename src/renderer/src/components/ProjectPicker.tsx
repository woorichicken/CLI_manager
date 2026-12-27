import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { Workspace } from '../../../shared/types'
import { Input } from './ui'
import { findProjects } from '../utils/findProjects'

interface ProjectPickerProps {
    id: string
    workspaces: Workspace[]
    value: string
    onChange: (workspaceId: string) => void
    /** Enter while the list is shut: what Enter does in the form's other boxes. */
    onSubmit: () => void
}

/** The New session window's Project: shows the one chosen, and typing in it finds another by name or folder. */
export function ProjectPicker({ id, workspaces, value, onChange, onSubmit }: ProjectPickerProps): React.ReactElement {
    const [open, setOpen] = useState(false)
    /** null: nothing typed since the list opened */
    const [query, setQuery] = useState<string | null>(null)
    const [index, setIndex] = useState(0)
    const input = useRef<HTMLInputElement>(null)
    const list = useRef<HTMLUListElement>(null)
    const listId = useId()
    const chosen = workspaces.find((workspace) => workspace.id === value)
    const found = findProjects(workspaces, query ?? '')
    const current = Math.min(index, found.length - 1)

    useLayoutEffect(() => {
        const menu = list.current
        const panel = menu?.closest<HTMLElement>('[data-related-new-form]')
        if (!menu || !panel) return
        const fit = (): void => {
            const top = menu.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop
            menu.style.maxHeight = `min(13rem, ${Math.max(48, panel.clientHeight - top)}px)`
        }
        fit()
        const observer = new ResizeObserver(fit)
        observer.observe(panel)
        return () => observer.disconnect()
    }, [open])

    useEffect(() => {
        if (open) list.current?.children[current]?.scrollIntoView({ block: 'nearest' })
    }, [open, current, query])

    const show = (): void => {
        if (open) return
        setQuery(null)
        setIndex(Math.max(0, workspaces.findIndex((workspace) => workspace.id === value)))
        setOpen(true)
        input.current?.select()
    }
    const shut = (): void => {
        setOpen(false)
        setQuery(null)
    }
    const pick = (workspace: Workspace | undefined): void => {
        if (!workspace) return
        onChange(workspace.id)
        shut()
    }

    const onKeyDown = (event: React.KeyboardEvent): void => {
        if (event.nativeEvent.isComposing || event.keyCode === 229) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault()
            if (!open) return show()
            if (found.length > 0) setIndex((current + (event.key === 'ArrowDown' ? 1 : -1) + found.length) % found.length)
        } else if (event.key === 'Enter' && !event.repeat) {
            event.preventDefault()
            if (open) pick(found[current])
            else onSubmit()
        } else if (event.key === 'Escape' && open) {
            event.preventDefault()
            event.stopPropagation()
            shut()
        }
    }

    return (
        <div className="relative min-w-0">
            <Input
                ref={input}
                id={id}
                role="combobox"
                aria-expanded={open}
                aria-controls={listId}
                aria-autocomplete="list"
                aria-activedescendant={open && found[current] ? `${listId}-${found[current].id}` : undefined}
                autoComplete="off"
                spellCheck={false}
                value={query ?? chosen?.name ?? ''}
                title={chosen?.path}
                onChange={(event) => {
                    setQuery(event.target.value)
                    setIndex(0)
                    setOpen(true)
                }}
                onClick={show}
                onFocus={(event) => event.target.select()}
                onBlur={shut}
                onKeyDown={onKeyDown}
                className="pr-6 truncate"
                data-related-new-workspace={value}
            />
            <ChevronDown size={12} className="absolute right-2 top-1/2 -translate-y-1/2 text-gray-500 pointer-events-none" aria-hidden />
            {open && (
                <ul
                    ref={list}
                    id={listId}
                    role="listbox"
                    aria-label="Projects"
                    className="absolute left-0 right-0 top-full mt-1 z-20 overflow-y-auto rounded border border-white/15 bg-[#1b1b22] py-1 shadow-2xl"
                    data-project-list
                >
                    {found.map((workspace, i) => (
                        <li
                            key={workspace.id}
                            id={`${listId}-${workspace.id}`}
                            role="option"
                            aria-selected={i === current}
                            data-project-option={workspace.id}
                            onMouseDown={(event) => event.preventDefault()}
                            onMouseMove={() => { if (i !== current) setIndex(i) }}
                            onClick={() => pick(workspace)}
                            title={workspace.path}
                            className={`px-2 py-1 cursor-pointer ${i === current ? 'bg-blue-500/25' : ''}`}
                        >
                            <div className={`truncate text-xs ${workspace.id === value ? 'text-blue-200' : 'text-gray-100'}`}>{workspace.name}</div>
                            {/* cut at its start: the end of a path is what tells two apart */}
                            <div className="truncate text-left text-[10px] text-gray-500 [direction:rtl]"><bdi dir="ltr">{workspace.path}</bdi></div>
                        </li>
                    ))}
                    {found.length === 0 && <li className="px-2 py-1 text-xs text-gray-500" data-project-none>No project matches</li>}
                </ul>
            )}
        </div>
    )
}
