import { Waypoints } from 'lucide-react'
import { useShortcutHint } from '../../utils/shortcutHints'

interface RelatedSessionsButtonProps {
    /** The session on screen — in split view, the active pane's. */
    sessionId: string
    /** The Map tab is in front, around this session: pressing goes back to it. */
    active: boolean
    /** The same toggle as ⌘⇧L (`toggleRelated`). */
    onToggle: () => void
    /** The split view's header row is 24px tall: the smaller icon its other buttons use. */
    compact?: boolean
}

/**
 * The main header's Related button (back on 2026-12-04, decision 0017): one icon, no word and no count. It opens
 * Map › Around this session › List, or goes back to the session when that is already in front — exactly ⌘⇧L.
 * Only in the main header: in split view it acts on the active pane, like the shortcut. Hidden below 640px wide.
 */
export function RelatedSessionsButton({ sessionId, active, onToggle, compact = false }: RelatedSessionsButtonProps) {
    const hint = useShortcutHint()
    return (
        <button
            onClick={onToggle}
            // below 640px the single-view row is full (found-defects 「390 헤더」): the icon would push Settings off
            // the window, so it steps aside there — ⌘⇧L still works
            className={`${compact ? 'p-1 flex' : 'h-7 w-7 hidden sm:flex'} items-center justify-center shrink-0 rounded transition-colors no-drag hover:bg-white/10 ${active ? 'bg-white/10' : ''}`}
            title={hint('Related', 'toggleRelated')}
            aria-label="Related"
            aria-pressed={active}
            data-related-button={sessionId}
        >
            <Waypoints size={compact ? 14 : 16} className="text-gray-400" />
        </button>
    )
}
