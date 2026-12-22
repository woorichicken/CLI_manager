import { BOTS_TAB_ID, requestAppPageTab } from '../hooks/usePluginTabs'

/** A bot the bot screen shows: this Mac's by name, or another Mac's by its Remote hosts entry. */
export type BotsPageTarget = { name: string; hostId?: string }

/** Where on the bot screen to bring into view: the top, its memory, or its Autocron jobs. */
export type BotsPageSection = 'overview' | 'memory' | 'crons'

export interface BotsPageRequest {
    target: BotsPageTarget
    section: BotsPageSection
}

export const BOTS_PAGE_REQUEST_EVENT = 'climanager:bots-page-request'

let pending: BotsPageRequest | null = null

/**
 * Opens the bot screen on `target` (a bot row's «Bot settings…», «View memory…»). The page may not be drawn yet — a
 * request waits here until it takes it, as the sidebar's search request does.
 */
export function requestBotsPage(target: BotsPageTarget, section: BotsPageSection = 'overview'): void {
    pending = { target, section }
    requestAppPageTab(BOTS_TAB_ID, 'Bots')
    window.dispatchEvent(new CustomEvent(BOTS_PAGE_REQUEST_EVENT))
}

export function takeBotsPageRequest(): BotsPageRequest | null {
    const request = pending
    pending = null
    return request
}

/** A target's key: the name here, `<host id>/<name>` for another Mac's (remoteBotKey). */
export function botsPageKey(target: BotsPageTarget): string {
    return target.hostId ? `${target.hostId}/${target.name}` : target.name
}
