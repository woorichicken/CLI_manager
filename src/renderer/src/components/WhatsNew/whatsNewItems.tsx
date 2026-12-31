import type { ComponentType } from 'react'
import type { ShortcutAction } from '../../../../shared/types'
import { PREVIEW_SETTINGS, PREVIEW_SETTINGS_CATEGORIES, PREVIEW_SIDEBAR_SECTIONS, PREVIEW_TAB_PAGES } from '../../../../shared/preview'
import { BOARD_TAB_ID, MAP_TAB_ID, PLUGINS_TAB_ID } from '../../hooks/usePluginTabs'
import type { RequestableSettingsTab } from '../../utils/openSettings'
import { BoardSample, BotsSample, KeepSessionsSample, MapHideSample, MapSample, PhoneSample, PluginFeedbackSample, RemoteHostsSample } from './samples'

export type WhatsNewPlace =
    | { kind: 'page'; tabId: string; tabName: string }
    | { kind: 'settings'; tab: RequestableSettingsTab; setting?: string }
    /** A section of the sidebar's Folders view: Show me opens the sidebar there. */
    | { kind: 'sidebar'; section: 'bots' }

export interface WhatsNewItem {
    /** kept in the store once shown — never rename one that has shipped */
    id: string
    title: string
    tip: string
    body: string
    Sample: ComponentType
    place: WhatsNewPlace
    shortcut?: ShortcutAction
    path: string
    preview: boolean
}

export const WHATS_NEW_ITEMS: readonly WhatsNewItem[] = [
    {
        id: 'map',
        title: 'Map',
        tip: 'Your sessions can also be seen as a Map — who opened what, and who is waiting for you.',
        body: 'When an agent opens sessions for its work, each line here joins them — so you see who is working and who waits for you. Click a session to peek at it; double-click to center on it.',
        Sample: MapSample,
        place: { kind: 'page', tabId: MAP_TAB_ID, tabName: 'Map' },
        shortcut: 'openMap',
        path: 'View ▾ › Map',
        preview: PREVIEW_TAB_PAGES.has('map')
    },
    {
        id: 'board',
        title: 'Work',
        tip: 'See what waits for you across every bot and session in one place.',
        body: 'Questions waiting for you come first, then the turns that ended while you were away, then your bots and leads with the sessions under them. Answer on the page, or click a row to read it beside the list.',
        Sample: BoardSample,
        place: { kind: 'page', tabId: BOARD_TAB_ID, tabName: 'Work' },
        shortcut: 'openBoard',
        path: 'View ▾ › Work',
        preview: PREVIEW_TAB_PAGES.has('board')
    },
    {
        id: 'phone',
        title: 'Phone',
        tip: 'Read and answer your sessions from your phone.',
        body: 'Open your sessions on your phone over Tailscale — read the chat, answer a question, and get a notification when an agent is waiting for you.',
        Sample: PhoneSample,
        place: { kind: 'settings', tab: 'phone' },
        path: 'Settings › Phone',
        preview: PREVIEW_SETTINGS_CATEGORIES.has('phone')
    },
    {
        id: 'remote-hosts',
        title: 'Remote hosts',
        tip: 'Run sessions on another machine over ssh, in the same list.',
        body: 'Add a machine you reach over ssh, then pick it under Where in New session. Its sessions sit in the same list, keep running in tmux when the connection drops, and reconnect by themselves.',
        Sample: RemoteHostsSample,
        place: { kind: 'settings', tab: 'remote-hosts' },
        path: 'Settings › Remote hosts',
        preview: PREVIEW_SETTINGS_CATEGORIES.has('remote-hosts')
    },
    {
        id: 'keep-sessions',
        title: 'Keep Sessions Across Restarts',
        tip: 'Turn it on and your shells and agents keep running while CLI Manager installs an update.',
        body: 'Under Settings › Terminal, turn on Keep Sessions Across Restarts. New sessions then run in a small host beside the app, so installing an update no longer ends them — the app reattaches to the same shells when it comes back. When you quit, CLI Manager also offers to keep them running (Quit, Keep Sessions Running); Terminate All & Quit ends them. Sessions already open before you turn it on are not moved over.',
        Sample: KeepSessionsSample,
        place: { kind: 'settings', tab: 'terminal', setting: 'Keep Sessions Across Restarts' },
        path: 'Settings › Terminal › Keep Sessions Across Restarts',
        preview: PREVIEW_SETTINGS.has('keepSessionsAcrossRestarts')
    },
    {
        id: 'map-hide',
        title: 'Hide in Map',
        tip: 'Hide a project, a branch or one session from the Map — and save what you hide as a Focus.',
        body: 'Right-click a pill in the Map and choose Hide in Map to drop a session, its branch or its whole project from the Map only — the sidebar, Work and notifications stay as they are. Save what you hid under Focus ▾ and switch back with one click.',
        Sample: MapHideSample,
        place: { kind: 'page', tabId: MAP_TAB_ID, tabName: 'Map' },
        path: 'Map › right-click a pill › Hide in Map',
        preview: PREVIEW_TAB_PAGES.has('map')
    },
    {
        id: 'plugin-feedback',
        title: 'Plugin feedback',
        tip: 'Point at a spot in a plugin panel and leave a note an agent can pick up and fix.',
        body: 'Turn on Plugins here and add the plugin you are building from its folder. In that plugin\'s tab, press the speech-bubble button, point at the part of the panel you mean and write one line. The note stays on this Mac, and an agent reads it through the AI Control API, fixes the plugin and marks it done.',
        Sample: PluginFeedbackSample,
        place: { kind: 'page', tabId: PLUGINS_TAB_ID, tabName: 'Plugins' },
        path: 'Plugins › add from a folder › its tab › speech-bubble button',
        preview: PREVIEW_SETTINGS_CATEGORIES.has('plugins')
    },
    {
        id: 'bots',
        title: 'Bots',
        tip: 'Bots live in the sidebar under your folders: one row each — click to talk; an amber count means it needs you.',
        body: 'A bot is a folder with a SOUL.md under the bots folder, and one session. Its row in the sidebar\'s Bots section is that session: click it to talk in Chat (an asleep bot wakes on its last conversation). Right-click it to give it one line of work, end its session, open its home or its MEMORY.md, or undo its last memory tidy-up. Give it work as checklist items — when it asks you something, the amber count on its row opens the checklist with the question.',
        Sample: BotsSample,
        place: { kind: 'sidebar', section: 'bots' },
        path: 'Sidebar › Folders › Bots',
        preview: PREVIEW_SIDEBAR_SECTIONS.has('bots')
    }
]

export const WHATS_NEW_IDS: readonly string[] = WHATS_NEW_ITEMS.map((item) => item.id)

export function whatsNewItemsById(ids: readonly string[]): WhatsNewItem[] {
    return ids.map((id) => WHATS_NEW_ITEMS.find((item) => item.id === id)).filter((item): item is WhatsNewItem => !!item)
}
