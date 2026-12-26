import React, { useEffect, useState } from 'react'
import { Check, Copy, Trash2 } from 'lucide-react'
import type { Checklist } from '../../../../shared/types'
import { checklistForAgent } from '../../utils/checklistForAgent'

const DELETE_CONFIRM_MS = 3000
const COPIED_MS = 1500

interface ChecklistFooterProps {
    checklist: Checklist
    project?: string
    names: Map<string, string>
    locked: boolean
    onRemove: () => void
}

export function ChecklistFooter({ checklist, project, names, locked, onRemove }: ChecklistFooterProps): React.ReactElement {
    const [confirming, setConfirming] = useState(false)
    const [copied, setCopied] = useState(false)
    useEffect(() => {
        if (!confirming) return
        const timer = setTimeout(() => setConfirming(false), DELETE_CONFIRM_MS)
        return () => clearTimeout(timer)
    }, [confirming])
    useEffect(() => {
        if (!copied) return
        const timer = setTimeout(() => setCopied(false), COPIED_MS)
        return () => clearTimeout(timer)
    }, [copied])

    return (
        <div className="flex items-center justify-between px-3 py-2.5 shrink-0 text-[11px] text-gray-500">
            <button
                data-testid="checklist-copy-agent"
                onClick={() => void navigator.clipboard.writeText(checklistForAgent(checklist, project, names)).then(() => setCopied(true))}
                className="flex items-center gap-1 hover:text-gray-300"
                title="Copy this checklist with how an agent checks items off — paste it to an agent"
            >
                {copied ? <Check size={11} /> : <Copy size={11} />}
                {copied ? 'Copied' : 'Copy for agent'}
            </button>
            <button
                data-testid="checklist-delete"
                data-state={confirming ? 'confirm' : 'idle'}
                onClick={() => {
                    setConfirming(!confirming)
                    if (confirming) onRemove()
                }}
                disabled={locked}
                className={`flex items-center gap-1 ${confirming ? 'text-red-300' : 'hover:text-red-300'}`}
                title="Delete this checklist"
            >
                <Trash2 size={11} />
                {confirming ? 'Click again to delete' : 'Delete'}
            </button>
        </div>
    )
}
