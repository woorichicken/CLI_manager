import { Switch } from './ui'
import React from 'react'
import { tellsParentWhenDone, type UserSettings } from '../../../shared/types'
import { PREVIEW_SETTINGS } from '../../../shared/preview'
import { PreviewMark } from './PreviewMark'

const TITLE = 'Tell the session above when one finishes'

interface FinishedSessionsSettingProps {
    settings: UserSettings
    setSettings: React.Dispatch<React.SetStateAction<UserSettings>>
}

export function FinishedSessionsSetting({ settings, setSettings }: FinishedSessionsSettingProps): React.ReactElement {
    const on = tellsParentWhenDone(settings)
    return (
        <div className="mb-8 pb-6 border-b border-white/10" data-setting="tell-parent-when-done">
            <Switch heading
                label={PREVIEW_SETTINGS.has('tellParentWhenDone') ? <PreviewMark>{TITLE}</PreviewMark> : TITLE}
                description="When a session finishes, type one line into the one above. It starts a turn there."
                more="When a session that another session gave work to is done, CLI Manager types one line into the session above it in the Tree, once that session is idle — who finished, and the first line of its answer. Not sent when the session reported by itself or was already waited for. Each line starts a turn there."
                checked={on}
                aria-label={TITLE}
                data-testid="tell-parent-switch"
                onClick={() => setSettings((prev) => ({ ...prev, tellParentWhenDone: !tellsParentWhenDone(prev) }))}
            />
        </div>
    )
}
