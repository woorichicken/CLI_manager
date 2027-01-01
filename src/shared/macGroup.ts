/**
 * The person's Macs as one group (decision 0035): who is in it, how two Macs' knowledge of it becomes one, and what a
 * row of Settings › Remote hosts › My Macs says. Pure — main, the Control API and the window use the same rules.
 */

/** A full mesh of ten is what was measured (decision 0030); an eleventh Mac is refused. */
export const GROUP_MACS_MAX = 10
/** Members and the marks of removed ones that are kept; the oldest removed go first. */
export const GROUP_ROWS_MAX = 40
export const GROUP_VERSION_MAX = 1_000_000

export const GROUP_MAC_ID = /^[A-Za-z0-9-]{8,64}$/
export const GROUP_ID = /^[A-Za-z0-9-]{8,64}$/
const NAME_MAX = 64

/** One Mac of the group. A change of it is a higher version; a removed one stays as a mark. */
export interface GroupRow {
    id: string
    name: string
    version: number
    removed?: true
    at: number
    /** The Mac the person confirmed this change on: that one tells the others. */
    by: string
    /**
     * Set when it joined with logins made by the app: the members it could already open (`to`) and that could already open
     * it (`from`), with a login of the person's own. Every other direction between it and a member is the app's to set up.
     */
    hasLogin?: { to: string[]; from: string[]; /** Members that can also sign in there with a key of the person's: it stays when the app's go. */ own?: string[]; /** Members with `noLogins` that whoever confirmed this knew of: with them too, the app makes the rest. */ over?: string[] }
    /** It joined by a call that may have no ssh login written: none is made with it, until the person asks or adds a Mac knowing of it. */
    noLogins?: true
    /** The same Mac under the id it has now (removed rows only). */
    now?: string
    /** Said of this id after a Mac went on from it under another one: a Mac that has it now (a copied disk, an id that came back). */
    again?: true
}

/** How one Mac is reached, as it says itself: names, its ssh host key, and the key it signs in to the others with. */
export interface GroupCard {
    /** Goes up when the Mac changes any of it; 0: written by the Mac that added it, before it said so itself. */
    rev: number
    user: string
    port: number
    /** Tried in this order. */
    hosts: string[]
    /** `ssh-ed25519 …`, no comment. Missing, and `hosts` empty: nobody can sign in there yet, and it can to the others. */
    hostKey?: string
    key?: string
}

export interface GroupData {
    id: string
    rows: GroupRow[]
    /** Only for Macs with a login made by the app. */
    cards?: Record<string, GroupCard>
}

/** What keeps a Mac from being signed in to, as it says itself. */
export type GroupProblem = 'remote_login_off' | 'user_not_allowed' | 'user_name' | 'keys_file' | 'no_host_key' | 'no_key'
export const GROUP_PROBLEMS: readonly GroupProblem[] = ['remote_login_off', 'user_not_allowed', 'user_name', 'keys_file', 'no_host_key', 'no_key']

export const GROUP_PROBLEM_TEXT: Record<GroupProblem, string> = {
    remote_login_off: 'Remote Login is off there: System Settings › General › Sharing. The rest goes on once it is on.',
    user_not_allowed: 'Remote Login is on there, but not for this user: System Settings › General › Sharing › Remote Login (i).',
    user_name: 'Its macOS account name has characters that CLI Manager cannot use in the logins it makes.',
    keys_file: 'Its ~/.ssh/authorized_keys could not be read whole or written, so it was left as it is.',
    no_host_key: 'Its ssh host key could not be read.',
    no_key: 'No ssh key could be made there.'
}

/** How a Mac is signed in to, for the one that is adding it: nothing here is secret. */
export interface GroupReach {
    user: string
    port: number
    hosts: string[]
    hostKey: string | null
    problem: GroupProblem | null
}

/** A build that has this keeps `noLogins` and `over` of a row, and makes no login against them. 1.62.0 drops both. */
export const KEEPS_NO_LOGINS = 'no-logins'
export const GROUP_FEATURES: readonly string[] = [KEEPS_NO_LOGINS]

