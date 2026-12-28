import { Button, Switch } from './ui'
import { useState } from 'react'
import type { UserSettings } from '../../../shared/types'

interface AppLogSettingProps {
    on: boolean
    onChange: (on: NonNullable<UserSettings['appLog']>) => void
}

/** Settings › General › App Log (decision 0039). */
export function AppLogSetting({ on, onChange }: AppLogSettingProps) {
    const [missing, setMissing] = useState(false)
    return (
        <div className="mt-4">
            <Switch
                label="App Log"
                description="Keep app errors on this Mac for 14 days."
                more="Keeps what went wrong in the app, on this Mac only, for 14 days. Never what you or an agent wrote."
                checked={on}
                aria-label="App Log"
                data-testid="settings-app-log"
                onClick={() => onChange(!on)}
            >
                <Button className="mt-2"
                    data-testid="settings-app-log-folder"
                    onClick={async () => setMissing(!(await window.api.openAppLogFolder()))}
                >
                    {missing ? 'Nothing kept yet' : 'Open folder'}
                </Button>
            </Switch>
        </div>
    )
}
