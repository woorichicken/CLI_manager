/**
 * The person's Macs as one group (decision 0035): who is in it, how two Macs' knowledge of it becomes one, and what a
 * row of Settings › Remote hosts › My Macs says. Pure — main, the Control API and the window use the same rules.
 */

/** A full mesh of ten is what was measured (decision 0030); an eleventh Mac is refused. */
export const GROUP_MACS_MAX = 10
/** Members and the marks of removed ones that are kept; the oldest removed go first. */
export const GROUP_ROWS_MAX = 40
export const GROUP_VERSION_MAX = 1_000_000

export const GROUP_MAC_ID = /^[A-Za-z0-9-]{1,64}$/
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
    /** The same Mac under the id it has now (removed rows only). */
    now?: string
}

export interface GroupData {
    id: string
    rows: GroupRow[]
}

/** What one Mac says of itself and the group when it is asked directly (`GET /v1/group`). */
export interface GroupInfo {
    /** `was`: the id the group knows it by, when its own has changed since. */
    mac: { id: string; name: string; was?: string }
    group: GroupData | null
    /** The Macs its own Remote hosts entries lead to. */
    reaches: string[]
}

/** What the confirming Mac writes on another one, over its own ssh. */
export interface GroupTold extends GroupData {
    from: string
    /** The Mac it is meant for: an entry that leads elsewhere by now tells the wrong Mac nothing. */
    to: string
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
    return { id: raw.id, name: groupMacName(raw.name) || raw.id.slice(0, 8), version: raw.version, ...(raw.removed === true ? { removed: true as const } : {}), at: raw.at, by: raw.by, ...(raw.removed === true && typeof raw.now === 'string' && GROUP_MAC_ID.test(raw.now) ? { now: raw.now } : {}) }
}

/** A group as another Mac or the disk gives it, or null when any part of it is not one: half a group is not taken. */
export function readGroupData(value: unknown): GroupData | null {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    if (typeof raw.id !== 'string' || !GROUP_ID.test(raw.id) || !Array.isArray(raw.rows) || raw.rows.length > GROUP_ROWS_MAX) return null
    const rows = raw.rows.map(readRow)
    if (rows.some((row) => !row) || new Set(rows.map((row) => row!.id)).size !== rows.length) return null
    return { id: raw.id, rows: rows as GroupRow[] }
}

export function readGroupInfo(value: unknown): GroupInfo | null {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const mac = (raw.mac && typeof raw.mac === 'object' ? raw.mac : {}) as Record<string, unknown>
    if (typeof mac.id !== 'string' || !GROUP_MAC_ID.test(mac.id)) return null
    const group = raw.group === null || raw.group === undefined ? null : readGroupData(raw.group)
    if (raw.group && !group) return null
    const reaches = Array.isArray(raw.reaches) ? raw.reaches.filter((id): id is string => typeof id === 'string' && GROUP_MAC_ID.test(id)).slice(0, 64) : []
    return {
        mac: { id: mac.id, name: groupMacName(mac.name) || mac.id.slice(0, 8), ...(typeof mac.was === 'string' && GROUP_MAC_ID.test(mac.was) ? { was: mac.was } : {}) },
        group, reaches
    }
}

export function readGroupTold(value: unknown): GroupTold | null {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const group = readGroupData(raw)
    if (!group || typeof raw.from !== 'string' || !GROUP_MAC_ID.test(raw.from) || typeof raw.to !== 'string' || !GROUP_MAC_ID.test(raw.to)) return null
    return { ...group, from: raw.from, to: raw.to }
}

export const liveRows = (group: GroupData | null): GroupRow[] => (group?.rows ?? []).filter((row) => !row.removed)

/** The higher version counts; on a tie the removal does, and between two equal ones both Macs pick the same. */
export function newerRow(a: GroupRow, b: GroupRow): GroupRow {
    if (a.version !== b.version) return a.version > b.version ? a : b
    if (!!a.removed !== !!b.removed) return a.removed ? a : b
    const key = (row: GroupRow): string => `${row.by}\n${row.at}\n${row.name}`
    return key(a) <= key(b) ? a : b
}

export function mergeRows(a: readonly GroupRow[], b: readonly GroupRow[]): GroupRow[] {
    const rows = new Map(a.map((row) => [row.id, row]))
    for (const row of b) rows.set(row.id, rows.has(row.id) ? newerRow(rows.get(row.id)!, row) : row)
    const all = [...rows.values()]
    const removed = all.filter((row) => row.removed).sort((x, y) => y.at - x.at || (x.id < y.id ? -1 : 1))
    const live = all.filter((row) => !row.removed)
    return [...live, ...removed.slice(0, Math.max(0, GROUP_ROWS_MAX - live.length))].sort((x, y) => (x.id < y.id ? -1 : 1))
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
 * theirs (the same Macs confirmed on two of them at about the same time). Anything else is another group.
 */
export function eachHasTheOther(mine: GroupData, me: string, theirs: GroupData, them: string): boolean {
    return liveRows(mine).some((row) => row.id === them) && liveRows(theirs).some((row) => row.id === me)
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
}

export interface MacGroupView {
    me: { id: string; name: string }
    /** null: no group yet — decision 0034's range stands. */
    macs: GroupMacView[] | null
    candidates: GroupCandidate[]
    /** «Not now» was pressed for just these candidates. */
    dismissed: boolean
    /** This Mac's Control API is off: no other Mac is reached. */
    apiOff: boolean
}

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
    if (!mac.hostIds.length) return { chip: { tone: 'wait', text: 'Not registered here' }, notes, warnings: ['This Mac has no entry for it, so it is not reached from here.'] }
    if (mac.appClosed) return { chip: { tone: 'off', text: 'CLI Manager closed' }, notes: ['CLI Manager does not answer there: it is closed, or its Control API is off.'], warnings }
    if (mac.off) {
        if (mac.notTold.length) notes.push(`Has not been told about ${list(mac.notTold)} yet. It hears of it when it is on.`)
        return { chip: { tone: 'off', text: mac.off.asOf === null ? 'Off' : `Off · as of ${clock(mac.off.asOf)}` }, notes, warnings }
    }
    if (!mac.without.length && !mac.notTold.length) return { chip: { tone: 'ok', text: 'Registered both ways' }, notes, warnings }
    if (mac.bothWith.length) notes.push(`Registered both ways with ${list(mac.bothWith)}.`)
    const waiting = mac.without.filter((other) => other.off).map((other) => other.name)
    const missing = mac.without.filter((other) => !other.off).map((other) => other.name)
    if (missing.length) warnings.push(`Not registered both ways with ${list(missing)}.`)
    if (waiting.length) warnings.push(`${list(waiting)} ${waiting.length > 1 ? 'are' : 'is'} off.`)
    if (mac.notTold.length) warnings.push(`It has not been told about ${list(mac.notTold)} yet.`)
    return { chip: { tone: 'wait', text: `Registered · ${mac.bothWith.length} of ${total}` }, notes, warnings }
}