/** A direction that needs a login made by the app: `from` signs in to `to`. The names are for reading; Macs are told apart by id. */
export interface GroupLogin {
    from: string
    to: string
    fromId: string
    toId: string
}

/** What the person was looking at when they agreed: the other members, and the logins that would be made. All by id: a Mac can have one name here and another of its own. */
export interface GroupShown {
    members: string[]
    logins: Array<{ from: string; to: string }>
}

export function readGroupShown(value: unknown): GroupShown | null {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const isLogin = (login: unknown): login is GroupShown['logins'][number] => !!login && typeof login === 'object' && typeof (login as { from?: unknown }).from === 'string' && typeof (login as { to?: unknown }).to === 'string'
    if (!Array.isArray(raw.members) || !raw.members.every((id) => typeof id === 'string') || !Array.isArray(raw.logins) || !raw.logins.every(isLogin)) return null
    return { members: raw.members as string[], logins: raw.logins }
}

/** The Macs that entries of the person's own (not the ones the group makes) lead to, so a key of theirs opens them. */
export interface GroupOwnLogins {
    to: string[]
    /** Such an entry has led to no Mac since that app started: a Mac missing from `to` may be there. */
    unsure?: true
}

/** What one Mac says of itself and the group when it is asked directly (`GET /v1/group`). */
export interface GroupInfo {
    /** `was`: the id the group knows it by, when its own has changed since. `userRefused`: its account name can be in no card. */
    mac: { id: string; name: string; version?: string; was?: string; problems?: GroupProblem[]; reach?: GroupReach; userRefused?: true; /** What its build can do with a group (`GROUP_FEATURES`). */ features?: string[] }
    group: GroupData | null
    /** The Macs its own Remote hosts entries lead to. */
    reaches: string[]
    /** Missing: its app is from before this was said. */
    own?: GroupOwnLogins
    /** Groups it is out of, by id, with the version of its row that did it. */
    left?: Record<string, number>
    /** Ids it had in such groups before the one it has now. */
    had?: string[]
}

/** What the confirming Mac writes on another one, over its own ssh. */
export interface GroupTold extends GroupData {
    from: string
    /** The Mac it is meant for: an entry that leads elsewhere by now tells the wrong Mac nothing. */
    to: string
    /** What the confirming Mac's own entries say, for the ones its reader makes: by Mac id. */
    entries?: Record<string, { defaultCwd?: string; account?: string }>
    /** Where the reader was reached: an address of its own it may not know. */
    seen?: { host: string; port: number }
}

const isCount = (value: unknown, max: number): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= max

export function groupMacName(value: unknown): string {
    // eslint-disable-next-line no-control-regex
    return typeof value === 'string' ? value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, NAME_MAX) : ''
}

function readRow(value: unknown): GroupRow | null {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    if (typeof raw.id !== 'string' || !GROUP_MAC_ID.test(raw.id) || typeof raw.by !== 'string' || !GROUP_MAC_ID.test(raw.by)) return null
    if (!isCount(raw.version, GROUP_VERSION_MAX) || raw.version < 1 || !isCount(raw.at, Number.MAX_SAFE_INTEGER)) return null
    const login = (raw.hasLogin && typeof raw.hasLogin === 'object' ? raw.hasLogin : null) as Record<string, unknown> | null
    return {
        id: raw.id, name: groupMacName(raw.name) || raw.id.slice(0, 8), version: raw.version, ...(raw.removed === true ? { removed: true as const } : {}), at: raw.at, by: raw.by,
        ...(login ? { hasLogin: { to: readIds(login.to), from: readIds(login.from), ...(readIds(login.own).length ? { own: readIds(login.own) } : {}), ...(readIds(login.over).length ? { over: readIds(login.over) } : {}) } } : {}),
        ...(raw.noLogins === true ? { noLogins: true as const } : {}),
        ...(raw.removed === true && typeof raw.now === 'string' && GROUP_MAC_ID.test(raw.now) ? { now: raw.now } : {}),
        ...(raw.again === true ? { again: true as const } : {})
    }
}

const readIds = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && GROUP_MAC_ID.test(id)).slice(0, GROUP_ROWS_MAX) : [])

