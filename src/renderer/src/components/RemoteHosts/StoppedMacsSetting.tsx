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
                more="Said a few minutes after CLI Manager went away on a Mac listed here without being quit, while the Mac itself still answers. Not for one you quit, and not for a Mac that is asleep or cannot be reached: the sidebar shows that."
                checked={tellsWhenMacStops(settings)}
                aria-label={TITLE}
                data-testid="tell-when-mac-stops-switch"
                onClick={() => setSettings((prev) => ({ ...prev, tellWhenMacStops: !tellsWhenMacStops(prev) }))}
            />
        </div>
    )
}
