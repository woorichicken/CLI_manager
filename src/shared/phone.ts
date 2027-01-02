import type { RemoteConnectionState } from './remoteSession'
/**
 * The phone page's wire protocol: what the phone server (main, `src/main/phone/`)
 * answers over HTTP and WebSocket, and what the phone page (`src/renderer/src/phone/`)
 * sends. Types only — both sides import them so the two cannot drift.
 *
 * The phone reads sessions and works in the ones that exist. It never creates one
 * or resizes a pty; a drive device may rename one (0a4bdfff), end one (f683eafe r2,
 * decision 0009) — the same rename and close the Control API does — and write its memo
 * (decision 0009 amendment 2026-12-02).
 */

import type { ItemState } from './bots'
import type { ChatAgent, ChatPreferences } from './conversation'
import type { PhoneSentAnswer } from './phoneInbox'
import type { PhoneWork } from './phoneWork'
import type { SessionWorkRole } from './sessionLabels'

/** What a request may do: `drive` types and answers, `watch` only reads. */
export type PhoneRole = 'drive' | 'watch'

/** How a request got in. */
export type PhoneVia = 'tailscale' | 'device'

export type PhoneRefusal =
    /** the phone connection is switched off in Settings */
    | 'disabled'
    /** a device that is not this Mac's owner and holds no paired-device cookie */
    | 'pairing_required'
    /** Tailscale Funnel: the public internet is never let in */
    | 'funnel'
    /** the request did not come through this Mac (the server listens on 127.0.0.1 only) */
    | 'not_local'
    /** Host or Origin names another site (DNS rebinding, a page on another origin) */
    | 'bad_origin'

export interface PhoneMac {
    name: string
    url: string
    self?: true
}

/** GET /api/phone/me — who this request is. */
export type PhoneMe =
    | { access: 'full'; role: PhoneRole; via: PhoneVia; login?: string; deviceLabel?: string; macName?: string; macs?: PhoneMac[]; push?: PhonePushInfo; feedback?: PhoneFeedbackInfo; quickReplies?: string[]; quickReplyColors?: Record<string, string>; quickRepliesSet?: boolean; pinLastMessage?: boolean; foldWork?: false; progressReports?: true; otherSessionMessages?: 'hide'; messageVisibility?: ChatPreferences['messageVisibility']; hideRules?: ChatPreferences['hideRules']; dock?: true; chatSettingsRev?: string }
    | { access: 'none'; reason: PhoneRefusal }

/** `push` is absent when the Mac's alert key file is malformed: the page shows no bell. */
export interface PhonePushInfo {
    /** VAPID public key (base64url) for `pushManager.subscribe` */
    publicKey: string
}

/**
 * Present only when this Mac shows the feedback widget (its renderer said feedback mode is on, or a
 * development build) and the device may type. The page decides from this alone: behind
 * `adb reverse` its own host is localhost too, so it cannot tell a development build by itself.
 */
export interface PhoneFeedbackInfo {
    /** the Mac app's version, carried in each report's `extra` */
    appVersion: string
}

/**
 * The status dot of a session row, read from its screen like the sidebar's. `error`: the last turn ended on
 * an API error (a dropped connection — the sidebar's red dot, fb-1123 3239a243); the next turn clears it. `done`: the
 * turn ended while the Mac was not looking at it — the sidebar's green "Finished — not viewed yet" dot; looking at it on
 * the Mac clears it (opening it on the phone does not). For alerts it is an idle session (no new alert).
 */
export type PhoneSessionState = 'working' | 'waiting' | 'error' | 'done' | 'idle' | 'exited' | 'stopped'