export const GROUP_HOSTS_MAX = 4
const USER = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/
const HOST_NAME = /^[A-Za-z0-9][A-Za-z0-9.-]{0,252}$/
/** An ed25519 public key and nothing else: 32 bytes under the type's own prefix. */
const ED25519 = /^ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43}$/

export const isEd25519Key = (value: unknown): value is string => typeof value === 'string' && ED25519.test(value)
export const isGroupHost = (value: unknown): value is string => typeof value === 'string' && HOST_NAME.test(value)
export const isGroupUser = (value: unknown): value is string => typeof value === 'string' && USER.test(value)
/** Why nothing is made or added: `whose` is «this Mac» or a Mac's name. */
export const userRefusedText = (whose: string): string => `The macOS account name on ${whose} has characters that CLI Manager cannot use in the logins it makes: it takes letters without accents, digits, «.», «_» and «-». Nothing was changed.`
export const isPort = (value: unknown): value is number => isCount(value, 65_535) && value > 0

export function readGroupCard(value: unknown): GroupCard | null {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    if (!isCount(raw.rev, GROUP_VERSION_MAX) || !isGroupUser(raw.user) || !isPort(raw.port) || (raw.hostKey !== undefined && !isEd25519Key(raw.hostKey))) return null
    if (!Array.isArray(raw.hosts) || (raw.hostKey ? !raw.hosts.length : raw.hosts.length > 0 || !raw.key) || raw.hosts.length > GROUP_HOSTS_MAX || !raw.hosts.every(isGroupHost)) return null
    if (raw.key !== undefined && !isEd25519Key(raw.key)) return null
    return { rev: raw.rev, user: raw.user, port: raw.port, hosts: [...raw.hosts] as string[], ...(raw.hostKey ? { hostKey: raw.hostKey as string } : {}), ...(raw.key ? { key: raw.key as string } : {}) }
}

/** A group as another Mac or the disk gives it, or null when any part of it is not one: half a group is not taken. */
export function readGroupData(value: unknown): GroupData | null {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    if (typeof raw.id !== 'string' || !GROUP_ID.test(raw.id) || !Array.isArray(raw.rows) || raw.rows.length > GROUP_ROWS_MAX) return null
    const rows = raw.rows.map(readRow)
    if (rows.some((row) => !row) || new Set(rows.map((row) => row!.id)).size !== rows.length) return null
    const cards: Record<string, GroupCard> = {}
    if (raw.cards !== undefined) {
        if (!raw.cards || typeof raw.cards !== 'object') return null
        for (const [id, entry] of Object.entries(raw.cards)) {
            const card = readGroupCard(entry)
            if (!card || !rows.some((row) => row!.id === id)) return null
            cards[id] = card
        }
    }
    return { id: raw.id, rows: rows as GroupRow[], ...(Object.keys(cards).length ? { cards } : {}) }
}

/** For each member the newer word about how it is reached; a removed one's goes. */
export function mergeCards(rows: readonly GroupRow[], ...from: Array<Record<string, GroupCard> | undefined>): Record<string, GroupCard> | undefined {
    const cards: Record<string, GroupCard> = {}
    for (const row of rows) {
        if (row.removed) continue
        for (const some of from) {
            const card = some?.[row.id]
            if (card && (!cards[row.id] || card.rev > cards[row.id].rev)) cards[row.id] = card
        }
    }
    return Object.keys(cards).length ? cards : undefined
}

export const sameCard = (a: GroupCard, b: GroupCard): boolean => {
    const words = (card: GroupCard): string => JSON.stringify([card.rev, card.user, card.port, card.hosts, card.hostKey ?? '', card.key ?? ''])
    return words(a) === words(b)
}

/**
 * What another Mac says of the cards. Only a Mac itself changes its own: from anyone else the first word counts, which is
 * how a new member learns of the others — a member could otherwise put its own key in another's place and keep it there.
 */
export function heardCards(mine: Record<string, GroupCard> | undefined, theirs: Record<string, GroupCard> | undefined, from: string, me: string): Record<string, GroupCard> {
    const cards = { ...mine }
    for (const [id, card] of Object.entries(theirs ?? {})) {
        const had = cards[id]
        if (!had || (id !== me && !sameCard(had, card) && (id === from || (had.rev === 0 && card.rev > 0)))) cards[id] = card
    }
    return cards
}

