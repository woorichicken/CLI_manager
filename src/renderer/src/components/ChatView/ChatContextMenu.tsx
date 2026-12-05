import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Code, Copy, ExternalLink, FolderOpen, MessageSquareQuote } from 'lucide-react'
import type { ChatTransport } from '../../../../shared/conversation'

/**
 * The chat's right-click menu (62653864): what the terminal's gives a picked path — Open in Editor, Reveal in
 * Finder, Open as Link — and Copy. On the words picked, or with nothing picked, on the inline code under the
 * pointer (a path an answer put in backticks). Mac only: a touch screen keeps its own long-press menu.
 */
export interface ChatMenuTarget {
    x: number
    y: number
    text: string
    /**
     * «Comment in chat» (20c1c93b, experimental): words picked in one of the agent's answers, as they go in the
     * message box — the answer's metadata and the words quoted (chatLib commentInChat). Absent: no such item.
     */
    comment?: string
}

/** The words a right-click in the chat acts on, or null when there are none (no menu then). */
export function chatMenuText(target: EventTarget | null, scope: Element): string | null {
    const selection = window.getSelection()
    const picked = selection?.toString().trim() ?? ''
    const element = target instanceof Element ? target : null
    const code = element?.closest('code')
    // words picked here (not a selection left in another pane), and the click on them: a right-click on other inline
    // code acts on that code, not on words picked a while ago
    const onPicked = !code || (selection?.containsNode(code, true) ?? false)
    if (picked && selection?.anchorNode && scope.contains(selection.anchorNode) && onPicked) return picked
    // a code block's line is not one path: only inline code
    if (!code || code.closest('pre')) return null
    const text = code.textContent?.trim() ?? ''
    return text || null
}

/** One line, as a path or an address is: a paragraph picked is copied, not opened. */
function oneLine(text: string): boolean {
    return !/\n/.test(text) && text.length <= 1024
}

/**
 * An address: one that says so — a scheme, or `www.`. A bare `README.md` or `app.py` is a file (`.md`, `.py` are
 * country domains too), so a host without either is not opened as a link.
 */
const LINK_LIKE = /^(?:https?:\/\/\S+|www\.(?:[\w-]+\.)+[a-z]{2,}(?:[/:?#]\S*)?)$/i

export function ChatContextMenu({ target, sessionId, transport, onClose, onComment }: { target: ChatMenuTarget; sessionId: string; transport: ChatTransport; onClose: () => void; onComment?: (text: string) => void }) {
    const menu = useRef<HTMLDivElement>(null)
    const [place, setPlace] = useState({ left: target.x, top: target.y })
    const [copied, setCopied] = useState(false)
    const single = oneLine(target.text)
    const reveal = single ? transport.revealPath : undefined
    const editor = single ? transport.openPathInEditor : undefined
    const link = single && LINK_LIKE.test(target.text)

    // kept inside the window: a right-click near an edge opens the menu toward the middle
    useLayoutEffect(() => {
        const box = menu.current?.getBoundingClientRect()
        if (!box) return
        setPlace({
            left: Math.max(4, Math.min(target.x, window.innerWidth - box.width - 4)),
            top: Math.max(4, Math.min(target.y, window.innerHeight - box.height - 4))
        })
    }, [target.x, target.y])

    useEffect(() => {
        const outside = (event: Event): void => {
            if (!menu.current?.contains(event.target as Node)) onClose()
        }
        const key = (event: KeyboardEvent): void => {
            if (event.key !== 'Escape') return
            event.preventDefault()
            event.stopPropagation()
            onClose()
        }
        window.addEventListener('mousedown', outside, true)
        window.addEventListener('wheel', onClose, true)
        window.addEventListener('blur', onClose)
        window.addEventListener('keydown', key, true)
        return () => {
            window.removeEventListener('mousedown', outside, true)
            window.removeEventListener('wheel', onClose, true)
            window.removeEventListener('blur', onClose)
            window.removeEventListener('keydown', key, true)
        }
    }, [onClose])

    const run = (action: () => unknown): void => {
        onClose()
        void Promise.resolve(action()).catch(() => undefined)
    }
    const copy = async (): Promise<void> => {
        await navigator.clipboard.writeText(target.text)
        setCopied(true)
        window.setTimeout(onClose, 400)
    }
    const item = 'w-full px-3 py-1.5 text-left text-sm text-gray-200 hover:bg-gray-700 flex items-center gap-2'
    return createPortal(
        <div ref={menu} role="menu" data-testid="chat-context-menu" className="fixed z-[9999] bg-gray-800 border border-gray-600 rounded-lg shadow-xl py-1 min-w-[180px]" style={place}
            onContextMenu={(event) => event.preventDefault()}>
            <button type="button" role="menuitem" className={item} data-testid="chat-menu-copy" onClick={() => void copy().catch(() => onClose())}>
                <Copy size={14} /> {copied ? 'Copied' : 'Copy'}
            </button>
            {target.comment && onComment && (
                <button type="button" role="menuitem" className={item} data-testid="chat-menu-comment" title="Put the answer's link and these words in the message box, to comment on them"
                    onClick={() => {
                        onClose()
                        onComment(target.comment!)
                    }}>
                    <MessageSquareQuote size={14} /> Comment in chat
                </button>
            )}
            {editor && (
                <button type="button" role="menuitem" className={item} data-testid="chat-menu-editor" onClick={() => run(() => editor(sessionId, target.text))}>
                    <Code size={14} /> Open in Editor
                </button>
            )}
            {reveal && (
                <button type="button" role="menuitem" className={item} data-testid="chat-menu-finder" onClick={() => run(() => reveal(sessionId, target.text))}>
                    <FolderOpen size={14} /> Reveal in Finder
                </button>
            )}
            {link && (
                <button type="button" role="menuitem" className={item} data-testid="chat-menu-link"
                    onClick={() => run(() => transport.openLink(/^https?:\/\//i.test(target.text) ? target.text : `https://${target.text}`))}>
                    <ExternalLink size={14} /> Open as Link
                </button>
            )}
        </div>,
        document.body
    )
}
