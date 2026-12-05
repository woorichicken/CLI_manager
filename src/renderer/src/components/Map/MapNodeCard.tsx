import React from 'react'
import type { SessionScreenState } from '../../../../shared/types'
import type { AgentCli } from '../../../../shared/gettingStarted'
import { BoardAgentMark, BoardStatusIcon } from '../Board/BoardCard'
import { RemoteHostMark } from '../RemoteHostMark'
import type { RemoteTarget } from '../../../../shared/remoteSession'

export interface MapNodeCardModel {
    id: string
    name: string
    /** where a remote session runs — the sidebar's host mark, on the name's line (fb-1205 2081d033) */
    remote?: Pick<RemoteTarget, 'host' | 'cwd'>
    state: SessionScreenState
    /** the question when waiting, the error's words when error, else the last line */
    line: string
    lineKind: 'question' | 'error' | 'line'
    /** who opened it, nearest first: «lead › chief» */
    path: string[]
    ago: string
    agent: AgentCli | null
    templateId?: string
}

const LINE_TONE: Record<MapNodeCardModel['lineKind'], string> = {
    question: 'text-amber-200',
    error: 'text-red-300',
    line: 'text-gray-400'
}

/**
 * The card over a hovered pill (mock graphAll): state, last line, who opened it, when, the agent — and what a click,
 * ⌥ click and double-click do there.
 */
export function MapNodeCard({ model }: { model: MapNodeCardModel }): React.ReactElement {
    return (
        <div className="w-[264px] rounded-lg border border-white/10 bg-[#16161c]/95 backdrop-blur px-3 py-2.5 text-[11.5px] text-gray-300 shadow-xl" data-map-card>
            <div className="flex items-center gap-1.5 font-semibold text-gray-100">
                <BoardStatusIcon state={model.state} />
                <span className="truncate" data-map-card-name>{model.name}</span>
                {model.remote && <RemoteHostMark host={model.remote.host} sessionId={model.id} cwd={model.remote.cwd} compact />}
            </div>
            {model.line && (
                <div className={`mt-1 mb-1.5 font-mono text-[11px] leading-snug break-words line-clamp-2 ${LINE_TONE[model.lineKind]}`} data-map-card-line>
                    {model.line}
                </div>
            )}
            <div className="flex items-center gap-1.5 text-gray-500">
                <span className="truncate" data-map-card-path>{model.path.length > 0 ? model.path.join(' › ') : 'Not under another session'}</span>
                {model.ago && <span className="shrink-0">· {model.ago}</span>}
                <BoardAgentMark agent={model.agent} templateId={model.templateId} />
            </div>
            <div className="mt-2 pt-1.5 border-t border-white/10 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5" data-map-card-hints>
                <b className="text-gray-200 font-semibold">Click</b><span>Open beside the map</span>
                <b className="text-gray-200 font-semibold">⌘ Click · Enter</b><span>Go to session</span>
                <b className="text-gray-200 font-semibold">⌥ Click</b><span>Open side by side</span>
                <b className="text-gray-200 font-semibold">Double-click</b><span>Center the map here</span>
            </div>
        </div>
    )
}