export function groupOf(id: string, rows: GroupRow[], ...cards: Array<Record<string, GroupCard> | undefined>): GroupData {
    const merged = mergeCards(rows, ...cards)
    return { id, rows, ...(merged ? { cards: merged } : {}) }
}

/** `from` signs in to `to` with the key the app made: one of the two joined that way, and the person's own login does not cover it. */
export function appLogin(group: GroupData, from: string, to: string): boolean {
    const row = (id: string): GroupRow | undefined => group.rows.find((entry) => entry.id === id && !entry.removed)
    const [a, b] = [row(from), row(to)]
    if (from === to || !a || !b || (!a.hasLogin && !b.hasLogin)) return false
    const names = (ids: string[] | undefined, mac: string): boolean => !!ids?.some((id) => idNow(group.rows, id) === mac)
    if ((a.noLogins && !names(b.hasLogin?.over, from)) || (b.noLogins && !names(a.hasLogin?.over, to))) return false
    return !names(a.hasLogin?.to, to) && !names(b.hasLogin?.from, from)
}

/** The group's rows name a login of the person's own from `from` to `to`. */
export function namesOwnLogin(group: GroupData, from: string, to: string): boolean {
    const login = (id: string): GroupRow['hasLogin'] => group.rows.find((entry) => entry.id === id && !entry.removed)?.hasLogin
    const names = (ids: string[] | undefined, mac: string): boolean => !!ids?.some((id) => idNow(group.rows, id) === mac)
    return names(login(from)?.to, to) || names(login(to)?.from, from) || names(login(to)?.own, from)
}

/** The id a Mac has now: its own can change, and the row it had says to which. */
export function idNow(rows: readonly GroupRow[], id: string): string {
    for (let steps = 0; steps < rows.length; steps++) {
        const next = rows.find((row) => row.id === id && row.removed)?.now
        if (!next) break
        id = next
    }
    return id
}

/** The name ssh knows a member by in the app's own config: `~/.climanager/group/config`, never the person's. */
export const GROUP_ALIAS_PREFIX = 'climanager-'
export const groupAlias = (macId: string): string => `${GROUP_ALIAS_PREFIX}${macId}`
/** The member an entry's ssh target names, or null: an entry of the person's own. */
export function aliasMac(target: string): string | null {
    const id = target.startsWith(GROUP_ALIAS_PREFIX) ? target.slice(GROUP_ALIAS_PREFIX.length) : ''
    return GROUP_MAC_ID.test(id) ? id : null
}

function readReach(value: unknown): GroupReach | null {
    const raw = (value && typeof value === 'object' ? value : null) as Record<string, unknown> | null
    if (!raw || !isGroupUser(raw.user) || !isPort(raw.port) || !Array.isArray(raw.hosts)) return null
    return {
        user: raw.user, port: raw.port, hosts: raw.hosts.filter(isGroupHost).slice(0, GROUP_HOSTS_MAX), hostKey: isEd25519Key(raw.hostKey) ? raw.hostKey : null,
        problem: GROUP_PROBLEMS.find((problem) => problem === raw.problem) ?? null
    }
}

function readOwnLogins(value: unknown): GroupOwnLogins | null {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    if (!Array.isArray(raw.to)) return null
    const to = raw.to.filter((id): id is string => typeof id === 'string' && GROUP_MAC_ID.test(id)).slice(0, 64)
    return { to, ...(raw.unsure !== undefined || to.length < raw.to.length ? { unsure: true as const } : {}) }
}

