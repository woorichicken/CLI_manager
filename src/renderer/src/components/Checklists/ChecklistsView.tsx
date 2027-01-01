import React, { useCallback, useEffect, useRef, useState } from 'react'
import type { Workspace } from '../../../../shared/types'
import { checklistKey, type CurrentChecklist } from '../../hooks/useChecklists'
import { usePageTabEscape } from '../../hooks/usePageTabEscape'
import { OTHER_ESCAPE_LAYERS } from '../../utils/pageEscapeLayers'
import { useElementWidth } from '../SystemMonitor/useElementWidth'
import { useChecklistOps } from '../../utils/checklistOps'
import { useChecklistFind } from './useChecklistFind'
import { useChecklistSelection } from './useChecklistSelection'
import { useItemOrder } from './useItemOrder'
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
    /** `localMinute()`. */
    now: string
    onShowSession?: (sessionId: string) => void
    onBack: () => void
}

function isTextField(target: EventTarget | null): boolean {
    if (target instanceof HTMLInputElement) return target.type !== 'checkbox'
    return target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement
}

export function ChecklistsView({ nav: all, pageRef, workspaces, activeWorkspaceId, now, onShowSession, onBack }: ChecklistsViewProps): React.ReactElement {
    const [box, width] = useElementWidth<HTMLDivElement>()
    const find = useChecklistFind(all, pageRef ?? box)
    const { nav } = find
    const [toDelete, setToDelete] = useState<string | null>(null)
    const asked = useCallback(() => setToDelete(null), [])
    const openToDelete = (key: string): void => {
        nav.select(key)
        setToDelete(key)
    }
    if (toDelete !== null && (!nav.current || checklistKey(nav.current) !== toDelete)) setToDelete(null)
    const detail = useChecklistOps(nav.current)
    const stars = useChecklistStars(nav, detail)
    const order = useItemOrder(nav.current && checklistKey(nav.current), detail.shown?.items ?? [], find.words.length > 0)
    const selection = useChecklistSelection(nav, order.items)
    const escape = selection.active ? selection.clear : onBack
    usePageTabEscape(pageRef ?? box, true, escape)
    const addRef = useRef<HTMLInputElement>(null)
    const newRef = useRef<HTMLInputElement>(null)
    const stacked = width > 0 && width < SIDE_BY_SIDE_MIN_WIDTH
    // by then the person may be writing elsewhere, on something to press here, or in a menu or a dialog: the keyboard stays there
    const focusAdd = useCallback(() => {
        const timer = setTimeout(() => {
            const at = document.activeElement
            const onControl = at instanceof HTMLElement && at.tabIndex >= 0 && box.current?.contains(at)
            if (!isTextField(at) && !onControl && !at?.closest(OTHER_ESCAPE_LAYERS)) (addRef.current ?? newRef.current)?.focus()
        }, FOCUS_DELAY_MS)
        return () => clearTimeout(timer)
    }, [])
    useEffect(focusAdd, [focusAdd])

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
            <ChecklistList nav={nav} find={find} stars={stars} selection={selection} workspaces={workspaces} activeWorkspaceId={activeWorkspaceId} todayKey={now.slice(0, 10)} stacked={stacked} newRef={newRef} onCreated={focusAdd} onDelete={openToDelete} />
            <ChecklistDetail nav={nav} askDelete={toDelete !== null} onAsked={asked} stars={stars} detail={detail} order={order} selection={selection} workspaces={workspaces} now={now} addRef={addRef} onShowSession={onShowSession} onBack={escape} />
        </div>
    )
}
