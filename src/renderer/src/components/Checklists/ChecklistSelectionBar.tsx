import { useLayoutEffect, useRef, useState } from 'react'
import { Check, CircleAlert, X } from 'lucide-react'
import { ownerMacName } from '../../../../shared/sharedCrons'
import type { Workspace } from '../../../../shared/types'
import type { HeaderChecklist } from '../../hooks/useChecklists'
import { checklistForAgent, checklistText } from '../../utils/checklistForAgent'
import { Button } from '../ui'

interface ListSelection {
    lists: HeaderChecklist[]
    hidden: number
    workspaces: Workspace[]
}

interface ItemSelection {
    items: ReadonlySet<string>
    text: (agent: boolean) => string
    problem?: string
}

const COPIED_MS = 1500

class UnreadChecklist extends Error {}

async function copyLists({ lists, workspaces }: ListSelection, agent: boolean, signal: AbortSignal): Promise<string> {
    const sessions = new Map(workspaces.flatMap(w => (w.sessions ?? []).map(s => [s.id, s.name] as const)))
    const blocks: string[] = []
    for (const list of lists) {
        const { other } = list
        let whole = list
        if (other) {
            signal.throwIfAborted()
            const answer = await window.api.getOwnerChecklist(other.mac.id, list.id).catch(() => null)
            if (!answer?.ok || answer.value.checklist.id !== list.id) {
                throw new UnreadChecklist(`Could not read “${list.title}” on ${ownerMacName(other.mac)}.`)
            }
            whole = answer.value.checklist
        }
        if (!agent) {
            blocks.push(checklistText(whole))
            continue
        }
        const project = other ? other.project ?? undefined : workspaces.find(w => w.id === list.workspaceId)?.name
        const names = other ? new Map([...sessions, ...Object.entries(other.sessionNames)]) : sessions
        blocks.push(checklistForAgent(whole, project, names))
    }
    return blocks.join('\n\n')
}

export function ChecklistSelectionBar({ selection, clear }: { selection: ListSelection | ItemSelection; clear: () => void }) {
    const [busy, setBusy] = useState(false)
    const [result, setResult] = useState<string>()
    const attempt = useRef<AbortController | null>(null)
    const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
    useLayoutEffect(() => () => {
        attempt.current?.abort()
        clearTimeout(timer.current)
    }, [])

    const items = 'items' in selection
    const count = items ? selection.items.size : selection.lists.length
    const hidden = items ? 0 : selection.hidden
    const copy = async (agent: boolean): Promise<void> => {
        if (busy || !count) return
        clearTimeout(timer.current)
        if (items && selection.problem) return setResult(selection.problem)
        attempt.current = new AbortController()
        const { signal } = attempt.current
        setResult(undefined)
        setBusy(true)
        try {
            const text = items ? selection.text(agent) : await copyLists(selection, agent, signal)
            if (signal.aborted) return
            await navigator.clipboard.writeText(text)
            if (signal.aborted) return
            setResult('Copied')
            timer.current = setTimeout(() => setResult(undefined), COPIED_MS)
        } catch (error) {
            if (!signal.aborted) setResult(error instanceof UnreadChecklist ? error.message : 'Could not copy')
        } finally {
            if (!signal.aborted) setBusy(false)
        }
    }

    return (
        <div role="toolbar" aria-label={items ? 'Selected items' : 'Selected checklists'}
            className="mx-1 mb-2 max-w-sm shrink-0 rounded-md border border-ds-line bg-ds-surface p-2 text-ds-control text-ds-ink">
            <div className="flex flex-wrap items-center gap-x-2">
                <span>{count} selected</span>
                {hidden > 0 && <span className="text-ds-ink-2">{hidden} hidden by filter</span>}
                <span role="status" className={`flex min-w-0 items-center gap-1 ${result === 'Copied' ? 'text-ds-success' : result ? 'text-ds-danger' : 'text-ds-ink-2'}`}>
                    {result && (result === 'Copied' ? <Check size={14} /> : <CircleAlert className="shrink-0" size={14} />)}
                    <span className="max-h-12 overflow-y-auto break-words min-w-0">{busy ? 'Copying…' : result}</span>
                </span>
            </div>
            <div className="mt-2 flex flex-wrap gap-2">
                <Button disabled={!count} aria-disabled={busy} onClick={() => void copy(false)} className="flex-1">Copy</Button>
                <Button disabled={!count} aria-disabled={busy} onClick={() => void copy(true)} className="flex-1">Copy for agent</Button>
                <Button iconOnly aria-label="Clear selection" title="Clear selection (Esc)" onClick={clear}><X /></Button>
            </div>
        </div>
    )
}
