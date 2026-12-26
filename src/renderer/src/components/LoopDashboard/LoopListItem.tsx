import React from 'react'
import { motion } from 'framer-motion'
import { LoopProject, LoopSession, LoopStatus } from '../../../../shared/types'
import { formatRelativeTime } from '../../utils/loopTime'

// -------------------------------------------------------
// Status dot component
// -------------------------------------------------------

interface StatusDotProps {
    status: LoopStatus | undefined
}

export function StatusDot({ status }: StatusDotProps) {
    if (!status || status === 'stopped') {
        // Hollow red dot
        return (
            <span
                className="inline-block w-2.5 h-2.5 rounded-full border-2 border-red-500 flex-shrink-0"
                title="Stopped"
            />
        )
    }

    if (status === 'running') {
        return (
            <motion.span
                className="inline-block w-2.5 h-2.5 rounded-full bg-green-500 flex-shrink-0"
                title="Running"
                animate={{ opacity: [1, 0.3, 1] }}
                transition={{ duration: 1.2, repeat: Infinity, ease: 'easeInOut' }}
            />
        )
    }

    // ready — amber/gray
    return (
        <span
            className="inline-block w-2.5 h-2.5 rounded-full bg-amber-500/70 flex-shrink-0"
            title="Ready"
        />
    )
}

// -------------------------------------------------------
// Main component
// -------------------------------------------------------

interface LoopListItemProps {
    project: LoopProject
    session: LoopSession | undefined
    isSelected: boolean
    onSelect: (projectId: string) => void
}

export function LoopListItem({
    project,
    session,
    isSelected,
    onSelect,
}: LoopListItemProps) {
    const loopCount = session?.loopCount ?? 0
    const lastLoopAt = session?.lastLoopAt ?? null
    const status = session?.status

    return (
        <button
            type="button"
            className={[
                'w-full text-left flex items-center gap-2 px-3 py-2.5 rounded-lg cursor-pointer',
                'transition-colors select-none outline-none focus-visible:ring-1 focus-visible:ring-purple-400/70',
                isSelected
                    ? 'bg-blue-500/20 text-white'
                    : 'text-gray-300 hover:bg-white/5 hover:text-white',
            ].join(' ')}
            onClick={() => onSelect(project.id)}
            title={project.path}
            data-loop-project={project.id}
            data-selected={isSelected ? 'true' : undefined}
        >
            <StatusDot status={status} />
            <span className="flex-1 min-w-0">
                <span className="block text-sm font-medium truncate">{project.name}</span>
                <span className="block text-xs text-gray-500 mt-0.5 truncate">#{loopCount} · {formatRelativeTime(lastLoopAt)}</span>
            </span>
        </button>
    )
}
