import { createContext, useContext } from 'react'
import type { ReplyTo } from '../../../../shared/replyTo'
import type { ChatDocumentRequest, ChatDocumentResult, ChatOpenMode, ChatTransport } from '../../../../shared/conversation'

/** One picture of a gallery the lightbox steps through. */
export interface GalleryImage {
    /** the transcript ref the transport reads it by */
    ref: string
    media_type: string
}

/**
 * What a deep part of the chat (a Markdown answer, a tool row, a picture) needs from the view
 * without threading it through every turn: open a file it names, open pictures full size, read
 * a cut tool output. Null outside a ChatView — parts then draw paths and pictures as text.
 */
export interface ChatActions {
    sessionId: string
    transport: ChatTransport
    remoteHost?: string
    remoteAttachmentUrl?: (path: string, signal: AbortSignal) => Promise<string | null>
    /** a path as the agent wrote it (relative to the session's folder, `~/`, `:12` / `#L12` after it) */
    openPath(path: string, mode?: ChatOpenMode): void
    /** the tooltip for a link to `path` — says what ⌘-click and ⌥-click do (empty hints on a phone) */
    openTitle(path: string): string
    /** false where nothing can show a file (a view-only phone): paths stay plain words, not dead buttons (G9) */
    canOpenPaths: boolean
    /** shows the session(s) a `climanager://session/…` link names; absent where nothing can (b2020233) */
    openSessionLink?: (uri: string) => void
    /** Documents an answer names are drawn under it; null: they stay links (the setting is off, or nothing here can draw one). */
    documents: {
        /** `~` in a path: this Mac's home, or the host's marker in a remote session's chat */
        home?: string
        remote: boolean
        open(path: string, request: ChatDocumentRequest): Promise<ChatDocumentResult>
        /** a card grew or shrank by a press: the chat reads again whether it is at its end */
        onResized(): void
    } | null
    openGallery(images: GalleryImage[], index: number): void
    replies: { agentName: string; show(reply: ReplyTo): void }
}

/** Three pictures at once for as long as one Chat stays open on one conversation, in the order they came into view. */
export function remotePictureReader(transport: ChatTransport, sessionId: string) {
    const read = transport.remoteAttachmentUrl
    if (!read) return undefined
    const waiting: Array<() => void> = []
    const active = new Map<string, Promise<string | null>>()
    const enqueue = (path: string, signal: AbortSignal): Promise<string | null> => {
        if (signal.aborted) return Promise.resolve(null)
        const current = active.get(path)
        if (current) return current
        if (active.size === 3) return new Promise(resolve => waiting.push(() => resolve(enqueue(path, signal))))
        // A reader leaving the screen cancels its place in line, never a shared copy.
        const copy = read(sessionId, path).catch(() => null).finally(() => {
            active.delete(path)
            while (active.size < 3 && waiting.length) waiting.shift()!()
        })
        active.set(path, copy)
        return copy
    }
    return enqueue
}

export const ChatActionsContext = createContext<ChatActions | null>(null)

export function useChatActions(): ChatActions | null {
    return useContext(ChatActionsContext)
}

/**
 * Commands for one session's Chat view from outside it — the app's keyboard shortcuts. A
 * module bus rather than props: the shortcut handler sits in App, the view deep in a pane.
 */
export type ChatCommandName = 'focus' | 'pageUp' | 'pageDown' | 'dictation' | 'find' | 'onlyMine' | 'hideAgents'

type Listener = (command: ChatCommandName) => void
type ChatTarget = string | HTMLElement
const listeners = new Map<ChatTarget, Set<Listener>>()

/** True when a Chat view of that session was there to take it. */
export function sendChatCommand(target: ChatTarget, command: ChatCommandName): boolean {
    const set = listeners.get(target)
    if (!set || set.size === 0) return false
    for (const listener of set) listener(command)
    return true
}

export function onChatCommand(target: ChatTarget, listener: Listener): () => void {
    let set = listeners.get(target)
    if (!set) {
        set = new Set()
        listeners.set(target, set)
    }
    set.add(listener)
    return () => {
        set!.delete(listener)
        if (set!.size === 0) listeners.delete(target)
    }
}

/**
 * Images already read, by session and ref: a picture scrolled past and back is not read again. Only pictures —
 * a miss is not kept: a read before the record named the file (or one that failed) is asked again next time.
 */
const imageCache = new Map<string, string>()
const IMAGE_CACHE_LIMIT = 60

export async function loadChatImage(transport: ChatTransport, sessionId: string, ref: string): Promise<string | null> {
    const key = `${sessionId}\0${ref}`
    const held = imageCache.get(key)
    if (held !== undefined) return held
    const url = await transport.getImage(sessionId, ref).catch(() => null)
    if (url === null) return null
    imageCache.set(key, url)
    if (imageCache.size > IMAGE_CACHE_LIMIT) imageCache.delete(imageCache.keys().next().value!)
    return url
}

export function cachedChatImage(sessionId: string, ref: string): string | null | undefined {
    return imageCache.get(`${sessionId}\0${ref}`)
}
