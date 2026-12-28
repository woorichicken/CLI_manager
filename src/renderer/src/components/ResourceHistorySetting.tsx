import { Switch } from './ui'

interface ResourceHistorySettingProps {
    on: boolean
    onChange: (on: boolean) => void
}

/** Settings › General «Keep a Resource History» (decision 0038). */
export function ResourceHistorySetting({ on, onChange }: ResourceHistorySettingProps) {
    return (
        <div className="mt-6 pt-6 border-t border-ds-line" data-setting="resource-history">
            <Switch heading
                label="Keep a Resource History"
                description="Keep CPU, memory and disk usage on this Mac for 7 days."
                more="Records CPU, memory and disk, and which session or program used them, so the System Monitor can show what happened when. Names and numbers only, for 7 days, on this Mac."
                checked={on}
                aria-label="Keep a Resource History"
                onClick={() => onChange(!on)}
            />
        </div>
    )
}