export function readGroupInfo(value: unknown): GroupInfo | null {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const mac = (raw.mac && typeof raw.mac === 'object' ? raw.mac : {}) as Record<string, unknown>
    if (typeof mac.id !== 'string' || !GROUP_MAC_ID.test(mac.id)) return null
    const group = raw.group === null || raw.group === undefined ? null : readGroupData(raw.group)
    if (raw.group && !group) return null
    const reaches = Array.isArray(raw.reaches) ? raw.reaches.filter((id): id is string => typeof id === 'string' && GROUP_MAC_ID.test(id)).slice(0, 64) : []
    const left = Object.fromEntries(Object.entries((raw.left && typeof raw.left === 'object' ? raw.left : {}) as Record<string, unknown>).filter((entry): entry is [string, number] => GROUP_ID.test(entry[0]) && isCount(entry[1], GROUP_VERSION_MAX)).slice(0, GROUP_ROWS_MAX))
    const had = Array.isArray(raw.had) ? raw.had.filter((id): id is string => typeof id === 'string' && GROUP_MAC_ID.test(id)).slice(0, GROUP_ROWS_MAX) : []
    const own = readOwnLogins(raw.own)
    const reach = readReach(mac.reach)
    const user = (mac.reach && typeof mac.reach === 'object' ? mac.reach : {}) as Record<string, unknown>
    const userRefused = mac.userRefused === true || (typeof user.user === 'string' && !isGroupUser(user.user))
    const problems = Array.isArray(mac.problems) ? GROUP_PROBLEMS.filter((problem) => (mac.problems as unknown[]).includes(problem)) : []
    return {
        mac: {
            id: mac.id, name: groupMacName(mac.name) || mac.id.slice(0, 8), ...(typeof mac.version === 'string' && /^[0-9A-Za-z.+-]{1,32}$/.test(mac.version) ? { version: mac.version } : {}), ...(typeof mac.was === 'string' && GROUP_MAC_ID.test(mac.was) ? { was: mac.was } : {}),
            ...(problems.length ? { problems } : {}), ...(reach ? { reach } : {}), ...(userRefused ? { userRefused: true as const } : {}),
            ...(Array.isArray(mac.features) ? { features: mac.features.filter((name): name is string => typeof name === 'string' && /^[a-z0-9-]{1,40}$/.test(name)).slice(0, 20) } : {})
        },
        group, reaches, ...(own ? { own } : {}), ...(Object.keys(left).length ? { left } : {}), ...(had.length ? { had } : {})
    }
}

export function readGroupTold(value: unknown): GroupTold | null {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const group = readGroupData(raw)
    if (!group || typeof raw.from !== 'string' || !GROUP_MAC_ID.test(raw.from) || typeof raw.to !== 'string' || !GROUP_MAC_ID.test(raw.to)) return null
    const entries: NonNullable<GroupTold['entries']> = {}
    for (const [id, value] of Object.entries((raw.entries && typeof raw.entries === 'object' ? raw.entries : {}) as Record<string, Record<string, unknown>>).slice(0, GROUP_ROWS_MAX)) {
        if (!GROUP_MAC_ID.test(id) || !value || typeof value !== 'object') continue
        // checked again where the entry is made, by the rules of Settings
        entries[id] = { ...(typeof value.defaultCwd === 'string' ? { defaultCwd: value.defaultCwd.slice(0, 1024) } : {}), ...(typeof value.account === 'string' ? { account: value.account.slice(0, 64) } : {}) }
    }
    const seen = (raw.seen && typeof raw.seen === 'object' ? raw.seen : {}) as Record<string, unknown>
    return {
        ...group, from: raw.from, to: raw.to, ...(Object.keys(entries).length ? { entries } : {}),
        ...(isGroupHost(seen.host) && isPort(seen.port) ? { seen: { host: seen.host, port: seen.port } } : {})
    }
}

export const liveRows = (group: GroupData | null): GroupRow[] => (group?.rows ?? []).filter((row) => !row.removed)

/** The higher version counts; on a tie the removal does, and between two equal ones both Macs pick the same. */
export function newerRow(a: GroupRow, b: GroupRow): GroupRow {
    if (a.version !== b.version) return a.version > b.version ? a : b
    if (!!a.removed !== !!b.removed) return a.removed ? a : b
    const key = (row: GroupRow): string => `${row.by}\n${row.at}\n${row.name}`
    const kept = key(a) <= key(b) ? a : b
    if (a.by !== b.by || a.at !== b.at) return kept
    // the same change, and one of the two may have come by a build that drops these: they are still true
    const over = [...new Set([...(a.hasLogin?.over ?? []), ...(b.hasLogin?.over ?? [])])].sort()
    return { ...kept, ...(kept.hasLogin && over.length ? { hasLogin: { ...kept.hasLogin, over } } : {}), ...(a.noLogins || b.noLogins ? { noLogins: true as const } : {}), ...(a.again || b.again ? { again: true as const } : {}) }
}

