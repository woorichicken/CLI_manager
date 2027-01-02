import type { AttachResult, BackgroundTaskList, ChatCommand, ChatForkResult, ChatSendResult, ChatThread, DraftFromTerminalResult, DraftToTerminalResult, ChatTransport, ConversationSnapshot, InterruptResult, PromptAnswerResult, SessionMention } from '../../../shared/conversation'
import { MAX_ATTACH_BYTES } from '../../../shared/conversation'
import { PHONE_API } from '../../../shared/phone'
import type { PluginMentionGroup } from '../../../shared/plugins'
import { chatPath, getJson, MAY_HAVE_ARRIVED, PhoneApiError, postJson, socketUrl } from './api'
import { reconnectDelay } from './usePhoneTerminal'

/**
 * The Chat view's transport on the phone: the same `ChatTransport` the Electron app fills
 * with IPC, filled with fetch and one WebSocket per open chat. The Chat view components are
 * the desktop ones, unchanged. The phone server calls the same ConversationService functions.
 *
 * What a phone does its own way: a file opens in the panel over the chat (`onOpenFile`, PhoneFilePanel.tsx).
 * The thread chips (phone gap ③) read `…/threads` and hear of changes on the chat's own socket (`type: 'threads'`).
 * `@` lists the Mac's «Sessions» group and file names under the session's folder (phoneMentions.ts) — names only:
 * opening one is still decision 0010's rule (the conversation must show it).
 */

/** Away from the page this long, the chat socket is not trusted on return. */
const STALE_AFTER_MS = 5_000
const READ_RETRY_MS = 3_000
const READ_RETRIES = 5

