import { BrowserWindow, ipcMain } from 'electron'
import os from 'os'
import { join } from 'path'
import type { ConversationService } from '../ConversationService'
import { saveChatAttachment } from '../chatAttachments'
import { maskSecretLines, type MaskOptions } from '../maskSecrets'
import { personAtDesk } from '../atDesk'
import { phoneSessionState } from './phoneSessionState'
import { relatedForPhone } from './phoneRelated'
import { phoneFileNames, phoneSessionMentions } from './phoneMentions'
import type { TerminalEventLog } from '../TerminalEventLog'
import type { TerminalManager } from '../TerminalManager'
import type { TerminalMirror } from '../TerminalMirror'
import type { PhoneBot, PhoneBotAnswerResponse, PhoneBotOpenResponse, PhoneBotQuestion, PhoneBotReadResponse, PhoneBotTodo, PhoneRemoteBot, PhoneSession, PhoneSessionsResponse, PhoneSessionState, PhoneUsageResponse } from '../../shared/phone'
import type { AppConfig, Checklist, PhoneSettings, PhoneState, SessionFolder, SessionRelation, SessionScreenStatus, TerminalSession, TerminalTemplate, UserSettings, Workspace, WorkspaceFolder } from '../../shared/types'
import { visibleAiControl, botsShown, DEFAULT_PHONE, drawnState, hiddenBotNames } from '../../shared/types'
import { remoteBotKey, type RemoteBotHost } from '../../shared/remoteBots'
import { remoteHostAlias, remoteHostLabel, type RemoteConnectionState } from '../../shared/remoteSession'
import { chatAgentOf, DEFAULT_QUICK_REPLIES, keepQuickReplyColors, type ChatThread } from '../../shared/conversation'
// The sidebar's own ordering functions (pure, types only): the phone's list is the Mac's All
// sessions List exactly because it is computed by the same code, not a copy of it.
import { groupBySessionFolder, orderForAllSessions, type SessionEntry } from '../../renderer/src/utils/sessionNavigation'
import { unlistedSessionIds } from '../../renderer/src/utils/relatedSessions'
import { runsOnAfterEnd } from '../../renderer/src/utils/endSessionPrompt'
import { sidebarLeads } from '../../renderer/src/utils/sidebarLeads'
import { mergedForest } from '../../renderer/src/utils/otherMacs'
import type { HostReachView } from '../../shared/hostCatalog'
import { phoneOtherMacs } from './phoneOtherMacs'
import { botItems, botOwnSession, needsYouCount, needsYouRows, openItemCount, sidebarBots, unreadCount } from '../../renderer/src/utils/bots'
import { botSessionTitle, type BotProfile, type BotView } from '../../shared/bots'
import type { PluginMentionGroup } from '../../shared/plugins'
import { botItemSections, botItemsOf } from '../../shared/botItems'
import type { PhoneBotAnswered, PhoneRefusal } from './phoneApi'
import type { BotPictureBytes } from '../botProfile'
import { ENDED_SESSIONS_KEY, waitingEnds } from '../EndedSessions'
import { PhoneDevices } from './PhoneDevices'
import { dockHostFiles, dockLocation, PhoneDock } from './phoneDock'
import { phoneOwnerMac, phoneInbox, sentAnswers, type PhoneBell } from './phoneInboxRows'
import type { PhoneJobsDeps, PhoneJobsSource } from './phoneJobs'
import { drawnWorkspaces, phoneListed, type DrawnFrom } from './phoneListed'
import type { PhoneStarsDeps, PhoneStarsSource } from './phoneStars'
import { PhonePush } from './PhonePush'
import { PhoneServer, type PhoneServerDeps } from './PhoneServer'
import { PhoneWorkTurns } from './phoneWork'
import type { PhoneWork } from '../../shared/phoneWork'
import type { EndedTurn, TurnsChecked } from '../../shared/yourTurn'
import type { YourTurnStore } from '../YourTurnStore'
import { phoneTemplateLogo } from './templateLogos'
import { TailscaleStatus } from './tailscaleStatus'
import { currentMacDisplayName, macsForPhoneMe, resolvePhoneMacOrder, sanitizeSavedMacOrder } from './phoneMacOrder'
import { phoneQueueHooks } from './phoneQueue'
import type { PhoneFeedbackDeps } from './phoneFeedback'

/**
 * Builds the phone connection out of main's existing parts and registers its IPC
 * (Settings › Phone, the sidebar badge). Everything it needs already runs in main —
 * sessions, mirrors, ConversationService — this only opens a second door to them.
 */

export const PHONE_STATE_CHANNEL = 'phone-state-changed'

