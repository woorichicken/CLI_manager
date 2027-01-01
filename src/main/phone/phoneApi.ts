import { maskUsageList } from '../UsageListReader'
import { MASK } from '../maskSecrets'
import { maskOneLine } from '../maskText'
import { createHash, randomUUID } from 'crypto'
import type http from 'http'
import type {
    AttachResult,
    BackgroundTaskList,
    ChatCommand,
    ChatForkRequest,
    ChatForkResult,
    ChatSendOptions,
    ChatSendResult,
    ChatThread,
    DraftFromTerminalResult,
    DraftToTerminalResult,
    ConversationSnapshot,
    InterruptResult,
    PromptAnswer,
    PromptAnswerResult,
    PromptMenu,
    SessionMention
} from '../../shared/conversation'
import { ATTACHMENT_IMAGE_REF, chatSendOptions, MAX_ATTACH_BYTES, MAX_CHAT_TEXT_LENGTH } from '../../shared/conversation'
import type { PhoneSessionsResponse } from '../../shared/phone'
import { PLUGIN_MENTION_DEFAULT_TRIGGER, PLUGIN_MENTION_TRIGGERS, type PluginMentionGroup } from '../../shared/plugins'
import {
    PHONE_API,
    PHONE_MEMO_MAX_PAGE_CHARS,
    PHONE_MEMO_MAX_PAGES,
    type PhoneBotAnswerResponse,
    type PhoneBotReadResponse,
    type PhoneBotOpenResponse,
    type PhoneBotQuestion, PhoneBotTodo,
    type PhoneBotQuestionsResponse,
    type PhoneEndResponse,
    type PhoneMemoWriteResult,
    type PhoneMoveFolderResponse,
    type PhonePinResponse,
    type PhoneRelatedResponse,
    type PhoneRenameResponse,
    type PhoneUsageResponse
} from '../../shared/phone'
import type { PhoneAccess } from './phoneAccess'
import type { PhoneDevices } from './PhoneDevices'
import type { PhoneDock } from './phoneDock'
import type { PhonePush } from './PhonePush'
import { handlePhoneFile, isPhoneFilePath, phoneAttachmentImage, type PhoneFilesDeps } from './phoneFiles'
import { handlePhoneInbox, maskFor, maskSentAnswer } from './phoneInbox'
import type { PhoneInboxDeps } from './phoneInboxRows'
import type { PhoneSentAnswer } from '../../shared/phoneInbox'
import { handlePhoneJobs, type PhoneJobsDeps } from './phoneJobs'
import { handlePhoneStars, type PhoneStarsDeps } from './phoneStars'
import { maskPhoneWork } from './phoneWork'
import type { PhoneWork } from '../../shared/phoneWork'
import { parseEndedTurns, type EndedTurn, type TurnsChecked } from '../../shared/yourTurn'
import { chatAttachmentRoot } from '../chatAttachments'
import { memoRevision, phoneMemoView, restorePhoneMemo, type MemoMask } from './phoneMemo'
import { askedByThePage, decodedSegment, readBody, readJson, refuseRevoked, send } from './phoneHttp'
import type { ChatSender } from '../ConversationService'
import type { BotPictureBytes } from '../botProfile'

/**
 * The phone's REST routes after access was granted (PhoneServer). Chat calls the same
 * ConversationService functions the Electron Chat view calls over IPC — in this process,
 * never through the Control API port. Everything that types into a session needs the
 * `drive` role, and is written to the session's event log as from the phone.
 */

/** The Chat service, as the Electron IPC handlers call it. */
export interface PhoneConversation {
    getConversation(sessionId: string, limit?: number): Promise<ConversationSnapshot>
    /**
     * `from`: who sends it — `deps.owner` (a disconnected device's queued messages are dropped by it)
     * and `stillAllowed`, asked again right before any key goes (F02)
     */
    send(sessionId: string, text: string, from?: ChatSender, options?: ChatSendOptions): Promise<ChatSendResult>
    placeDraftInTerminal(sessionId: string, text: string, from?: ChatSender): Promise<DraftToTerminalResult>
    takeTerminalDraft(sessionId: string, from?: ChatSender, returned?: string): Promise<DraftFromTerminalResult>
    cancelQueued(sessionId: string): void
    discardQueued(sessionId: string, id: string): boolean
    sendQueuedNow(sessionId: string, id: string, from?: ChatSender): Promise<ChatSendResult>
    interrupt(sessionId: string, from?: ChatSender): Promise<InterruptResult>
    answerPrompt(sessionId: string, answer: PromptAnswer, from?: ChatSender): Promise<PromptAnswerResult>
    /** «Fork into a new session»: opens a session on the Mac, so it is a drive device's action */
    fork(sessionId: string, request: ChatForkRequest, from?: ChatSender): Promise<ChatForkResult>
    getImage(sessionId: string, ref: string): Promise<string | null>
    getToolOutput(sessionId: string, ref: string): Promise<string | null>
    /** the `/` menu's list — a remote session's host skills too (ConversationService.commandsFor) */
    commandsFor(sessionId: string): Promise<ChatCommand[]>
    listBackgroundTasks(sessionId: string): Promise<BackgroundTaskList>
    mentionedPaths(sessionId: string): Promise<{ paths: ReadonlySet<string>; cwd?: string }>
}

