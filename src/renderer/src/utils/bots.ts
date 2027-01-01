import type { Checklist, ChecklistItem, TerminalSession, Workspace } from '../../../shared/types'
import type { RemoteBotView } from '../../../shared/remoteBots'
import { HIDDEN_BOTS_MAX, isBotName, itemState, OPEN_ITEM_STATES, type BotView, type ItemState } from '../../../shared/bots'
import { formatAgo } from './board'

/** How often the sidebar's Bots section lists the bots folder while it is on screen (a bot made over the API appears). */
export const BOTS_REFRESH_MS = 5000

/** One checklist item that is a bot's — where it lives and its number there. */
export interface BotItemRef {
    key: string
    checklistId: string
    checklistTitle: string
    itemId: string
    /** 1-based place in its checklist, the number «[Item #n …]» and `clim checklist` use. */
    n: number
    text: string
    state: ItemState
    /** It asks, and the person marked the question read. */
    read: boolean
    bot: string
}

export interface NeedsYouRow extends BotItemRef {
    /** The question's first non-empty line. */
    question: string
    replies: string[]
    askedAt: number
    /** The question this row shows; the answer is sent for it and refused if it changed. */
    askId?: string
}

/** Every checklist item assigned to a bot, in header order (checklists as given, items as added). */
export function botItems(checklists: readonly Checklist[]): BotItemRef[] {
    const rows: BotItemRef[] = []
    for (const checklist of checklists) {
        checklist.items.forEach((item, index) => {
            if (item.assignee?.kind !== 'bot') return
            const state = itemState(item)
            rows.push({
                key: `${checklist.id}:${item.id}`,
                checklistId: checklist.id,
                checklistTitle: checklist.title,
                itemId: item.id,
                n: index + 1,
                text: item.text,
                state,
                read: state === 'needs_you' && !!item.ask?.readAt,
                bot: item.assignee.name
            })
        })
    }
    return rows
}

export function firstLine(text: string): string {
    return text.split(/\r?\n/).map((line) => line.trim()).find((line) => line.length > 0) ?? ''
}

/**
 * Every bot's needs_you items: the question asked longest ago first (it has waited longest), then header order.
 * Items given to a session are not a bot's.
 */
export function needsYouRows(checklists: readonly Checklist[]): NeedsYouRow[] {
    const byKey = new Map<string, ChecklistItem>()
    for (const checklist of checklists) for (const item of checklist.items) byKey.set(`${checklist.id}:${item.id}`, item)
    const rows = botItems(checklists)
        .filter((row) => row.state === 'needs_you')
        .map((row, order) => {
            const ask = byKey.get(row.key)?.ask
            return { row: { ...row, question: firstLine(ask?.text ?? ''), replies: ask?.replies ?? [], askedAt: ask?.at ?? 0, askId: ask?.id }, order }
        })
    rows.sort((a, b) => a.row.askedAt - b.row.askedAt || a.order - b.order)
    return rows.map(({ row }) => row)
}

/** A bot's open items — the API's count (`BotView.openItems`, OPEN_ITEM_STATES): all but done and canceled. */
export function openItemCount(items: readonly BotItemRef[], bot: string): number {
    return items.filter((row) => row.bot === bot && OPEN_ITEM_STATES.includes(row.state)).length
}

/**
 * The session that is the bot's, read from the window's sessions (`TerminalSession.bot`): they change the moment a
 * session is marked, woken or closed, while the bots list is read only every few seconds.
 */
export function botSessionId(bot: string, sessions: ReadonlyArray<{ id: string; bot?: string }>): string | null {
    return sessions.find((session) => session.bot === bot)?.id ?? null
}

function sameMemory(a: BotView['memory'] | undefined, b: BotView['memory'] | undefined): boolean {
    if (!a || !b) return a === b
    return (
        a.lines === b.lines &&
        a.tidiedAt === b.tidiedAt &&
        a.canUndo === b.canUndo &&
        a.changedSinceTidy === b.changedSinceTidy &&
        (a.lastRefusal?.at ?? null) === (b.lastRefusal?.at ?? null)
    )
}

