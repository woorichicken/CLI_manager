import { useEffect, useRef } from 'react'
import { sessionStatusShown, type UserSettings } from '../../../shared/types'

type StatusOptionKey = 'markUnseenDone' | 'statusSummary' | 'summarizeCollapsedBranches'

/** The three switches under Show Session Status, in the words of the agent-visualisation mock (round 5). */
export const SESSION_STATUS_OPTIONS: ReadonlyArray<{ key: StatusOptionKey; title: string; detail: string }> = [
    { key: 'markUnseenDone', title: 'Mark finished sessions you have not seen', detail: 'A green dot in the sidebar until you open the session — the Board always shows it' },
    { key: 'statusSummary', title: 'Status summary', detail: 'Counts above the list: waiting · error · done — click one to filter' },
    { key: 'summarizeCollapsedBranches', title: 'Summarize collapsed branches', detail: 'A folded lead shows what is inside: +4 · 1 waiting' }
]

/** On unless turned off: settings saved before these existed have no value. */
export function statusOptionOn(settings: UserSettings, key: StatusOptionKey): boolean {
    return settings[key] ?? true
}

/**
 * Settings › Sidebar, indented under Show Session Status (agent visualisation ②). Always drawn — the settings search
 * scrolls to their titles — but dimmed while the dots are off, since then none of them shows anything.
 */
export function SessionStatusOptions({ settings, onChange, ready = true }: {
    settings: UserSettings
    onChange: (update: (prev: UserSettings) => UserSettings) => void
    /**
     * The saved settings have arrived. Before, the block keeps its place but is not shown, and the render that brings
     * them does not animate: the defaults (dimmed, all on) used to fade and slide into the saved values (②).
     */
    ready?: boolean
}) {
    const dotsOn = sessionStatusShown(settings)
    // animate only from the render after the saved values came in
    const settled = useRef(false)
    const animate = settled.current
    useEffect(() => {
        if (ready) settled.current = true
    }, [ready])
    return (
        <div
            data-testid="settings-session-status-options"
            data-dimmed={dotsOn ? undefined : 'true'}
            data-ready={ready ? 'true' : undefined}
            className={`ml-4 pl-3 border-l border-white/10 space-y-3 ${animate ? 'transition-opacity' : ''} ${ready ? '' : 'invisible'} ${dotsOn ? '' : 'opacity-40'}`}
            title={dotsOn ? undefined : 'Turn on Show Session Status to use these'}
        >
            {SESSION_STATUS_OPTIONS.map((option) => {
                const on = statusOptionOn(settings, option.key)
                return (
                    <div key={option.key} className="flex items-center justify-between">
                        <div>
                            <p className="text-sm text-gray-300">{option.title}</p>
                            <p className="text-xs text-gray-500 mt-1">{option.detail}</p>
                        </div>
                        <button
                            type="button"
                            role="switch"
                            aria-checked={on}
                            aria-pressed={on}
                            aria-label={option.title}
                            data-testid="settings-session-status-option"
                            data-status-option={option.key}
                            onClick={() => onChange((prev) => ({ ...prev, [option.key]: !statusOptionOn(prev, option.key) }))}
                            className={`relative w-11 h-6 rounded-full ${animate ? 'transition-colors' : ''} shrink-0 ml-4 ${on ? 'bg-emerald-600' : 'bg-white/20'}`}
                        >
                            <div className={`absolute top-1 w-4 h-4 bg-white rounded-full ${animate ? 'transition-transform' : ''} ${on ? 'translate-x-6' : 'translate-x-1'}`} />
                        </button>
                    </div>
                )
            })}
        </div>
    )
}