export interface PhoneApiDeps {
    access: Extract<PhoneAccess, { level: 'full' }>
    /** `tailscale:<login>` / `device:<id>` — who alerts this request turns on belong to */
    owner: string
    devices: PhoneDevices
    push: PhonePush
    listSessions(remoteBots?: boolean): PhoneSessionsResponse
    sessionExists(id: string): boolean
    /** the Artifact Dock list; absent, this Mac has none as far as the phone can tell */
    dock?: Pick<PhoneDock, 'installed' | 'read' | 'docFor'>
    conversation: PhoneConversation
    saveAttachment(sessionId: string, name: string, bytes: Uint8Array): AttachResult
    /** screen text leaving the Mac goes through maskSecrets */
    maskLine(text: string): string
    /** lines masked together, so a private key's body is hidden with its BEGIN line (the memo's pages) */
    maskLines?(lines: string[]): string[]
    /** the session's event log: «phone» + what happened (never the text itself) */
    recordPhoneInput(sessionId: string, detail: string): void
    /** Settings shows how many devices turned alerts on */
    onStateChange(): void
    /**
     * `access` was judged when the headers arrived. A body can take its time: the device may be
     * revoked (or the phone switched off) before it ends — ask again before acting on it
     * (ovis composer.ts:273,335,632 re-authorize between async steps).
     */
    stillAllowed(): boolean
    /** the usage view (3b4efdfc). Absent: no usage route */
    usage?(): Promise<PhoneUsageResponse>
    /** the session's memo pages, first page first (at least one); null for no such session. Absent: no memo route */
    readMemo?(sessionId: string): string[] | null
    /**
     * The threads hanging under this chat's replies — the Mac's `chat-threads` rows (chatThreads.ts), read
     * by watch and drive alike: a chip only opens a session to read (phone gap ③). Absent: no threads route.
     */
    chatThreads?(sessionId: string): ChatThread[]
    /** the sessions around one session, as the Mac's Map tab lists them (phoneRelated.ts); null for no such session. Absent: no related route */
    readRelated?(sessionId: string): PhoneRelatedResponse | null
    /**
     * Stores the session's memo pages (page 1 is `memo`, the rest `memoPages`) and tells the Mac's window,
     * as the Control API's rename does: false for no such session. Absent: the memo stays read-only.
     */
    writeMemo?(sessionId: string, pages: string[]): boolean
    /**
     * The sidebar name, as the Control API renames (0a4bdfff): the name the Mac kept, or null for no
     * such session. Absent: no rename route.
     */
    renameSession?(sessionId: string, name: string): string | null | Promise<string | null>
    /**
     * Ends the session on the Mac as the Control API's close does (f683eafe r2): true when it was
     * closed, false for no such session. `by` names the phone for the Mac's notice. Absent: no end route.
     */
    endSession?(sessionId: string, by: string): boolean
    endLoss?(sessionId: string): Promise<{ draft: boolean | 'unread'; queued: boolean } | null>
    /**
     * Pin to Top / Unpin, as the Mac sidebar's: sets (never toggles — the phone acts on a polled row) and tells
     * the Mac's window. False for no such session. Absent: no pin route (decision 0009 amendment 2026-12-03).
     */
    pinSession?(sessionId: string, pinned: boolean): boolean
    /**
     * Into one of the Mac's session folders (by id only — never made here) or out of it (`null`), as the Control
     * API's move does: the Mac's window follows. Absent: no folder route (decision 0009 amendment 2026-12-03).
     */
    moveSessionToFolder?(sessionId: string, folderId: string | null): 'moved' | 'unknown_session' | 'unknown_folder'
    /**
     * A bot's questions waiting on the person (needs_you items assigned to it), oldest first, unmasked — the route
     * masks them. Null for no such bot. Absent: no bot routes (decision 0009 amendment 2026-12-18).
     */
    botQuestions?(name: string): PhoneBotQuestion[] | null
    /** the bot's picture, or null without one or for a bot the phone does not show */
    botPicture?(name: string): BotPictureBytes | null
    /** What the same bot has to do (its Mac list's «Up next»), unmasked as well. Null for no such bot. */
    botUpNext?(name: string): PhoneBotTodo[] | null
    /** Answers the same bot is not known to have, unmasked as well. */
    botSentAnswers?(name: string): PhoneSentAnswer[]
    /**
     * The bot's own session, opened in its home when it has none — the Mac row's press (BotService.open, nothing
     * typed). Never another session. Absent: no open route.
     */
    openBot?(name: string): Promise<PhoneBotOpenResponse | PhoneRefusal>
    /** The Mac Checklists tab's answer to a bot's needs_you item, and the bot told of it. Absent: no answer route. */
    /** Marks a bot's question read, or unread again. Absent: no such route. */
    markBotQuestionRead?(input: { checklistId: string; itemId: string; askId?: string; read: boolean }): PhoneBotReadResponse | PhoneRefusal
    answerBotItem?(input: { checklistId: string; itemId: string; askId?: string; text: string }): PhoneBotAnswered | PhoneRefusal
    /** A person writes into this session from the phone: one Autocron opened in the background is theirs from here on. */
    personWrites?(sessionId: string): void
    /** What the Work screen adds to the list, unmasked. Absent: the list alone. */
    work?(list: PhoneSessionsResponse): PhoneWork
    /** Done, on the marks the Mac's Work keeps */
    finishTurns?(turns: EndedTurn[]): TurnsChecked
    /** absent: no inbox routes (phoneInbox.ts) */
    inbox?: PhoneInboxDeps
    /** absent: no Autocron routes (phoneJobs.ts) */
    jobs?: PhoneJobsDeps
    /** absent: no starred messages (phoneStars.ts) */
    stars?: PhoneStarsDeps
    /** absent: no file routes (phoneFiles.ts) */
    files?: PhoneFilesDeps
    /** where the Chat saves attachments; absent: the app's (chatAttachmentRoot) */
    attachmentRoot?: string
    /** the Chat box's `@` «Sessions» group, as the Mac's lists it (phoneMentions.ts). Absent: an empty group */
    sessionMentions?(sessionId: string, query: string): SessionMention[]
    /** the Chat box's `@` file names under the session's folder — names only, protected files left out (phoneMentions.ts). Absent: none */
    sessionFileNames?(sessionId: string, query: string): Promise<string[]>
    /**
     * The rows turned-on plugins offer in this Mac's Chat menu for `trigger` (PluginManager.mentions). `mask` is for
     * what a plugin wrote, before it is cut. A plugin's panel is not on the phone (decision 0016 amended 2026-12-23). Absent: none.
     */
    pluginMentions?(sessionId: string, query: string, trigger: string, mask: (written: string) => string): Promise<PluginMentionGroup[]>
    /** the characters besides `@` that open a plugin's menu. Absent: none */
    pluginTriggers?(): string[]
    /** a file on its way to a device: stopped if the device is disconnected */
    trackDownload(stop: () => void): () => void
}

