import type { PluginsOverview } from '../../../../shared/plugins'

interface PluginHeaderButtonsProps {
    overview: PluginsOverview
    /** Settings › Sidebar › Header buttons — the person's switch for each plugin's button */
    shown: (pluginId: string) => boolean
    /** the plugin whose tab is in front */
    activeId: string | null
    onOpen: (pluginId: string, title: string) => void
    compact?: boolean
}

/**
 * One header button per plugin with a page (review 11-30): pressing it opens the page as a tab. The buttons are the
 * person's to keep or hide, like the built-in ones. The mark is the page title's first letter — a plugin brings no
 * picture into the app's own page.
 */
export function PluginHeaderButtons({ overview, shown, activeId, onOpen, compact = false }: PluginHeaderButtonsProps) {
    if (!overview.enabled) return null
    const buttons = overview.plugins.filter(
        (plugin) => plugin.panel && (plugin.state === 'running' || plugin.state === 'ready') && shown(plugin.id)
    )
    return (
        <>
            {buttons.map((plugin) => {
                const title = plugin.panel!.title
                const active = plugin.id === activeId
                return (
                    <button
                        key={plugin.id}
                        type="button"
                        data-plugin-header-button={plugin.id}
                        data-active={active ? 'true' : undefined}
                        onClick={() => onOpen(plugin.id, title)}
                        className={`${compact ? 'p-1 rounded' : 'h-7 w-7 shrink-0 rounded-md'} no-drag transition-colors hover:bg-white/10 ${active ? 'bg-white/10' : ''}`}
                        title={`${title} — ${plugin.name} (plugin)`}
                        aria-label={`Open ${title}`}
                    >
                        <span
                            className={`flex items-center justify-center ${compact ? 'rounded w-4 h-4 text-[10px]' : 'rounded-md w-full h-full text-xs'} font-semibold ${
                                active ? 'bg-violet-500/40 text-white' : 'bg-violet-500/20 text-violet-200'
                            }`}
                            aria-hidden
                        >
                            {(title.trim()[0] ?? '?').toUpperCase()}
                        </span>
                    </button>
                )
            })}
        </>
    )
}
