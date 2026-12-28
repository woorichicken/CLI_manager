import type { BoardNode } from './board'
import type { WorkBot } from '../components/Board/useWorkBots'
import type { WorkScope } from './work'

export type WorkView = 'list' | 'tree' | 'teams'
export const workView = (value: string | null): WorkView => value === 'list' || value === 'teams' ? value : 'tree'

const ORDER = { bot: 0, lead: 1, talk: 2, work: 3 }
export interface Branch {
    id: string
    key: string
    bot?: WorkBot
    kind: keyof typeof ORDER
    children: Branch[]
    match: boolean
}

interface Options {
    trees: readonly BoardNode[]
    bots: readonly WorkBot[]
    scope: WorkScope
    role: (id: string) => string | undefined
    pinned?: ReadonlySet<string>
    passes?: (id: string) => boolean
    asleepPasses?: (bot: WorkBot) => boolean
}

export const isTeam = (row: Branch): boolean => row.kind === 'bot' || row.kind === 'lead'
export const wideTeam = (row: Branch): boolean => row.children.some(isTeam)
export const flatten = (row: Branch): Branch[] => [row, ...row.children.flatMap(flatten)]

export function workForest({ trees, bots, role, scope, pinned, passes, asleepPasses }: Options): Branch[] {
    const byId = new Map(bots.map(bot => [bot.sessionId, bot]))
    const seen = new Set<string>()
    const visit = (node: BoardNode): Branch[] => {
        const { id } = node
        if (seen.has(id)) return []
        seen.add(id)
        const children = node.children.flatMap(visit).sort((a, b) => ORDER[a.kind] - ORDER[b.kind])
        if (pinned?.has(id)) return children
        const bot = byId.get(id)
        const kind = bot ? 'bot' : role(id) === 'lead' ? 'lead' : role(id) === 'work' ? 'work'
            : role(id) ? 'talk' : children.length ? 'lead' : 'work'
        return [{ id, key: bot ? 'bot:' + bot.key : 'session:' + id, bot, kind, children, match: true }]
    }
    const roots = trees.flatMap(visit)
    for (const bot of bots) {
        if (bot.sessionId) continue
        const key = 'bot:' + bot.key
        roots.push({ id: key, key, bot, kind: 'bot', children: [], match: true })
    }
    const ranks = new Map(bots.map((bot, i) => [bot.key, i]))
    const rank = (root: Branch): number => Math.min(...flatten(root).map(row => row.bot ? ranks.get(row.bot.key)! : bots.length))
    const ordered = roots.map(root => ({ root, order: rank(root) }))
        .filter(({ order }) => scope === 'all' || order < bots.length)
        .sort((a, b) => Number(wideTeam(b.root)) - Number(wideTeam(a.root)) || a.order - b.order)
        .map(({ root }) => root)
    return passes ? filterBranches(ordered, passes, asleepPasses) : ordered
}

export function filterBranches(roots: Branch[], passes: (id: string) => boolean, asleepPasses = (_bot: WorkBot) => true): Branch[] {
    return roots.flatMap(row => {
        const match = row.bot?.sessionId === null ? asleepPasses(row.bot) : passes(row.id)
        const children = filterBranches(row.children, passes, asleepPasses)
        return match || children.length ? [{ ...row, match, children }] : []
    })
}

const TALK_LIMIT = 5
const TEAM_LIMIT = 3
export function treeChildren(parent: Branch, attention: ReadonlySet<string>, peek: string | null, moreTalk: boolean, showWork: boolean) {
    const work: Branch[] = []
    let talks = 0
    let more = 0
    const rows = parent.children.filter(row => {
        const always = attention.has(row.id) || row.id === peek || row.children.length > 0
        if (row.kind === 'work' && !row.children.length) {
            if (showWork || !always) work.push(row)
            return always || showWork
        }
        if (row.kind === 'talk' && ++talks > TALK_LIMIT && !moreTalk && !always) {
            more++
            return false
        }
        return true
    })
    return { rows, more, work }
}

export function teamContents(root: Branch, attention: ReadonlySet<string>, innerCard = false) {
    const inner = innerCard ? [] : root.children.filter(isTeam)
    const own = root.children.filter(child => !inner.includes(child)).flatMap(flatten).filter(row => row.match)
    const all = flatten(root).filter(row => row.match)
    const work = own.filter(row => row.kind === 'work')
    const members = own.filter(row => row.kind !== 'work').sort((a, b) => Number(attention.has(b.id)) - Number(attention.has(a.id)))
    return { all, inner, work, members: members.slice(0, TEAM_LIMIT), more: Math.max(0, members.length - TEAM_LIMIT) }
}