/** What the Control API said no with (its status, code and words), passed to the phone as they are. */
export interface PhoneRefusal {
    refused: { status: number; code: string; message: string }
}

/** An answer the Mac kept: the bot it was for, and that bot's session when it has one (the event log's line goes there). */
export interface PhoneBotAnswered extends PhoneBotAnswerResponse {
    bot: string
    n: number
    sessionId: string | null
}

/** Stop's returned prompt is a message the chat sent: no longer than one */
const MAX_RETURNED_DRAFT = MAX_CHAT_TEXT_LENGTH
/** an `@` query is a few typed letters: a longer one is cut, not searched for */
const MAX_MENTION_QUERY = 200

const RUN = randomUUID()
const NOT_KNOWN: ChatSendResult = { status: 'rejected', reason: 'not_running', message: 'The Mac does not know whether it took this. Look at the chat before you send it again.' }
const sends = new Map<string, Promise<ChatSendResult>>()

/** A message the phone numbered: typed once, however often it comes, and answered with what became of it. */
function sendOnce(key: string, isFromBefore: boolean, type: () => Promise<ChatSendResult>): Promise<ChatSendResult> {
    const before = sends.get(key)
    if (before) return before
    const result = isFromBefore ? Promise.resolve(NOT_KNOWN) : type()
    sends.set(key, result.catch(() => NOT_KNOWN))
    return result
}

function headerValue(req: http.IncomingMessage, name: string): string | null {
    const value = req.headers[name]
    return (Array.isArray(value) ? value[0] : value) ?? null
}

/** A longer field of a plugin's is not read: the menu shows 300 characters at most, and masking a very long one holds up main. */
const PLUGIN_WORDS_MAX = 8_000

/** What a plugin wrote, masked and on one line. */
function maskPluginWords(written: string, maskLines: (lines: string[]) => string[]): string {
    if (written.length > PLUGIN_WORDS_MAX) return written.trim() === '' ? '' : MASK
    return maskOneLine(written, maskLines)
}

const PLUGIN_ROW_ID_LENGTH = 12

/**
 * Row ids for a phone: a plugin's own id is its words too, so it is not sent. The same id gives the same one each time, which keeps
 * the picked row when the rows come back in another order; rows that share one get a number.
 */
function pluginRowIds(items: readonly { id: string }[]): string[] {
    const times = new Map<string, number>()
    return items.map((item) => {
        const id = createHash('sha256').update(item.id).digest('hex').slice(0, PLUGIN_ROW_ID_LENGTH)
        const time = (times.get(id) ?? 0) + 1
        times.set(id, time)
        return time === 1 ? id : `${id}-${time}`
    })
}

/** Plugins' groups as a phone gets them: every word masked, rows under ids made here. */
function pluginGroupsForPhone(groups: PluginMentionGroup[], mask: (text: string) => string): PluginMentionGroup[] {
    return groups.map(({ pluginId, title, items }) => {
        const ids = pluginRowIds(items)
        return {
            pluginId,
            title: mask(title),
            items: items.map((item, index) => ({
                id: ids[index],
                label: mask(item.label),
                detail: item.detail === null ? null : mask(item.detail),
                text: mask(item.text)
            }))
        }
    })
}

const DRIVE_ONLY = new Set(['send', 'draft-to-terminal', 'draft-from-terminal', 'cancel-queued', 'discard-queued', 'send-queued-now', 'interrupt', 'answer', 'attach', 'fork'])

const WRITES = new Set(['send', 'send-queued-now', 'draft-to-terminal', 'answer'])

