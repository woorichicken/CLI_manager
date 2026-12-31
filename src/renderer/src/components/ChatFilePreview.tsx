import { useCallback, useEffect, useRef, useState } from 'react'
import { FilePreview } from './FilePreview'
import { setChatFileOpener } from '../utils/electronChatTransport'
import { commentInDraft } from './ChatView/draftStore'
import { BROWSER_PAGE_EXTENSIONS, SYSTEM_TYPES } from '../../../shared/fileKinds'
import { openOutside } from '../utils/openOutside'

function messageBoxBeside(link: HTMLElement | null): HTMLElement | null {
    const chat = link?.closest('.chat-view')
    return Array.from(chat?.querySelectorAll<HTMLElement>('textarea[data-app-shortcuts="true"]') ?? []).find((box) => box.closest('.chat-view') === chat) ?? null
}

interface ChatFilePreviewProps {
    openInApp?: boolean
    /** Side by side on a web page: the page becomes a split pane next to the session (backlog 「앱 안 브라우저」 B). */
    onSideBySide?: (page: { path: string; line?: number; source: boolean; sessionId?: string }) => boolean
    /** why Side by side is off (the split is full) */
    sideBySideBlocked?: string | null
}

/**
 * Files the Chat view names (a path in an answer, a tool's file): pictures, text and web pages in the app's own preview
 * (the one ⌘P file search uses), anything else — a PDF, a video, a sound, an office file — in the Mac's own app, as ovis's
 * file viewer shows them. A web page is drawn in a sandboxed frame (decision 0013), its source and the browser one press
 * away; with a line it opens on the source. With Settings › Chat's switch off (0a17912b), everything goes
 * to the Mac's own app. ⌘-click skips the preview: a web page goes to the browser (Artifact Dock), anything else to the
 * Mac's own app. ⌥-click puts a web page beside the session in split view (when the split is full, the preview opens).
 */
export function ChatFilePreview({ openInApp = true, onSideBySide, sideBySideBlocked }: ChatFilePreviewProps) {
    const [target, setTarget] = useState<{ path: string; line?: number; sessionId?: string; agentPath: string; messageBox: HTMLElement | null } | null>(null)
    /** Where the person was (the link in the Chat): focus goes back there when the preview closes. */
    const returnFocus = useRef<HTMLElement | null>(null)
    useEffect(() => {
        setChatFileOpener((path, line, sessionId, mode, hostPath) => {
            const extension = path.split('/').pop()?.split('.').pop()?.toLowerCase() ?? ''
            if (mode !== 'local-preview' && (!openInApp || SYSTEM_TYPES.has(extension) || mode === 'outside')) {
                void openOutside(path, sessionId)
                return
            }
            // a line asked for is a place in the source (as the preview opens it)
            if (mode === 'beside' && BROWSER_PAGE_EXTENSIONS.has(extension) && onSideBySide?.({ path, line, source: line !== undefined, sessionId })) {
                return
            }
            returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null
            const messageBox = mode === 'local-preview' ? null : messageBoxBeside(returnFocus.current)
            setTarget({ path, line, sessionId, agentPath: hostPath ?? path, messageBox })
        })
        return () => setChatFileOpener(null)
    }, [openInApp, onSideBySide])

    const close = useCallback(() => {
        setTarget(null)
        const back = returnFocus.current
        returnFocus.current = null
        // after the modal is gone, so nothing in it keeps the focus
        requestAnimationFrame(() => {
            if (back?.isConnected) back.focus({ preventScroll: true })
        })
    }, [])

    if (!target) return null
    const { sessionId, agentPath, messageBox } = target
    const webPage = BROWSER_PAGE_EXTENSIONS.has(target.path.split('.').pop()?.toLowerCase() ?? '')
    return (
        <div data-testid="chat-file-preview" data-path={target.path}>
        <FilePreview
            isOpen
            filePath={target.path}
            line={target.line}
            focusDocument
            renderMarkdown
            onClose={close}
            onOpenInEditor={() => {
                void window.api.openFileInEditor(target.path, '/', target.line)
                close()
            }}
            onOpenInBrowser={() => void openOutside(target.path, target.sessionId)}
            onSideBySide={webPage && onSideBySide ? (source) => {
                if (onSideBySide({ path: target.path, line: target.line, source, sessionId: target.sessionId })) close()
            } : undefined}
            sideBySideBlocked={sideBySideBlocked}
            onNavigate={(path) => setTarget({ ...target, path, line: undefined })}
            onComment={sessionId && messageBox ? (pick) => {
                commentInDraft(sessionId, { path: agentPath, ...pick })
                returnFocus.current = messageBox
                close()
            } : undefined}
        />
        </div>
    )
}