export interface PhoneSession {
    id: string
    name: string
    workspaceId: string
    /** shown dim on the row, as the Mac's All sessions list labels each row with its workspace */
    workspaceName: string
    /** Agent whose conversation the Chat reads (Claude Code, Codex, Antigravity, OpenCode): opens in Chat */
    agent: ChatAgent | null
    state: PhoneSessionState
    agentsRun?: true
    /** Suppress completion alerts only for a confirmed silent session notice. */
    noReply?: true
    /** the question on screen when `waiting` — masked like a feedback report's lines */
    question?: string
    /** the agent's error words when `error` (`API Error: Connection dropped …`), masked the same way */
    error?: string
    /** the agent retries an API request it cannot get through, when `working` (`Retrying 6/10 — …`), masked the same way */
    retry?: string
    /** the All sessions folder it sits in */
    sessionFolderId?: string
    /**
     * Runs on another machine over ssh (decision 0018): the host's name, shown as a tag beside the
     * workspace as on the Mac's row, and how its connection stands (`waiting` = 대기, it reconnects).
     */
    host?: string
    /** the same host under any name, for what the phone remembers by it; missing from an older Mac */
    hostAlias?: string
    hostOwned?: true
    runsOn?: string
    hostState?: RemoteConnectionState
    pinned?: boolean
    tags?: string[]
    /**
     * It is a bot's session: the bot's real name (`name` above is then the shown one, unless the person renamed the
     * session) and its picture's version — GET bots/<name>/picture?v=<version>.
     */
    bot?: { name: string; picture?: string }
    /** how many memo pages hold something; absent when the memo is empty (84188aa0) */
    memoPages?: number
    /**
     * The icon the Mac sidebar row draws in this session's slot (59886f9c), in the sidebar's order:
     * `role` — its role (decision 0015, `workRole`) · `logo` — its template's logo
     * (`templateId`, image in the response's `templateLogos`) · `ai` — driven by an AI (robot).
     * Absent: the phone's own Chat / Terminal icon. (`master`, the crown of a session that opened others
     * through the API, went with decision 0020.)
     */
    icon?: 'role' | 'logo' | 'ai'
    /** with `icon: 'role'`: the session's role */
    workRole?: SessionWorkRole
    /** with `icon: 'logo'`: the template whose logo it is — a key of `templateLogos` */
    templateId?: string
    /**
     * A reply's thread (a fork opened with «Reply in thread», 1b965ad1). The Mac sidebar does not list
     * it, so the phone's List and Tree skip it too; the phone's search still finds it. Autocron's background
     * sessions (TerminalSession.hidden) carry it too, for the same reason, until a person opens one — and sessions the person hid (putAway).
     */
    thread?: true
    /** Hidden on the Mac by the person: with no row here, the List tab's badge does not count it. Its question still alerts. */
    putAway?: true
}

/** main → renderer: a phone ended a session (f683eafe r2) — the sidebar says so at its bottom */
export const PHONE_ENDED_SESSION_CHANNEL = 'phone-ended-session'
export interface PhoneEndedSession {
    sessionId: string
    name: string
    /** the paired device's name, else the Tailscale login it came in with */
    by: string
    /** it only left this Mac's list */
    runsOn?: true
}

/**
 * One row of the phone list's «Bots» group — the Mac sidebar's Bots section (decision 0027): its shown bots, by name,
 * the ones taken off the sidebar left out. A row is the bot's own session (`botOwnSession`), or none while it sleeps.
 */
export interface PhoneBot {
    /** the real name, which the routes take */
    name: string
    displayName?: string
    /** the picture's version: GET bots/<name>/picture?v=<version> */
    picture?: string
    /** its own session in its home; null: asleep — a tap opens it (POST bots/<name>/open, drive devices) */
    sessionId: string | null
    /** that session's state as the list's rows have it (absent while asleep) */
    state?: PhoneSessionState
    /** its checklist items waiting on the person (needs_you) */
    needsYou: number
    /** of those, the questions marked read: they do not count as waiting for a look */
    needsYouRead?: number
    /** its other open items: working, waiting, planned */
    todo: number
}

export interface PhoneRemoteBot extends PhoneBot {
    hostId: string
    hostName: string
    unavailable?: 'asleep' | 'not_shown' | 'offline'
}

/** One question a bot asked the person — the Mac Checklists tab's ask box (ItemAskBox), oldest first. */
export interface PhoneBotQuestion {
    checklistId: string
    checklistTitle: string
    itemId: string
    /** the item's 1-based place in its checklist («Item #n») */
    n: number
    /** the item's own words */
    text: string
    /** the question, masked like the chat's lines */
    question: string
    replies: string[]
    askedAt: number
    /** the answer is sent for this ask; a newer one is refused with 409 */
    askId?: string
    /** marked read: it waits for an answer, not for a look */
    read?: true
}

