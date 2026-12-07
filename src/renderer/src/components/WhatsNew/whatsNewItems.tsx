import type { ComponentType } from 'react'
import type { ShortcutAction } from '../../../../shared/types'
import { PREVIEW_SETTINGS_CATEGORIES, PREVIEW_TAB_PAGES } from '../../../../shared/preview'
import { BOARD_TAB_ID, MAP_TAB_ID } from '../../hooks/usePluginTabs'
import type { RequestableSettingsTab } from '../../utils/openSettings'
import { BoardSample, MapSample, PhoneSample, RemoteHostsSample } from './samples'

export type WhatsNewPlace =
    | { kind: 'page'; tabId: string; tabName: string }
    | { kind: 'settings'; tab: RequestableSettingsTab }

export interface WhatsNewItem {
    /** kept in the store once shown — never rename one that has shipped */
    id: string
    title: string
    /** the Tip's line when this item opens a batch */
    tip: string
    body: string
    Sample: ComponentType
    /** what «Show me» opens */
    place: WhatsNewPlace
    shortcut?: ShortcutAction
    /** the way there without the shortcut */
    path: string
    preview: boolean
}

/** One row per feature. A row added in a later release reaches only people who have not seen it. */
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
        title: 'Board',
        tip: 'See every session as a card on a Board — questions waiting for you come first.',
        body: 'Every session as a card, grouped by its lead or by what it needs — the ones waiting for you come first. Click a card to read and answer it without leaving the Board.',
        Sample: BoardSample,
        place: { kind: 'page', tabId: BOARD_TAB_ID, tabName: 'Board' },
        shortcut: 'openBoard',
        path: 'View ▾ › Board',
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
    }
]

export const WHATS_NEW_IDS: readonly string[] = WHATS_NEW_ITEMS.map((item) => item.id)

export function whatsNewItemsById(ids: readonly string[]): WhatsNewItem[] {
    return ids.map((id) => WHATS_NEW_ITEMS.find((item) => item.id === id)).filter((item): item is WhatsNewItem => !!item)
}