export async function handlePhoneApi(req: http.IncomingMessage, res: http.ServerResponse, url: URL, deps: PhoneApiDeps): Promise<void> {
    const path = url.pathname
    const method = req.method ?? 'GET'

    if (isPhoneFilePath(path) && deps.files) {
        await handlePhoneFile(req, res, url, {
            files: deps.files,
            role: deps.access.role,
            sessionExists: deps.sessionExists,
            mentionedPaths: (id) => deps.conversation.mentionedPaths(id),
            ...(deps.dock ? { dock: deps.dock } : {}),
            stillAllowed: deps.stillAllowed,
            trackDownload: deps.trackDownload
        })
        return
    }

    if (path === PHONE_API.sessions && method === 'GET') {
        const remoteBots = url.searchParams.get('remoteBots') === '1'
        const withWork = url.searchParams.get('work') === '1'
        // both set reads going
        if ((remoteBots || withWork) && !askedByThePage(req)) {
            send(res, 403, { error: 'cross_site' })
            return
        }
        const list = deps.listSessions(remoteBots)
        send(res, 200, { ...list, ...(deps.work ? { worksHere: true } : {}), ...(deps.work && withWork ? { work: { ...maskPhoneWork(deps.work(list), deps), run: RUN } } : {}) })
        return
    }

    if (path === PHONE_API.workDone && method === 'POST' && deps.finishTurns) {
        if (deps.access.role !== 'drive') {
            send(res, 403, { error: 'view_only', message: 'This device can only watch. Pair it again with "Can type" to check a turn off.' })
            return
        }
        const body = await readJson(req)
        if (!deps.stillAllowed()) return refuseRevoked(res)
        const turns = parseEndedTurns(body?.turns)
        if (turns.length === 0) {
            send(res, 400, { error: 'bad_request', message: 'Send turns: a list of { id, at }.' })
            return
        }
        const result = deps.finishTurns(turns)
        if (result.status === 'done') send(res, 200, result)
        else send(res, result.reason === 'not_saved' ? 500 : 409, { error: result.reason, message: result.message })
        return
    }

    // A view-only device reads it too: it already sees terminals and chats. Nothing in the request reaches the socket.
    if (path === PHONE_API.dock && method === 'GET') {
        const list = (await deps.dock?.read()) ?? null
        if (!deps.stillAllowed()) return refuseRevoked(res)
        if (list) send(res, 200, list)
        else send(res, 404, { error: 'dock_not_installed' })
        return
    }

    if (path === PHONE_API.pushSubscribe && method === 'POST') {
        const body = await readJson(req)
        // a revoked device must not leave alerts behind for itself
        if (!deps.stillAllowed()) return refuseRevoked(res)
        const ok = deps.push.subscribe(body?.subscription, deps.owner)
        if (ok) deps.onStateChange()
        send(res, ok ? 200 : 400, ok ? { status: 'subscribed' } : { error: 'bad_subscription' })
        return
    }
    if (path === PHONE_API.pushUnsubscribe && method === 'POST') {
        const body = await readJson(req)
        deps.push.unsubscribe(body?.endpoint)
        deps.onStateChange()
        send(res, 200, { status: 'unsubscribed' })
        return
    }
    if (path === PHONE_API.pushTest && method === 'POST') {
        send(res, 200, await deps.push.test())
        return
    }

    // Which characters open a plugin's menu in the Chat box: a view-only device has no box, so it gets none.
    if (path === PHONE_API.pluginTriggers && method === 'GET') {
        if (!askedByThePage(req)) {
            send(res, 403, { error: 'cross_site' })
            return
        }
        send(res, 200, { triggers: deps.access.role === 'drive' && deps.pluginTriggers ? deps.pluginTriggers() : [] })
        return
    }

    // read-only numbers, as the chat is: a view-only device reads them too
    if (path === PHONE_API.usage && method === 'GET' && deps.usage) {
        const body = await deps.usage()
        if (!deps.stillAllowed()) return refuseRevoked(res)
        send(res, 200, maskUsageList(body, deps.maskLine))
        return
    }

    // The memo pad (84188aa0). A view-only device reads it too, as it reads the chat.
    const memo = /^\/api\/phone\/memo\/([^/]+)$/.exec(path)
    if (memo && method === 'GET' && deps.readMemo) {
        const sessionId = decodedSegment(memo[1])
        const pages = sessionId === null ? null : deps.readMemo(sessionId)
        if (!deps.stillAllowed()) return refuseRevoked(res)
        if (!pages) {
            send(res, 404, { error: 'unknown_session' })
            return
        }
        send(res, 200, phoneMemoView(pages, memoMask(deps)))
        return
    }
    // Writing it (decision 0009 amendment 2026-12-02): a note on the Mac, not input to the terminal — but it
    // changes the Mac, so drive devices only. A pad changed on the Mac since the phone read it is not overwritten.
    if (memo && method === 'POST' && deps.readMemo && deps.writeMemo) {
        if (deps.access.role !== 'drive') {
            send(res, 403, { error: 'view_only', message: 'This device can only watch. Pair it again with "Can type" to write the memo.' })
            return
        }
        const sessionId = decodedSegment(memo[1])
        const raw = await readBody(req, MAX_MEMO_BODY_BYTES)
        if (!deps.stillAllowed()) return refuseRevoked(res)
        if (raw === null) {
            send(res, 413, { error: 'too_large', message: 'The memo is too long to save from the phone.' })
            return
        }
        const write = memoWriteOf(raw)
        if (write === 'too_large') {
            send(res, 413, { error: 'too_large', message: `A memo saved from the phone holds at most ${PHONE_MEMO_MAX_PAGES} pages of ${PHONE_MEMO_MAX_PAGE_CHARS} characters.` })
            return
        }
        if (!write) {
            send(res, 400, { error: 'bad_memo', message: 'No memo pages.' })
            return
        }
        // From here to the store, nothing awaits: what is compared is what is overwritten.
        const current = sessionId === null ? null : deps.readMemo(sessionId)
        if (sessionId === null || !current) {
            send(res, 404, { error: 'unknown_session' })
            return
        }
        if (write.revision !== memoRevision(current)) {
            const reply: PhoneMemoWriteResult = {
                status: 'memo_changed',
                message: 'The memo changed on the Mac since this phone read it.',
                ...phoneMemoView(current, memoMask(deps))
            }
            send(res, 409, reply)
            return
        }
        const restored = restorePhoneMemo(current, write.pages, memoMask(deps))
        if (!restored.ok) {
            const reply: PhoneMemoWriteResult = { status: 'hidden_text', message: 'A line the Mac hides was changed. Edit it on the Mac.' }
            send(res, 409, reply)
            return
        }
        const unchanged = restored.pages.length === current.length && restored.pages.every((page, i) => page === current[i])
        if (!unchanged) {
            if (!deps.writeMemo(sessionId, restored.pages)) {
                send(res, 404, { error: 'unknown_session' })
                return
            }
            deps.recordPhoneInput(sessionId, 'edited the memo')
        }
        const reply: PhoneMemoWriteResult = { status: 'saved', revision: memoRevision(restored.pages) }
        send(res, 200, reply)
        return
    }

    // The sessions around one session, read-only (the Mac's Map › Around › List). A view-only device reads them too:
    // its list already names every session, and nothing here changes the Mac.
    const related = /^\/api\/phone\/related\/([^/]+)$/.exec(path)
    if (related && method === 'GET' && deps.readRelated) {
        const sessionId = decodedSegment(related[1])
        const body = sessionId === null ? null : deps.readRelated(sessionId)
        if (!deps.stillAllowed()) return refuseRevoked(res)
        if (!body) {
            send(res, 404, { error: 'unknown_session' })
            return
        }
        send(res, 200, body)
        return
    }

    // A label on the Mac's sidebar, not input to the terminal — but it changes the Mac: drive devices only
    const rename = /^\/api\/phone\/rename\/([^/]+)$/.exec(path)
    if (rename && method === 'POST' && deps.renameSession) {
        if (deps.access.role !== 'drive') {
            send(res, 403, { error: 'view_only', message: 'This device can only watch. Pair it again with "Can type" to rename.' })
            return
        }
        const sessionId = decodedSegment(rename[1])
        const body = await readJson(req)
        if (!deps.stillAllowed()) return refuseRevoked(res)
        const name = typeof body?.name === 'string' ? body.name.trim() : ''
        if (!name) {
            send(res, 400, { error: 'empty_name', message: 'A session needs a name.' })
            return
        }
        const kept = sessionId === null ? null : await deps.renameSession(sessionId, name)
        if (sessionId === null || kept === null) {
            send(res, 404, { error: 'unknown_session' })
            return
        }
        deps.recordPhoneInput(sessionId, 'renamed the session')
        const reply: PhoneRenameResponse = { name: kept }
        send(res, 200, reply)
        return
    }

    // Ending a session closes its terminal on the Mac (f683eafe r2, decision 0009): drive devices only,
    // asked again after the body in case the device was disconnected meanwhile
    const endRoute = /^\/api\/phone\/end\/([^/]+)$/.exec(path)
    if (endRoute && method === 'POST' && deps.endSession) {
        if (deps.access.role !== 'drive') {
            send(res, 403, { error: 'view_only', message: 'This device can only watch. Pair it again with "Can type" to end a session.' })
            return
        }
        const sessionId = decodedSegment(endRoute[1])
        const body = await readJson(req)
        if (!deps.stillAllowed()) return refuseRevoked(res)
        if (sessionId !== null && body && 'confirmedLoss' in body && deps.endLoss) {
            const loss = await deps.endLoss(sessionId)
            if (!deps.stillAllowed()) return refuseRevoked(res)
            const items: Record<string, string> = {}
            if (loss?.draft) items.draft = 'the draft in the Mac’s terminal'
            if (loss?.queued) items.queue = 'queued Chat messages'
            const kinds = Object.keys(items)
            const confirmed = typeof body.confirmedLoss === 'string'
                ? /^end_loss_(draft|queue|draft_queue)$/.exec(body.confirmedLoss)?.[1].split('_') : undefined
            if (kinds.some(kind => !confirmed?.includes(kind))) {
                const message = loss?.draft === 'unread'
                    ? `The Mac couldn’t check the terminal screen.${loss.queued ? ' Ending may discard queued Chat messages.' : ''}`
                    : `Ending may discard ${Object.values(items).join(' and ')}.`
                send(res, 409, { error: 'end_loss_' + kinds.join('_'), message })
                return
            }
        }
        // the Mac says which phone did it (its sidebar notice): the paired name, else the Tailscale login
        const by = deps.access.via === 'device' ? deps.access.deviceLabel ?? 'paired device' : deps.access.login ?? 'Tailscale'
        if (sessionId === null || !deps.endSession(sessionId, by)) {
            send(res, 404, { error: 'unknown_session' })
            return
        }
        const reply: PhoneEndResponse = { status: 'ended' }
        send(res, 200, reply)
        return
    }

    // Pin to Top / Unpin (decision 0009 amendment 2026-12-03): a label on the Mac's sidebar like a rename —
    // it changes the Mac, so drive devices only. A set, not a toggle: a double tap or a stale row keeps its intent.
    const pinRoute = /^\/api\/phone\/pin\/([^/]+)$/.exec(path)
    if (pinRoute && method === 'POST' && deps.pinSession) {
        if (deps.access.role !== 'drive') {
            send(res, 403, { error: 'view_only', message: 'This device can only watch. Pair it again with "Can type" to pin.' })
            return
        }
        const sessionId = decodedSegment(pinRoute[1])
        const body = await readJson(req)
        if (!deps.stillAllowed()) return refuseRevoked(res)
        if (typeof body?.pinned !== 'boolean') {
            send(res, 400, { error: 'bad_request', message: 'pinned must be true or false.' })
            return
        }
        if (sessionId === null || !deps.pinSession(sessionId, body.pinned)) {
            send(res, 404, { error: 'unknown_session' })
            return
        }
        deps.recordPhoneInput(sessionId, body.pinned ? 'pinned the session' : 'unpinned the session')
        const reply: PhonePinResponse = { pinned: body.pinned }
        send(res, 200, reply)
        return
    }

    // Into a session folder the Mac has, or out of it (decision 0009 amendment 2026-12-03): drive devices only.
    // The phone never makes, renames or deletes a folder — an id it names that the Mac has not is a 404.
    const folderRoute = /^\/api\/phone\/folder\/([^/]+)$/.exec(path)
    if (folderRoute && method === 'POST' && deps.moveSessionToFolder) {
        if (deps.access.role !== 'drive') {
            send(res, 403, { error: 'view_only', message: 'This device can only watch. Pair it again with "Can type" to move a session.' })
            return
        }
        const sessionId = decodedSegment(folderRoute[1])
        const body = await readJson(req)
        if (!deps.stillAllowed()) return refuseRevoked(res)
        const folderId: unknown = body?.folderId
        if (folderId !== null && (typeof folderId !== 'string' || !folderId)) {
            send(res, 400, { error: 'bad_request', message: 'folderId must be a session folder id, or null for No folder.' })
            return
        }
        const moved = sessionId === null ? 'unknown_session' : deps.moveSessionToFolder(sessionId, folderId)
        if (moved !== 'moved') {
            send(res, 404, { error: moved })
            return
        }
        deps.recordPhoneInput(sessionId!, folderId === null ? 'took the session out of its folder' : 'moved the session to a folder')
        const reply: PhoneMoveFolderResponse = { sessionFolderId: folderId }
        send(res, 200, reply)
        return
    }

    const botRoute = /^\/api\/phone\/bots\/([^/]+)\/(questions|open|picture)$/.exec(path)
    if (botRoute && botRoute[2] === 'questions' && method === 'GET' && deps.botQuestions) {
        if (!askedByThePage(req)) {
            send(res, 403, { error: 'cross_site' })
            return
        }
        const name = decodedSegment(botRoute[1])
        const questions = name === null ? null : deps.botQuestions(name)
        if (!deps.stillAllowed()) return refuseRevoked(res)
        if (!questions) {
            send(res, 404, { error: 'unknown_bot' })
            return
        }
        const sent = deps.botSentAnswers?.(name!) ?? []
        const mask = maskFor(deps)
        const reply: PhoneBotQuestionsResponse = {
            questions: questions.map((question) => maskQuestion(question, mask)), upNext: (deps.botUpNext?.(name!) ?? []).map((item) => maskTodo(item, mask)),
            ...(sent.length > 0 ? { sent: sent.map((row) => maskSentAnswer(row, mask)) } : {})
        }
        send(res, 200, reply)
        return
    }
    if (botRoute && botRoute[2] === 'picture' && method === 'GET' && deps.botPicture) {
        if (!askedByThePage(req)) {
            send(res, 403, { error: 'cross_site' })
            return
        }
        const name = decodedSegment(botRoute[1])
        const picture = name === null ? null : deps.botPicture(name)
        if (!picture) {
            send(res, 404, { error: 'no_picture' })
            return
        }
        // the address carries the picture's version, so a phone keeps it until it changes
        res.writeHead(200, { 'Content-Type': `image/${picture.kind}`, 'Content-Length': picture.bytes.length, 'Cache-Control': 'private, max-age=604800, immutable' })
        res.end(picture.bytes)
        return
    }
    if (botRoute && botRoute[2] === 'open' && method === 'POST' && deps.openBot) {
        if (deps.access.role !== 'drive') {
            send(res, 403, { error: 'view_only', message: 'This device can only watch. Pair it again with "Can type" to wake a bot.' })
            return
        }
        const name = decodedSegment(botRoute[1])
        await readJson(req)
        if (!deps.stillAllowed()) return refuseRevoked(res)
        if (name === null) {
            send(res, 404, { error: 'unknown_bot' })
            return
        }
        const opened = await deps.openBot(name)
        if ('refused' in opened) {
            send(res, opened.refused.status, { error: opened.refused.code, message: opened.refused.message })
            return
        }
        deps.recordPhoneInput(opened.sessionId, `opened the bot ${name}`)
        send(res, 200, opened)
        return
    }
    if (path === PHONE_API.botAnswer && method === 'POST' && deps.answerBotItem) {
        if (deps.access.role !== 'drive') {
            send(res, 403, { error: 'view_only', message: 'This device can only watch. Pair it again with "Can type" to answer.' })
            return
        }
        const body = await readJson(req)
        if (!deps.stillAllowed()) return refuseRevoked(res)
        const field = (key: string): string | null => (typeof body?.[key] === 'string' && body[key] ? (body[key] as string) : null)
        const checklistId = field('checklistId')
        const itemId = field('itemId')
        const text = typeof body?.text === 'string' ? body.text : null
        const askId = body?.askId === undefined ? undefined : field('askId')
        if (!checklistId || !itemId || text === null || askId === null) {
            send(res, 400, { error: 'bad_request', message: 'Send checklistId, itemId and text (and askId, when the question had one).' })
            return
        }
        const answered = deps.answerBotItem({ checklistId, itemId, text, ...(askId ? { askId } : {}) })
        if ('refused' in answered) {
            send(res, answered.refused.status, { error: answered.refused.code, message: answered.refused.message })
            return
        }
        const detail = `answered ${answered.bot}'s question (item #${answered.n})`
        if (answered.sessionId) deps.recordPhoneInput(answered.sessionId, detail)
        else console.log(`[phone] ${detail}`)
        const reply: PhoneBotAnswerResponse = { status: answered.status }
        send(res, 200, reply)
        return
    }

    if (path === PHONE_API.botRead && method === 'POST' && deps.markBotQuestionRead) {
        if (deps.access.role !== 'drive') {
            send(res, 403, { error: 'view_only', message: 'This device can only watch. Pair it again with "Can type" to mark a question as read.' })
            return
        }
        const body = await readJson(req)
        if (!deps.stillAllowed()) return refuseRevoked(res)
        const { checklistId, itemId, askId, read } = body ?? {}
        const isText = (value: unknown): value is string => typeof value === 'string' && value !== ''
        if (!isText(checklistId) || !isText(itemId) || typeof read !== 'boolean' || (askId !== undefined && !isText(askId))) {
            send(res, 400, { error: 'bad_request', message: 'Send checklistId, itemId and read (and askId, when the question had one).' })
            return
        }
        const marked = deps.markBotQuestionRead({ checklistId, itemId, read, ...(askId ? { askId } : {}) })
        if ('refused' in marked) send(res, marked.refused.status, { error: marked.refused.code, message: marked.refused.message })
        else send(res, 200, marked)
        return
    }

    if (await handlePhoneInbox(req, res, path, method, deps)) return
    if (await handlePhoneJobs(req, res, path, method, deps)) return
    if (await handlePhoneStars(req, res, path, method, deps)) return

    const chat = /^\/api\/phone\/chat\/([^/]+)\/([a-z-]+)$/.exec(path)
    if (chat) {
        const sessionId = decodeURIComponent(chat[1])
        const action = chat[2]
        if (!deps.sessionExists(sessionId)) {
            send(res, 404, { error: 'unknown_session' })
            return
        }
        if (DRIVE_ONLY.has(action) && deps.access.role !== 'drive') {
            send(res, 403, { error: 'view_only', message: 'This device can only watch. Pair it again with "Can type" to send.' })
            return
        }
        await handleChat(req, res, url, sessionId, action, method, deps)
        return
    }

    send(res, 404, { error: 'not_found' })
}

