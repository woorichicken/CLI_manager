import React, { useEffect, useRef, useState } from 'react'
import { Check, ChevronDown, EyeOff, Trash2 } from 'lucide-react'
import { focusSetFor, hideIsEmpty, MAP_FOCUS_NAME_MAX } from './mapHidden'
import { applyMapFocus, deleteMapFocus, saveMapFocus, showAllInMap, useMapHidden } from './mapHiddenStore'

const ROW = 'w-full flex items-center gap-2 px-2 py-1 rounded text-left text-[12px] text-gray-300 hover:bg-white/10 hover:text-white'

interface MapFocusMenuProps {
    hiddenCount: number
}

export function MapFocusMenu({ hiddenCount }: MapFocusMenuProps): React.ReactElement {
    const { hide, sets } = useMapHidden()
    const [open, setOpen] = useState(false)
    const [naming, setNaming] = useState(false)
    const [name, setName] = useState('')
    const boxRef = useRef<HTMLDivElement>(null)
    const chipRef = useRef<HTMLButtonElement>(null)
    const nameRef = useRef<HTMLInputElement>(null)
    const current = focusSetFor(sets, hide)
    const hiding = !hideIsEmpty(hide)

    const close = (focusChip: boolean): void => {
        setOpen(false)
        setNaming(false)
        if (focusChip) chipRef.current?.focus()
    }

    useEffect(() => {
        if (!open) return
        requestAnimationFrame(() => boxRef.current?.querySelector<HTMLElement>('[data-map-focus-menu] button:not(:disabled)')?.focus())
        const onDown = (event: MouseEvent): void => {
            if (!boxRef.current?.contains(event.target as Node)) close(false)
        }
        const onKey = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            close(true)
        }
        window.addEventListener('mousedown', onDown, true)
        window.addEventListener('keydown', onKey, true)
        return () => {
            window.removeEventListener('mousedown', onDown, true)
            window.removeEventListener('keydown', onKey, true)
        }
    }, [open])

    useEffect(() => {
        if (!naming) return
        setName(current?.name ?? '')
        requestAnimationFrame(() => {
            nameRef.current?.focus()
            nameRef.current?.select()
        })
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [naming])

    const save = (): void => {
        if (!name.trim()) return
        saveMapFocus(name)
        close(true)
    }

    return (
        <div className="flex items-center gap-2 text-[12px]" data-map-focus>
            <div className="relative" ref={boxRef}>
                <button
                    ref={chipRef}
                    type="button"
                    onClick={() => (open ? close(false) : setOpen(true))}
                    aria-haspopup="menu"
                    aria-expanded={open}
                    title="Hide projects, branches or sessions in the Map — and keep a set of them under a name. Nothing else changes: the sidebar, the Board, the tabs and notifications show everything."
                    className={`flex items-center gap-1 max-w-[180px] rounded-md border px-2 py-0.5 ${current ? 'border-blue-500/30 bg-blue-500/10 text-blue-200' : 'border-white/10 bg-white/[0.03] text-gray-300 hover:text-white'}`}
                    data-map-focus-chip={current ? current.name : ''}
                >
                    <EyeOff size={12} className="shrink-0" />
                    <span className="truncate">{current ? current.name : 'Focus'}</span>
                    <ChevronDown size={12} className="shrink-0" />
                </button>
                {open && (
                    <div
                        role="menu"
                        className="absolute left-0 top-full mt-1 z-30 w-[260px] rounded-lg border border-white/10 bg-gray-900/95 backdrop-blur shadow-xl p-1.5"
                        data-map-focus-menu
                    >
                        {sets.length > 0 && (
                            <div className="mb-1">
                                {sets.map(set => (
                                    <div key={set.name} className="group flex items-center" data-map-focus-set={set.name}>
                                        <button
                                            type="button"
                                            role="menuitemradio"
                                            aria-checked={current?.name === set.name}
                                            className={`${ROW} min-w-0 flex-1`}
                                            onClick={() => {
                                                applyMapFocus(set.name)
                                                close(true)
                                            }}
                                            data-map-focus-apply={set.name}
                                        >
                                            <span className="w-3 shrink-0">{current?.name === set.name && <Check size={12} />}</span>
                                            <span className="truncate">{set.name}</span>
                                        </button>
                                        <button
                                            type="button"
                                            className="shrink-0 p-1 rounded text-gray-500 hover:text-red-300 hover:bg-white/10"
                                            title={`Delete «${set.name}» — what is hidden now stays hidden`}
                                            aria-label={`Delete ${set.name}`}
                                            onClick={() => deleteMapFocus(set.name)}
                                            data-map-focus-delete={set.name}
                                        >
                                            <Trash2 size={11} />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                        <button
                            type="button"
                            role="menuitemradio"
                            aria-checked={!hiding}
                            className={ROW}
                            onClick={() => {
                                showAllInMap()
                                close(true)
                            }}
                            data-map-focus-none
                        >
                            <span className="w-3 shrink-0">{!hiding && <Check size={12} />}</span>
                            <span>None — show everything</span>
                        </button>
                        <div className="border-t border-white/10 my-1" />
                        {naming ? (
                            <form
                                className="flex items-center gap-1 px-1"
                                onSubmit={event => {
                                    event.preventDefault()
                                    save()
                                }}
                            >
                                <input
                                    ref={nameRef}
                                    value={name}
                                    maxLength={MAP_FOCUS_NAME_MAX}
                                    onChange={event => setName(event.target.value)}
                                    onKeyDown={event => {
                                        if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault()
                                    }}
                                    placeholder="Name, e.g. Home"
                                    aria-label="Name for what is hidden now"
                                    className="min-w-0 flex-1 bg-white/5 border border-white/10 rounded px-2 py-1 text-[12px] text-gray-200 outline-none focus:border-blue-500/50"
                                    data-map-focus-name
                                />
                                <button type="submit" disabled={!name.trim()} className="shrink-0 px-2 py-1 rounded text-[12px] text-blue-200 hover:bg-white/10 disabled:opacity-40" data-map-focus-save>
                                    Save
                                </button>
                            </form>
                        ) : (
                            <button
                                type="button"
                                className={`${ROW} disabled:opacity-40 disabled:hover:bg-transparent`}
                                disabled={!hiding}
                                title={hiding ? 'Keep what is hidden now under a name' : 'Hide something first — right-click a pill › Hide in Map'}
                                onClick={() => setNaming(true)}
                                data-map-focus-save-as
                            >
                                <span className="w-3 shrink-0" />
                                <span>Save current as…</span>
                            </button>
                        )}
                    </div>
                )}
            </div>
            {hiddenCount > 0 && (
                <span className="flex items-center gap-1.5 text-gray-400 whitespace-nowrap">
                    <span data-map-hidden-count={hiddenCount}>{hiddenCount} hidden</span>
                    <span aria-hidden>·</span>
                    <button type="button" className="text-blue-300 hover:text-blue-200 hover:underline" onClick={showAllInMap} data-map-show-all>
                        Show all
                    </button>
                </span>
            )}
        </div>
    )
}
