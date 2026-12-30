import { useRef, useState } from 'react'
import type { ChecklistOpResult } from '../../utils/checklistOps'

interface DueEdit {
    of?: string | null
    seen: string | undefined
    saved: Promise<void>
    refused?: boolean
}

/** The saves of one deadline, in order, each from what the one before left. `seen`: its revision as shown now. */
export function useDueSaves(
    of: string | null,
    seen: () => string | undefined,
    update: (due: string | null, seen?: string) => Promise<ChecklistOpResult>,
    onRefused?: () => void
): { refusals: number; start: () => void; save: (due: string | null) => void } {
    const edit = useRef<DueEdit>({ seen: undefined, saved: Promise.resolve() })
    const [refusals, setRefusals] = useState(0)
    return {
        refusals,
        start: () => {
            edit.current = { of, seen: seen(), saved: Promise.resolve() }
        },
        save: (due) => {
            const from = edit.current
            const send = async (): Promise<void> => {
                if (from.refused) return
                const answer = await update(due, from.seen)
                if (answer.ok && answer.rev !== undefined) from.seen = answer.rev
                if (answer.ok || !answer.changed) return
                from.refused = true
                const open = edit.current
                if (open.of !== from.of || open.seen !== from.seen) return
                open.refused = true
                setRefusals((n) => n + 1)
                onRefused?.()
            }
            from.saved = from.saved.then(send, send)
        }
    }
}
