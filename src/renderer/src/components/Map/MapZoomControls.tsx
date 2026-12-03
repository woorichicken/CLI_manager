import React from 'react'
import { Minus, Plus } from 'lucide-react'
import { MAP_ZOOM_MAX, MAP_ZOOM_MIN } from '../../utils/mapZoom'

interface MapZoomControlsProps {
    zoom: number
    /** `-` out, `=` in, `0` back to 100% — the same steps as ⌘- / ⌘+ / ⌘0 */
    onZoom: (key: '-' | '=' | '0') => void
}

const BUTTON = 'h-7 min-w-7 px-1.5 flex items-center justify-center text-gray-300 hover:bg-white/10 hover:text-white disabled:opacity-40 disabled:hover:bg-transparent'

/** − 100% + at the Map's bottom right (fb-1203 942dddd9). The middle shows the zoom and puts it back to 100%. */
export function MapZoomControls({ zoom, onZoom }: MapZoomControlsProps): React.ReactElement {
    return (
        <div
            className="absolute right-3 bottom-3 z-20 flex items-stretch rounded-md border border-white/10 bg-[#1a1a20]/95 shadow-lg overflow-hidden text-[11px]"
            data-map-zoom-controls
        >
            <button type="button" className={BUTTON} data-map-zoom-out disabled={zoom <= MAP_ZOOM_MIN} onClick={() => onZoom('-')} title="Zoom out (⌘-)" aria-label="Zoom out">
                <Minus size={13} />
            </button>
            <button
                type="button"
                className={`${BUTTON} w-12 border-x border-white/10 tabular-nums`}
                data-map-zoom-reset
                onClick={() => onZoom('0')}
                title="Actual size (⌘0)"
                aria-label={`Zoom ${Math.round(zoom * 100)}% — back to 100%`}
            >
                {Math.round(zoom * 100)}%
            </button>
            <button type="button" className={BUTTON} data-map-zoom-in disabled={zoom >= MAP_ZOOM_MAX} onClick={() => onZoom('=')} title="Zoom in (⌘+)" aria-label="Zoom in">
                <Plus size={13} />
            </button>
        </div>
    )
}
