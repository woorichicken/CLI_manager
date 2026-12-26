import { useRef, useState } from 'react'
import type { ChecklistOps } from '../../utils/checklistOps'

interface DueEdit {
    of?: string | null
    seen: string | undefined
    saved: Promise<void>
    refused?: boolean
}

export function useDueSaves(of: string | null, ops: ChecklistOps): { refusals: number; start: () => void; save: (due: string | null) => void } {
    const edit = useRef<DueEdit>({ seen: undefined, saved: Promise.resolve() })
    const [refusals, setRefusals] = useState(0)
    return {
        refusals,
        start: () => {
            edit.current = { of, seen: ops.headSeen(), saved: Promise.resolve() }
        },
        save: (due) => {
            const from = edit.current
            const send = async (): Promise<void> => {
                if (from.refused) return
                const answer = await ops.update({ due }, from.seen)
                if (answer.ok && answer.headRev) from.seen = answer.headRev
                if (answer.ok || !answer.changed) return
                from.refused = true
                const open = edit.current
                if (open.of !== from.of || open.seen !== from.seen) return
                open.refused = true
                setRefusals((n) => n + 1)
            }
            from.saved = from.saved.then(send, send)
        }
    }
}
