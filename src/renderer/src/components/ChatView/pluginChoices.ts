import type { ChatCommand, SessionMention } from '../../../../shared/conversation'
import type { PluginMentionGroup, PluginMentionItem } from '../../../../shared/plugins'

/**
 * A plugin's row in the Chat `@` menu (decision 0016). The menu's order: Sessions, then each plugin's group in install
 * order, then Files — a folder search can list 30 files, and a plugin's rows below them would be out of sight.
 */
export interface PluginChoice {
    plugin: string
    group: string
    item: PluginMentionItem
}

export type MenuChoice = ChatCommand | string | SessionMention | PluginChoice

export const isPluginChoice = (choice: MenuChoice): choice is PluginChoice => typeof choice !== 'string' && 'plugin' in choice && 'item' in choice

export function pluginChoices(groups: readonly PluginMentionGroup[]): PluginChoice[] {
    return groups.flatMap((group) => group.items.map((item) => ({ plugin: group.pluginId, group: group.title, item })))
}

/** Which group heading a row belongs to; a heading is drawn where it changes. Commands have none. */
export function menuGroupOf(choice: MenuChoice, isSession: boolean, isCommand: boolean): string | null {
    if (isSession) return 'Sessions'
    if (isPluginChoice(choice)) return `plugin:${choice.plugin}`
    if (isCommand) return null
    return 'Files'
}