/** Same bots, homes, sessions, counts and memory — a refresh that brings nothing new keeps the old list (no render). */
export function sameBots(a: readonly BotView[], b: readonly BotView[]): boolean {
    return (
        a.length === b.length &&
        a.every((bot, i) => bot.name === b[i].name && bot.displayName === b[i].displayName && bot.picture === b[i].picture && bot.home === b[i].home && bot.sessionId === b[i].sessionId && bot.openItems === b[i].openItems && bot.needsYou === b[i].needsYou && bot.needsYouRead === b[i].needsYouRead && sameMemory(bot.memory, b[i].memory))
    )
}

/** Why a wake cannot go yet, or null. One line, not empty. */
export function wakePromptProblem(text: string): string | null {
    if (!text.trim()) return 'Write what the bot should do first.'
    if (/[\r\n]/.test(text)) return 'One line only.'
    return null
}

/** Why a new bot's name cannot be used, or null (the same rule as main's `isBotName`). */
export function botNameProblem(name: string, taken: readonly string[]): string | null {
    if (!name) return 'Name it first.'
    if (!isBotName(name)) return 'Lowercase letters, digits and dashes, up to 32 — the folder gets this name.'
    if (taken.includes(name)) return `A bot named ${name} already exists.`
    return null
}

/** A bot's items waiting on the person. */
export function needsYouCount(items: readonly BotItemRef[], bot: string): number {
    return items.filter((row) => row.bot === bot && row.state === 'needs_you').length
}

/** Of those, the ones not marked read: what a yellow count is for. */
export function unreadCount(items: readonly BotItemRef[], bot: string): number {
    return items.filter((row) => row.bot === bot && row.state === 'needs_you' && !row.read).length
}

/** The same of a bot as another Mac, or the bots list, counts it. */
export const unreadOf = ({ needsYou, needsYouRead = 0 }: { needsYou: number; needsYouRead?: number }): number => Math.max(0, needsYou - needsYouRead)

/** The checklist holding the bot's first needs_you question (asked longest ago), or null. */
export function firstNeedsYouChecklist(checklists: readonly Checklist[], bot: string): string | null {
    return needsYouRows(checklists).find((row) => row.bot === bot)?.checklistId ?? null
}

/** «Also on <Mac>» for a bot whose name another of the listed Macs has too: neither is the other's copy. */
export function alsoOnWords(name: string, hostId: string | null, own: readonly { name: string }[] | null, hosts: readonly { hostId: string; macId?: string; hostName: string; bots: readonly { name: string }[] }[]): string | undefined {
    const has = (bots: readonly { name: string }[] | null): boolean => !!bots?.some((bot) => bot.name === name)
    // listed under two names it is one Mac, with one bot
    const macOf = (host: { hostId: string; macId?: string }): string => host.macId ?? host.hostId
    const here = hosts.find((host) => host.hostId === hostId)
    const others = new Map(hosts.filter((host) => host.hostId !== hostId && (!here || macOf(host) !== macOf(here)) && has(host.bots)).map((host) => [macOf(host), host.hostName]))
    const macs = [...(hostId !== null && has(own) ? ['this Mac'] : []), ...others.values()]
    return macs.length ? `Also on ${macs.join(', ')}` : undefined
}

/** «tidied 3h ago» — the memory line under a bot's right-click menu. */
export function tidiedWords(at: number | null, now: number): string {
    if (at === null) return 'never tidied'
    const ago = formatAgo(at, now)
    return ago === 'now' ? 'tidied just now' : `tidied ${ago} ago`
}

/**
 * A path as written in a workspace and as main gives a bot's home, made comparable: `.` and `..` segments, repeated
 * and trailing slashes (main's `path.resolve`, which the renderer does not have). Not a real path lookup — a link is
 * not followed.
 */
export function comparablePath(value: string): string {
    const parts: string[] = []
    for (const part of value.split('/')) {
        if (!part || part === '.') continue
        if (part === '..') parts.pop()
        else parts.push(part)
    }
    return `/${parts.join('/')}`
}

type BotHome = Pick<BotView, 'home' | 'homeWorkspacePaths'>

/**
 * The folders, comparable, that are the bot's home: `home` and the registered workspaces main found at the same place
 * (through a link) — the renderer does not resolve links itself.
 */
