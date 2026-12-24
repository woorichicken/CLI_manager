import type { SystemInfo } from '../../../../shared/types'
import type { RecordingState, ResourcesNow } from '../../../../shared/resources'

export interface TilesNow {
    cpuPercent: number | null
    corePercents: number[] | null
    sessions: { total: number; agents: number; working: number; waiting: number; unseen: number; memoryBytes: number } | null
}

/**
 * The CPU and Sessions tiles, all from one reading: the recording's (every 15 seconds), or with none the one taken when
 * the page came to the front. A tile that took a number from each showed 98% over idle bars.
 */
export function tilesNow(now: ResourcesNow | null, info: SystemInfo | null): TilesNow {
    if (now?.now) {
        const { count, ...sessions } = now.sessions
        return { cpuPercent: now.now.cpuPercent, corePercents: now.corePercents, sessions: { total: count, ...sessions } }
    }
    if (!info) return { cpuPercent: null, corePercents: null, sessions: null }
    const { activeSessionCount, workingCount = 0, waitingCount = 0 } = info.terminal
    return { cpuPercent: info.cpu.usage.total, corePercents: info.cpu.perCore ?? null, sessions: { total: activeSessionCount, agents: 0, working: workingCount, waiting: waitingCount, unseen: 0, memoryBytes: 0 } }
}

const NOT_RECORDING: Partial<Record<RecordingState, string>> = {
    off: 'Recording is off',
    failed: 'Nothing can be recorded right now',
    'disk-full': 'Nothing is recorded while the disk is almost full'
}

/** The table with nobody in it; `moment` null is now. */
export function nobodyWords(moment: number | null, state: RecordingState | null): string {
    if (moment !== null) return 'Nothing was recorded at that moment.'
    const why = state && NOT_RECORDING[state]
    return why ? `${why} — pick a moment on the chart to see who used the Mac then.` : 'Nothing recorded yet — the first minute shows here when it is over.'
}