/** One item a bot has to do — the Mac list's «Up next», read only on the phone. */
export interface PhoneBotTodo {
    checklistId: string
    checklistTitle: string
    itemId: string
    n: number
    text: string
    state: ItemState
    wait: string | null
}

/** GET /api/phone/bots/<name>/questions */
export interface PhoneBotQuestionsResponse {
    questions: PhoneBotQuestion[]
    /** what it has to do, as the Mac's list orders it */
    upNext: PhoneBotTodo[]
    /** Answers given to it that it is not known to have. Absent: none. */
    sent?: PhoneSentAnswer[]
}

/** POST /api/phone/bots/<name>/open — the bot's session, opened in its home when it had none */
export interface PhoneBotOpenResponse {
    sessionId: string
    status: 'live' | 'resumed' | 'opened'
}

/** POST /api/phone/checklist-items/answer — answered; its bot hears of it in the background */
export interface PhoneBotAnswerResponse {
    status: 'answered'
}

/** POST /api/phone/checklist-items/read { checklistId, itemId, askId?, read } — the question is read, or unread again */
export interface PhoneBotReadResponse {
    status: 'marked'
}

/** POST /api/phone/end/<sessionId> — the session was closed on the Mac */
export interface PhoneEndResponse {
    status: 'ended'
}

/** POST /api/phone/rename/<sessionId> — the name the Mac kept (trimmed, at most 80 characters) */
export interface PhoneRenameResponse {
    name: string
}

/** POST /api/phone/pin/<sessionId> `{ pinned }` — whether the Mac keeps it at the top of All sessions now */
export interface PhonePinResponse {
    pinned: boolean
}

/** POST /api/phone/folder/<sessionId> `{ folderId }` — the session folder it is in now; null = No folder */
export interface PhoneMoveFolderResponse {
    sessionFolderId: string | null
}

/** GET /api/phone/memo/<sessionId> — the session's memo pad, first page first (84188aa0) */
export interface PhoneMemoResponse {
    /** always at least one; lines go through maskSecrets as every text leaving the Mac does */
    pages: string[]
    /**
     * One per page: true when masking hid a secret on it. The phone shows such a page read-only — what it
     * holds is not the Mac's text, and typing over it would replace the secret with the mask.
     */
    hidden: boolean[]
    /**
     * The stored pad as the Mac has it now (a keyed hash of the unmasked pages, decision 0009 amendment
     * 2026-12-02): a write names the version it was made on, and a pad that changed since is not overwritten.
     */
    revision: string
}

/** Bounds of one memo write (POST /api/phone/memo/<id>); past them the Mac answers 413 */
export const PHONE_MEMO_MAX_PAGES = 100
export const PHONE_MEMO_MAX_PAGE_CHARS = 100_000

/**
 * POST /api/phone/memo/<sessionId> `{ pages, revision }` (drive devices) — every page, first page first.
 * `saved`: what the Mac keeps now. `memo_changed` (409): the Mac's pad changed since `revision`; nothing
 * was written, and here is the pad as it is now. `hidden_text` (409): a line the Mac masked was changed —
 * its secret cannot be put back, so nothing was written.
 */
export type PhoneMemoWriteResult =
    | { status: 'saved'; revision: string }
    | ({ status: 'memo_changed'; message: string } & PhoneMemoResponse)
    | { status: 'hidden_text'; message: string }
    | { status: 'rejected'; reason: string; message: string }

/** One row of the phone's Related sheet: a session around the one asked about. */
export interface PhoneRelatedRow {
    id: string
    name: string
    workspaceName: string
    /** how the pair was recorded — `manual` is the Mac's «by hand» */
    kind: 'opened' | 'connected' | 'manual'
    /** the session's role (decision 0015) — the sheet's «Talk» tag reads it, as the Mac's list does */
    role?: SessionWorkRole
    /** steps in, as the Mac's Related list indents (RelationTree): below depth − 1, above farthest at 0 */
    indent: number
}

/**
 * GET /api/phone/related/<sessionId> — the sessions around one session, read-only: the Mac's Map tab
 * «Around <session> › List» (RelationTree) with its default Sort (Newest first), groups in its order —
 * Below, Above, Beside, Also related. Built in main with `sessionTreeFor` over the sessions the phone's
 * list sends (threads and background sessions left out), so every row is a session the phone can open.
 */
