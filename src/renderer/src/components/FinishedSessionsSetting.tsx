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
        <div className="mb-8 pb-6 border-b border-white/10 flex items-center justify-between" data-setting="tell-parent-when-done">
            <div>
                <h3 className="text-sm font-semibold text-white mb-1">
                    {PREVIEW_SETTINGS.has('tellParentWhenDone') ? <PreviewMark>{TITLE}</PreviewMark> : TITLE}
                </h3>
                <p className="text-xs text-gray-400">
                    When a session that another session gave work to is done, CLI Manager types one line into the session
                    above it in the Tree, once that session is idle — who finished, and the first line of its answer.
                    Not sent when the session reported by itself or was already waited for. Each line starts a turn there.
                </p>
            </div>
            <button
                type="button"
                role="switch"
                aria-checked={on}
                aria-label={TITLE}
                data-testid="tell-parent-switch"
                onClick={() => setSettings((prev) => ({ ...prev, tellParentWhenDone: !tellsParentWhenDone(prev) }))}
                className={`relative w-11 h-6 shrink-0 ml-4 rounded-full transition-colors ${on ? 'bg-emerald-600' : 'bg-white/20'}`}
            >
                <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${on ? 'translate-x-6' : 'translate-x-1'}`} />
            </button>
        </div>
    )
}