export interface PhoneSetupDeps {
    /** The chat settings with the quick replies this Mac uses (decision 0042). */
    quickReplyChat(): UserSettings['chat']
    remoteFiles?: PhoneServerDeps['remoteFiles']
    /** A remote session's connection (decision 0018): the phone's host tag shows it. */
    remoteState?: (sessionId: string) => RemoteConnectionState | undefined
    /** ApprovalAlerts tells the phone about this session's question itself */
    toldByApprovalAlerts(sessionId: string): boolean
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    store: { get(key: keyof AppConfig): any; set(key: 'settings', value: UserSettings): void }
    terminals: TerminalManager
    mirror: TerminalMirror
    eventLog: TerminalEventLog
    conversation: ConversationService
    usage(): Promise<PhoneUsageResponse>
    /** the Control API's rename: the sidebar follows at once. Returns the name kept, null for no such session */
    renameSession?(sessionId: string, name: string): string | null | Promise<string | null>
    /** the memo written from the phone (ControlApiService.setSessionMemo): false for no such session */
    writeMemo?(sessionId: string, pages: string[]): boolean
    /** the Control API's close (sidebar, store, relations, inbox follow): false for no such session */
    endSession?(sessionId: string, by: string): boolean
    endLoss?: PhoneServerDeps['endLoss']
    /** Pin to Top / Unpin (ControlApiService.setSessionPinned — the sidebar follows): false for no such session */
    pinSession?(sessionId: string, pinned: boolean): boolean
    /** the Control API's move into a session folder (by id) or out (`null`): the sidebar follows */
    moveSessionToFolder?(sessionId: string, folderId: string | null): 'moved' | 'unknown_session' | 'unknown_folder'
    /**
     * The Mac's reader of session states, the one that also feeds «Your turn»: the ones that are not idle now, and every
     * change for as long as it is followed, beginning with those.
     */
    screenStatus: { states(): SessionScreenStatus[]; agentsRun?(sessionId: string): boolean; follow(onChange: (changes: SessionScreenStatus[]) => void): () => void }
    /** The Mac's «Your turn» marks. Absent: no Work on the phone but the list */
    yourTurn?: Pick<YourTurnStore, 'list' | 'check'>
    broadcast(channel: string, payload: unknown): void
    mask: MaskOptions
    userDataDir: string
    /** out/renderer */
    staticDir: string
    /** recently viewed session ids, newest first (RecentSessions) — the All sessions order */
    recentSessions(): string[]
    /** A session another Mac runs here that is one of its bots, by the last list read. */
    isRemoteBot?(session: TerminalSession): boolean
    /** That bot, and the name it is shown by. */
    remoteBotOf?(session: TerminalSession): Pick<BotView, 'name' | 'displayName'> | undefined
    /** the Chat menu rows of this Mac's plugins and the characters that open them (PluginManager). Absent: none on the phone */
    plugins?: {
        mentions(sessionId: string, query: string, trigger: string, mask: (written: string) => string): Promise<PluginMentionGroup[]>
        triggers(): string[]
    }
    /** the Related sessions pairs (SessionRelations) — the phone's Tree is the sidebar's (7c4165af) */
    sessionRelations?(): SessionRelation[]
    /**
     * The chips under a reply (phone gap ③): `read` is the Mac's `chat-threads` answer, `subscribe` its 1-second
     * tick for one parent (returns the stop). Absent: the phone has no threads route and its socket says nothing of them.
     */
    chatThreads?: { read(sessionId: string): ChatThread[]; subscribe(sessionId: string, onChange: () => void): () => void }
    /** sessions orchestrating through the Control API — the Mac row's crown (59886f9c) */
    /** the ids in the order the sidebar draws sessions, as the renderer last reported it (null before it has) */
    sidebarSessionOrder(): string[] | null
    /**
     * The Mac's bots (decision 0027) for the list's Bots group, a bot's questions, a wake and an answer (decision 0009
     * amendment 2026-12-18). Absent: no Bots group and no bot routes.
     */
    bots?: PhoneBotsDeps
    remoteBots?(): RemoteBotHost[]
    /** see PhoneApiDeps.personWrites */
    personWrites?(sessionId: string): void
    /** the Mac's bell. Absent: no inbox on the phone */
    inbox?: PhoneBell
    jobs?: PhoneJobsSource
    stars?: PhoneStarsSource
    hostLoginEnded?(): boolean
    /** The other Macs as the sidebar shows them (decision 0030); called while a phone looks. Absent: none on the phone. */
    otherMacs?(): HostReachView[]
    /** the feedback widget on the phone page: main's relay and terminal context (phoneFeedback.ts) */
    feedback?: PhoneFeedbackDeps
}

export interface PhoneBotsDeps {
    /** the bots and their homes (BotService.homes — no memory read: the list polls) */
    homes(): Array<Pick<BotView, 'name' | 'home' | 'homeWorkspacePaths' | keyof BotProfile>>
    /** a bot's picture, when it has one that can be drawn */
    picture?(name: string): BotPictureBytes | null
    /** every checklist, as the header keeps them */
    checklists(): Checklist[]
    /** the Mac row's press: BotService.open — the bot's own session, opened in its home when it has none */
    open(name: string): Promise<PhoneBotOpenResponse | PhoneRefusal>
    /** the Checklists tab's answer (ControlApiService.answerChecklistItem), then the bot told of it */
    answer(input: { checklistId: string; itemId: string; askId?: string; text: string }): PhoneBotAnswerResponse | PhoneRefusal
    /** the Mac's «Mark as read» on a question (ControlApiService.markChecklistQuestionRead) */
    markRead?(input: { checklistId: string; itemId: string; askId?: string; read: boolean }): PhoneBotReadResponse | PhoneRefusal
}

const NOT_LISTED: TurnsChecked = { status: 'refused', reason: 'not_listed', message: 'Not checked off: the session is no longer in this phone’s list.' }
const NOT_A_BOT_QUESTION: PhoneRefusal = { refused: { status: 404, code: 'not_a_bot_question', message: 'No bot on the phone asked this — read the questions again.' } }
const UNKNOWN_BOT = (name: string): PhoneRefusal => ({ refused: { status: 404, code: 'unknown_bot', message: `No bot ${name} on the phone.` } })

export interface PhoneSetup {
    server: PhoneServer
    /** apply the saved setting at startup */
    start(): Promise<void>
    /** Where a phone opens this Mac's page, '' while Phone is off or Tailscale is not known. */
    ownUrl(): string
    /** a session was deleted */
    forgetSession(sessionId: string): void
}