export interface PhoneRelatedResponse {
    /** the session asked about */
    name: string
    below: PhoneRelatedRow[]
    above: PhoneRelatedRow[]
    beside: PhoneRelatedRow[]
    also: PhoneRelatedRow[]
}

/**
 * GET /api/phone/sessions — the Mac sidebar's «All sessions» (List), top to bottom.
 * main orders it with the sidebar's own functions (`sessionsInSidebarOrder` →
 * `orderForAllSessions` → `groupBySessionFolder`), so the phone cannot drift from the Mac.
 */
export interface PhoneSessionsResponse {
    /** one list, in the Mac's order: each session folder's sessions, then the rest — pinned first, then recently viewed */
    sessions: PhoneSession[]
    /** the All sessions folders, in order — the phone marks where each one's sessions start */
    sessionFolders: Array<{ id: string; name: string }>
    /**
     * Every session folder the Mac has, in its order — empty ones too, which `sessionFolders` leaves out (no
     * heading to draw). The row ⋯ «Move to Folder» offers these (phone-gap-1202, decision 0009 amendment
     * 2026-12-03). Absent: an older Mac — no Move to Folder.
     */
    allSessionFolders?: Array<{ id: string; name: string }>
    /**
     * The Mac's All sessions Tree (7c4165af), made by the sidebar's own `sessionForestFor`: rows each
     * under its parent (`depth` 0 = a root), then the sessions in no tree. Absent while the Mac's
     * «Show Session Tree» is off — the phone then offers no Tree either.
     */
    tree?: { rows: Array<{ id: string; depth: number }>; unlinked: string[] }
    /**
     * The other Macs' sessions this Mac has only list rows for (decision 0030), read only on the phone too. `tree` holds
     * such a row's id where it hangs under a session of this Mac. Absent: no other Mac has any.
     */
    otherMacs?: PhoneOtherMac[]
    /**
     * Template id → logo (a 32×32 PNG data URL), once per template a listed session uses — not
     * once per row: the list is polled and a logo is a few KB. Absent when no row draws one.
     */
    templateLogos?: Record<string, string>
    /**
     * The Mac sidebar's Bots section, as rows above the list (decision 0009 amendment 2026-12-18). Absent: an older
     * Mac, or its «Show Bots» off.
     */
    bots?: PhoneBot[]
    leads?: Array<{ id: string; below: number }>
    remoteBots?: PhoneRemoteBot[]
    remoteBotsApiOff?: true
    remoteBotProblems?: Array<{ hostId: string; hostName: string; reason: 'offline' }>
    /** `PhoneMe.chatSettingsRev` as it is now: another value here means the page's copy of Settings › Chat is old. Absent: an older Mac. */
    chatSettingsRev?: string
    /** Unread requests in the Mac's bell and answers that never reached their bot. Absent: this Mac has no inbox route. */
    needs?: number
    /** The Mac's sessions belong to a login that has ended (shared/terminalHostLogin). */
    hostLoginEnded?: true
    /** This Mac answers `?work=1`. Absent: an older one, and the Work screen draws what the list itself says. */
    worksHere?: true
    /** with `?work=1` */
    work?: PhoneWork
}

export interface PhoneOtherMac {
    id: string
    name: string
    /** It answers neither on its daemon nor on its API: its rows are its last answer's. */
    unreachable: boolean
    /** One line under its name: when it last answered, else what a tap does or why it does nothing. */
    note: string
    /** Where its own phone page answers, when the Mac order has it switched on: a tap goes there. */
    url: string | null
    sessions: PhoneOtherSession[]
    /** Tree: its trees, sessions of this Mac that hang in them included. */
    tree: Array<{ id: string; depth: number }>
    /** List: the same without this Mac's sessions, which the list already has. */
    list: Array<{ id: string; depth: number }>
}

export interface PhoneOtherSession {
    id: string
    name: string
    state: 'waiting' | 'working' | 'exited' | 'starting' | 'idle'
    /** masked on its own Mac and again here */
    line: string
    workRole?: SessionWorkRole
}

