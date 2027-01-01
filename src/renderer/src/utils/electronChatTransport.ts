import type { AttachResult, ChatDocumentResult, ChatOpenMode, ChatTransport, ConversationSnapshot } from '../../../shared/conversation'
import { MAX_ATTACH_BYTES } from '../../../shared/conversation'
import { requestSettingsTab } from './openSettings'
import { getSessionCatalog, sessionMentionsFor } from './sessionMentions'
import { isKnownRemoteBot } from '../hooks/useRemoteBots'
import { chatStars } from './starred'
import { openInBrowserTab } from './openInBrowserTab'
import { openOutside } from './openOutside'

/**
 * The Chat view's transport inside the Electron app: main's ConversationService
 * over IPC. The only file that connects the Chat view to `window.api` — the
 * components take a `ChatTransport` so a phone page can hand them its own.
 */

const empty = (sessionId: string): ConversationSnapshot => ({
    sessionId,
    agent: null,
    unavailable: 'no-conversation',
    turns: [],
    totalTurns: 0,
    truncated: false,
    working: false,
    prompt: null,
    queued: [],
    meta: null,
    revision: 0
})

let fileSearches = 0

/** The folder each session's last snapshot named, for the file search (`searchFiles`). */
const cwdBySession = new Map<string, string>()

/**
 * How the app shows a file the chat names: App registers its preview (`FilePreview` for
 * pictures and text, the Mac's own app for the rest). Unset (a window without a preview),
 * the file opens in the Mac's own app.
 */
type FileOpener = (path: string, line?: number, sessionId?: string, mode?: ChatOpenMode, hostPath?: string) => void
let fileOpener: FileOpener | null = null
export function setChatFileOpener(opener: FileOpener | null): void {
    fileOpener = opener
}

const SEARCH_RESULTS = 30

/** Files of other machines copied for the chat's document cards, by session, path and answer. */
const remoteCopies = new Map<string, string>()
/** One copy at a time: a long conversation's cards must not open a row of ssh calls. */
let copying: Promise<unknown> = Promise.resolve()

async function drawable(path: string, maxBytes: number | null): Promise<ChatDocumentResult> {
    const opened = await window.api.openDocPreview(path)
    if (opened.status !== 'ok') return { status: 'refused', message: opened.message }
    return maxBytes !== null && opened.size > maxBytes ? { status: 'large' } : { status: 'ok', path, url: opened.url, size: opened.size }
}

