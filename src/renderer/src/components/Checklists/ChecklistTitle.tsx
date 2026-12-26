import { useEffect, useRef, useState } from 'react'
import type { ChecklistOps } from '../../utils/checklistOps'

/** The checklist's title: double-click renames it, Enter or leaving the field saves, Esc drops the edit. */
export function ChecklistTitle({ title, locked, ops }: { title: string; locked: boolean; ops: ChecklistOps }) {
    const [draft, setDraft] = useState<string | null>(null)
    // the title as it was when the edit began
    const seenRef = useRef<{ title: string; rev: string | undefined }>({ title: '', rev: undefined })

    const commit = (): void => {
        leaveRef.current = null
        setDraft(null)
        const next = draft?.replace(/\s+/g, ' ').trim()
        if (next && next !== seenRef.current.title) void ops.update({ title: next }, seenRef.current.rev)
    }
    // taken away while it is edited (the tab goes behind, another checklist takes its place): no blur comes
    const leaveRef = useRef<(() => void) | null>(null)
    leaveRef.current = draft === null ? null : commit
    useEffect(() => () => leaveRef.current?.(), [])

    if (draft !== null) {
        return (
            <input
                data-testid="checklist-title-input"
                autoFocus
                value={draft}
                onChange={(e) => setDraft(e.target.value)}
                onBlur={() => leaveRef.current?.()}
                onKeyDown={(e) => {
                    e.stopPropagation()
                    if (e.key === 'Enter') e.currentTarget.blur()
                    if (e.key !== 'Escape') return
                    leaveRef.current = null
                    setDraft(null)
                }}
                maxLength={200}
                className="flex-1 min-w-0 bg-white/10 rounded px-1 -mx-1 text-[15px] font-semibold outline-none"
            />
        )
    }
    return (
        <span
            data-testid="checklist-title"
            onDoubleClick={() => {
                if (locked) return
                seenRef.current = { title, rev: ops.headSeen() }
                setDraft(title)
            }}
            title={`${title} — double-click to rename`}
            className="flex-1 min-w-0 truncate text-[15px] font-semibold cursor-default"
        >
            {title}
        </span>
    )
}
