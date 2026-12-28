import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Code, Copy, CornerUpLeft, ExternalLink, EyeOff, FolderOpen, Globe } from 'lucide-react'
import type { ReplyTo } from '../../../../shared/replyTo'
import type { ChatTransport } from '../../../../shared/conversation'
import { webAddressOf } from '../../utils/terminalLinks'

/**
 * The chat's right-click menu (62653864): what the terminal's gives a picked path — Open in Editor, Reveal in
 * Finder, Open as Link, Open in App — and Copy. On the words picked, or with nothing picked, on the link or the
 * inline code under the pointer (a path an answer put in backticks). Mac only: a touch screen keeps its own long-press menu.
 */
export interface ChatMenuTarget {
    x: number
    y: number
    text: string
    reply?: ReplyTo
    message?: string
    bubbleOnly?: boolean
}

/** The words a right-click in the chat acts on, or null when there are none (no menu then). */
export function chatMenuText(target: EventTarget | null, scope: Element): string | null {
    const selection = window.getSelection()
    const picked = selection?.toString().trim() ?? ''
    const element = target instanceof Element ? target : null
    const code = element?.closest('code')
    const link = element?.closest<HTMLAnchorElement>('a[href]')
    // words picked here (not a selection left in another pane), and the click on them: a right-click on other inline
    // code acts on that code, not on words picked a while ago
    const onPicked = !(code ?? link) || (selection?.containsNode((code ?? link)!, true) ?? false)
    if (picked && selection?.anchorNode && scope.contains(selection.anchorNode) && onPicked) return picked
    if (link) return webAddressOf(link.href)
    // a code block's line is not one path: only inline code
    if (!code || code.closest('pre')) return null
    const text = code.textContent?.trim() ?? ''
    return text || null
}

/** One line, as a path or an address is: a paragraph picked is copied, not opened. */
function oneLine(text: string): boolean {
    return !/\n/.test(text) && text.length <= 1024
}

export function ChatContextMenu({ target, sessionId, transport, onClose, onReply, onHide }: { onHide?: (message: string) => void; target: ChatMenuTarget; sessionId: string; transport: ChatTransport; onClose: () => void; onReply?: (reply: ReplyTo) => void }) {
    const menu = useRef<HTMLDivElement>(null)
    const [place, setPlace] = useState({ left: target.x, top: target.y })
    const [copied, setCopied] = useState(false)
    const single = !target.bubbleOnly && oneLine(target.text)
    const link = single ? webAddressOf(target.text) : null
    const reveal = single && !link ? transport.revealPath : undefined
    const editor = single && !link ? transport.openPathInEditor : undefined
    const inApp = link ? transport.openLinkInApp : undefined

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
            {target.reply && onReply && (
                <button type="button" role="menuitem" className={item} data-testid="chat-menu-reply" title="Reply to these words"
                    onClick={() => {
                        onClose()
                        onReply(target.reply!)
                    }}>
                    <CornerUpLeft size={14} /> Reply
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
                    onClick={() => run(() => transport.openLink(link))}>
                    <ExternalLink size={14} /> Open as Link
                </button>
            )}
            {link && inApp && (
                <button type="button" role="menuitem" className={item} data-testid="chat-menu-link-in-app" title="In the Browser tab, inside CLI Manager"
                    onClick={() => run(() => inApp(sessionId, link))}>
                    <Globe size={14} /> Open in App
                </button>
            )}
            {target.message && onHide && (
                <button type="button" role="menuitem" className={item + ' mt-1 whitespace-nowrap border-t border-ds-line'} data-testid="chat-menu-hide"
                    onClick={() => run(() => onHide(target.message!))}>
                    <EyeOff size={14} /> Hide messages like this…
                </button>
            )}
        </div>,
        document.body
    )
}
