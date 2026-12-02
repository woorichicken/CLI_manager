import { HEADER_BUTTONS, headerButtonShown, pluginHeaderButtonShown, withHeaderButton, withPluginHeaderButton, type UserSettings } from '../../../shared/types'
import { usePlugins } from '../hooks/usePlugins'

/**
 * Settings › Sidebar › Header buttons (d5efaf86): a switch for each button on the right of the main header.
 * All on by default except the AI mark (the robot, an indicator the sidebar row repeats). Settings itself has no switch — it is the way back here. A hidden button that has a
 * shortcut still works by it (Loop, Review Diff, System Monitor and Parent session have none). Source Control keeps its old test id (T36 · T158 click it).
 */
export function HeaderButtonsSetting({ settings, onChange }: { settings: UserSettings; onChange: (update: (prev: UserSettings) => UserSettings) => void }) {
    // installed plugins with a page each have a button of their own (review 11-30) — listed while plugins are on
    const { overview } = usePlugins()
    const pluginButtons = overview.enabled ? overview.plugins.filter((plugin) => plugin.panel) : []
    return (
        <div data-testid="settings-header-buttons">
            <p className="text-sm text-gray-300">Header buttons</p>
            <p className="text-xs text-gray-500 mt-1 mb-3">
                The buttons on the right of the header. Off only hides a button: one with a shortcut (Checklists ⌘⇧J, Search Files, Terminal / Chat ⌘⇧M) still opens with it. Settings always stays. The related sessions of the one on screen open with ⌘⇧L (Map tab).
            </p>
            <div className="space-y-2">
                {HEADER_BUTTONS.map((button) => {
                    const shown = headerButtonShown(settings, button.id)
                    return (
                        <div key={button.id} className="flex items-center justify-between">
                            <span className="text-sm text-gray-300">
                                {button.label}
                                {button.id === 'sourceControl' && <span className="text-xs text-gray-500"> — also the split panes' Git button</span>}
                                {button.id === 'aiBadge' && <span className="text-xs text-gray-500"> — off by default; the sidebar row keeps its mark</span>}
                            </span>
                            <button
                                type="button"
                                role="switch"
                                aria-checked={shown}
                                aria-pressed={shown}
                                aria-label={`Show ${button.label}`}
                                data-testid={button.id === 'sourceControl' ? 'settings-show-source-control' : 'settings-header-button'}
                                data-header-button={button.id}
                                onClick={() => onChange((prev) => withHeaderButton(prev, button.id, !headerButtonShown(prev, button.id)))}
                                className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ml-4 ${shown ? 'bg-emerald-600' : 'bg-white/20'}`}
                            >
                                <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${shown ? 'translate-x-6' : 'translate-x-1'}`} />
                            </button>
                        </div>
                    )
                })}
                {pluginButtons.length > 0 && (
                    <p className="text-xs text-gray-500 pt-2" data-testid="settings-plugin-buttons-heading">
                        Plugins — a button that opens the plugin's page as a tab
                    </p>
                )}
                {pluginButtons.map((plugin) => {
                    const shown = pluginHeaderButtonShown(settings, plugin.id)
                    const title = plugin.panel!.title
                    return (
                        <div key={plugin.id} className="flex items-center justify-between">
                            <span className="text-sm text-gray-300">
                                {title}
                                <span className="text-xs text-gray-500"> — {plugin.name}{plugin.state === 'running' || plugin.state === 'ready' ? '' : ' (not running)'}</span>
                            </span>
                            <button
                                type="button"
                                role="switch"
                                aria-checked={shown}
                                aria-pressed={shown}
                                aria-label={`Show ${title}`}
                                data-testid="settings-plugin-header-button"
                                data-plugin-header-switch={plugin.id}
                                onClick={() => onChange((prev) => withPluginHeaderButton(prev, plugin.id, !pluginHeaderButtonShown(prev, plugin.id)))}
                                className={`relative w-11 h-6 rounded-full transition-colors shrink-0 ml-4 ${shown ? 'bg-emerald-600' : 'bg-white/20'}`}
                            >
                                <div className={`absolute top-1 w-4 h-4 bg-white rounded-full transition-transform ${shown ? 'translate-x-6' : 'translate-x-1'}`} />
                            </button>
                        </div>
                    )
                })}
            </div>
        </div>
    )
}