async function handleChat(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    url: URL,
    sessionId: string,
    action: string,
    method: string,
    deps: PhoneApiDeps
): Promise<void> {
    const c = deps.conversation
    if (method === 'GET') {
        // what was read took a while: a device disconnected meanwhile gets none of it
        const answer = (body: unknown): void => (deps.stillAllowed() ? send(res, 200, body) : refuseRevoked(res))
        switch (action) {
            case 'conversation': {
                const limit = Number(url.searchParams.get('limit'))
                const snapshot = await c.getConversation(sessionId, Number.isFinite(limit) && limit > 0 ? limit : undefined)
                answer(maskSnapshot(snapshot, deps.maskLine, deps.maskLines))
                return
            }
            case 'image': {
                const ref = url.searchParams.get('ref') ?? ''
                // a picture the person attached is a file on the Mac: it takes the file links' road (0010, openGrantedFile) —
                // drive only, from the page, the phone's picture limit. Refused: null, and the bubble keeps its chip
                if (ref.startsWith(ATTACHMENT_IMAGE_REF)) {
                    const image = deps.files && askedByThePage(req)
                        ? await phoneAttachmentImage(sessionId, ref.slice(ATTACHMENT_IMAGE_REF.length), {
                              files: deps.files,
                              role: deps.access.role,
                              fetchSite: headerValue(req, 'sec-fetch-site'),
                              sessionExists: deps.sessionExists,
                              mentionedPaths: (id) => c.mentionedPaths(id),
                              stillAllowed: deps.stillAllowed,
                              attachmentRoot: deps.attachmentRoot ?? chatAttachmentRoot()
                          })
                        : null
                    answer({ image })
                    return
                }
                answer({ image: await c.getImage(sessionId, ref) })
                return
            }
            case 'tool-output':
                answer({ output: await c.getToolOutput(sessionId, url.searchParams.get('ref') ?? '') })
                return
            case 'commands':
                answer({ commands: await c.commandsFor(sessionId) })
                return
            case 'threads':
                if (!deps.chatThreads) break
                send(res, 200, { threads: deps.chatThreads(sessionId) })
                return
            case 'mentions':
            case 'files': {
                // names for the `@` menu (decision 0010 amended 2026-12-03): what another site's page asks gets nothing,
                // a view-only device has no box to put them in — an empty list, as the menu then shows nothing
                if (!askedByThePage(req)) {
                    send(res, 403, { error: 'cross_site' })
                    return
                }
                const query = (url.searchParams.get('q') ?? '').slice(0, MAX_MENTION_QUERY)
                const drive = deps.access.role === 'drive'
                if (action === 'mentions') {
                    const sessions: SessionMention[] = drive && deps.sessionMentions ? deps.sessionMentions(sessionId, query) : []
                    send(res, 200, { sessions })
                    return
                }
                const files = drive && deps.sessionFileNames ? await deps.sessionFileNames(sessionId, query) : []
                answer({ files })
                return
            }
            case 'plugin-mentions': {
                // the `@` names' rules: from the page, and a view-only device gets nothing (no plugin is asked)
                if (!askedByThePage(req)) {
                    send(res, 403, { error: 'cross_site' })
                    return
                }
                const trigger = url.searchParams.get('trigger') ?? PLUGIN_MENTION_DEFAULT_TRIGGER
                const known = trigger === PLUGIN_MENTION_DEFAULT_TRIGGER || (PLUGIN_MENTION_TRIGGERS as readonly string[]).includes(trigger)
                const ask = deps.access.role === 'drive' && known ? deps.pluginMentions : undefined
                const query = (url.searchParams.get('q') ?? '').slice(0, MAX_MENTION_QUERY)
                const { maskLine, maskLines = (lines: string[]) => lines.map(maskLine) } = deps
                const mask = (written: string): string => maskPluginWords(written, maskLines)
                const groups = ask ? await ask(sessionId, query, trigger, mask) : []
                // a plugin may take a second and a half: the device may be disconnected by then, or the session closed
                if (!deps.stillAllowed()) return refuseRevoked(res)
                if (!deps.sessionExists(sessionId)) {
                    send(res, 404, { error: 'unknown_session' })
                    return
                }
                send(res, 200, { groups: pluginGroupsForPhone(groups, mask) })
                return
            }
            case 'background': {
                // a command's title is the command itself when it has no description: masked as the chat is
                const list = await c.listBackgroundTasks(sessionId)
                answer({ ...list, tasks: list.tasks.map((task) => ({ ...task, title: deps.maskLine(task.title) })) })
                return
            }
        }
        send(res, 404, { error: 'not_found' })
        return
    }
    if (method !== 'POST') {
        send(res, 405, { error: 'method' })
        return
    }
    if (action === 'attach') {
        const bytes = await readBody(req, MAX_ATTACH_BYTES)
        if (!deps.stillAllowed()) return refuseRevoked(res)
        if (!bytes) {
            send(res, 413, { status: 'rejected', reason: 'too_large', message: `Files are limited to ${MAX_ATTACH_BYTES / 1024 / 1024} MB.` })
            return
        }
        const name = url.searchParams.get('name') || 'phone-photo'
        const result = deps.saveAttachment(sessionId, name, new Uint8Array(bytes))
        if (result.status === 'attached') deps.recordPhoneInput(sessionId, 'attached a file')
        send(res, 200, result)
        return
    }
    const body = (await readJson(req)) ?? {}
    if (!deps.stillAllowed()) return refuseRevoked(res)
    if (WRITES.has(action)) deps.personWrites?.(sessionId)
    // the service waits (flushes, its lane, the queue): it asks again before typing
    const sender: ChatSender = { origin: deps.owner, allowed: () => deps.stillAllowed() }
    switch (action) {
        case 'send': {
            const text = typeof body.text === 'string' ? body.text : ''
            // «Clear and send» (C-1): only the text the refusal showed; main checks the box still holds it
            const type = async (): Promise<ChatSendResult> => {
                const result = await c.send(sessionId, text, sender, chatSendOptions(body))
                if (result.status !== 'rejected') deps.recordPhoneInput(sessionId, `chat message ${result.status} (${text.length} chars)`)
                return result
            }
            // what stands in the terminal's input is not kept with the result, and Work has no use for it
            const typeNumbered = (): Promise<ChatSendResult> => type().then((result) => (result.status === 'rejected' ? { ...result, draft: undefined } : result))
            send(res, 200, await (body.sendId ? sendOnce(JSON.stringify([deps.owner, sessionId, body.sendId]), body.again === true && body.run !== RUN, typeNumbered) : type()))
            return
        }
        case 'draft-to-terminal': {
            const text = typeof body.text === 'string' ? body.text : ''
            const result = await c.placeDraftInTerminal(sessionId, text, sender)
            if (result.status === 'placed') deps.recordPhoneInput(sessionId, `chat draft put in the terminal input (${text.length} chars, no Enter)`)
            send(res, 200, result)
            return
        }
        case 'draft-from-terminal': {
            const returned = typeof body.returned === 'string' && body.returned.length <= MAX_RETURNED_DRAFT ? body.returned : undefined
            const result = await c.takeTerminalDraft(sessionId, sender, returned)
            if (result.status === 'moved') deps.recordPhoneInput(sessionId, 'terminal draft moved to the chat')
            send(res, 200, result)
            return
        }
        case 'cancel-queued':
            c.cancelQueued(sessionId)
            send(res, 200, { status: 'ok' })
            return
        case 'discard-queued': {
            // the receipt Edit waits for: was it still queued (ovis useComposerSends.ts:195 discarded receipt)
            const discarded = typeof body.id === 'string' ? c.discardQueued(sessionId, body.id) : false
            send(res, 200, { status: 'ok', discarded })
            return
        }
        case 'send-queued-now': {
            const result = typeof body.id === 'string' ? await c.sendQueuedNow(sessionId, body.id, sender) : { status: 'rejected', reason: 'empty', message: 'No message.' }
            if (result.status === 'sent') deps.recordPhoneInput(sessionId, 'queued chat message sent now')
            send(res, 200, result)
            return
        }
        case 'interrupt': {
            const result = await c.interrupt(sessionId, sender)
            if (result.status === 'stopped') deps.recordPhoneInput(sessionId, 'stopped the turn (Esc)')
            send(res, 200, result)
            return
        }
        case 'fork': {
            const request = body.request as ChatForkRequest | undefined
            if (!request || typeof request !== 'object') {
                send(res, 400, { status: 'rejected', reason: 'failed', message: 'No fork request.' })
                return
            }
            const result = await c.fork(sessionId, request, sender)
            if (result.status === 'forked') deps.recordPhoneInput(sessionId, `forked into a new session (${request.scope === 'excerpt' ? 'excerpt' : 'whole conversation'})`)
            send(res, 200, result)
            return
        }
        case 'answer': {
            const answer = body.answer as PromptAnswer | undefined
            if (!answer || typeof answer.signature !== 'string') {
                send(res, 400, { status: 'rejected', reason: 'bad_answer', message: 'No answer.' })
                return
            }
            const result = await c.answerPrompt(sessionId, answer, sender)
            if (result.status === 'answered') deps.recordPhoneInput(sessionId, 'answered a question card')
            send(res, 200, result)
            return
        }
    }
    send(res, 404, { error: 'not_found' })
}

