import { showHandoffNotice } from '../components/ChatView/draftHandoff'

/** Opens a file in the Mac's own app, a web page in the browser; when that is refused, says why. */
export async function openOutside(path: string, sessionId?: string): Promise<void> {
    const { success, error = '' } = await window.api.openChatPath(path, sessionId).catch(() => ({ success: false, error: '' }))
    if (!success) showHandoffNotice(sessionId ?? '', /^(The file |File not found)/.test(error) ? error : 'Could not open the file.')
}
