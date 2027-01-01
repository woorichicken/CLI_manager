/**
 * Opening a Settings tab from a part of the window that App does not pass props into (New session's «Add a
 * remote host…», decision 0021; the Getting started card and the What's new card; a chat that hides every turn; the bot screen's webhooks). App listens for this and opens Settings on that tab.
 */
export const OPEN_SETTINGS_EVENT = 'climanager:open-settings'

export type RequestableSettingsTab = 'general' | 'agents' | 'bots' | 'hooks' | 'phone' | 'remote-hosts' | 'chat' | 'terminal'

const REQUESTABLE: ReadonlySet<string> = new Set<RequestableSettingsTab>(['general', 'agents', 'bots', 'hooks', 'phone', 'remote-hosts', 'chat', 'terminal'])

export function isRequestableSettingsTab(value: unknown): value is RequestableSettingsTab {
    return typeof value === 'string' && REQUESTABLE.has(value)
}

export interface SettingsRequest {
    category: RequestableSettingsTab
    setting?: string
}

export function readSettingsRequest(detail: unknown): SettingsRequest | null {
    if (isRequestableSettingsTab(detail)) return { category: detail }
    if (typeof detail !== 'object' || detail === null) return null
    const { category, setting } = detail as Record<string, unknown>
    return isRequestableSettingsTab(category) ? { category, ...(typeof setting === 'string' ? { setting } : {}) } : null
}

export function requestSettingsTab(category: RequestableSettingsTab, setting?: string): void {
    window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT, { detail: setting ? { category, setting } : category }))
}
