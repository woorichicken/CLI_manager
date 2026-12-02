import { Waypoints } from 'lucide-react'
import { useShortcutHint } from '../../utils/shortcutHints'

interface RelatedSessionsButtonProps {
    sessionId: string
    count: number
    onOpen: (sessionId: string) => void
    /** Split pane headers are 32px tall and crowded: icon and count only. */
    compact?: boolean
}

/**
 * Opens the Map tab around a session, as a list (decision 0017 — where the Related sessions dialog was). Shown
 * even at zero, because that list is also where sessions are added by hand.
 */
export function RelatedSessionsButton({ sessionId, count, onOpen, compact = false }: RelatedSessionsButtonProps) {
    const hint = useShortcutHint()
    const title = count === 0
        ? hint('Related sessions — none yet. Opens the Map around this session.', 'toggleRelated', false)
        : hint(`Related sessions: ${count} — opens the Map around this session`, 'toggleRelated', false)

    return (
        <button
            onClick={(e) => {
                // The split pane header selects its pane on click; opening the dialog should not.
                e.stopPropagation()
                onOpen(sessionId)
            }}
            className={`flex items-center gap-1 rounded transition-colors no-drag hover:bg-white/10 ${
                compact ? 'p-1' : 'px-2 py-1'
            } ${count > 0 ? 'text-gray-300' : 'text-gray-500'}`}
            title={title}
            data-related-button={sessionId}
            data-related-count={count}
        >
            <Waypoints size={compact ? 12 : 14} />
            {/* below 640px the word goes: the header row is full there (found-defects 「390 헤더」) */}
            {!compact && <span className="text-xs hidden sm:inline">Related</span>}
            {count > 0 && (
                <span className={`rounded-full bg-white/10 text-gray-200 tabular-nums ${compact ? 'px-1 text-[10px]' : 'px-1.5 text-[11px]'}`}>
                    {count}
                </span>
            )}
        </button>
    )
}
