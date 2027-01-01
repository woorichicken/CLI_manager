import React, { useEffect, useRef } from 'react'
import type { Workspace } from '../../../../shared/types'
import { useCurrentChecklist } from '../../hooks/useChecklists'
import { usePageTabFocus } from '../../hooks/usePageTabFocus'
import { useLocalMinute } from '../../hooks/useLocalMinute'
import { ChecklistsView } from './ChecklistsView'

interface ChecklistsPageProps {
    active: boolean
    workspaces: Workspace[]
    activeWorkspaceId?: string
    onShowSession: (sessionId: string) => void
    onBack: () => void
}

export function ChecklistsPage({ active, onBack, ...body }: ChecklistsPageProps): React.ReactElement {
    const root = useRef<HTMLDivElement>(null)
    usePageTabFocus(root, active)
    return (
        <div
            ref={root}
            tabIndex={-1}
            data-checklists-page
            data-active={active ? 'true' : undefined}
            aria-hidden={!active}
            className={`absolute inset-0 z-[60] flex flex-col overflow-hidden bg-[#121216] outline-none ${active ? '' : 'invisible pointer-events-none'}`}
        >
            {active && <ChecklistsInFront pageRef={root} {...body} onBack={onBack} />}
        </div>
    )
}

function ChecklistsInFront(props: Omit<ChecklistsPageProps, 'active'> & { pageRef: React.RefObject<HTMLDivElement | null> }): React.ReactElement {
    const nav = useCurrentChecklist()
    const { setOnMac, setTag, setQuery } = nav
    useEffect(() => () => {
        setOnMac(null)
        setTag(null)
        setQuery('')
    }, [setOnMac, setTag, setQuery])
    return <ChecklistsView nav={nav} now={useLocalMinute()} {...props} />
}
