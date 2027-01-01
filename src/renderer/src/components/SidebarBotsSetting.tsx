import { Button, Switch } from './ui'
import React from 'react'
import { asleepBotsShown, botsShown, hiddenBotNames, type UserSettings } from '../../../shared/types'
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
            <Switch
                label={PREVIEW_SIDEBAR_SECTIONS.has('bots') ? <PreviewMark>Show Bots</PreviewMark> : 'Show Bots'}
                description="Show one row per bot. Hidden bots keep running."
                more={"The Bots section under the sidebar's list, in Folders and in All sessions: a row per bot — click it to talk. Off hides the section and the bots' home folders with it, like the Playground; their sessions keep running and stay in All sessions."}
                checked={on}
                aria-label="Show Bots"
                data-testid="settings-show-bots"
                onClick={() => setSettings((prev) => ({ ...prev, showBots: !botsShown(prev) }))}
            />
            <Switch
                label="Show bots that are asleep"
                description="Off: a sleeping bot is listed only while something is going on with it."
                more="A question that waits for you, a wake on its way or refused, a bot just made. Every bot is always in the Bots tab (View menu), where it can be woken. A bot you removed from the sidebar stays removed either way."
                checked={asleepBotsShown(settings)}
                disabled={!on}
                aria-label="Show bots that are asleep"
                data-testid="settings-show-asleep-bots"
                onClick={() => setSettings((prev) => ({ ...prev, showAsleepBots: !asleepBotsShown(prev) }))}
            />
            {hidden.length > 0 && (
                <div className="pl-3 border-l border-ds-line space-y-1" data-testid="settings-hidden-bots">
                    <p className="text-ds-control text-ds-ink-2">Removed from the sidebar:</p>
                    {hidden.map((name) => (
                        <div key={name} className="flex items-center justify-between text-ds-control text-ds-ink" data-hidden-bot={name}>
                            <span className="truncate" title={name}>{name.includes('/') ? `${name.slice(name.indexOf('/') + 1)} (on another Mac)` : name}</span>
                            <Button
                                type="button"
                                data-hidden-bot-show={name}
                                onClick={() => setSettings((prev) => ({ ...prev, hiddenBots: withHiddenBot(hiddenBotNames(prev), name, false) }))}
                                className="ml-2"
                            >
                                Show
                            </Button>
                        </div>
                    ))}
                </div>
            )}
        </div>
    )
}