/**
 * The transcript is what the agent and the person wrote — the Chat view shows it as is.
 * The question card is read off the screen: its words go through maskSecrets like a
 * report's lines. The signature stays as main computed it, so an answer still matches —
 * it is a hash of the unmasked words (promptScreen.ts), so it carries none of them.
 */
export function maskSnapshot(snapshot: ConversationSnapshot, maskLine: (text: string) => string, maskLines = (lines: string[]): string[] => lines.map(maskLine)): ConversationSnapshot {
    if (snapshot.conversationId !== undefined) {
        const { conversationId: _macOnly, ...rest } = snapshot
        return maskSnapshot(rest, maskLine, maskLines)
    }
    const masked = snapshot.retry ? { ...snapshot, retry: { ...snapshot.retry, reason: maskLine(snapshot.retry.reason) } } : snapshot
    return maskPrompt(masked, maskLine, maskLines)
}

function maskPrompt(snapshot: ConversationSnapshot, maskLine: (text: string) => string, maskLines: (lines: string[]) => string[]): ConversationSnapshot {
    if (!snapshot.prompt) return snapshot
    const prompt: PromptMenu = {
        ...snapshot.prompt,
        question: maskLine(snapshot.prompt.question),
        // a key of several lines hides whole only when its lines are read together
        context: maskLines(snapshot.prompt.context),
        options: snapshot.prompt.options.map((option) => ({
            ...option,
            label: maskLine(option.label),
            ...(option.description ? { description: maskLine(option.description) } : {})
        })),
        ...(snapshot.prompt.preview ? { preview: maskLines(snapshot.prompt.preview) } : {})
    }
    return { ...snapshot, prompt }
}

