import { useScreenStatusCounts, useScreenStatusOptions } from '../../hooks/useSessionScreenStatus'

/** What a folded row says about its branch, in the status summary's order and colours; a 0 is left out. */
const PARTS = [
    { state: 'waiting', label: 'waiting', tone: 'text-amber-300', title: 'waiting for you' },
    { state: 'error', label: 'error', tone: 'text-red-300', title: 'ended on an error' },
    { state: 'done', label: 'done', tone: 'text-emerald-300', title: 'finished, not viewed yet' }
] as const

/** The badge's frame takes the colour of the most urgent part, as the summary's pills are ordered. */
const FRAME: Record<(typeof PARTS)[number]['state'], string> = {
    waiting: 'border-amber-400/45 bg-amber-400/10',
    error: 'border-red-500/45 bg-red-500/10',
    done: 'border-emerald-400/40 bg-emerald-400/[0.08]'
}

/**
 * A folded Tree row's `+N` (dca55fd6). With Settings › Sidebar "Summarize collapsed branches" on (agent
 * visualisation ②) it also says what inside needs a look — `+4 · 1 waiting` for one kind; with two or more kinds
 * only the numbers, `+4 · 1 · 1 · 1`, each in the status summary's colour and order (the words are in the tooltip):
 * at the default 256px the three words left no room for the name at all. A 0 is left out; `done` only while
 * "Mark finished sessions you have not seen" is on (the store already drops it then). The badge does not shrink:
 * the name gives way first. Subscribes to the status store for its own sessions only.
 */
export function TreeBranchCount({ sessionId, hiddenIds }: { sessionId: string; hiddenIds: readonly string[] }) {
    const options = useScreenStatusOptions()
    const counts = useScreenStatusCounts(options.summarizeBranches ? hiddenIds : [])
    const on = counts.enabled && options.summarizeBranches
    const parts = on ? PARTS.filter((part) => counts[part.state] > 0) : []
    // one kind keeps its word; two or more say only numbers (colour and order as the summary's pills)
    const worded = parts.length === 1
    const frame = parts.length > 0 ? `rounded-full border ${FRAME[parts[0].state]}` : 'rounded bg-white/5'
    return (
        <span
            data-tree-hidden-count={sessionId}
            data-tree-waiting={on && counts.waiting > 0 ? counts.waiting : undefined}
            data-tree-error={on && counts.error > 0 ? counts.error : undefined}
            data-tree-done={on && counts.done > 0 ? counts.done : undefined}
            className={`shrink-0 whitespace-nowrap px-1 text-[10px] ${frame} ${parts[0]?.tone ?? 'text-gray-500'}`}
            title={[`${hiddenIds.length} folded below`, ...parts.map((part) => `${counts[part.state]} ${part.title}`)].join(' · ')}
            aria-label={[`${hiddenIds.length} folded`, ...parts.map((part) => `${counts[part.state]} ${part.label}`)].join(', ')}
        >
            +{hiddenIds.length}
            {parts.map((part) => (
                <span key={part.state} className={part.tone} data-tree-part={part.state}>{worded ? ` · ${counts[part.state]} ${part.label}` : ` · ${counts[part.state]}`}</span>
            ))}
        </span>
    )
}