export const electronChatTransport: ChatTransport = {
    stars: chatStars,
    async getConversation(sessionId, limit) {
        const snapshot = (await window.api.getConversation(sessionId, limit)) ?? empty(sessionId)
        if (snapshot.cwd) cwdBySession.set(sessionId, snapshot.cwd)
        return snapshot
    },
    subscribe(sessionId, onChange) {
        void window.api.subscribeConversation(sessionId)
        const off = window.api.onConversationChanged((change) => {
            if (change.sessionId === sessionId) onChange(change.revision)
        })
        return () => {
            off()
            void window.api.unsubscribeConversation(sessionId)
        }
    },
    send: (sessionId, text, options) => {
        return window.api.sendChatMessage(sessionId, text, options)
    },
    cancelQueued: (sessionId) => window.api.cancelQueuedChat(sessionId),
    discardQueued: (sessionId, id) => window.api.discardQueuedChat(sessionId, id),
    sendQueuedNow: (sessionId, id) => window.api.sendQueuedChatNow(sessionId, id),
    placeDraftInTerminal: (sessionId, text) => window.api.placeChatDraftInTerminal(sessionId, text),
    fetchRemoteFile: (sessionId, path, line) => window.api.fetchRemoteChatFile(sessionId, path, undefined, line === undefined ? 'preview' : 'source'),
    remoteAttachmentUrl: (sessionId, path) => window.api.readRemoteChatPicture(sessionId, path),
    async openDocument(sessionId, path, { answeredAt, maxBytes }, remote) {
        if (!remote) return drawable(path, maxBytes)
        const key = `${sessionId}\n${path}\n${answeredAt}`
        const kept = remoteCopies.get(key)
        if (kept) {
            const drawn = await drawable(kept, maxBytes)
            if (drawn.status !== 'refused') return drawn
            remoteCopies.delete(key)
        }
        const copy = copying.then(() => window.api.fetchRemoteChatFile(sessionId, path, maxBytes ?? undefined))
        copying = copy.catch(() => undefined)
        const fetched = await copy
        if (fetched.status === 'ok') {
            remoteCopies.set(key, fetched.path)
            return drawable(fetched.path, maxBytes)
        }
        return fetched.reason === 'too_large' && maxBytes !== null ? { status: 'large' } : { status: 'refused', message: fetched.message }
    },
    async uploadRemoteAttachment(sessionId, file): Promise<AttachResult> {
        if (file.size > MAX_ATTACH_BYTES) {
            return { status: 'rejected', reason: 'too_large', message: `Files are limited to ${MAX_ATTACH_BYTES / 1024 / 1024} MB.` }
        }
        try {
            return await window.api.uploadRemoteChatAttachment(sessionId, file.name || 'pasted', new Uint8Array(await file.arrayBuffer()))
        } catch (error) {
            return { status: 'rejected', reason: 'unreadable', message: error instanceof Error ? error.message : String(error) }
        }
    },
    takeTerminalDraft: (sessionId, returned) => window.api.takeTerminalDraft(sessionId, returned),
    interrupt: (sessionId) => window.api.interruptChat(sessionId),
    fork: (sessionId, request) => window.api.forkChat(sessionId, request),
    getThreads: (sessionId) => window.api.getChatThreads(sessionId),
    subscribeThreads(sessionId, onChange) {
        const off = window.api.onChatThreadsChanged((change) => {
            if (change.sessionId === sessionId) onChange()
        })
        void window.api.subscribeChatThreads(sessionId)
        return () => {
            off()
            void window.api.unsubscribeChatThreads(sessionId)
        }
    },
    answerPrompt: (sessionId, answer) => window.api.answerPrompt(sessionId, answer),
    async attachFile(sessionId, file): Promise<AttachResult> {
        const session = getSessionCatalog().workspaces.flatMap((workspace) => workspace.sessions ?? []).find((one) => one.id === sessionId)
        if (session?.remote) return electronChatTransport.uploadRemoteAttachment!(sessionId, file)
        // A picked or dropped file is already on this Mac: the agent reads it where it is.
        let own = ''
        try {
            own = window.api.getFilePath(file)
        } catch {
            own = ''
        }
        if (own) return { status: 'attached', path: own }
        if (file.size > MAX_ATTACH_BYTES) {
            return { status: 'rejected', reason: 'too_large', message: `Files are limited to ${MAX_ATTACH_BYTES / 1024 / 1024} MB.` }
        }
        try {
            const bytes = new Uint8Array(await file.arrayBuffer())
            return await window.api.saveChatAttachment(file.name || 'pasted', bytes)
        } catch (error) {
            return { status: 'rejected', reason: 'unreadable', message: error instanceof Error ? error.message : String(error) }
        }
    },
    getImage: (sessionId, ref) => window.api.getChatImage(sessionId, ref),
    getToolOutput: (sessionId, ref) => window.api.getChatToolOutput(sessionId, ref),
    listCommands: (sessionId) => window.api.listChatCommands(sessionId),
    listBackgroundTasks: (sessionId) => window.api.listChatBackgroundTasks(sessionId),
    async searchFiles(sessionId, query, ended) {
        const cwd = cwdBySession.get(sessionId)
        if (!cwd) return []
        const name = `chat-${++fileSearches}`
        ended?.addEventListener('abort', () => window.api.cancelFileSearch(name), { once: true })
        const result = await window.api.searchFiles(cwd, query, name)
        return result.success ? result.files.slice(0, SEARCH_RESULTS).map((file) => file.relativePath) : []
    },
    async listSessionMentions(sessionId, query) {
        const { workspaces, relations } = getSessionCatalog()
        const viewedIds = await window.api.getRecentSessions().catch(() => [] as string[])
        return sessionMentionsFor({ relations, sessionId, workspaces, viewedIds, query, isRemoteBot: isKnownRemoteBot })
    },
    listPluginMentions: (sessionId, query, trigger) => window.api.pluginMentions(query, sessionId, trigger),
    listPluginTriggers: () => window.api.pluginMentionTriggers(),
    listMacs: () => window.api.listChatMacs(),
    onMacsChanged: (callback) => window.api.onRemoteHostsChanged(() => callback()),
    openOnMac: (sessionId, macId, task) => window.api.openChatOnMac(sessionId, macId, task),
    onPluginTriggersChanged: (callback) => window.api.onPluginsChanged(callback),
    openFile(sessionId, path, line, mode, hostPath) {
        if (fileOpener) fileOpener(path, line, sessionId, mode, hostPath)
        else if (mode !== 'local-preview') void openOutside(path, sessionId)
    },
    openLink(url) {
        if (/^(https?:|mailto:)/i.test(url)) void window.api.openExternal(url)
    },
    openLinkInApp: (sessionId, url) => void openInBrowserTab(sessionId, url),
    // the terminal's right-click items (TerminalView), on the words picked in the chat (62653864)
    async revealPath(sessionId, path) {
        return window.api.revealInFinder(path.replace(/:\d+(:\d+)?$/, ''), cwdBySession.get(sessionId))
    },
    addHideRule: rule => window.api.addHideRule(rule),
    openChatSettings: () => requestSettingsTab('chat'),
    async openPathInEditor(sessionId, path) {
        const match = /^(.+?)(?::(\d+))?(?::(\d+))?$/.exec(path)
        if (!match) return false
        const result = await window.api.openFileInEditor(match[1], cwdBySession.get(sessionId) ?? '', match[2] ? Number(match[2]) : undefined, match[3] ? Number(match[3]) : undefined)
        return result.success
    },
    dictation: {
        status: () => window.api.dictationStatus(),
        start: (context) => window.api.startDictation(context),
        stop: (id) => window.api.stopDictation(id),
        cancel: (id, reason) => window.api.cancelDictation(id, reason),
        report: (id, outcome) => window.api.reportDictation(id, outcome),
        onEvent: (listener) => window.api.onDictationEvent(listener)
    }
}
