import React, { useEffect, useRef } from 'react'
import type { Workspace } from '../../../../shared/types'
import type { CurrentChecklist } from '../../hooks/useChecklists'
import { usePageTabEscape } from '../../hooks/usePageTabEscape'
import { useElementWidth } from '../SystemMonitor/useElementWidth'
import { useChecklistOps } from '../../utils/checklistOps'
import { useChecklistSelection } from './useChecklistSelection'
import { ChecklistDetail } from './ChecklistDetail'
import { useChecklistStars } from './ChecklistStar'
import { ChecklistList } from './ChecklistList'

const SIDE_BY_SIDE_MIN_WIDTH = 540
const FOCUS_DELAY_MS = 50

interface ChecklistsViewProps {
    nav: CurrentChecklist
    pageRef?: React.RefObject<HTMLDivElement | null>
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

export function ChecklistsView({ nav, pageRef, workspaces, activeWorkspaceId, todayKey, onShowSession, onBack }: ChecklistsViewProps): React.ReactElement {
    const [box, width] = useElementWidth<HTMLDivElement>()
    const detail = useChecklistOps(nav.current)
    const stars = useChecklistStars(nav, detail)
    const selection = useChecklistSelection(nav, detail.shown)
    const escape = selection.active ? selection.clear : onBack
    usePageTabEscape(pageRef ?? box, true, escape)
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
        <div
            ref={box}
            data-testid="checklist-panel"
            data-stacked={stacked ? 'true' : undefined}
            onKeyDownCapture={e => {
                if (e.nativeEvent.isComposing && (e.key === 'Enter' || e.key === 'Escape')) e.stopPropagation()
            }}
            onKeyDown={keys}
            className={`flex-1 min-h-0 flex text-gray-200 ${stacked ? 'flex-col' : ''}`}
        >
            <ChecklistList nav={nav} stars={stars} selection={selection} workspaces={workspaces} activeWorkspaceId={activeWorkspaceId} todayKey={todayKey} stacked={stacked} newRef={newRef} onCreated={focusAdd} />
            <ChecklistDetail nav={nav} stars={stars} detail={detail} selection={selection} workspaces={workspaces} todayKey={todayKey} addRef={addRef} onShowSession={onShowSession} onBack={escape} />
        </div>
    )
}