function phoneRemoteBots(hosts: RemoteBotHost[], hidden: string[], ordered: SessionEntry[], sessions: PhoneSession[]): Pick<PhoneSessionsResponse, 'remoteBots' | 'remoteBotsApiOff' | 'remoteBotProblems'> {
    if (hosts.some(host => host.apiOff)) return { remoteBotsApiOff: true }
    const remoteBots: PhoneRemoteBot[] = []
    const remoteBotProblems: NonNullable<PhoneSessionsResponse['remoteBotProblems']> = []
    const shown = new Map<string, { host: string; row: PhoneSession }>()
    ordered.forEach(({ session }, index) => {
        const row = sessions[index]
        if (session.remote?.hostOwned && row.agent && !row.thread && !row.putAway) shown.set(session.id, { host: session.remote.host, row })
    })
    for (const host of hosts) {
        const { hostId, hostName } = host
        if (host.problem && !host.bots.length) remoteBotProblems.push({ hostId, hostName, reason: 'offline' })
        for (const bot of host.bots) {
            if (hidden.includes(remoteBotKey(hostId, bot.name))) continue
            const { name, displayName, needsYou, needsYouRead, sessionId } = bot
            const item = { hostId, hostName, name, ...(displayName ? { displayName } : {}), needsYou, ...(needsYouRead ? { needsYouRead } : {}), todo: Math.max(0, bot.openItems - needsYou) }
            const match = sessionId ? shown.get(sessionId) : undefined
            const row = match?.host === host.host ? match.row : undefined
            if (host.problem || row?.hostState === 'waiting' || row?.hostState === 'failing') {
                remoteBots.push({ ...item, sessionId: null, unavailable: 'offline' })
            } else if (row) {
                remoteBots.push({ ...item, sessionId: row.id, state: drawnState(row.state, row.agentsRun) })
            } else {
                remoteBots.push({ ...item, sessionId: null, unavailable: sessionId ? 'not_shown' : 'asleep' })
            }
        }
    }
    return {
        ...(remoteBots.length ? { remoteBots } : {}),
        ...(remoteBotProblems.length ? { remoteBotProblems } : {})
    }
}

/** The sidebar's Tree (Sidebar/index.tsx sessionForest), by the same function over the same entries: its order with pinned first and no recently viewed order, so a look never moves a row. */
const sidebarForest = (relations: SessionRelation[], drawn: SessionEntry[], threads: ReadonlySet<string>, hosts: HostReachView[]) =>
    mergedForest(relations, orderForAllSessions(drawn.filter((entry) => !threads.has(entry.session.id)), []), hosts)

const treeOf = (forest: ReturnType<typeof sidebarForest>): NonNullable<PhoneSessionsResponse['tree']> => ({
    rows: forest.rows.map(({ id, depth }) => ({ id, depth })),
    unlinked: forest.unlinked.map(({ id }) => id)
})

