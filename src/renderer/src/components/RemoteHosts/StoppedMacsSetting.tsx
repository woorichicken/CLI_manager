import type { Dispatch, SetStateAction } from 'react'
import { tellsWhenMacStops, type UserSettings } from '../../../../shared/types'
import { Switch } from '../ui'

const TITLE = 'Tell me when CLI Manager stops on another Mac'

export function StoppedMacsSetting({ settings, setSettings }: { settings: UserSettings; setSettings: Dispatch<SetStateAction<UserSettings>> }) {
    return (
        <div className="mb-6 pb-6 border-b border-ds-line">
            <Switch heading
                label={TITLE}
                description="One line in this Mac's Inbox, gone again when it answers."
                more="Said some minutes after CLI Manager went away without being quit on a Mac whose entry here says that CLI Manager runs there, while the Mac itself still answers; later while no window of this app shows and no phone looks at its list. Only for an app that answered since this one was opened. Not for one you quit, and not for a Mac that is asleep or cannot be reached: the sidebar shows that."
                checked={tellsWhenMacStops(settings)}
                aria-label={TITLE}
                data-testid="tell-when-mac-stops-switch"
                onClick={() => setSettings((prev) => ({ ...prev, tellWhenMacStops: !tellsWhenMacStops(prev) }))}
            />
        </div>
    )
}
