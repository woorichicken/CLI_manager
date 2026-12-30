import type { SplitCell } from '../utils/splitLayout'

interface SplitDropZoneProps {
    /** The pointer is over the session area. */
    over: boolean
    /** The pane a drop fills (or brings forward); null: nothing can be dropped, and `label` says why. */
    cell: SplitCell | null
    label: string
}

const percent = (fraction: number): string => `${fraction * 100}%`

/**
 * Over the session area while a session is dragged. Above everything there (page tabs are z-60): a web
 * page, a document and a terminal would otherwise take the drag for themselves.
 */
export function SplitDropZone({ over, cell, label }: SplitDropZoneProps) {
    const box = cell ?? { left: 0, top: 0, width: 1, height: 1 }
    return (
        <div data-split-drop-zone className="absolute inset-0 z-[70]">
            {over && (
                <div
                    data-split-drop-mark={cell ? 'place' : 'blocked'}
                    className={`absolute pointer-events-none rounded-lg flex items-center justify-center ${cell ? 'bg-blue-500/10 border-2 border-dashed border-blue-500/50' : ''}`}
                    style={{ left: percent(box.left), top: percent(box.top), width: percent(box.width), height: percent(box.height) }}
                >
                    <div className="bg-ds-selected px-4 py-2 rounded-lg">
                        <span className="text-blue-300 text-sm font-medium">{label}</span>
                    </div>
                </div>
            )}
        </div>
    )
}