export function setupPhone(deps: PhoneSetupDeps): PhoneSetup {
    const dir = join(deps.userDataDir, 'phone')
    const devices = new PhoneDevices(join(dir, 'devices.json'))
    const tailscale = new TailscaleStatus()

    const workspaces = (): Workspace[] => (deps.store.get('workspaces') as Workspace[] | undefined) ?? []
    const findSession = (id: string): { name: string; agent: boolean; host?: string } | null => {
        for (const workspace of workspaces()) {
            const session = workspace.sessions?.find((s) => s.id === id)
            if (session) return { name: session.name, agent: chatAgentOf(session.cliToolName) !== null || Boolean(session.remote?.conversation), host: session.remote?.host }
        }
        return null
    }
    const maskLine = (text: string): string => maskSecretLines([text], deps.mask).lines[0] ?? ''

    const push = new PhonePush({
        keysFile: join(dir, 'vapid.json'),
        subscriptionsFile: join(dir, 'push.json'),
        macInUse: () => {
            const override = process.env.CLIMANGER_TEST_USERDATA ? (globalThis as { __phoneMacInUse?: boolean }).__phoneMacInUse : undefined
            if (override !== undefined) return override
            const front = BrowserWindow.getAllWindows().some((w) => !w.isDestroyed() && w.isVisible() && !w.isMinimized() && w.isFocused())
            // the idle rule is the one "Finished — not viewed yet" uses (main/atDesk.ts)
            return front && personAtDesk()
        },
        session: findSession,
        hasCountdown: deps.toldByApprovalAlerts
    })

    let server: PhoneServer
    let unfollow: (() => void) | null = null

    // The sessions the sidebar draws, in its order (sessionsInSidebarOrder, or the renderer's own when it reported one)
    const drawnSessions = (all: Workspace[], settings: UserSettings | undefined, folders: WorkspaceFolder[]): SessionEntry[] => {
        const loadOrder = drawnWorkspaces({ workspaces: all, settings, folders }).flatMap((workspace) => (workspace.sessions ?? []).map((session) => ({ workspace, session })))
        const reported = deps.sidebarSessionOrder()
        if (!reported) return loadOrder
        // The renderer's order wins (a workspace drag lives only there). Names, pins and folders are
        // read fresh from the store; a session it has not reported yet follows in load order.
        // Only the order is its: what it reported before a workspace was hidden is not drawn any more.
        const byId = new Map(loadOrder.map((entry) => [entry.session.id, entry] as const))
        const listed = reported.map((id) => byId.get(id)).filter((entry): entry is SessionEntry => entry !== undefined)
        const seen = new Set(listed.map((entry) => entry.session.id))
        return [...listed, ...loadOrder.filter((entry) => !seen.has(entry.session.id))]
    }

    const shownBots = (settings = deps.store.get('settings') as UserSettings | undefined, homes = deps.bots?.homes() ?? []) =>
        botsShown(settings) ? sidebarBots(homes, hiddenBotNames(settings)) : []
    /** The bot a session is, this Mac's or another's, as the rows name it. */
    const botOfSession = (homes: ReturnType<PhoneBotsDeps['homes']>) => (session: TerminalSession) =>
        (session.bot ? homes.find((bot) => bot.name === session.bot) : undefined) ?? deps.remoteBotOf?.(session)
    const shownBotNames = (): string[] => shownBots().map((bot) => bot.name)
    const phoneMacs = (saved = deps.store.get('settings') as UserSettings | undefined) =>
        resolvePhoneMacOrder((saved?.phone ?? DEFAULT_PHONE).macOrder, { self: tailscale.peek()?.selfMac ?? null, peers: tailscale.peek()?.peers ?? [] })

    const listSessions = (remoteBots = false): PhoneSessionsResponse => {
        const dots = new Map(deps.screenStatus.states().map((c) => [c.sessionId, c]))
        const settings = deps.store.get('settings') as UserSettings | undefined
        const folders = (deps.store.get('folders') as WorkspaceFolder[] | undefined) ?? []
        const sessionFolders = (deps.store.get('sessionFolders') as SessionFolder[] | undefined) ?? []
        // The sidebar's All sessions (List), top to bottom, by the sidebar's own steps: the order it
        // draws sessions in (sessionsInSidebarOrder) → pinned first, then recently viewed
        // (orderForAllSessions) → session folders first (groupBySessionFolder).
        const all = workspaces()
        const drawn = drawnSessions(all, settings, folders)
        // Reply threads are sent flagged, not as rows (1b965ad1 — as the Mac sidebar): the phone's
        // search finds them, its List and Tree skip them, and the tree is built without them.
        const relations = deps.sessionRelations?.() ?? []
        // Autocron's background sessions (TerminalSession.hidden) are sent the same way, until a person opens one.
        const threads = unlistedSessionIds(relations, all)
        const entries = orderForAllSessions(drawn, deps.recentSessions())
        const grouped = groupBySessionFolder(entries, sessionFolders)
        const ordered = [...grouped.folders.flatMap((group) => group.rows), ...grouped.unfiled]
        // The Mac row's icon slot (SessionItem roleIcon): its role, else the template's logo, else the AI robot.
        const logoOf = new Map(
            ((deps.store.get('customTemplates') as TerminalTemplate[] | undefined) ?? []).flatMap((template) => {
                const logo = phoneTemplateLogo(template.logo)
                return logo ? [[template.id, logo] as const] : []
            })
        )
        const templateLogos: Record<string, string> = {}
        const homes = deps.bots?.homes() ?? []
        const botOf = botOfSession(homes)
        const sessions = ordered.map(({ workspace, session }): PhoneSession => {
            const dot = dots.get(session.id)
            const state: PhoneSessionState = phoneSessionState(deps.terminals.hasTerminal(session.id), deps.mirror.hasExited(session.id), dot)
            // a remote session's agent is the conversation found on its host (0018 ②)
            const agent = chatAgentOf(session.cliToolName) ?? session.remote?.conversation?.agent ?? null
            const hostState = session.remote ? deps.remoteState?.(session.id) : undefined
            const folderId = session.sessionFolderId && sessionFolders.some((f) => f.id === session.sessionFolderId) ? session.sessionFolderId : undefined
            const logo = session.templateId ? logoOf.get(session.templateId) : undefined
            let icon: PhoneSession['icon']
            if (session.role) icon = 'role'
            else if (logo && session.templateId) {
                icon = 'logo'
                templateLogos[session.templateId] = logo
            } else if (visibleAiControl(session)) icon = 'ai'
            const isTmuxOutOfReach = session.remote?.tmux !== undefined && (state === 'exited' || hostState !== 'connected')
            const runsOn = isTmuxOutOfReach ? null : runsOnAfterEnd(session)
            const bot = botOf(session)
            const picture = session.bot ? homes.find((home) => home.name === session.bot)?.picture : undefined
            return {
                id: session.id,
                name: botSessionTitle(session.name, bot),
                ...(bot ? { bot: { name: bot.name, ...(picture ? { picture } : {}) } } : {}),
                workspaceId: workspace.id,
                workspaceName: workspace.name,
                agent,
                state,
                ...(deps.screenStatus.agentsRun?.(session.id) ? { agentsRun: true as const } : {}),
                ...((state === 'idle' || state === 'done') && dot?.noReply ? { noReply: true } : {}),
                ...(state === 'waiting' && dot?.question ? { question: maskLine(dot.question) } : {}),
                ...(state === 'error' && dot?.error ? { error: maskLine(dot.error) } : {}),
                ...(state === 'working' && dot?.retry ? { retry: maskLine(dot.retry) } : {}),
                ...(folderId ? { sessionFolderId: folderId } : {}),
                ...(session.remote ? { host: remoteHostLabel(session.remote.host), hostAlias: remoteHostAlias(session.remote.host), ...(hostState ? { hostState } : {}) } : {}),
                ...(session.remote?.hostOwned ? { hostOwned: true as const } : {}),
                ...(runsOn ? { runsOn: maskLine(runsOn) } : {}),
                ...(session.isPinned ? { pinned: true } : {}),
                ...(session.tags?.length ? { tags: session.tags.map(maskLine) } : {}),
                ...(filledMemoPages(session) > 0 ? { memoPages: filledMemoPages(session) } : {}),
                ...(icon ? { icon } : {}),
                ...(icon === 'logo' ? { templateId: session.templateId } : {}),
                ...(icon === 'role' && session.role ? { workRole: session.role } : {}),
                ...(threads.has(session.id) ? { thread: true as const } : {}),
                ...(session.putAway ? { putAway: true as const } : {})
            }
        })
        const showsTree = settings?.showSessionTree !== false
        const hosts = deps.otherMacs?.() ?? []
        const forest = sidebarForest(relations, drawn, threads, hosts)
        const otherMacs = phoneOtherMacs({ hosts, forest, macs: phoneMacs(settings), maskLine })
        const leads = deps.bots && botsShown(settings) && drawn.some(({ session }) => session.role === 'lead' && !session.bot)
            ? sidebarLeads(drawn, threads, forest, session => !!deps.remoteBotOf?.(session)).map(({ session, below }) => ({ id: session.id, below }))
            : []
        let bots: PhoneBot[] | undefined
        let undelivered = 0
        if (deps.bots && botsShown(settings)) {
            const checklists = deps.bots.checklists()
            const items = botItems(checklists)
            const shownHere = shownBots(settings, homes)
            undelivered = sentAnswers(checklists, () => shownHere.map((bot) => bot.name)).filter((row) => row.state === 'undelivered').length
            bots = shownHere.map((bot): PhoneBot => {
                const needsYou = needsYouCount(items, bot.name)
                const needsYouRead = needsYou - unreadCount(items, bot.name)
                const shown = { name: bot.name, ...(bot.displayName ? { displayName: bot.displayName } : {}), ...(bot.picture ? { picture: bot.picture } : {}), ...(needsYouRead ? { needsYouRead } : {}) }
                const own = botOwnSession(bot, all)
                const todo = openItemCount(items, bot.name) - needsYou
                if (!own) return { ...shown, sessionId: null, needsYou, todo }
                const state = phoneSessionState(deps.terminals.hasTerminal(own.session.id), deps.mirror.hasExited(own.session.id), dots.get(own.session.id))
                return { ...shown, sessionId: own.session.id, state: drawnState(state, deps.screenStatus.agentsRun?.(own.session.id)), needsYou, todo }
            })
        }
        return {
            sessions,
            ...(leads.length ? { leads } : {}),
            ...(bots && bots.length > 0 ? { bots } : {}),
            ...(remoteBots && botsShown(settings) && deps.remoteBots ? phoneRemoteBots(deps.remoteBots(), hiddenBotNames(settings), ordered, sessions) : {}),
            ...(Object.keys(templateLogos).length > 0 ? { templateLogos } : {}),
            sessionFolders: grouped.folders
                .filter((group) => group.rows.some(({ session }) => !threads.has(session.id)))
                .map(({ folder }) => ({ id: folder.id, name: folder.name })),
            // every folder, empty ones too: where «Move to Folder» may send a row (decision 0009 amendment 2026-12-03)
            ...(deps.moveSessionToFolder ? { allSessionFolders: sessionFolders.map((folder) => ({ id: folder.id, name: folder.name })) } : {}),
            ...(showsTree ? { tree: treeOf(forest) } : {}),
            ...(otherMacs.length > 0 ? { otherMacs } : {}),
            ...(deps.hostLoginEnded?.() ? { hostLoginEnded: true as const } : {}),
            ...(deps.inbox ? { needs: deps.inbox.unread() + undelivered } : {})
        }
    }
    const sessionTree = (): NonNullable<PhoneSessionsResponse['tree']> => {
        const all = workspaces()
        const relations = deps.sessionRelations?.() ?? []
        const drawn = drawnSessions(all, deps.store.get('settings') as UserSettings | undefined, (deps.store.get('folders') as WorkspaceFolder[] | undefined) ?? [])
        return treeOf(sidebarForest(relations, drawn, unlistedSessionIds(relations, all), deps.otherMacs?.() ?? []))
    }
    const workTurns = deps.yourTurn && new PhoneWorkTurns({
        marks: () => deps.yourTurn!.list(),
        requests: () => deps.inbox?.rows() ?? [],
        lastOutputAt: (id) => deps.mirror.lastOutputAt(id),
        read: (id, turns) => deps.conversation.getConversation(id, turns, { work: true }),
        maskLines: (lines) => maskSecretLines(lines, { ...deps.mask, joinLines: false }).lines,
        target: (id) => deps.conversation.draftTargetOf(id),
        chatVisibility: () => {
            const { messageVisibility, hideRules, otherSessionMessages } = (deps.store.get('settings') as UserSettings | undefined)?.chat ?? {}
            return { messageVisibility, hideRules, otherSessionMessages }
        }
    })
    const drawnFrom = (): DrawnFrom => ({
        workspaces: workspaces(),
        settings: deps.store.get('settings') as UserSettings | undefined,
        folders: (deps.store.get('folders') as WorkspaceFolder[] | undefined) ?? []
    })
    /** The sessions a phone may read and answer about as rows (phoneListed.ts). */
    const listedSessions = (from = drawnFrom()): SessionEntry[] => phoneListed(from, deps.sessionRelations?.() ?? [])
    const finishTurns = (turns: EndedTurn[]): TurnsChecked => {
        const listed = new Set(listedSessions().map(({ session }) => session.id))
        const here = turns.filter(({ id }) => listed.has(id))
        const result: TurnsChecked = here.length > 0 ? deps.yourTurn!.check(here) : { status: 'done' }
        return result.status === 'done' && here.length < turns.length ? NOT_LISTED : result
    }
    const readWork = (list: PhoneSessionsResponse): PhoneWork => {
        const from = drawnFrom()
        const { settings } = from
        const listed = listedSessions(from).map(({ session }) => session)
        const hidden = hiddenBotNames(settings)
        const otherBots = botsShown(settings)
            ? listed.filter((session) => {
                const bot = session.remote?.hostOwned ? deps.remoteBotOf?.(session) : undefined
                return bot !== undefined && !(session.remote?.hostId && hidden.includes(remoteBotKey(session.remote.hostId, bot.name)))
            }).map((session) => session.id)
            : []
        const copies = new Map(listed.map(session => [session.id, session.remote?.conversation]))
        const turns = workTurns!.read(list, new Set(copies.keys()), id => {
            const conversation = copies.get(id)
            return { conversationId: conversation?.id, version: conversation ? deps.conversation.workCopyVersion(id, conversation.id) : '' }
        })
        return { ...turns, otherBots, ...(list.tree ? {} : { tree: sessionTree() }) }
    }
    const sessionExists = (id: string): boolean => findSession(id) !== null
    const openBot = async (name: string): Promise<PhoneBotOpenResponse | PhoneRefusal> =>
        deps.bots && shownBotNames().includes(name) ? deps.bots.open(name) : UNKNOWN_BOT(name)
    /** The item, when it is one of a bot the phone shows. */
    const shownBotItem = ({ checklistId, itemId }: { checklistId: string; itemId: string }): { bot: string; n: number } | null => {
        const checklist = deps.bots?.checklists().find((entry) => entry.id === checklistId)
        const index = checklist?.items.findIndex((entry) => entry.id === itemId) ?? -1
        const assignee = index >= 0 ? checklist!.items[index].assignee : undefined
        return assignee?.kind === 'bot' && shownBotNames().includes(assignee.name) ? { bot: assignee.name, n: index + 1 } : null
    }
    const markBotQuestionRead = (input: { checklistId: string; itemId: string; askId?: string; read: boolean }): PhoneBotReadResponse | PhoneRefusal =>
        (shownBotItem(input) && deps.bots?.markRead?.(input)) || NOT_A_BOT_QUESTION
    const answerBotItem = (input: { checklistId: string; itemId: string; askId?: string; text: string }): PhoneBotAnswered | PhoneRefusal => {
        const item = shownBotItem(input)
        if (!deps.bots || !item) return NOT_A_BOT_QUESTION
        const answered = deps.bots.answer(input)
        if ('refused' in answered) return answered
        const own = deps.bots.homes().find((bot) => bot.name === item.bot)
        const session = own ? botOwnSession(own, workspaces()) : null
        return { ...answered, ...item, sessionId: session?.session.id ?? null }
    }
    const inbox = deps.inbox && phoneInbox({
        bell: deps.inbox,
        sessionNames: () => {
            const botOf = botOfSession(deps.bots?.homes() ?? [])
            return new Map(workspaces().flatMap((workspace) => (workspace.sessions ?? []).map((session) => [session.id, botSessionTitle(session.name, botOf(session))] as const)))
        },
        hosts: () => deps.otherMacs?.() ?? [],
        macs: phoneMacs,
        checklists: () => deps.bots?.checklists() ?? [],
        botNames: shownBotNames,
        answer: answerBotItem
    })
    const jobs: PhoneJobsDeps | undefined = deps.jobs && {
        ...deps.jobs,
        around: () => {
            const settings = deps.store.get('settings') as UserSettings | undefined
            const all = workspaces()
            const drawn = drawnSessions(all, settings, (deps.store.get('folders') as WorkspaceFolder[] | undefined) ?? [])
            let hosts: HostReachView[] | undefined
            return {
                listed: new Set(drawn.map((entry) => entry.session.id)),
                stored: new Set(all.flatMap((workspace) => (workspace.sessions ?? []).map((session) => session.id))),
                macOf: (owner) => phoneOwnerMac(owner, (hosts ??= deps.otherMacs?.() ?? []), phoneMacs(settings))
            }
        }
    }
    const stars: PhoneStarsDeps | undefined = deps.stars && {
        ...deps.stars,
        around: () => {
            const from = drawnFrom()
            const botOf = botOfSession(deps.bots?.homes() ?? [])
            return {
                stored: [...from.workspaces.flatMap((workspace) => workspace.sessions ?? []), ...waitingEnds(deps.store.get(ENDED_SESSIONS_KEY as keyof AppConfig)).map(({ session }) => session)],
                listed: new Map(listedSessions(from).map(({ workspace, session }) => [session.id, { sessionName: botSessionTitle(session.name, botOf(session)), workspaceName: workspace.name }])),
                workspaces: new Set(drawnWorkspaces(from).map((workspace) => workspace.id))
            }
        }
    }
    const botSentAnswers = (name: string) => sentAnswers(deps.bots?.checklists() ?? [], shownBotNames).filter((row) => row.bot === name)
    const botPicture = (name: string): BotPictureBytes | null => (shownBotNames().includes(name) ? deps.bots?.picture?.(name) ?? null : null)

    const botQuestions = (name: string): PhoneBotQuestion[] | null => {
        if (!deps.bots || !shownBotNames().includes(name)) return null
        const checklists = deps.bots.checklists()
        const asks = new Map<string, Checklist['items'][number]['ask']>(checklists.flatMap((checklist) => checklist.items.map((item) => [`${checklist.id}:${item.id}`, item.ask] as const)))
        return needsYouRows(checklists)
            .filter((row) => row.bot === name)
            .map((row) => ({
                checklistId: row.checklistId,
                checklistTitle: row.checklistTitle,
                itemId: row.itemId,
                n: row.n,
                text: row.text,
                question: asks.get(row.key)?.text ?? row.question,
                replies: row.replies,
                askedAt: row.askedAt,
                ...(row.askId ? { askId: row.askId } : {}),
                ...(row.read ? { read: true as const } : {})
            }))
    }
    const botUpNext = (name: string): PhoneBotTodo[] | null => {
        if (!deps.bots || !shownBotNames().includes(name)) return null
        return botItemSections(botItemsOf(deps.bots.checklists(), name)).upNext
            .map(({ checklistId, checklistTitle, itemId, n, text, state, wait }) => ({ checklistId, checklistTitle, itemId, n, text, state, wait }))
    }
    // the store keeps page 1 in `memo` and the rest in `memoPages` (SessionMemo · memoPagesOf)
    const readMemo = (id: string): string[] | null => {
        for (const workspace of workspaces()) {
            const session = workspace.sessions?.find((s) => s.id === id)
            if (session) return [session.memo ?? '', ...(session.memoPages ?? [])]
        }
        return null
    }
    // the Related sheet (phoneRelated.ts): over the sessions the list sends as rows, so each one opens on the phone
    const readRelated = (id: string) => {
        const all = workspaces()
        const settings = deps.store.get('settings') as UserSettings | undefined
        const folders = (deps.store.get('folders') as WorkspaceFolder[] | undefined) ?? []
        const relations = deps.sessionRelations?.() ?? []
        const unlisted = unlistedSessionIds(relations, all)
        const listed = drawnSessions(all, settings, folders).filter((entry) => !unlisted.has(entry.session.id))
        const botOf = botOfSession(deps.bots?.homes() ?? [])
        const titled = (session: TerminalSession): TerminalSession => ({ ...session, name: botSessionTitle(session.name, botOf(session)) })
        return relatedForPhone(
            relations,
            listed.map((entry) => ({ ...entry, session: titled(entry.session) })),
            all.map((workspace) => ({ ...workspace, sessions: (workspace.sessions ?? []).map(titled) })),
            id,
            deps.otherMacs?.()
        )
    }
    // the Chat box's `@` menu (phoneMentions.ts): the Mac's «Sessions» group from the stored values, and file names
    // under the session's folder — the folder ConversationService gives the session (its cwd, else its workspace's)
    const sessionMentions = (id: string, query: string) =>
        phoneSessionMentions({ workspaces: workspaces(), relations: deps.sessionRelations?.() ?? [], recentSessions: deps.recentSessions(), sessionId: id, query, isRemoteBot: deps.isRemoteBot })
    const sessionFileNames = async (id: string, query: string): Promise<string[]> => {
        for (const workspace of workspaces()) {
            const session = workspace.sessions?.find((s) => s.id === id)
            // a remote session's files are on its host (0018): this Mac's names would point its agent at nothing.
            // The Chat's remoteTransport hides them too, but only once the first snapshot has said «remote» (review)
            if (session?.remote) return []
            if (session) return phoneFileNames({ root: session.cwd || workspace.path, query, home: os.homedir(), protectedPlaces: [deps.userDataDir] })
        }
        return []
    }
    const filledMemoPages = (session: { memo?: string; memoPages?: string[] }): number =>
        [session.memo ?? '', ...(session.memoPages ?? [])].filter((page) => page.trim() !== '').length

    const broadcastState = (): void => deps.broadcast(PHONE_STATE_CHANNEL, server.state())
    let stateTimer: NodeJS.Timeout | null = null
    // a burst of changes (a page loading its chunks) is one message
    const onStateChange = (): void => {
        if (stateTimer) return
        stateTimer = setTimeout(() => {
            stateTimer = null
            broadcastState()
        }, 100)
    }

    // Tests count refused resize messages from main.
    const testCounters = process.env.CLIMANGER_TEST_USERDATA ? ((globalThis as { __phoneResizeRefused?: number }).__phoneResizeRefused = 0, true) : false

    const dock = new PhoneDock({
        ...dockLocation(process.env, process.platform, os.homedir()),
        hostFiles: dockHostFiles(os.homedir()),
        sessionName: (id) => findSession(id)?.name ?? null,
        maskLine
    })

    const queueHooks = phoneQueueHooks(deps.conversation)
    server = new PhoneServer({
        remoteFiles: deps.remoteFiles,
        devices,
        push,
        tailscale,
        staticDir: deps.staticDir,
        onStateChange,
        statusPoller: {
            start: () => {
                unfollow ??= deps.screenStatus.follow((changes) => {
                    if (changes.length > 0) server.statusChanged(changes)
                })
            },
            stop: () => {
                unfollow?.()
                unfollow = null
            }
        },
        listSessions,
        sessionExists,
        usage: deps.usage,
        readMemo,
        readRelated,
        sessionMentions,
        sessionFileNames,
        ...(deps.plugins ? { pluginMentions: deps.plugins.mentions, pluginTriggers: deps.plugins.triggers } : {}),
        ...(deps.renameSession ? { renameSession: deps.renameSession } : {}),
        ...(deps.writeMemo ? { writeMemo: deps.writeMemo } : {}),
        ...(deps.endSession ? { endSession: deps.endSession, endLoss: deps.endLoss } : {}),
        ...(deps.pinSession ? { pinSession: deps.pinSession } : {}),
        ...(deps.moveSessionToFolder ? { moveSessionToFolder: deps.moveSessionToFolder } : {}),
        ...(deps.bots ? { botQuestions, botUpNext, botSentAnswers, openBot, answerBotItem, markBotQuestionRead, botPicture } : {}),
        ...(deps.personWrites ? { personWrites: deps.personWrites } : {}),
        ...(inbox ? { inbox } : {}),
        ...(jobs ? { jobs } : {}),
        ...(stars ? { stars } : {}),
        ...(workTurns ? { work: readWork, finishTurns } : {}),
        dock,
        conversation: deps.conversation,
        saveAttachment: (id, name, bytes) => {
            const host = findSession(id)?.host
            return host
                ? { status: 'rejected', reason: 'unreadable', message: `Attachments are saved on this Mac, where the agent on ${remoteHostLabel(host)} cannot read them.` }
                : saveChatAttachment(join(os.tmpdir(), 'climanager-chat'), name, bytes)
        },
        maskLine,
        // a memo page is masked whole, as a file is (0010): a private key's body goes with its BEGIN line
        maskLines: (lines: string[]) => maskSecretLines(lines, { ...deps.mask, joinLines: false }).lines,
        recordPhoneInput: (sessionId, detail) => deps.eventLog.record(sessionId, 'phone-input', detail),
        terminals: deps.terminals,
        files: {
            home: os.homedir(),
            // the paired devices and the app's settings live here, whatever the folder is called
            protectedPlaces: [deps.userDataDir],
            maskLines: (lines) => maskSecretLines(lines, { ...deps.mask, joinLines: false }),
            record: (sessionId, detail) => deps.eventLog.record(sessionId, 'phone-file', detail)
        },
        ...(deps.feedback ? { feedback: deps.feedback } : {}),
        quickReplies: () => {
            const chat = deps.quickReplyChat()
            return (chat?.quickReplies ?? DEFAULT_QUICK_REPLIES).filter((reply) => reply.trim())
        },
        quickReplyColors: () => {
            const chat = deps.quickReplyChat()
            return keepQuickReplyColors(chat?.quickReplyColors, (chat?.quickReplies ?? DEFAULT_QUICK_REPLIES).filter((reply) => reply.trim()))
        },
        quickRepliesSet: () => (deps.quickReplyChat()?.quickReplies ?? []).some((reply) => reply.trim()),
        pinLastMessage: () => (deps.store.get('settings') as UserSettings | undefined)?.chat?.pinLastMessage === true,
        foldWorkOff: () => (deps.store.get('settings') as UserSettings | undefined)?.chat?.foldWork === false,
        progressReports: () => (deps.store.get('settings') as UserSettings | undefined)?.showProgressReports === true,
        chatVisibility: () => {
            const chat = (deps.store.get('settings') as UserSettings | undefined)?.chat
            return { messageVisibility: chat?.messageVisibility, hideRules: chat?.hideRules }
        },
        hideOtherSessions: () => (deps.store.get('settings') as UserSettings | undefined)?.chat?.otherSessionMessages === 'hide',
        macOrder: () => {
            const ts = tailscale.peek()
            const discovered = { self: ts?.selfMac ?? null, peers: ts?.peers ?? [] }
            const items = resolvePhoneMacOrder(settings().macOrder, discovered)
            // nothing saved and Tailscale not read yet: the list is unknown, not empty — the phone keeps what it had
            const known = ts !== null || sanitizeSavedMacOrder(settings().macOrder).length > 0
            return {
                macName: currentMacDisplayName(discovered.self, os.hostname()),
                items,
                enabled: known ? macsForPhoneMe(items) : null
            }
        },
        // what a disconnected device left in a Chat queue is not typed later (F03)
        onDeviceRevoked: (deviceId) => {
            queueHooks.deviceRevoked(deviceId)
        },
        ...(deps.chatThreads ? { chatThreads: deps.chatThreads.read, subscribeThreads: deps.chatThreads.subscribe } : {}),
        subscribeConversation: (sessionId, onChange) => {
            deps.conversation.subscribe(sessionId)
            const off = phoneConversationListeners.add(sessionId, onChange)
            return () => {
                off()
                deps.conversation.unsubscribe(sessionId)
            }
        },
        ...(testCounters
            ? {
                onResizeRefused: () => {
                    const g = globalThis as { __phoneResizeRefused?: number }
                    g.__phoneResizeRefused = (g.__phoneResizeRefused ?? 0) + 1
                }
            }
            : {})
    })

    const settings = (): PhoneSettings => {
        const saved = deps.store.get('settings') as UserSettings | undefined
        return { ...DEFAULT_PHONE, ...(saved?.phone ?? {}) }
    }

    ipcMain.handle('phone-get-state', (_e, options: unknown): Promise<PhoneState> => server.refresh((options as { tailscale?: unknown } | undefined)?.tailscale === true))
    ipcMain.handle('phone-set-enabled', async (_e, enabled: unknown): Promise<PhoneState> => {
        const saved = (deps.store.get('settings') as UserSettings | undefined) ?? ({} as UserSettings)
        const next: PhoneSettings = { ...settings(), enabled: enabled === true }
        deps.store.set('settings', { ...saved, phone: next })
        const state = await server.apply(next)
        // turned off: nothing a phone queued is typed after it (F03)
        if (!next.enabled) {
            queueHooks.phoneOff()
            push.dropWaitingAsks()
        }
        return state
    })
    ipcMain.handle('phone-start-pairing', (_e, role: unknown): PhoneState => {
        devices.startPairing(role === 'watch' ? 'watch' : 'drive')
        return server.state()
    })
    ipcMain.handle('phone-cancel-pairing', (): PhoneState => {
        devices.cancelPairing()
        return server.state()
    })
    // a revoke the disk did not take changes nothing (PhoneDevices.revoke): say so in Settings
    const revoking = (action: () => void): PhoneState => {
        try {
            action()
            return server.state()
        } catch (error) {
            return { ...server.state(), error: `Not disconnected — ${error instanceof Error ? error.message : String(error)}` }
        }
    }
    ipcMain.handle('phone-revoke-device', (_e, id: unknown): PhoneState =>
        revoking(() => {
            if (typeof id === 'string') devices.revoke(id)
        })
    )
    ipcMain.handle('phone-revoke-all', (): PhoneState => revoking(() => devices.revokeAll()))
    ipcMain.handle('phone-set-mac-order', (_e, rawOrder: unknown): PhoneState => {
        const saved = (deps.store.get('settings') as UserSettings | undefined) ?? ({} as UserSettings)
        const next: PhoneSettings = { ...settings(), macOrder: sanitizeSavedMacOrder(rawOrder) }
        deps.store.set('settings', { ...saved, phone: next })
        const state = server.state()
        broadcastState()
        return state
    })
    ipcMain.handle('phone-test-push', () => push.test())

    return {
        server,
        async start() {
            const state = await server.apply(settings())
            if (state.error) console.error('[phone]', state.error)
        },
        ownUrl() {
            if (!server.state().running) return ''
            const test = process.env.CLIMANGER_TEST_USERDATA ? process.env.CLIMANAGER_TEST_PHONE_URL : undefined
            return test ?? tailscale.peek()?.selfMac?.url ?? ''
        },
        forgetSession(sessionId) {
            server.forgetSession(sessionId)
            push.forgetSession(sessionId)
        }
    }
}

/**
 * Phone chat sockets listening for one session's changes. ConversationService reports
 * changes once (`onChange`); main fans them out to the windows and to these.
 */
class ConversationListeners {
    private readonly listeners = new Map<string, Set<(revision: number) => void>>()

    add(sessionId: string, listener: (revision: number) => void): () => void {
        let set = this.listeners.get(sessionId)
        if (!set) {
            set = new Set()
            this.listeners.set(sessionId, set)
        }
        set.add(listener)
        return () => {
            set!.delete(listener)
            if (set!.size === 0) this.listeners.delete(sessionId)
        }
    }

    emit(sessionId: string, revision: number): void {
        for (const listener of this.listeners.get(sessionId) ?? []) listener(revision)
    }
}

export const phoneConversationListeners = new ConversationListeners()
