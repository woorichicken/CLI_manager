import type { Page } from '@playwright/test'

/**
 * For openComponentPage's entries. `Checklists`: the tab's view over lists the test holds itself, with the tab's Esc.
 * `HeaderAndTab`: the header's chip and the tab as App wires them; `elsewhere` stands for a session's row in the sidebar.
 */
export const CHECKLISTS_VIEW = `
import { useRef as useViewRef, useState as useViewState } from 'react'
import { ChecklistsPage } from '@r/components/Checklists/ChecklistsPage'
import { ChecklistsView } from '@r/components/Checklists/ChecklistsView'
import { HeaderChecklists } from '@r/components/Checklists/HeaderChecklists'
import { checklistKey } from '@r/hooks/useChecklists'
import { usePageTabEscape } from '@r/hooks/usePageTabEscape'

function Checklists({ lists, index, onIndex, onBack = () => {} }: { lists: any[]; index: number; onIndex: (next: number) => void; onBack?: () => void }) {
    const root = useViewRef<HTMLDivElement>(null)
    usePageTabEscape(root, true, onBack)
    const nav = {
        checklists: lists, all: lists, current: lists[index] ?? null, macs: [], onMac: null, setOnMac: () => {}, query: '', setQuery: () => {}, index,
        page: (step: number) => onIndex((index + step + lists.length) % lists.length),
        select: (key: string) => onIndex(lists.findIndex((list) => checklistKey(list) === key))
    }
    return <div ref={root}><ChecklistsView nav={nav as any} workspaces={[]} now="2026-12-24 12:00" onBack={onBack} /></div>
}

function HeaderAndTab({ workspaces = [], activeWorkspaceId, onShowSession = () => {} }: { workspaces?: any[]; activeWorkspaceId?: string; onShowSession?: (id: string) => void }) {
    const [inFront, setInFront] = useViewState(false)
    const back = () => setInFront(false)
    return <>
        <button data-testid="elsewhere" onClick={back}>Elsewhere</button>
        <HeaderChecklists inFront={inFront} onToggle={() => setInFront(!inFront)} compact={false} activeWorkspaceId={activeWorkspaceId} />
        <div style={{ position: 'relative', width: 880, height: 560 }}>
            <ChecklistsPage active={inFront} workspaces={workspaces} activeWorkspaceId={activeWorkspaceId} onBack={back} onShowSession={(id) => { back(); onShowSession(id) }} />
        </div>
    </>
}
`

export const checklistRow = (page: Page, title: string) => page.getByTestId('checklist-row').filter({ hasText: title })
export const pickChecklist = (page: Page, title: string): Promise<void> => checklistRow(page, title).click()
