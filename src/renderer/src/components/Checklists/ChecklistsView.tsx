import React, { useEffect, useRef } from 'react'
import type { Workspace } from '../../../../shared/types'
import type { CurrentChecklist } from '../../hooks/useChecklists'
import { useElementWidth } from '../SystemMonitor/useElementWidth'
import { ChecklistDetail } from './ChecklistDetail'
import { ChecklistList } from './ChecklistList'

const SIDE_BY_SIDE_MIN_WIDTH = 540
const FOCUS_DELAY_MS = 50

interface ChecklistsViewProps {
    nav: CurrentChecklist
    workspaces: Workspace[]
    activeWorkspaceId?: string
    todayKey: string
    onShowSession?: (sessionId: string) => void
    onBack: () => void
}

function isTextField(target: EventTarget | null): boolean {
    if (target instanceof HTMLInputElement) return target.type !== 'checkbox'
    return target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement
}

export function ChecklistsView({ nav, workspaces, activeWorkspaceId, todayKey, onShowSession, onBack }: ChecklistsViewProps): React.ReactElement {
    const [box, width] = useElementWidth<HTMLDivElement>()
    const addRef = useRef<HTMLInputElement>(null)
    const newRef = useRef<HTMLInputElement>(null)
    const stacked = width > 0 && width < SIDE_BY_SIDE_MIN_WIDTH
    const focusAdd = (): void => void setTimeout(() => addRef.current?.focus(), FOCUS_DELAY_MS)

    useEffect(() => {
        const timer = setTimeout(() => (addRef.current ?? newRef.current)?.focus(), FOCUS_DELAY_MS)
        return () => clearTimeout(timer)
    }, [])

    const keys = (e: React.KeyboardEvent): void => {
        if (e.key === 'Escape') return
        e.stopPropagation()
        if (isTextField(e.target) || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return
        e.preventDefault()
        nav.page(e.key === 'ArrowLeft' ? -1 : 1)
    }

    return (
        <div ref={box} data-testid="checklist-panel" data-stacked={stacked ? 'true' : undefined} onKeyDown={keys} className={`flex-1 min-h-0 flex text-gray-200 ${stacked ? 'flex-col' : ''}`}>
            <ChecklistList nav={nav} workspaces={workspaces} activeWorkspaceId={activeWorkspaceId} todayKey={todayKey} stacked={stacked} newRef={newRef} onCreated={focusAdd} />
            <ChecklistDetail nav={nav} workspaces={workspaces} todayKey={todayKey} addRef={addRef} onShowSession={onShowSession} onBack={onBack} />
        </div>
    )
}
