import React from 'react'
import { Infinity as InfinityIcon, Plus } from 'lucide-react'
import { LoopProject, LoopSession } from '../../../../shared/types'
import { LoopListItem } from './LoopListItem'
import { OwnerLoopRow, type OwnerLoop } from './OwnerLoops'

interface LoopListProps {
    projects: LoopProject[]
    sessions: LoopSession[]
    selectedProjectId: string | null
    onSelectProject: (projectId: string) => void
    onRestart: (sessionId: string) => void
    onRemove: (projectId: string) => void
    onShowStats: (projectId: string) => void
    /** The other Macs' loops and what picks one; absent, only this Mac's are listed. */
    others?: { loops: OwnerLoop[]; selectedKey: string | null; onSelect: (key: string) => void; onNew?: () => void }
}

export function LoopList({
    projects,
    sessions,
    selectedProjectId,
    onSelectProject,
    onRestart,
    onRemove,
    onShowStats,
    others,
}: LoopListProps) {
    const sessionByProject = (projectId: string): LoopSession | undefined =>
        sessions.find((s) => s.loopProjectId === projectId)

    return (
        <div className="flex flex-col h-full">
            {/* Header */}
            <div className="flex items-center gap-2 px-3 py-3 border-b border-white/10 shrink-0">
                <InfinityIcon size={14} className="text-purple-400 shrink-0" />
                <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">
                    Loop Projects
                </span>
                {projects.length > 0 && (
                    <span className="ml-auto text-xs text-gray-600 font-mono">
                        {projects.length + (others?.loops.length ?? 0)}
                    </span>
                )}
                {others?.onNew && (
                    <button type="button" onClick={others.onNew} className={`${projects.length > 0 ? '' : 'ml-auto '}flex items-center gap-1 text-xs text-purple-300 hover:text-purple-200`} title="New loop on another Mac" data-testid="loop-new">
                        <Plus size={12} /> New
                    </button>
                )}
            </div>

            {/* Project list */}
            <div className="flex-1 overflow-y-auto py-1 px-1">
                {projects.length === 0 && !others?.loops.length ? (
                    <EmptyProjectsHint />
                ) : (
                    projects.map((project) => (
                        <LoopListItem
                            key={project.id}
                            project={project}
                            session={sessionByProject(project.id)}
                            isSelected={project.id === selectedProjectId}
                            onSelect={onSelectProject}
                            onRestart={onRestart}
                            onRemove={onRemove}
                            onShowStats={onShowStats}
                        />
                    ))
                )}
                {others?.loops.map((loop) => <OwnerLoopRow key={loop.key} loop={loop} selected={loop.key === others.selectedKey} onPick={() => others.onSelect(loop.key)} />)}
            </div>
        </div>
    )
}

function EmptyProjectsHint() {
    return (
        <div className="px-3 py-4">
            <p className="text-xs text-gray-600 leading-relaxed">
                No loop projects yet.
            </p>
        </div>
    )
}
