/**
 * Opening a Settings tab from a part of the window that App does not pass props into (New session's «Add a
 * remote host…», decision 0021). App listens for this and opens Settings on that tab.
 */
export const OPEN_SETTINGS_EVENT = 'climanager:open-settings'

export type RequestableSettingsTab = 'remote-hosts'

export function requestSettingsTab(category: RequestableSettingsTab): void {
    window.dispatchEvent(new CustomEvent(OPEN_SETTINGS_EVENT, { detail: category }))
}