/** Old id to new, from every row that says so. Where they lead in a circle (an id came back) the oldest word gives way. */
function newIds(rows: readonly GroupRow[]): Map<string, GroupRow> {
    const next = new Map<string, GroupRow>()
    const end = (id: string): string => {
        while (next.has(id)) id = next.get(id)!.now!
        return id
    }
    const key = (row: GroupRow): string => `${row.id}\n${row.now}\n${row.by}\n${row.at}`
    for (const row of rows.filter((entry) => entry.removed && entry.now).sort((x, y) => y.version - x.version || (key(x) < key(y) ? -1 : 1))) {
        if (!next.has(row.id) && end(row.now!) !== row.id) next.set(row.id, row)
    }
    return next
}

/**
 * Rows by id, the newer one of each. A Mac counts its versions on under a new id, so what the person did to it under an
 * old one, without knowing of the new, is done to the one it has now: taken out, it stays out, and added since, it is in.
 */
export function mergeRows(a: readonly GroupRow[], b: readonly GroupRow[]): GroupRow[] {
    const said = [...a, ...b]
    const moved = newIds(said)
    const rows = new Map<string, GroupRow>()
    const put = (row: GroupRow): void => void rows.set(row.id, rows.has(row.id) ? newerRow(rows.get(row.id)!, row) : row)
    for (let row of said) {
        let move = row.now ? undefined : moved.get(row.id)
        while (move && !(row.again && !move.again) && (row.removed ? row.version >= move.version : row.version > move.version)) {
            put({ ...move, version: row.version, at: row.at, by: row.by })
            const { again: _ofThatId, ...word } = row
            row = { ...word, id: move.now! }
            move = moved.get(row.id)
        }
        put(row)
    }
    const all = [...rows.values()]
    const removed = all.filter((row) => row.removed).sort((x, y) => y.at - x.at || (x.id < y.id ? -1 : 1))
    const live = all.filter((row) => !row.removed)
    return [...live, ...removed.slice(0, Math.max(0, GROUP_ROWS_MAX - live.length))].sort((x, y) => (x.id < y.id ? -1 : 1))
}

/** Macs that were members in `before` and are not in `after`, by every id it went by there; one under a new id is still one. */
export function goneFrom(before: GroupData | null, after: GroupData | null): string[] {
    const now = new Set(liveRows(after).map((row) => row.id))
    return [...new Set(liveRows(before).map((row) => [row.id, idNow(after?.rows ?? [], row.id)]).filter(([, id]) => !now.has(id)).flat())]
}

/** What `rows` say that `known` does not. */
export function rowsMissing(rows: readonly GroupRow[], known: readonly GroupRow[]): GroupRow[] {
    const there = new Map(known.map((row) => [row.id, row]))
    return rows.filter((row) => {
        const kept = there.get(row.id)
        return !kept || row.version > kept.version || (row.version === kept.version && !!row.removed && !kept.removed)
    })
}

/**
 * Two groups become one only when the person confirmed the pair on both sides — the two Macs each have the other in
 * theirs (the same Macs confirmed on two of them at about the same time), under the id it has now or the one it says it
 * had. Anything else is another group.
 */
export function eachHasTheOther(mine: GroupData, me: string, theirs: GroupData, them: string): boolean {
    const has = (group: GroupData, id: string, said: GroupData): boolean => liveRows(group).some((row) => idNow(said.rows, row.id) === id)
    return has(mine, them, theirs) && has(theirs, me, mine)
}