/** One document in the Artifact Dock, as the extension's side panel lists it. */
export interface PhoneDockItem {
    /** opaque: the extension's own key holds the file's path, which stays on the Mac */
    key: string
    title: string
    /** the folder, shortened to `~` by the extension (or «Claude artifact») */
    sub: string
    at: number
    pinned: boolean
    /** the file was deleted: shown, not opened */
    missing: boolean
    kind: 'file' | 'link'
    /** links only, and only https on claude.ai / claude.site. A file's absolute path never reaches the phone. */
    url?: string
    /** the session that last opened it with `artifact-open` */
    session: { id: string; name: string } | null
    /** it names a session that has since closed */
    sessionGone?: true
}

/**
 * GET /api/phone/dock — the extension's list in its own order: the page draws it as it comes, with no sort of
 * its own, so it cannot drift from the side panel. A 404 `dock_not_installed` means no Dock on this Mac.
 */
export interface PhoneDockResponse {
    /** `chrome_off`: Chrome or the extension is not running · `outdated`: no answer, probably older than 0.7.0 · `error`: an unreadable answer */
    status: 'live' | 'chrome_off' | 'outdated' | 'error'
    /** when `open` and `closed` were read; the last list stays (in memory) when the status is not `live` */
    asOf: number | null
    open: PhoneDockItem[]
    closed: PhoneDockItem[]
}

/** POST /api/phone/pair — a code the Mac shows in Settings › Phone. */
export interface PhonePairRequest {
    code: string
    /** what the device calls itself in the Mac's device list */
    label: string
}

export type PhonePairResult =
    | { status: 'paired'; role: PhoneRole }
    | { status: 'rejected'; reason: 'wrong_code' | 'no_code' | 'disabled' }

/** POST /api/phone/push/subscribe — the browser's PushSubscription.toJSON(). */
export interface PhonePushSubscription {
    endpoint: string
    keys: { p256dh: string; auth: string }
}

/** What a Web Push carries; the service worker shows it and opens `url` on a tap. */
export interface PhonePushPayload {
    title: string
    body: string
    /** `/?session=<id>&view=chat` */
    url: string
    /** collapses repeats of the same session on the lock screen */
    tag: string
}

export type PhoneTestPushResult =
    | { status: 'sent'; devices: number }
    | { status: 'none'; message: string }
    | { status: 'failed'; message: string }

// ---------------------------------------------------------------------------
// Terminal WebSocket — /api/phone/terminal?session=<id>
//
// Invariant 6, as a renderer view attaches: the first message is the screen
// mirror's snapshot (with the size it was taken at), and only output that came
// after it follows. The phone draws at the Mac's size; it never asks for another.
// ---------------------------------------------------------------------------

export type PhoneTerminalServerMessage =
    /** history to draw first, at this size */
    | { type: 'snapshot'; data: string; cols: number; rows: number; role: PhoneRole; lineAck?: true; exited?: boolean; screenId?: string }
    /** live pty output, in order */
    | { type: 'output'; data: string }
    /** the Mac resized the pty (its window); the phone redraws at the new size */
    | { type: 'size'; cols: number; rows: number }
    | { type: 'exit' }
    /** a message the server refused; the connection stays open */
    | { type: 'error'; reason: 'view_only' | 'resize_not_allowed' | 'bad_message' | 'too_large' | 'input_refused'; message: string; lineId?: number }
    | { type: 'accepted'; lineId: number }

export type PhoneTerminalClientMessage =
    /** keys and text for the pty, as the terminal would send them */
    | { type: 'input'; data: string; elapsedMs?: number }
    /** The Mac sends Enter and acknowledges the completed line. */
    | { type: 'line'; data: string; lineId: number; elapsedMs?: number }

export const PHONE_INPUT_ACK_MS = 10_000
export const PHONE_ENTER_GAP_MS = 60

/** The longest single input message the server takes (a pasted paragraph is fine). */
export const PHONE_MAX_INPUT_LENGTH = 16_000

// ---------------------------------------------------------------------------
// Files — GET /api/phone/file?session=<id>&path=<absolute path> · /api/phone/file/raw (+ &download=1)
//
// A phone asks for a path its chat shows as a link, and the Mac judges it (decision 0010).
// ---------------------------------------------------------------------------

