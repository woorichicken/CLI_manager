import React, { useEffect, useState } from 'react'
import { Button } from '../ui'
import { Check, CircleAlert, Copy, Trash2 } from 'lucide-react'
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
    const [result, setResult] = useState<'Copied' | 'Could not copy' | null>(null)
    const copy = async (): Promise<void> => {
        try {
            await navigator.clipboard.writeText(checklistForAgent(checklist, project, names))
            setResult('Copied')
        } catch {
            setResult('Could not copy')
        }
    }
    useEffect(() => {
        if (!confirming) return
        const timer = setTimeout(() => setConfirming(false), DELETE_CONFIRM_MS)
        return () => clearTimeout(timer)
    }, [confirming])
    useEffect(() => {
        if (!result) return
        const timer = setTimeout(() => setResult(null), COPIED_MS)
        return () => clearTimeout(timer)
    }, [result])

    return (
        <div className="flex items-center justify-between gap-2 flex-wrap px-3 py-2 shrink-0 text-ds-ink-2">
            <Button
                data-testid="checklist-copy-agent"
                onClick={copy}
                title="Copy this checklist with how an agent checks items off — paste it to an agent"
            >
                {result === 'Copied' ? <Check /> : result ? <CircleAlert /> : <Copy />}
                <span role="status">{result ?? 'Copy for agent'}</span>
            </Button>
            <Button
                data-testid="checklist-delete"
                data-state={confirming ? 'confirm' : 'idle'}
                onClick={() => {
                    setConfirming(!confirming)
                    if (confirming) onRemove()
                }}
                disabled={locked}
                variant="danger"
                confirming={confirming}
                title="Delete this checklist"
            >
                <Trash2 size={11} />
                {confirming ? 'Click again to delete' : 'Delete'}
            </Button>
        </div>
    )
}
