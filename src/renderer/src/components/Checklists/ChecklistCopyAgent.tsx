import { useEffect, useState } from 'react'
import { Check, CircleAlert, Copy } from 'lucide-react'
import type { Checklist } from '../../../../shared/types'
import { checklistForAgent } from '../../utils/checklistForAgent'
import { Button } from '../ui'

const COPIED_MS = 1500

/** Copies the whole checklist, also what the screen leaves out. */
export function ChecklistCopyAgent({ checklist, project, names }: { checklist: Checklist; project?: string; names: Map<string, string> }) {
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
        if (!result) return
        const timer = setTimeout(() => setResult(null), COPIED_MS)
        return () => clearTimeout(timer)
    }, [result])

    return (
        <Button
            data-testid="checklist-copy-agent"
            aria-label="Copy for agent"
            onClick={copy}
            // beside the two pictures of ChecklistActions; narrower than this its words would leave the title less than 120 px
            className="[@container(max-width:383px)]:w-7 [@container(max-width:383px)]:px-0"
            title="Copy this checklist with how an agent checks items off — paste it to an agent"
        >
            {result === 'Copied' ? <Check /> : result ? <CircleAlert /> : <Copy />}
            <span role="status" className="[@container(max-width:383px)]:sr-only">{result ?? 'Copy for agent'}</span>
        </Button>
    )
}