/** Larger text and pictures download instead of showing (the Mac's previews stop at the same sizes). */
export const PHONE_TEXT_PREVIEW_BYTES = 500_000
export const PHONE_IMAGE_PREVIEW_BYTES = 10_000_000
/** Larger files are refused: a phone on mobile data should not start one by accident. */
export const PHONE_MAX_DOWNLOAD_BYTES = 500 * 1024 * 1024

export type PhoneFileRefusal =
    | 'busy'
    | 'no_python'
    | 'unknown_cwd'
    | 'session_changed'
    | 'unreachable'
    | 'bad_path'
    /** the device was disconnected while this was being judged */
    | 'revoked'
    | 'view_only'
    /** `Sec-Fetch-Site` says another site asked */
    | 'cross_site'
    /** this session's chat shows no link to it */
    | 'not_mentioned'
    | 'outside_roots'
    | 'protected'
    /** the system said no (permissions, macOS privacy) */
    | 'unreadable'
    | 'unknown_session'
    | 'not_found'
    /** a folder, a FIFO, a device */
    | 'not_a_file'
    | 'too_large'

export type PhoneFileInfo = {
    status: 'ok'
    name: string
    size: number
    /** ISO 8601 */
    modifiedAt: string
    mime: string
    /** the bytes: this route's query, judged again from the first step */
    rawUrl: string
} & (
    | { kind: 'image' }
    /** the words with secrets hidden; `language` is the extension, a code fence's word */
    | { kind: 'text' | 'html'; content: string; maskedValues: number; language: string | null }
    | { kind: 'download'; why: 'type' | 'binary' | 'too_large_to_preview' }
)

export interface PhoneFileRefused {
    status: 'refused'
    reason: PhoneFileRefusal
    /** the one line the panel shows */
    message: string
}

// ---------------------------------------------------------------------------
// Documents — POST /api/phone/doc/open · GET /doc/<token>/<path>
//
// An HTML report opens in a sandboxed frame, and its comments reach a session only through the phone page's own
// sheet (decision 0011). The frame talks to the page and to nothing else.
// ---------------------------------------------------------------------------

/** Where a document and the files beside it are served: outside `/api/`, whose gate a sandboxed page's requests cannot pass. */
export const PHONE_DOC_PREFIX = '/doc/'
/** Both the frame's attribute and the response's header. Never `allow-same-origin`: the page's code would be the phone page's. */
export const PHONE_DOC_SANDBOX = 'allow-scripts allow-forms allow-modals'
/** A before-after review holds its pictures: the largest measured was 42.6 MB. */
export const PHONE_MAX_DOC_BYTES = 64 * 1024 * 1024
/** Below what `readJson` takes (256 KB) at three bytes a character: past that the send reads as an empty message. */
export const PHONE_MAX_COMMENT_CHARS = 50_000
/** What this phone keeps of one document's comments. It travels in the frame's address: 256 KB fits, 1 MB does not (measured). */
export const PHONE_MAX_DOC_STORE_BYTES = 256 * 1024

export type PhoneDocRefusal = PhoneFileRefusal | 'not_html'

/** The session a document's comments go to. */
export interface PhoneDocTarget {
    id: string
    name: string
    agent: ChatAgent
}

/** POST /api/phone/doc/open `{ session, path }` */
export interface PhoneDocOpened {
    status: 'ok'
    /** `/doc/<token>/<name>`: the frame's address */
    url: string
    /** the page's own `<title>`, or its file name */
    title: string
    /** the folder, `~` for home: what a comment names */
    displayRoot: string
    /** the document inside that folder */
    rel: string
    size: number
    /** ISO 8601 */
    modifiedAt: string
    /** the folder: this phone files a page's comments under this and the page's name, however the page was reached */
    storeKey: string
    /** null: the session has no agent. The sheet asks which one */
    target: PhoneDocTarget | null
    /** the file's bytes, for saving it (D1's raw route) */
    rawUrl: string
}

export interface PhoneDocRefused {
    status: 'refused'
    reason: PhoneDocRefusal
    message: string
}

