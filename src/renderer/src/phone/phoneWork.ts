import type { PhoneBot, PhoneSession, PhoneSessionsResponse } from '../../../shared/phone'
import { screenStateOf, type PhoneFinishedTurn, type PhoneWorkTurn } from '../../../shared/phoneWork'
import type { SessionScreenState } from '../../../shared/types'
import type { WorkBot } from '../components/Board/useWorkBots'
import { countStates, descendantIds, leadBoard, leadIndex, mostUrgentFirst, treeFromRows, type BoardNode } from '../utils/board'
import { idsUnderBots, matchesWorkName, waitingOutsideBots, workScopeOf, type WorkScope } from '../utils/work'
import { workMatch, workWords } from '../utils/workSearch'
import { filterBranches, flatten, treeChildren, workForest, type Branch, type WorkView } from '../utils/workViews'
import { listedSessions } from './sessionListLines'

/**
 * The Mac's Work screen from the list this page polls: the same trees, bots, order and rules (utils/work, utils/workViews),
 * drawn for one narrow column.
 */

export type PhoneWorkQuestion =
    /** a question on a session's screen; `by`: whose it is */
    | { kind: 'screen'; key: string; session: PhoneSession; by: string }
    /** checklist items a bot marked «needs you»: they are answered on its sheet */
    | { kind: 'items'; key: string; bot: PhoneBot }

export interface PhoneWorkModel {
    hasBots: boolean
    scope: WorkScope
    /** sessions waiting that no bot's row speaks for: the yellow number on Everything */
    outside: number
    sessions: ReadonlyMap<string, PhoneSession>
    bots: ReadonlyMap<string, WorkBot>
    questions: PhoneWorkQuestion[]
    turns: PhoneWorkTurn[]
    finished: PhoneFinishedTurn[]
    /** ended turns the Mac still reads; null: this phone has not heard yet */
    checking: number | null
    /** an older Mac: turns come from the list and cannot be checked off */
    isOlderMac: boolean
    pinned: PhoneSession[]
    leads: PhoneSession[]
    loose: PhoneSession[]
    /** List while finding: every match, names first */
    found: PhoneSession[] | null
    /** List while finding: the sleeping bots of that name, which have no session to match */
    asleep: PhoneBot[]
    forest: Branch[]
    /** everything under a session, all levels */
    below: (id: string) => string[]
    leadOf: (id: string) => string | undefined
    isEmpty: boolean
}

interface Options {
    view: WorkView
    /** the scope this phone was left at; null: never chosen */
    scope: string | null
    query: string
}

function listedTree(nodes: readonly BoardNode[], listed: ReadonlyMap<string, unknown>): BoardNode[] {
    return nodes.flatMap((node) => {
        const children = listedTree(node.children, listed)
        return listed.has(node.id) ? [{ id: node.id, children }] : children
    })
}

function workBots(data: PhoneSessionsResponse, sessions: readonly PhoneSession[]): WorkBot[] {
    const others = new Set(data.work?.otherBots ?? sessions.filter((session) => session.hostOwned && session.bot).map((session) => session.id))
    const listed = new Set(sessions.map((session) => session.id))
    const own = (data.bots ?? []).map((bot): WorkBot => ({
        key: bot.name,
        face: { name: bot.name, displayName: bot.displayName, picture: bot.picture, hostId: null },
        sessionId: bot.sessionId !== null && listed.has(bot.sessionId) ? bot.sessionId : null,
        toDo: bot.needsYou + bot.todo
    }))
    const elsewhere = sessions.flatMap((session): WorkBot[] => {
        if (!session.bot || !others.has(session.id)) return []
        const hostId = session.hostAlias ?? session.host ?? ''
        return [{ key: `${hostId}/${session.bot.name}`, face: { name: session.bot.name, displayName: session.name, hostId }, sessionId: session.id, toDo: 0 }]
    })
    return [...own, ...elsewhere].sort((a, b) => Number(b.sessionId !== null) - Number(a.sessionId !== null))
}

