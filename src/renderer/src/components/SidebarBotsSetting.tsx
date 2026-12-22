import React from 'react'
import { botsShown, hiddenBotNames, type UserSettings } from '../../../shared/types'
import { PREVIEW_SIDEBAR_SECTIONS } from '../../../shared/preview'
import { withHiddenBot } from '../utils/bots'
import { PreviewMark } from './PreviewMark'

interface SidebarBotsSettingProps {
    settings: UserSettings
    setSettings: React.Dispatch<React.SetStateAction<UserSettings>>
}

/**
 * Settings › Sidebar «Show Bots» (decision 0027) and the bots taken off the section with Remove from Sidebar, each
 * with Show. Saved with the rest of Settings (Save), like the switches around it.
 */
export function SidebarBotsSetting({ settings, setSettings }: SidebarBotsSettingProps): React.ReactElement {
    const on = botsShown(settings)
    const hidden = hiddenBotNames(settings)
    return (
        <div className="space-y-2" data-testid="settings-sidebar-bots">
            <div className="flex items-center justify-between">
                <div>
                    <p className="text-sm text-gray-300">{PREVIEW_SIDEBAR_SECTIONS.has('bots') ? <PreviewMark>Show Bots</PreviewMark> : 'Show Bots'}</p>
                    <p className="text-xs text-gray-500 mt-1">
                        The Bots section under the sidebar's list, in Folders and in All sessions: a row per bot — click it to talk. Off hides the section
                        and the bots&apos; home folders with it, like the Playground; their sessions keep running and stay
                        in All sessions.
                    </p>
                </div>
                <button
                    type="button"
                    role="switch"
                    aria-checked={on}
                    aria-label="Show Bots"
                    data-testid="settings-show-bots"
                    onClick={() => setSettings((prev) => ({ ...prev, showBots: !botsShown(prev) }))}
                    className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ml-4 ${on ? 'bg-emerald-600' : 'bg-white/20'}`}
                >
                    <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${on ? 'translate-x-6' : 'translate-x-1'}`} />
                </button>
            </div>
            {hidden.length > 0 && (
                <div className="pl-3 border-l border-white/10 space-y-1" data-testid="settings-hidden-bots">
                    <p className="text-xs text-gray-500">Removed from the sidebar:</p>
                    {hidden.map((name) => (
                        <div key={name} className="flex items-center justify-between text-xs text-gray-300" data-hidden-bot={name}>
                            <span className="truncate" title={name}>{name.includes('/') ? `${name.slice(name.indexOf('/') + 1)} (on another Mac)` : name}</span>
                            <button
                                type="button"
                                data-hidden-bot-show={name}
                                onClick={() => setSettings((prev) => ({ ...prev, hiddenBots: withHiddenBot(hiddenBotNames(prev), name, false) }))}
                                className="ml-2 px-2 h-6 rounded border border-white/10 text-[11px] text-gray-300 hover:bg-white/10"
                            >
                                Show
                            </button>
                        </div>
                    ))}
                </div>
            )}
        </div>
    )
}