/** How another Mac stands in My Macs. */
export interface GroupMacView {
    id: string
    name: string
    /** Its Remote hosts entries here; none: known, and not registered on this Mac. */
    hostIds: string[]
    /** Registered here, and not answering: when it last did (null: not since this app knows it). */
    off: { asOf: number | null } | null
    /** That Mac answers, its CLI Manager does not: closed, or its Control API is off. */
    appClosed: boolean
    /** Its app is from before decision 0035: it takes part once it is updated. */
    update: boolean
    /** Members it is registered with in both directions, by name. */
    bothWith: string[]
    /** Members it is not (yet), and whether that one is the Mac that is off. One whose app is too old to say is in neither. */
    without: Array<{ name: string; off: boolean }>
    /** Members it has not heard of yet. */
    notTold: string[]
    /** It is in another group, with these Macs. */
    otherGroup: string[] | null
    /** Directions between it and a member that nobody has a login for, and the app was not asked to make. */
    missing: Array<{ from: string; to: string }>
    /** Its logins are made by the app, and some are still to come. */
    setting: boolean
    /** It never answered under the name the app gave it: the person may sign in again. */
    signIn: string | null
    /** What it says stands in the way there. */
    problems: GroupProblem[]
    /** Found only on this network: it gave no Tailscale name. */
    sameNetwork: boolean
}

/** A Mac that was taken out on this one, until it and every member have heard. */
export interface LeavingMacView {
    id: string
    name: string
    /** `told`: over ssh, and its app has not read it; `done`: it has, and cleaned its side; `no_way`: this Mac cannot reach it. */
    itself: 'waiting' | 'told' | 'done' | 'no_way'
    /** Members that have it off, this Mac first. */
    doneOn: string[]
    waiting: string[]
}

/** What taking a Mac out would do, before the person confirms it. */
export interface GroupRemovePlan {
    id: string
    name: string
    /** The other members, this Mac first. */
    from: string[]
    /** How many names it has here: every one goes. */
    names: number
    /** CLI Manager made logins between it and some of them: those lines and keys go. */
    madeLogins: boolean
    /** Members it can still sign in on with a key the person set up, and members that can on it. */
    ownInto: string[]
    ownFrom: string[]
    /** The same where it is not known. */
    unknownInto: string[]
    unknownFrom: string[]
    off: boolean
    /** Members that are off: they take it off when they are on. */
    offMembers: string[]
}

/** The plan names a login, or a doubt about one, that `shown` did not. */
export function saysMoreOfLogins(plan: GroupRemovePlan, shown: Partial<Record<keyof GroupRemovePlan, unknown>>): boolean {
    const read = (key: keyof GroupRemovePlan): string[] => (Array.isArray(shown[key]) ? shown[key] : []).filter((name): name is string => typeof name === 'string')
    const isMore = (names: string[], known: string[]): boolean => {
        const left = [...known]
        return names.some((name) => {
            const at = left.indexOf(name)
            if (at >= 0) left.splice(at, 1)
            return at < 0
        })
    }
    return isMore(plan.ownInto, read('ownInto')) || isMore(plan.ownFrom, read('ownFrom'))
        || isMore(plan.unknownInto, [...read('ownInto'), ...read('unknownInto')]) || isMore(plan.unknownFrom, [...read('ownFrom'), ...read('unknownFrom')])
}

/** A Mac the person could take into the group: listed here, and its app told its id when asked directly. */
export interface GroupCandidate {
    id: string
    name: string
    hostIds: string[]
    /** Its other names here (one Mac listed twice). */
    otherNames: string[]
    off: boolean
    update: boolean
    /** It has an entry for this Mac too; null: not known. */
    reachesBack: boolean | null
    /** The other candidates it has an entry for, by id; null: not known. */
    reaches: string[] | null
    otherGroup: string[] | null
    /** Directions that need a login made by the app: who will sign in to whom. */
    needs: GroupLogin[]
}

export interface MacGroupView {
    me: { id: string; name: string; address: string | null; fingerprint: string | null; problem: GroupProblem | null; /** Remote Login does not let anyone in as this user. */ off: boolean }
    /** null: no group yet — decision 0034's range stands. */
    macs: GroupMacView[] | null
    /** Macs taken out here that some Mac has not heard of yet. */
    leaving: LeavingMacView[]
    candidates: GroupCandidate[]
    /** «Not now» was pressed for just these candidates. */
    dismissed: boolean
    /** This Mac's Control API is off: no other Mac is reached. */
    apiOff: boolean
}