/** What an older Mac's list says by itself: the turns not seen there, and the failed ones. */
function turnsFromList(sessions: readonly PhoneSession[]): PhoneWorkTurn[] {
    return sessions.flatMap((session): PhoneWorkTurn[] => {
        const base = { sessionId: session.id, at: 0 }
        if (session.state === 'done') return [{ ...base, kind: 'finished', key: `finished:${session.id}`, text: '' }]
        return session.state === 'error' ? [{ ...base, kind: 'error', key: `error:${session.id}`, text: session.error ?? '' }] : []
    })
}

export function phoneWorkModel(data: PhoneSessionsResponse, { view, scope: savedScope, query }: Options): PhoneWorkModel {
    const listed = listedSessions(data)
    const sessions = new Map(listed.map((session) => [session.id, session]))
    const ids = [...sessions.keys()]
    const stateOf = (id: string): SessionScreenState => screenStateOf(sessions.get(id)?.state ?? 'idle')
    const isLead = (id: string): boolean => sessions.get(id)?.workRole === 'lead'

    const botList = workBots(data, listed)
    const bots = new Map(botList.flatMap((bot) => (bot.sessionId ? [[bot.sessionId, bot] as const] : [])))
    const isBot = (id: string): boolean => bots.has(id)
    const hasBots = botList.length > 0
    const scope = workScopeOf(savedScope, hasBots)

    const tree = data.tree ?? data.work?.tree
    const roots = listedTree(treeFromRows(tree?.rows ?? []), sessions)
    const below = new Map<string, string[]>()
    const index = (node: BoardNode): void => {
        below.set(node.id, descendantIds(node))
        node.children.forEach(index)
    }
    roots.forEach(index)
    const unlinked = ids.filter((id) => !below.has(id))
    const rows = (function flat(nodes: readonly BoardNode[], depth: number): Array<{ id: string; depth: number }> {
        return nodes.flatMap((node) => [{ id: node.id, depth }, ...flat(node.children, depth + 1)])
    })(roots, 0)
    const leads = leadIndex(leadBoard(rows, unlinked, stateOf, isLead))
    const leadOf = (id: string): string | undefined => {
        const lead = leads.get(id)
        return lead && lead !== id ? sessions.get(lead)?.name : undefined
    }
    const underBots = idsUnderBots(roots, isBot)

    const words = workWords(query)
    const matches = new Map<string, number>()
    if (words.length > 0) {
        const visit = (node: BoardNode, above: string[]): void => {
            const session = sessions.get(node.id)!
            const names = [session.name, session.bot?.name].filter((name): name is string => !!name)
            const rank = workMatch(words, { id: node.id, names, leads: above, tags: session.tags ?? [] })
            if (rank >= 0) matches.set(node.id, rank)
            node.children.forEach((child) => visit(child, [...above, ...names]))
        }
        roots.forEach((root) => visit(root, []))
        unlinked.forEach((id) => visit({ id, children: [] }, []))
    }
    const isFinding = words.length > 0
    const passes = (id: string): boolean => !isFinding || matches.has(id)
    const botPasses = (bot: WorkBot): boolean => matchesWorkName(words, bot.face.name, bot.face.displayName)

    const trees = [...roots, ...unlinked.filter((id) => isBot(id) || isLead(id)).map((id) => ({ id, children: [] }))]
    const pinnedIds = new Set(scope === 'all' ? ids.filter((id) => sessions.get(id)!.pinned && !isBot(id)) : [])
    const whole = view === 'list' ? [] : workForest({ trees, bots: botList, scope, pinned: pinnedIds, role: (id) => sessions.get(id)?.workRole })
    const forest = isFinding ? filterBranches(whole, passes, botPasses) : whole
    const isScoped = scope === 'all' ? () => true
        : view === 'list' ? (id: string) => isBot(id) || (isFinding && underBots.has(id))
        : ((shown) => (id: string) => shown.has(id))(new Set(whole.flatMap(flatten).map((row) => row.id)))
    const isShown = (id: string): boolean => sessions.has(id) && isScoped(id) && passes(id)
    const pick = (list: readonly string[]): PhoneSession[] => list.filter(isShown).map((id) => sessions.get(id)!)

    const waiting = pick(ids).filter((session) => session.state === 'waiting').map((session): PhoneWorkQuestion => ({
        kind: 'screen', key: `screen:${session.id}`, session, by: isBot(session.id) ? 'Bot' : leadOf(session.id) ?? session.workspaceName
    }))
    const isBotQuestion = (question: PhoneWorkQuestion): boolean => question.kind === 'screen' && isBot(question.session.id)
    const asking = (data.bots ?? []).filter((bot) => bot.needsYou > 0 && matchesWorkName(words, bot.name, bot.displayName))
    const questions = [
        ...waiting.filter(isBotQuestion),
        ...asking.map((bot): PhoneWorkQuestion => ({ kind: 'items', key: `items:${bot.name}`, bot })),
        ...waiting.filter((question) => !isBotQuestion(question))
    ]
    const isOlderMac = !data.worksHere && !data.work
    const turns = (isOlderMac ? turnsFromList(listed) : data.work?.turns ?? []).filter((turn) => isShown(turn.sessionId))
    const isLoose = (id: string): boolean => !isLead(id) && !isBot(id) && !pinnedIds.has(id)

    return {
        hasBots,
        scope,
        outside: waitingOutsideBots(ids, stateOf, isBot, underBots),
        sessions,
        bots,
        questions,
        turns,
        finished: (data.work?.finished ?? []).filter((turn) => isShown(turn.sessionId)),
        checking: isOlderMac ? 0 : data.work?.checking ?? null,
        isOlderMac,
        pinned: pick([...pinnedIds]),
        leads: scope === 'all' && view === 'list' ? pick([...roots.map((root) => root.id), ...unlinked.filter(isLead)].filter((id) => !isBot(id) && !pinnedIds.has(id))) : [],
        loose: scope === 'all' ? pick(mostUrgentFirst(unlinked.filter(isLoose), stateOf)) : [],
        found: isFinding && view === 'list' ? pick(ids).filter((session) => !pinnedIds.has(session.id)).sort((a, b) => matches.get(a.id)! - matches.get(b.id)!) : null,
        asleep: isFinding && view === 'list' ? (data.bots ?? []).filter((bot) => !bot.sessionId && matchesWorkName(words, bot.name, bot.displayName)) : [],
        forest,
        below: (id) => below.get(id) ?? [],
        leadOf,
        isEmpty: ids.length === 0 && !hasBots
    }
}

