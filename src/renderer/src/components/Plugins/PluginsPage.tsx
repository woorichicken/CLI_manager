import { useRef } from 'react'
import { Puzzle, X } from 'lucide-react'
import { usePageTabFocus } from '../../hooks/usePageTabFocus'
import { PluginSettings } from './PluginSettings'

interface PluginsPageProps {
    /** in front of the sessions; behind, the page is not drawn (Browse asks GitHub only when opened again by hand) */
    active: boolean
    onClose: () => void
}

/**
 * Settings › Plugins as a tab (fb-1203 49215849). The same panel as in Settings — every switch there acts at once
 * (no Save), so it works outside the Settings window, which stays a Save/Cancel window for the rest.
 * Drawn only while in front: behind the sessions it holds nothing, and coming back starts with Browse closed (0019).
 */
export function PluginsPage({ active, onClose }: PluginsPageProps) {
    const root = useRef<HTMLDivElement>(null)
    usePageTabFocus(root, active)
    return (
        <div
            ref={root}
            tabIndex={-1}
            data-plugins-page
            data-active={active ? 'true' : undefined}
            aria-hidden={!active}
            className={`absolute inset-0 z-[60] flex flex-col overflow-hidden rounded-t bg-[#121216] outline-none ${active ? '' : 'invisible pointer-events-none'}`}
        >
            <div className="h-8 px-2 gap-1 flex items-center border-b border-white/10 bg-black/30 shrink-0">
                <div className="flex items-center gap-1.5 min-w-0 flex-1 text-xs">
                    <Puzzle size={12} className="shrink-0 text-blue-300" />
                    <span className="truncate text-gray-200">Plugins</span>
                </div>
                <button type="button" onClick={onClose} className="p-1 hover:bg-white/10 rounded transition-colors" title="Close tab">
                    <X size={12} className="text-gray-400" />
                </button>
            </div>
            {active && (
                <div className="flex-1 min-h-0 overflow-auto">
                    <div className="mx-auto max-w-3xl p-6">
                        <PluginSettings />
                    </div>
                </div>
            )}
        </div>
    )
}
