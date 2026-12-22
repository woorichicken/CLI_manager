import React from 'react'
import { hostSizeDiffers, type GridSize } from '../utils/hostSizedTerminal'

/** Why another Mac's session does not fill this window: its own Mac sets the size. */
export function HostSizeNote({ host, box }: { host: GridSize; box: GridSize }): React.JSX.Element | null {
    if (!hostSizeDiffers(host, box)) return null
    return (
        <div
            data-host-size-note
            className="pointer-events-none absolute right-3 bottom-1 z-30 rounded bg-black/40 px-1.5 text-[10px] leading-4 text-gray-400"
        >
            Sized by its own Mac · {host.cols} × {host.rows}
        </div>
    )
}