export function botHomePlaces(bot: BotHome): string[] {
    return [...new Set([bot.home, ...(bot.homeWorkspacePaths ?? [])].map(comparablePath))]
}

/**
 * Every bot's home, comparable: a workspace at one of these (and its worktrees) leaves the sidebar's folders,
 * whether or not the Bots section is on — like the Playground's. The Home workspace stays Home: a bot living
 * there is not drawn twice.
 */
export function botHomePaths(bots: readonly BotHome[], workspaces: readonly Pick<Workspace, 'path' | 'isHome'>[] = []): Set<string> {
    const homes = new Set(bots.flatMap(botHomePlaces))
    for (const workspace of workspaces) if (workspace.isHome) homes.delete(comparablePath(workspace.path))
    return homes
}

export function isBotHomeWorkspace(workspace: Pick<Workspace, 'path'>, homes: ReadonlySet<string>): boolean {
    return homes.size > 0 && homes.has(comparablePath(workspace.path))
}

/** A bot's home itself, or a worktree of it: the rows the sidebar draws under the bot instead of in its folders. */
export function inBotHome(workspace: Pick<Workspace, 'path' | 'parentWorkspaceId'>, workspaces: readonly Pick<Workspace, 'id' | 'path'>[], homes: ReadonlySet<string>): boolean {
    if (homes.size === 0) return false
    if (isBotHomeWorkspace(workspace, homes)) return true
    const parent = workspace.parentWorkspaceId ? workspaces.find((w) => w.id === workspace.parentWorkspaceId) : undefined
    return !!parent && isBotHomeWorkspace(parent, homes)
}

/**
 * Where the Folders view draws a session of `owner`'s: under the row of the bot whose home (or a worktree of it)
 * `owner` is, `'none'` when that bot is not drawn (taken off the sidebar, or the section off), null when `owner` is
 * no bot's home — it is in the folders.
 */
export function botPlaceOf(
    owner: Pick<Workspace, 'path' | 'parentWorkspaceId'>,
    workspaces: readonly Pick<Workspace, 'id' | 'path' | 'isHome'>[],
    bots: readonly Pick<BotView, 'name' | 'home' | 'homeWorkspacePaths'>[],
    shownNames: readonly string[]
): { bot: string } | 'none' | null {
    const homes = botHomePaths(bots, workspaces)
    if (!inBotHome(owner, workspaces, homes)) return null
    const parent = owner.parentWorkspaceId ? workspaces.find((w) => w.id === owner.parentWorkspaceId) : undefined
    const homePath = comparablePath((parent && isBotHomeWorkspace(parent, homes) ? parent : owner).path)
    const bot = bots.find((b) => botHomePlaces(b).includes(homePath) && shownNames.includes(b.name))
    return bot ? { bot: bot.name } : 'none'
}

/** The bots the sidebar's Bots section draws: all but the ones taken off it, by name. */
export function sidebarBots<T extends Pick<BotView, 'name'>>(bots: readonly T[], hidden: readonly string[]): T[] {
    return bots.filter((bot) => !hidden.includes(bot.name)).sort((a, b) => a.name.localeCompare(b.name))
}

export function isBotListed({ isAsleep, needsYou, isHeld }: { isAsleep: boolean; needsYou: number; isHeld: boolean }, showsAsleep: boolean): boolean {
    return showsAsleep || !isAsleep || needsYou > 0 || isHeld
}

export type RemoteBotState = 'awake' | 'elsewhere' | 'unknown' | 'asleep'

export function remoteBotState(bot: Pick<RemoteBotView, 'sessionId' | 'copy'>, sessionIdHere: string | null): RemoteBotState {
    if (sessionIdHere) return 'awake'
    if (bot.sessionId !== null) return 'elsewhere'
    return bot.copy ? 'unknown' : 'asleep'
}

/** `hidden` with `name` taken off the sidebar (`hide`) or put back — once each. */
export function withHiddenBot(hidden: readonly string[], name: string, hide: boolean): string[] {
    const rest = hidden.filter((entry) => entry !== name)
    return hide ? [...rest, name] : rest
}

