import { useScreenStatusCounts, useScreenStatusOptions } from '../../hooks/useSessionScreenStatus'

/**
 * A folded Tree row's `+N` (dca55fd6). With Settings › Sidebar "Summarize collapsed branches" on (agent
 * visualisation ②) it also says how many of the folded sessions wait for you — `+4 · 1 waiting`, amber — so a
 * question inside a folded lead is not missed. Only waiting, as in the mock: it is the one that needs you now, and
 * the row has little room. Subscribes to the status store for its own sessions only.
 */
export function TreeBranchCount({ sessionId, hiddenIds }: { sessionId: string; hiddenIds: readonly string[] }) {
    const options = useScreenStatusOptions()
    const counts = useScreenStatusCounts(options.summarizeBranches ? hiddenIds : [])
    const waiting = counts.enabled && options.summarizeBranches ? counts.waiting : 0
    return (
        <span
            data-tree-hidden-count={sessionId}
            data-tree-waiting={waiting > 0 ? waiting : undefined}
            className={`shrink-0 whitespace-nowrap px-1 rounded text-[10px] ${waiting > 0
                ? 'rounded-full border border-amber-400/45 bg-amber-400/10 text-amber-300'
                : 'bg-white/5 text-gray-500'}`}
            title={waiting > 0
                ? `${hiddenIds.length} folded below · ${waiting} waiting for you`
                : `${hiddenIds.length} folded below`}
        >
            +{hiddenIds.length}{waiting > 0 && ` · ${waiting} waiting`}
        </span>
    )
}