export function createPhoneChatTransport(onViewOnly?: (message: string) => void, onOpenFile?: (sessionId: string, path: string, line?: number, remote?: boolean) => void): ChatTransport {
    // a 5xx of the Mac's own names its error; without a name (`api.ts` says «error») a gateway answered in the Mac's place
    const saidByMac = (error: unknown): string | null => {
        const message = error instanceof PhoneApiError && !(error.status >= 500 && error.code === 'error') ? error.message : null
        if (message && /view_only|only watch/i.test(message)) onViewOnly?.(message)
        return message
    }
    const refuse = (error: unknown): ChatSendResult => ({ status: 'rejected', reason: 'not_running', message: saidByMac(error) ?? MAY_HAVE_ARRIVED })
    const refuseFork = (error: unknown): ChatForkResult => {
        const said = saidByMac(error)
        if (said !== null && !(error instanceof PhoneApiError && error.status >= 500)) return { status: 'rejected', reason: 'failed', message: said }
        return { status: 'rejected', reason: 'not_known', message: `${said?.replace(/\.$/, '') ?? 'No answer from the Mac'} — the thread may have started. Look for it before you send this again.` }
    }
    // cut short, or a gateway's JSON with a `status` of its own
    const sentOr = (result: ChatSendResult | null): ChatSendResult => (result && ['sent', 'queued', 'rejected'].includes(result.status) ? result : refuse(null))
    let pluginTriggers: string[] = []
    // the chips' listeners, told by the chat socket `subscribe` opened for the same session — one socket per chat
    const threadListeners = new Map<string, Set<() => void>>()
    const threadsChanged = (sessionId: string): void => {
        for (const listener of [...(threadListeners.get(sessionId) ?? [])]) listener()
    }
    const retriesBySession = new Map<string, { cancel: () => void; schedule: () => void; answered: () => void; signal: () => AbortSignal }>()
    return {
        async getConversation(sessionId, limit) {
            const retry = retriesBySession.get(sessionId)
            retry?.cancel()
            try {
                const snapshot = await getJson<ConversationSnapshot | null>(`${chatPath(sessionId, 'conversation')}${limit ? `?limit=${limit}` : ''}`, { signal: retry?.signal() })
                if (!snapshot) throw new TypeError('The conversation was cut off on its way.')
                retry?.answered()
                return snapshot
            } catch (error) {
                if (error instanceof TypeError || (error instanceof PhoneApiError && error.status >= 502 && error.status <= 504)) retry?.schedule()
                throw error
            }
        },
        subscribe(sessionId, onChange) {
            let readTimer: number | undefined
            let retriesLeft = READ_RETRIES
            let reading = new AbortController()
            const cancel = (): void => window.clearTimeout(readTimer)
            const schedule = (): void => {
                if (!stopped && retriesLeft-- > 0) readTimer = window.setTimeout(() => onChange(-1), READ_RETRY_MS)
            }
            retriesBySession.set(sessionId, { cancel, schedule, answered: () => { retriesLeft = READ_RETRIES }, signal: () => reading.signal })
            let socket: WebSocket | null = null
            let stopped = false
            let retry: number | null = null
            let retries = 0
            // a dropped socket (the phone slept, the network moved) comes back as the terminal's does
            const open = (): void => {
                socket = new WebSocket(socketUrl(chatPath(sessionId, 'events')))
                socket.onopen = () => {
                    retries = 0
                }
                socket.onmessage = (event) => {
                    try {
                        const message = JSON.parse(String(event.data)) as { type?: string; revision?: number }
                        if (message.type === 'changed' && typeof message.revision === 'number') onChange(message.revision)
                        else if (message.type === 'threads') threadsChanged(sessionId)
                    } catch {
                        // not ours
                    }
                }
                socket.onclose = () => {
                    if (stopped) return
                    retry = window.setTimeout(reopen, reconnectDelay(retries++))
                }
            }
            const reopen = (): void => {
                retry = null
                // whatever changed while it was gone is fetched once it is back — the chips too
                onChange(-1)
                threadsChanged(sessionId)
                open()
            }
            // back on the page or the network: a waiting retry goes now. Back after a while away (the
            // phone slept, another app was in front), the socket may look open and be dead — Android
            // froze the page — and the chat stayed as it was until a reload (24ab5ab1): a fresh one.
            let hiddenAt: number | null = null
            const now = (event?: Event): void => {
                if (document.visibilityState === 'hidden') {
                    hiddenAt ??= Date.now()
                    return
                }
                const away = (hiddenAt !== null && Date.now() - hiddenAt >= STALE_AFTER_MS) || (event as PageTransitionEvent | undefined)?.persisted === true
                hiddenAt = null
                if (stopped) return
                if (away) {
                    // an answer cut off while the phone slept may never end, and the chat reads one at a time
                    reading.abort()
                    reading = new AbortController()
                }
                if (retry !== null) {
                    window.clearTimeout(retry)
                    reopen()
                } else if (away) {
                    const old = socket
                    if (old) {
                        old.onclose = null
                        old.onmessage = null
                        old.close()
                    }
                    reopen()
                }
            }
            open()
            document.addEventListener('visibilitychange', now)
            window.addEventListener('online', now)
            window.addEventListener('pageshow', now)
            return () => {
                stopped = true
                cancel()
                retriesBySession.delete(sessionId)
                document.removeEventListener('visibilitychange', now)
                window.removeEventListener('online', now)
                window.removeEventListener('pageshow', now)
                if (retry !== null) window.clearTimeout(retry)
                socket?.close()
            }
        },
        send: (sessionId, text, options) => postJson<ChatSendResult | null>(chatPath(sessionId, 'send'), { ...options, text }).then(sentOr, refuse),
        cancelQueued: async (sessionId) => {
            await postJson(chatPath(sessionId, 'cancel-queued'), {}).catch(() => undefined)
        },
        // no catch: a withdrawal that did not get through must not look like one that did (Edit, F19)
        discardQueued: async (sessionId, id) => {
            const result = await postJson<{ discarded?: boolean }>(chatPath(sessionId, 'discard-queued'), { id })
            return result.discarded === true
        },
        sendQueuedNow: (sessionId, id) => postJson<ChatSendResult | null>(chatPath(sessionId, 'send-queued-now'), { id }).then(sentOr, refuse),
        // a failed request moves nothing: the text stays where it was
        placeDraftInTerminal: (sessionId, text) =>
            postJson<DraftToTerminalResult>(chatPath(sessionId, 'draft-to-terminal'), { text }).catch((): DraftToTerminalResult => ({ status: 'refused', reason: 'not_running' })),
        takeTerminalDraft: (sessionId, returned) =>
            postJson<DraftFromTerminalResult>(chatPath(sessionId, 'draft-from-terminal'), returned ? { returned } : {}).catch((): DraftFromTerminalResult => ({ status: 'empty' })),
        interrupt: (sessionId) =>
            postJson<InterruptResult>(chatPath(sessionId, 'interrupt'), {}).catch((error) => ({
                status: 'rejected' as const,
                reason: 'not_running' as const,
                message: error instanceof Error ? error.message : String(error)
            })),
        answerPrompt: (sessionId, answer) =>
            postJson<PromptAnswerResult>(chatPath(sessionId, 'answer'), { answer }).catch((error) => ({
                status: 'rejected' as const,
                reason: 'not_running' as const,
                message: error instanceof Error ? error.message : String(error)
            })),
        // a view-only device is refused (403 view_only): the chat says so, as for a send
        fork: (sessionId, request) =>
            postJson<ChatForkResult | null>(chatPath(sessionId, 'fork'), { request })
                .then((result) => (result?.status === 'rejected' || (result?.status === 'forked' && result.sessionId) ? result : refuseFork(null)), refuseFork),
        async attachFile(sessionId, file): Promise<AttachResult> {
            if (file.size > MAX_ATTACH_BYTES) {
                return { status: 'rejected', reason: 'too_large', message: `Files are limited to ${MAX_ATTACH_BYTES / 1024 / 1024} MB.` }
            }
            try {
                const response = await fetch(`${chatPath(sessionId, 'attach')}?name=${encodeURIComponent(file.name || 'phone-photo')}`, {
                    method: 'POST',
                    credentials: 'same-origin',
                    headers: { 'Content-Type': 'application/octet-stream' },
                    body: file
                })
                const result = (await response.json()) as AttachResult | { error?: string; message?: string }
                if ('status' in result) return result
                return { status: 'rejected', reason: 'unreadable', message: result.message ?? result.error ?? `HTTP ${response.status}` }
            } catch (error) {
                return { status: 'rejected', reason: 'unreadable', message: error instanceof Error ? error.message : String(error) }
            }
        },
        getImage: async (sessionId, ref) =>
            (await getJson<{ image: string | null }>(`${chatPath(sessionId, 'image')}?ref=${encodeURIComponent(ref)}`).catch(() => ({ image: null }))).image,
        getToolOutput: async (sessionId, ref) =>
            (await getJson<{ output: string | null }>(`${chatPath(sessionId, 'tool-output')}?ref=${encodeURIComponent(ref)}`).catch(() => ({ output: null }))).output,
        getThreads: async (sessionId) => (await getJson<{ threads: ChatThread[] }>(chatPath(sessionId, 'threads'))).threads,
        subscribeThreads(sessionId, onChange) {
            let listeners = threadListeners.get(sessionId)
            if (!listeners) {
                listeners = new Set()
                threadListeners.set(sessionId, listeners)
            }
            const listener = (): void => onChange()
            listeners.add(listener)
            return () => {
                const current = threadListeners.get(sessionId)
                current?.delete(listener)
                if (current?.size === 0) threadListeners.delete(sessionId)
            }
        },
        listCommands: async (sessionId) =>
            (await getJson<{ commands: ChatCommand[] }>(chatPath(sessionId, 'commands')).catch(() => ({ commands: [] }))).commands,
        // rejects when the request fails: the list says it could not refresh rather than «nothing runs»
        listBackgroundTasks: (sessionId) => getJson<BackgroundTaskList>(chatPath(sessionId, 'background')),
        // the menu shows nothing rather than an error when the Mac cannot answer (a view-only device gets empty lists)
        searchFiles: async (sessionId, query) =>
            (await getJson<{ files: string[] }>(`${chatPath(sessionId, 'files')}?q=${encodeURIComponent(query)}`).catch(() => ({ files: [] as string[] }))).files,
        listSessionMentions: async (sessionId, query) =>
            (await getJson<{ sessions: SessionMention[] }>(`${chatPath(sessionId, 'mentions')}?q=${encodeURIComponent(query)}`).catch(() => ({ sessions: [] as SessionMention[] }))).sessions,
        // the Mac's plugins (decision 0016 amended 2026-12-23): their menu rows only, no panels
        listPluginMentions: async (sessionId, query, trigger) => {
            const params = new URLSearchParams({ q: query, ...(trigger ? { trigger } : {}) })
            return (await getJson<{ groups: PluginMentionGroup[] }>(`${chatPath(sessionId, 'plugin-mentions')}?${params}`).catch(() => ({ groups: [] as PluginMentionGroup[] }))).groups
        },
        // a phone just woken often has no network yet: what was known stays rather than the menus going away
        listPluginTriggers: async () => {
            pluginTriggers = (await getJson<{ triggers: string[] }>(PHONE_API.pluginTriggers).catch(() => ({ triggers: pluginTriggers }))).triggers
            return pluginTriggers
        },
        // a plugin turned on at the Mac while this page was away: asked again when the person comes back to it
        onPluginTriggersChanged(callback) {
            const onVisible = (): void => {
                if (document.visibilityState === 'visible') callback()
            }
            document.addEventListener('visibilitychange', onVisible)
            return () => document.removeEventListener('visibilitychange', onVisible)
        },
        openFile: (sessionId, path, line) => onOpenFile?.(sessionId, path, line),
        openRemoteFile: onOpenFile && ((sessionId, path, line) => onOpenFile(sessionId, path, line, true)),
        openLink(url) {
            if (/^(https?:|mailto:)/i.test(url)) window.open(url, '_blank', 'noopener,noreferrer')
        }
    }
}