/** Why `name` cannot be taken off the sidebar: the Settings API's cap on `hiddenBots`. Null when it can. */
export function hideBotProblem(hidden: readonly string[], name: string): string | null {
    if (hidden.includes(name) || hidden.length < HIDDEN_BOTS_MAX) return null
    return `${HIDDEN_BOTS_MAX} bots are off the sidebar already — put one back in Settings › Sidebar first.`
}

/** A session with the workspace it is stored in. */
export interface BotSessionEntry {
    workspace: Workspace
    session: TerminalSession
}

/**
 * The bot's own session (`TerminalSession.bot`) — its sidebar row — stored in its home workspace, or null while it
 * sleeps. A session marked for the bot in another workspace (from before a bot was one session) stays that
 * workspace's: no row owns it.
 */
export function botOwnSession(bot: Pick<BotView, 'name' | 'home' | 'homeWorkspacePaths'>, workspaces: readonly Workspace[]): BotSessionEntry | null {
    const places = botHomePlaces(bot)
    for (const workspace of workspaces) {
        if (workspace.isPlayground || workspace.parentWorkspaceId || !places.includes(comparablePath(workspace.path))) continue
        const session = (workspace.sessions ?? []).find((entry) => entry.bot === bot.name)
        if (session) return { workspace, session }
    }
    return null
}

/**
 * The sessions in a bot's home (and its worktrees, when worktrees are shown) that are not the bot's own — plain ones
 * made there before a bot became one session (2026-12-18). The Folders view draws them nowhere; All sessions lists
 * them. The Home workspace is no bot's home: none there.
 */
export function otherHomeSessions(bot: Pick<BotView, 'name' | 'home' | 'homeWorkspacePaths'>, workspaces: readonly Workspace[], showWorktrees = true): BotSessionEntry[] {
    const homePlaces = botHomePlaces(bot)
    const homeWorkspace = workspaces.find((w) => !w.isHome && !w.isPlayground && !w.parentWorkspaceId && homePlaces.includes(comparablePath(w.path)))
    if (!homeWorkspace) return []
    const places = [homeWorkspace, ...(showWorktrees ? workspaces.filter((w) => w.parentWorkspaceId === homeWorkspace.id) : [])]
    return places.flatMap((workspace) => (workspace.sessions ?? [])
        .filter((session) => session.bot !== bot.name)
        .map((session) => ({ workspace, session })))
}

/**
 * What ⌘[ ] walks from a bot's session in the Folders view: the Bots section as drawn, one step a row — each shown
 * bot's own session in the section's order, an asleep bot skipped. Null when `sessionId` is no shown bot's own
 * session (another session walks its workspace's list).
 */
export function botRowOfSession(sessionId: string, bots: readonly Pick<BotView, 'name' | 'home' | 'homeWorkspacePaths'>[], workspaces: readonly Workspace[]): BotSessionEntry[] | null {
    const row = bots.flatMap((bot) => {
        const own = botOwnSession(bot, workspaces)
        return own ? [own] : []
    })
    return row.some((entry) => entry.session.id === sessionId) ? row : null
}

/**
 * What ⌘[ ] and ⌘⇧[ ] walk in the Folders view: a shown bot's home stands for its row — its own session alone (found
 * among every session, a hidden or thread one too), or nothing while it sleeps; the home's worktrees are drawn nowhere.
 * Other workspaces as they are.
 */
export function withBotHomesAsRows(order: readonly Workspace[], bots: readonly Pick<BotView, 'name' | 'home' | 'homeWorkspacePaths'>[], all: readonly Workspace[]): Workspace[] {
    if (bots.length === 0) return [...order]
    const botAt = new Map(bots.flatMap((bot) => botHomePlaces(bot).map((place) => [place, bot] as const)))
    const homeIds = new Set(order.filter((w) => !w.isHome && !w.isPlayground && !w.parentWorkspaceId && botAt.has(comparablePath(w.path))).map((w) => w.id))
    return order.flatMap((workspace) => {
        if (workspace.parentWorkspaceId && homeIds.has(workspace.parentWorkspaceId)) return []
        if (!homeIds.has(workspace.id)) return [workspace]
        const own = botOwnSession(botAt.get(comparablePath(workspace.path))!, all)
        return own ? [{ ...workspace, sessions: [own.session] }] : []
    })
}
