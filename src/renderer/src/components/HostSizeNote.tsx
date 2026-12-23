import React from 'react'
import type { FitHereResult, HostSize } from '../../../shared/types'
import { hostSizeDiffers, type GridSize } from '../utils/hostSizedTerminal'

interface HostSizeNoteProps {
    host: HostSize
    box: GridSize
    refused: FitHereResult['why'] | null
    onFit: () => void
}

/** Why a session does not fill this window: it has another Mac's size — and the way to give it this one's. */
export function HostSizeNote({ host, box, refused, onFit }: HostSizeNoteProps): React.JSX.Element | null {
    if (!hostSizeDiffers(host, box)) return null
    const older = refused === 'older-app'
    return (
        <div
            data-host-size-note
            title={older ? 'Update CLI Manager on that Mac to fit its sessions to this window.' : undefined}
            className="pointer-events-none absolute right-3 bottom-1 z-30 flex gap-1.5 rounded bg-black/40 px-1.5 text-[10px] leading-4 text-gray-400"
        >
            <span>
                {host.lentTo ? `Sized for ${host.lentTo}` : 'Sized by its own Mac'} · {host.cols} × {host.rows}
            </span>
            {!older && (
                <button
                    type="button"
                    data-fit-here
                    title="Give this session the size of this window"
                    className="pointer-events-auto text-blue-300 hover:text-blue-200 hover:underline"
                    onClick={onFit}
                >
                    Fit here
                </button>
            )}
        </div>
    )
}