function maskQuestion(question: PhoneBotQuestion, mask: ReturnType<typeof maskFor>): PhoneBotQuestion {
    const lines = question.question.split('\n')
    const masked = mask.maskLines ? mask.maskLines(lines) : lines.map(mask.maskLine)
    return {
        ...question,
        text: mask.maskLine(question.text),
        checklistTitle: mask.maskLine(question.checklistTitle),
        question: masked.join('\n'),
        replies: question.replies.map(mask.maskLine)
    }
}

function maskTodo(item: PhoneBotTodo, mask: ReturnType<typeof maskFor>): PhoneBotTodo {
    return {
        ...item,
        text: mask.maskLine(item.text),
        checklistTitle: mask.maskLine(item.checklistTitle),
        wait: item.wait === null ? null : mask.maskLine(item.wait)
    }
}

function memoMask(deps: PhoneApiDeps): MemoMask {
    return { line: deps.maskLine, ...(deps.maskLines ? { lines: deps.maskLines } : {}) }
}

/** A memo write's whole body: every page as text, with room for JSON's escapes */
const MAX_MEMO_BODY_BYTES = 2 * 1024 * 1024

/** `{ pages, revision }` from a memo write's body; null when it is not one, 'too_large' past the bounds */
function memoWriteOf(raw: Buffer): { pages: string[]; revision: string } | 'too_large' | null {
    let body: unknown
    try {
        body = JSON.parse(raw.toString('utf8'))
    } catch {
        return null
    }
    if (!body || typeof body !== 'object') return null
    const { pages, revision } = body as { pages?: unknown; revision?: unknown }
    if (typeof revision !== 'string' || !Array.isArray(pages) || pages.length === 0) return null
    if (!pages.every((page): page is string => typeof page === 'string')) return null
    if (pages.length > PHONE_MEMO_MAX_PAGES || pages.some((page) => page.length > PHONE_MEMO_MAX_PAGE_CHARS)) return 'too_large'
    return { pages, revision }
}
