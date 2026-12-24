import { useState } from 'react'
import type { UserSettings } from '../../../shared/types'

interface AppLogSettingProps {
    on: boolean
    onChange: (on: NonNullable<UserSettings['appLog']>) => void
}

/** Settings › General › App Log (decision 0038). */
export function AppLogSetting({ on, onChange }: AppLogSettingProps) {
    const [missing, setMissing] = useState(false)
    return (
        <div className="flex items-center justify-between mt-4">
            <div>
                <p className="text-sm text-gray-300">App Log</p>
                <p className="text-xs text-gray-500 mt-1">
                    Keeps what went wrong in the app, on this Mac only, for 14 days. Never what you or an agent wrote.
                </p>
                <button
                    data-testid="settings-app-log-folder"
                    onClick={async () => setMissing(!(await window.api.openAppLogFolder()))}
                    className="text-xs text-blue-400 hover:text-blue-300 mt-1"
                >
                    {missing ? 'Nothing kept yet' : 'Open folder'}
                </button>
            </div>
            <button
                data-testid="settings-app-log"
                role="switch"
                aria-checked={on}
                aria-label="App Log"
                onClick={() => onChange(!on)}
                className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ml-4 ${on ? 'bg-emerald-600' : 'bg-white/20'}`}
            >
                <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${on ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
        </div>
    )
}
