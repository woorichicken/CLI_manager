import { useLayoutEffect, useRef, useState } from 'react'
import { Star } from 'lucide-react'
import { CHECKLIST_STAR_UNSUPPORTED } from '../../../../shared/sharedChecklists'
import { ownerMacName } from '../../../../shared/sharedCrons'
import { checklistKey, type CurrentChecklist, type HeaderChecklist } from '../../hooks/useChecklists'
import type { ChecklistInPanel, ChecklistOpResult } from '../../utils/checklistOps'
import { Button } from '../ui'

async function updateStar(list: HeaderChecklist, starred: boolean, detail?: ChecklistInPanel): Promise<ChecklistOpResult> {
    if (detail) return detail.ops.update({ starred })
    if (!list.other) {
        return await window.api.updateChecklist(list.id, { starred })
            ? { ok: true } : { ok: false, message: 'Could not change the star.' }
    }
    const { mac } = list.other
    const read = await window.api.getOwnerChecklist(mac.id, list.id)
    if (!read.ok) return read
    const { checklist } = read.value
    if (checklist.starred === undefined) return { ok: false, message: CHECKLIST_STAR_UNSUPPORTED }
    if (checklist.starred === starred) return { ok: true }
    return window.api.editOwnerChecklist(mac.id, list.id, { kind: 'update', starred })
}

export function useChecklistStars({ current, checklists, onMac, tag }: CurrentChecklist, panel: ChecklistInPanel) {
    const lastPress = useRef<{ key: string; order: HeaderChecklist[]; until: number } | null>(null)
    useLayoutEffect(() => {
        lastPress.current = null
    }, [onMac, tag])
    useLayoutEffect(() => {
        const press = lastPress.current
        if (!press) return
        if (checklists.some((list, i) => press.order[i] && checklistKey(list) !== checklistKey(press.order[i]))) {
            press.until = performance.now() + 400
        }
        press.order = checklists
    }, [checklists])
    const [pending, setPending] = useState(new Set<string>())
    const [failure, setFailure] = useState<{ key: string; message: string } | null>(null)
    return (list: HeaderChecklist) => {
        const key = checklistKey(list)
        const detail = current && checklistKey(current) === key ? panel : undefined
        const mac = list.other?.mac
        const original = detail?.titleWhole ? detail.shown : null
        const starred = (original ?? list).starred === true
        const busy = pending.has(key)
        const reason = mac && (!mac.direct || !mac.reachable || mac.older) ? detail?.problem ?? `Can't reach ${ownerMacName(mac)} directly. Nothing was changed.`
            : mac && original && original.starred === undefined ? CHECKLIST_STAR_UNSUPPORTED : null
        const toggle = async (mouseInList: boolean): Promise<void> => {
            if (busy || reason) return
            const last = lastPress.current
            if (mouseInList && last && last.key !== key && performance.now() < last.until) return
            lastPress.current = { key, order: checklists, until: last?.until ?? 0 }
            setFailure(null)
            setPending(entries => new Set(entries).add(key))
            try {
                const result = await updateStar(list, !starred, detail)
                if (!result.ok && !detail) setFailure({ key, message: result.message })
            } catch {
                setFailure({ key, message: 'Could not confirm the star. Check the list before trying again.' })
            } finally {
                setPending(entries => {
                    const next = new Set(entries)
                    next.delete(key)
                    return next
                })
            }
        }
        return { title: list.title, starred, busy, reason, toggle, error: failure?.key === key ? failure.message : null }
    }
}

export type ChecklistStars = ReturnType<typeof useChecklistStars>

export function ChecklistStar({ state, row = false }: { state: ReturnType<ChecklistStars>; row?: boolean }) {
    const { title, starred, busy, reason, toggle } = state
    const button = useRef<HTMLButtonElement>(null)
    useLayoutEffect(() => {
        if (row && button.current === document.activeElement) button.current?.parentElement?.scrollIntoView({ block: 'nearest' })
    }, [starred, row])
    const position = row ? 'absolute top-3 right-1' : ''
    const visibility = row && !starred ? 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100' : ''
    return (
        <Button
            ref={button}
            iconOnly
            data-testid="checklist-star"
            data-checklist-control={row ? 'star' : undefined}
            aria-label={`Star ${title}`}
            aria-pressed={starred}
            aria-disabled={busy || !!reason}
            aria-description={reason ?? undefined}
            title={reason ?? (busy ? 'Waiting for the checklist…' : starred ? 'Remove star' : 'Star this checklist')}
            className={`${position} ${visibility} !border-transparent ${reason ? 'cursor-not-allowed [&_svg]:opacity-40' : 'hover:bg-white/10'} [&_svg]:!size-3 ${starred ? '!text-amber-400' : '!text-ds-ink-2 hover:!text-ds-ink'}`}
            onClick={event => void toggle(row && event.detail > 0)}
        >
            <Star fill={starred ? 'currentColor' : 'none'} />
        </Button>
    )
}
