import { browserTabLabel } from '../../../shared/browser'
import { showHandoffNotice } from '../components/ChatView/draftHandoff'
import { browserPageId, requestAppPageTab } from '../hooks/usePluginTabs'

/** «Open in App» on a link of a session (653bead0): a Browser tab of the person's (decision 0026), in front. */
export async function openInBrowserTab(sessionId: string, url: string): Promise<void> {
    const opened = await window.api.browser.open(url)
    if (opened.ok) requestAppPageTab(browserPageId(opened.ok.id), browserTabLabel(opened.ok))
    else showHandoffNotice(sessionId, opened.error ?? 'The Browser tab could not open.')
}