/** What adding a Mac would change, before the person confirms it. */
export interface GroupAddPlan {
    name: string
    address: string
    version: string
    fingerprint: string
    sameNetwork: boolean
    /** Everyone who will be able to open each other's terminals, the new one last. */
    macs: string[]
    /** Lines `~/.ssh/authorized_keys` gets, by Mac. */
    lines: Array<{ name: string; count: number }>
    off: string[]
    /** Macs listed here that are in no group: as soon as there is one, nothing is shared with them any more. */
    leftOut: string[]
}

export type GroupAddStep =
    | { step: 'signin' }
    /** It is a member that was waiting for this sign-in: the rest goes on by itself. */
    | { step: 'done' }
    | { step: 'confirm'; plan: GroupAddPlan }
    /** `again`: looking once more may help. `remoteLogin`: it may be off there. */
    | { step: 'error'; message: string; again?: boolean; remoteLogin?: boolean; /** The host key is another one, and the person may take the new one. */ newKey?: boolean }

export type GroupChip = { tone: 'ok' | 'wait' | 'off' | 'warn'; text: string }

const list = (names: readonly string[]): string => names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
export const macNames = list

/** The chip beside a member's name and the lines under it. `clock`: how a time is written. */
export function groupMacWords(mac: GroupMacView, clock: (at: number) => string): { chip: GroupChip; notes: string[]; warnings: string[] } {
    const notes: string[] = []
    const warnings: string[] = []
    const total = mac.bothWith.length + mac.without.length
    if (mac.otherGroup) {
        return { chip: { tone: 'warn', text: 'In another group' }, notes, warnings: [`It is in a group with ${list(mac.otherGroup) || 'other Macs'}. Take it out there first.`] }
    }
    if (mac.update) {
        return { chip: { tone: 'warn', text: 'Update needed' }, notes, warnings: ['Its CLI Manager is too old for groups. This Mac can open sessions there; the rest follows after the update. Until then it also shares with every Mac it lists, as before.'] }
    }
    warnings.push(...mac.problems.map((problem) => GROUP_PROBLEM_TEXT[problem]))
    if (mac.sameNetwork) notes.push('Reached on the same network only.')
    if (mac.setting && mac.off?.asOf === null) {
        return { chip: { tone: 'wait', text: `Registering · 0 of ${total}` }, notes, warnings: ['It has not answered under its new login yet.', ...warnings] }
    }
    if (!mac.hostIds.length) return { chip: { tone: 'wait', text: 'Not registered here' }, notes, warnings: ['This Mac has no entry for it, so it is not reached from here.'] }
    if (mac.appClosed) return { chip: { tone: 'off', text: 'CLI Manager closed' }, notes: ['CLI Manager does not answer there: it is closed, or its Control API is off.'], warnings }
    if (mac.off) {
        if (mac.notTold.length) notes.push(`Has not been told about ${list(mac.notTold)} yet. It hears of it when it is on.`)
        return { chip: { tone: 'off', text: mac.off.asOf === null ? 'Off' : `Off · as of ${clock(mac.off.asOf)}` }, notes, warnings }
    }
    if (!mac.without.length && !mac.notTold.length && !mac.problems.length) return { chip: { tone: 'ok', text: 'Registered both ways' }, notes, warnings }
    if (mac.bothWith.length) notes.push(`Registered both ways with ${list(mac.bothWith)}.`)
    const waiting = mac.without.filter((other) => other.off).map((other) => other.name)
    const missing = mac.without.filter((other) => !other.off).map((other) => other.name)
    if (missing.length) warnings.push(mac.setting ? `Not both ways with ${list(missing)} yet — CLI Manager keeps trying.` : `Not registered both ways with ${list(missing)}.`)
    if (waiting.length) {
        const one = waiting.length === 1
        warnings.push(mac.setting ? `${list(waiting)} ${one ? 'is' : 'are'} off — ${one ? 'it registers by itself when it is' : 'they register by themselves when they are'} on.` : `${list(waiting)} ${one ? 'is' : 'are'} off.`)
    }
    if (mac.notTold.length) warnings.push(`It has not been told about ${list(mac.notTold)} yet.`)
    return { chip: { tone: 'wait', text: `${mac.setting ? 'Registering' : 'Registered'} · ${mac.bothWith.length} of ${total}` }, notes, warnings }
}
