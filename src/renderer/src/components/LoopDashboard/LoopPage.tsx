import React, { useEffect, useLayoutEffect, useRef } from 'react'
import { usePageTabFocus } from '../../hooks/usePageTabFocus'
import { usePageTabEscape } from '../../hooks/usePageTabEscape'
import { LoopDashboard } from './index'

interface LoopPageProps {
    /** in front of the sessions */
    active: boolean
    terminalFontSize: number
    onClose: () => void
    /** Esc on the page itself: back to the session tab (the tab stays in the row) */
    onBack: () => void
    reveal?: { terminalId: string; seq: number } | null
}

/**
 * The Loop Dashboard as a tab of the main window (fb-1204 6a5d4ff2, the person's answer 12-04 — 「(가) 메인 탭 줄의 앱
 * 탭」): it was a window of its own. It stays mounted while behind, invisible like a hidden session — its loop
 * terminals keep their screens and get no PTY resize, a half-filled Autocron form keeps its words — but asks main for
 * nothing and runs no timer then (LoopPageActiveContext), and main sends it no loop or Autocron update
 * (`setLoopPageActive`). Closing the tab unmounts it; the loop terminals keep running in main.
 */
export function LoopPage({ active, terminalFontSize, onClose, onBack, reveal }: LoopPageProps): React.ReactElement {
    const root = useRef<HTMLDivElement>(null)
    usePageTabFocus(root, active)
    usePageTabEscape(root, active, onBack)
    // a layout effect: told before the dashboard's own effects ask for the state, so no update falls between
    useLayoutEffect(() => {
        window.api.setLoopPageActive(active)
    }, [active])
    // a closed tab is not in front: main stops sending
    useEffect(() => () => window.api.setLoopPageActive(false), [])
    return (
        <div
            ref={root}
            tabIndex={-1}
            data-loop-page
            data-active={active ? 'true' : undefined}
            aria-hidden={!active}
            className={`absolute inset-0 z-[60] flex flex-col overflow-hidden rounded-t bg-[#121216] outline-none ${active ? '' : 'invisible pointer-events-none'}`}
        >
            <LoopDashboard active={active} terminalFontSize={terminalFontSize} onClose={onClose} reveal={reveal} />
        </div>
    )
}