export type WorkLine =
    | { kind: 'row'; key: string; row: Branch; depth: number; /** null: nothing under it */ isFolded: boolean | null }
    /** the quiet workers of a row, as one line until it is pressed */
    | { kind: 'bundle'; key: string; rows: Branch[]; depth: number; isOpen: boolean }
    | { kind: 'more'; key: string; count: number; depth: number }

/** Tree as lines, one per row drawn. `folds` holds what was pressed: folded rows, opened bundles and opened «+N more». */
export function workTreeLines(forest: readonly Branch[], attention: ReadonlySet<string>, folds: ReadonlySet<string>, isFinding: boolean): WorkLine[] {
    const lines: WorkLine[] = []
    const visit = (row: Branch, depth: number): void => {
        const isFolded = !isFinding && folds.has(row.key)
        lines.push({ kind: 'row', key: row.key, row, depth, isFolded: row.children.length > 0 && !isFinding ? isFolded : null })
        if (isFolded || row.children.length === 0) return
        const bundle = `work:${row.key}`
        const moreKey = `more:${row.key}`
        const isOpen = folds.has(bundle)
        const { rows, more, work } = treeChildren(row, attention, null, isFinding || folds.has(moreKey), isFinding || isOpen)
        rows.forEach((child) => visit(child, depth + 1))
        if (more > 0) lines.push({ kind: 'more', key: moreKey, count: more, depth: depth + 1 })
        if (work.length > 0 && !isFinding) lines.push({ kind: 'bundle', key: bundle, rows: work, depth: depth + 1, isOpen })
    }
    forest.forEach((root) => visit(root, 0))
    return lines
}

/** «4 below · 1 waiting»: how many, and what of them wants a look. */
export function countWords(ids: readonly string[], noun: string, sessions: ReadonlyMap<string, PhoneSession>): string {
    const counts = countStates(ids, (id) => screenStateOf(sessions.get(id)?.state ?? 'idle'))
    return [`${ids.length} ${noun}`, ...(['waiting', 'error', 'done', 'working'] as const).flatMap((state) => (counts[state] > 0 ? [`${counts[state]} ${state}`] : []))].join(' · ')
}