/** What a document's frame tells the phone page, and all it can. The page sends nothing back. */
export type PhoneDocMessage =
    /**
     * A page loaded in the frame; `path` is inside the document's folder. `seeded`: it came with its kept comments. A page
     * reached by a link or a script comes without, and is loaded again with them; `hash` is its place on the page.
     */
    | { type: 'doc-ready'; title: string; path: string; seeded: boolean; hash: string }
    /** the page's storage changed */
    | { type: 'doc-store'; value: string }
    /** the page copied or saved its comments */
    | { type: 'doc-comment'; text: string; via: 'clipboard' | 'execCommand' | 'download' }
    /** a link to the web */
    | { type: 'doc-link'; url: string }
    /** a link to a file of the Mac, judged like any other */
    | { type: 'doc-open'; path: string }
    /** how many pictures, styles or scripts failed to load so far */
    | { type: 'doc-missing'; count: number }

/** Phone server routes, so the page and the server spell them the same. */
export const PHONE_API = {
    me: '/api/phone/me',
    pair: '/api/phone/pair',
    sessions: '/api/phone/sessions',
    dock: '/api/phone/dock',
    terminal: '/api/phone/terminal',
    pushSubscribe: '/api/phone/push/subscribe',
    pushUnsubscribe: '/api/phone/push/unsubscribe',
    pushTest: '/api/phone/push/test',
    /** `/api/phone/chat/<sessionId>/<action>` */
    chat: '/api/phone/chat',
    /** what a file is and how to draw it (`phoneFiles.ts`) */
    file: '/api/phone/file',
    /** GET: the characters besides `@` that open a plugin's Chat menu (decision 0016 amended 2026-12-23) */
    pluginTriggers: '/api/phone/plugin-triggers',
    /** a file's bytes */
    remoteFile: '/api/phone/remote-file',
    fileRaw: '/api/phone/file/raw',
    /** POST: a token for one document (`phoneDoc.ts`) */
    docOpen: '/api/phone/doc/open',
    /** POST: one HTTP request of the feedback widget, sent by main's FeedbackRelay */
    feedbackRelay: '/api/phone/feedback/relay',
    /** GET `?session=<id>`: the terminal a report is about, as the desktop widget gets it over IPC */
    feedbackTerminal: '/api/phone/feedback/terminal',
    /** GET: what the agents have used (3b4efdfc) — the app's own reading, and agent-swap's when it is installed */
    usage: '/api/phone/usage',
    /** GET `/api/phone/memo/<sessionId>`: the session's memo pages; POST `{ pages, revision }` writes them (drive devices) */
    memo: '/api/phone/memo',
    /** GET `/api/phone/related/<sessionId>`: the sessions around it, read-only (PhoneRelatedResponse) */
    related: '/api/phone/related',
    /** POST `/api/phone/rename/<sessionId>` `{ name }`: the sidebar name (drive devices) */
    rename: '/api/phone/rename',
    /** POST `/api/phone/end/<sessionId>`: close the session on the Mac (drive devices, f683eafe r2) */
    end: '/api/phone/end',
    /** POST `/api/phone/pin/<sessionId>` `{ pinned: boolean }`: Pin to Top / Unpin (drive devices) */
    pin: '/api/phone/pin',
    /** POST `/api/phone/folder/<sessionId>` `{ folderId: string | null }`: into a session folder, or out (drive devices) */
    folder: '/api/phone/folder',
    /** GET `/api/phone/bots/<name>/questions` · POST `/api/phone/bots/<name>/open` (drive devices) */
    bots: '/api/phone/bots',
    inbox: '/api/phone/inbox',
    /** POST: Done and Clear on the Work screen (drive devices) */
    workDone: '/api/phone/work/done',
    jobs: '/api/phone/jobs',
    /** GET: the starred messages · GET `/api/phone/stars/<id>`: the kept words of one. Nothing here is written */
    stars: '/api/phone/stars',
    /** POST `{ checklistId, itemId, askId?, text }`: answer a bot's question (drive devices) */
    botAnswer: '/api/phone/checklist-items/answer',
    /** POST `{ checklistId, itemId, askId?, read }`: a bot's question is read, or unread again (drive devices) */
    botRead: '/api/phone/checklist-items/read'
} as const

export type PhoneUsageResponse = import('./usageList').UsageList
