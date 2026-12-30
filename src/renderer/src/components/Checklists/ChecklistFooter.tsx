import React, { useEffect, useRef, useState } from 'react'
import { Button } from '../ui'
import { Eye, EyeOff, Trash2 } from 'lucide-react'
import type { Checklist } from '../../../../shared/types'
import type { ItemOrder } from './useItemOrder'

const DELETE_CONFIRM_MS = 3000

interface ChecklistFooterProps {
    checklist: Checklist
    order: ItemOrder
    locked: boolean
    /** Delete was pressed on its row: it is asked about here, once `onAsked` was told. */
    askDelete: boolean
    onAsked: () => void
    /** Its revision as it is on screen now, on another Mac. What is deleted is what was there at the first press. */
    seen: string | undefined
    onRemove: (seen: string | undefined) => void
}

export function ChecklistFooter({ checklist, order, locked, askDelete, onAsked, seen, onRemove }: ChecklistFooterProps): React.ReactElement {
    const [confirming, setConfirming] = useState<{ from: 'here' | 'menu'; seen: string | undefined } | null>(null)
    const deleteButton = useRef<HTMLButtonElement>(null)
    // before the next: the checklist it is asked about may be another one
    const what = JSON.stringify([checklist.title, checklist.items.map((item) => item.id)])
    useEffect(() => setConfirming(null), [what])
    useEffect(() => {
        if (!askDelete) return
        onAsked()
        if (locked) return
        setConfirming({ from: 'menu', seen })
        deleteButton.current?.focus()
    }, [askDelete, locked, onAsked, seen])
    useEffect(() => {
        if (!confirming) return
        const timer = setTimeout(() => setConfirming(null), DELETE_CONFIRM_MS)
        return () => clearTimeout(timer)
    }, [confirming])

    return (
        <div className="flex items-center justify-between gap-2 flex-wrap px-3 py-2 shrink-0 text-ds-ink-2">
            <Button
                data-testid="checklist-hide-done"
                onClick={order.toggleHideDone}
                aria-pressed={order.hideDone}
                title={order.hideDone ? 'Show the done items again' : 'Hide the done items — on this Mac, in every checklist'}
                className={order.hideDone ? 'bg-ds-selected !border-blue-400/40 !text-blue-200' : ''}
            >
                {order.hideDone ? <><Eye /> {order.hidden} hidden</> : <><EyeOff /> Hide done</>}
            </Button>
            <Button
                ref={deleteButton}
                data-testid="checklist-delete"
                data-state={confirming ? 'confirm' : 'idle'}
                onClick={(e) => {
                    // the button can come under the pointer that is on the menu: a double press there is one
                    if (confirming?.from === 'menu' && e.detail > 1) return
                    setConfirming(confirming ? null : { from: 'here', seen })
                    if (confirming) onRemove(confirming.seen)
                }}
                onBlur={() => setConfirming(null)}
                onKeyDown={(e) => {
                    // still held from the row's menu, Enter is not the second press
                    if (e.repeat) e.preventDefault()
                }}
                disabled={locked}
                variant="danger"
                confirming={confirming !== null}
                title="Delete this checklist"
            >
                <Trash2 size={11} />
                {confirming ? 'Click again to delete' : 'Delete'}
            </Button>
        </div>
    )
}
