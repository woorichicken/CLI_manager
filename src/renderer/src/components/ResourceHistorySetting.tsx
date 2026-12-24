interface ResourceHistorySettingProps {
    on: boolean
    onChange: (on: boolean) => void
}

/** Settings › General «Keep a Resource History» (decision 0038). */
export function ResourceHistorySetting({ on, onChange }: ResourceHistorySettingProps) {
    return (
        <div className="mt-6 pt-6 border-t border-white/10 flex items-center justify-between gap-4" data-setting="resource-history">
            <div>
                <h3 className="text-sm font-semibold text-white mb-1">Keep a Resource History</h3>
                <p className="text-xs text-gray-400">
                    Records CPU, memory and disk, and which session or program used them, so the System Monitor can show what
                    happened when. Names and numbers only, for 7 days, on this Mac.
                </p>
            </div>
            <button
                role="switch"
                aria-checked={on}
                aria-label="Keep a Resource History"
                onClick={() => onChange(!on)}
                className={`w-10 h-5 rounded-full transition-colors relative shrink-0 ${on ? 'bg-blue-500' : 'bg-white/10'}`}
            >
                <span className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform ${on ? 'translate-x-5' : ''}`} />
            </button>
        </div>
    )
}
