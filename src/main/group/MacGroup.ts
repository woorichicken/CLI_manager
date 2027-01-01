import { createHash, randomUUID } from 'crypto'
import {
    aliasMac, appLogin, eachHasTheOther, goneFrom, GROUP_FEATURES, GROUP_MAC_ID, GROUP_MACS_MAX, GROUP_VERSION_MAX, groupMacName, groupOf, heardCards, idNow, isGroupUser, KEEPS_NO_LOGINS, liveRows, macNames, mergeRows, namesOwnLogin, readGroupCard, readGroupData,
    readGroupInfo, rowsMissing, sameCard, saysMoreOfLogins, userRefusedText, type GroupCandidate, type GroupCard, type GroupData, type GroupInfo, type GroupMacView, type GroupOwnLogins, type GroupRemovePlan, type GroupProblem, type GroupReach, type GroupRow,
    type GroupLogin, type GroupShown, type GroupTold, type LeavingMacView, type MacGroupView
} from '../../shared/macGroup'
import type { AppliedLogins } from './GroupLogins'
import { keyFingerprint } from './selfReach'
import type { HostSessionsHost } from '../HostSessions'

export const MAC_GROUP_KEY = 'macGroup'
/** A Mac that was told and has not taken it is told again this often: its app may be closed, and reads it at its start. */
export const TELL_AGAIN_MS = 60_000
/** A Mac that was taken out and does not answer is tried less and less often, down to this. */
export const TELL_LEAVING_MAX_MS = 10 * 60_000
/** One that was told is asked whether its app has read it, first after this. */
const ASK_LEAVING_MS = 5_000
const FIND_AT_ONCE = 4

/** A Mac this one lists, as it stands: from its own answers over the entries that lead to it. */
export interface GroupDirectMac {
    /** Null until it answered once. */
    id: string | null
    name: string
    host: HostSessionsHost
    /** Its Remote hosts entries here, by id. */
    hostIds: string[]
    /** The same with where each leads. */
    entries: Array<{ hostId: string; destination: string }>
    otherNames: string[]
    reachable: boolean
    /** Reachable, and it answered one of the last looks. */
    isFresh: boolean
    /** The Mac answers and its app does not. */
    appClosed: boolean
    asOf: number | null
    /** Changes whenever what it would say of the group does; null: its app is from before decision 0035; undefined: it has not answered since this app started. */
    mark: string | null | undefined
    /** The Mac that answered over this entry before this one did. */
    was: string | null
}

export interface MacGroupDeps {
    store: { get(key: string): unknown; set(key: string, value: unknown): void }
    me(): { id: string; name: string }
    macs(): GroupDirectMac[]
    /** The ids of the Macs an entry here leads to. Asked with every answer, so without looking at anything else. */
    reached(): string[]
    /** The same of the entries the person made, without the group's. */
    ownLogins(): GroupOwnLogins
    /** This Mac's Control API is on: off, no other Mac is reached. */
    apiOn?(): boolean
    version?: string
    /** Something of this machine that a copied disk does not take along. */
    machine?(): string
    /** Asks a Mac what it says of itself and the group, over its own ssh. */
    ask(host: HostSessionsHost): Promise<unknown>
    /** Keeps what this Mac says, where the others read it over ssh. */
    say?(text: string): void
    tell(host: HostSessionsHost, told: GroupTold): Promise<void>
    /** This Mac's half of the logins the group makes; none: a build or a test without them. */
    logins?: { apply(group: GroupData | null, heard?: Pick<GroupTold, 'entries' | 'seen'>, leaving?: Record<string, GroupCard>, isCurrent?: () => boolean): Promise<AppliedLogins>; find(group: GroupData | null, macId: string, leaving?: Record<string, GroupCard>): Promise<boolean> }
    /** How this Mac is signed in to, as last read. */
    reach?(): GroupReach | null
    /** What this Mac's own entries say of the members, for the ones the others make. */
    entries?(): NonNullable<GroupTold['entries']>
    /** These Macs are out: their entries here go, and the sessions that run on them leave the list and run on. */
    drop?(entries: Array<{ hostId: string; destination: string }>, macIds: readonly string[]): void
    /** Who is in the group changed: what is shared with whom does too. */
    onRange(): void
    /** Ends the connection the person signed in for. */
    closeDoor?(destination: string): void
    /** Something My Macs shows changed. */
    onChange(): void
    now?(): number
    newGroupId?(): string
}

interface Seen {
    mark: string
    info: GroupInfo
}

interface Kept {
    group: GroupData | null
    /** The id this Mac has in the group; its own can change (a store that was restored or lost). */
    me: string | null
    /** The machine this was kept on. */
    machine: string | null
    /** By Mac id: what it last said, so a Mac that is off still shows what it had heard. */
    seen: Record<string, Seen>
    /** Groups this Mac was taken out of, with the version that did it: an older word of a Mac that has not heard is not a new invitation. */
    left: Record<string, number>
    /** Ids this Mac had in groups it is out of, before the one it has now: whoever took it out may know only such a one. */
    had: string[]
    /** Other ids this group goes by at a Mac that has not heard: of the groups that Macs added to it still held, and every id it lost to a lower one. */
    aliases: string[]
    /** The candidates «Not now» was pressed for. */
    notNow: string[]
    /** Macs added here that have not answered under their new login: the address the person signed in at. */
    doors: Record<string, KeptDoor>
    /** Macs taken out here, until they and every member have heard. */
    leaving: Record<string, Leaving>
    /** By member with an entry of the person's own: the address the group knows it by. */
    addresses: Record<string, string>
}

/** What is left to do for a Mac that was taken out here. */
interface Leaving {
    name: string
    /** Where it was reached from here; null: from nowhere, so it hears from another Mac. */
    destination: string | null
    /** The app's login to it, kept until it was told. */
    card: GroupCard | null
    /** It never answered under that login: the connection the person signed in for is the way that is known to work. */
    door: KeptDoor | null
    /** The group without it, as it is told. */
    group: GroupData
    /** The ids that group went by when it was taken out: it may know another one than the group is told under. */
    ids: string[]
    told: boolean
    /** It said itself that it is out. */
    done: boolean
}

const LEFT_MAX = 16

const readIdList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string').slice(-LEFT_MAX) : [])

function readLeaving(value: unknown): Leaving | null {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const group = readGroupData(raw.group)
    if (!group || typeof raw.name !== 'string') return null
    return { name: groupMacName(raw.name), destination: typeof raw.destination === 'string' ? raw.destination : null, card: readGroupCard(raw.card), door: readDoor(raw.door), group, ids: readIdList(raw.ids), told: raw.told === true, done: raw.done === true }
}

/** Where a new Mac was signed in to. The connection is kept a few minutes; with a key of the person's own it opens again. */
export interface Door {
    destination: string
    address: string
    seen: { host: string; port: number } | null
}

interface KeptDoor extends Door {
    /** A key of the person's own opens it: it can be used at any time. */
    own: boolean
    at: number
}

/** A connection the person signed in for by hand is used this long to tell the new Mac, then closed. */
export const DOOR_MS = 600_000

/** A Mac the person signed in to and confirmed, not registered here before. */
export interface NewMac {
    id: string
    name: string
    /** A key of the person's own lets this Mac in there too. The app makes its login all the same: the group does not rest on a key it knows nothing of. */
    ownLogin: boolean
    card: GroupCard
    door: Door
    /** What it says of the group, when it was taken out and has not heard. */
    said?: Pick<GroupInfo, 'group' | 'left'>
}

function readDoor(value: unknown): KeptDoor | null {
    const raw = (value && typeof value === 'object' ? value : {}) as Partial<KeptDoor>
    if (typeof raw.destination !== 'string' || typeof raw.address !== 'string') return null
    return { destination: raw.destination, address: raw.address, seen: raw.seen && typeof raw.seen.host === 'string' && typeof raw.seen.port === 'number' ? raw.seen : null, own: raw.own === true, at: typeof raw.at === 'number' ? raw.at : 0 }
}

function readKept(value: unknown): Kept {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const seen: Record<string, Seen> = {}
    for (const [id, entry] of Object.entries((raw.seen && typeof raw.seen === 'object' ? raw.seen : {}) as Record<string, { mark?: unknown; info?: unknown }>)) {
        const info = readGroupInfo(entry?.info)
        // kept by an app that did not read `own`: asked once more, as its mark may be the same
        if (GROUP_MAC_ID.test(id) && info && typeof entry.mark === 'string') seen[id] = { mark: info.own ? entry.mark : '', info }
    }
    const left = Object.entries((raw.left && typeof raw.left === 'object' ? raw.left : {}) as Record<string, unknown>).filter((entry): entry is [string, number] => typeof entry[1] === 'number')
    return {
        group: readGroupData(raw.group),
        me: typeof raw.me === 'string' && GROUP_MAC_ID.test(raw.me) ? raw.me : null,
        machine: typeof raw.machine === 'string' ? raw.machine : null,
        seen,
        left: Object.fromEntries(left.slice(-LEFT_MAX)),
        had: readIdList(raw.had),
        aliases: readIdList(raw.aliases),
        addresses: Object.fromEntries(Object.entries((raw.addresses && typeof raw.addresses === 'object' ? raw.addresses : {}) as Record<string, unknown>).filter((entry): entry is [string, string] => GROUP_MAC_ID.test(entry[0]) && typeof entry[1] === 'string')),
        notNow: Array.isArray(raw.notNow) ? raw.notNow.filter((id): id is string => typeof id === 'string') : [],
        leaving: Object.fromEntries(Object.entries((raw.leaving && typeof raw.leaving === 'object' ? raw.leaving : {}) as Record<string, unknown>).flatMap(([id, entry]) => {
            const left = GROUP_MAC_ID.test(id) ? readLeaving(entry) : null
            return left ? [[id, left]] : []
        })),
        doors: Object.fromEntries(Object.entries((raw.doors && typeof raw.doors === 'object' ? raw.doors : {}) as Record<string, unknown>).flatMap(([id, entry]) => {
            const door = GROUP_MAC_ID.test(id) ? readDoor(entry) : null
            return door ? [[id, door]] : []
        }))
    }
}

export type GroupAnswer = { ok: true } | { ok: false; message: string }
/** By id; `leftOut`: listed Macs a first group stops sharing with, by name. `needs`: refused only because these ssh logins would have to be made. */
export type JoinAnswer = { ok: true; joined: string[]; already: string[]; leftOut: string[] }
    /** `update`, `silent`: Macs whose build is too old for a call to add one, and that did not say. */
    | { ok: false; message: string; needs?: GroupLogin[]; update?: string[]; silent?: string[] }
/** What the person agreed to in a window: with another list by the time it is its turn, nothing is written. */
export interface Agreed { shown?: GroupShown; /** False: they pressed Cancel since. */ isWanted?: () => boolean }
export const CHANGED_SINCE_SHOWN = 'Your Macs are not the ones listed above any more. Look at the new list and press again — nothing was changed.'

/**
 * The person's Macs as one group (decision 0035). The person confirms it on one Mac; that Mac tells the others, each
 * over its own ssh, never through the exchange. The Control API may ask this Mac for it (`joinByCall`, `remove`), and
 * only a caller on this Mac; what another Mac says of itself there changes nothing. Every step can be done twice without
 * harm: what is left goes on when a Mac answers, also after this app was closed.
 */
export class MacGroup {
    private kept!: Kept
    private readonly machine: string | null
    private readIn: { saved: unknown; group: GroupData | null } | null = null
    private looking: Promise<void> | null = null
    private again = false
    private problems: GroupProblem[] = []
    private appliedAt = 0
    private applying: Promise<void> = Promise.resolve()
    private joining: Promise<unknown> = Promise.resolve()
    /** By the taking out, not by the Mac: one that was in again meanwhile is told at once. */
    private readonly leavingTried = new WeakMap<Leaving, { at: number; times: number }>()
    private said = ''
    private finding: Promise<void> | null = null
    private readonly told = new Map<string, { mark: string; group: string; at: number }>()

    constructor(private readonly deps: MacGroupDeps) {
        this.machine = deps.machine?.() || null
        this.load()
    }

    load(): void {
        this.kept = this.keptIn(this.deps.store.get(MAC_GROUP_KEY))
    }

    groupIn(saved: unknown): GroupData | null {
        if (this.readIn && this.readIn.saved === saved) return this.readIn.group
        const { group } = this.keptIn(saved)
        this.readIn = { saved, group }
        return group
    }

    private keptIn(saved: unknown): Kept {
        const { machine } = this
        const kept = readKept(saved)
        // a disk copied to another Mac (Migration Assistant) brings the group along: that one is new, and nobody confirmed it
        if (kept.group && machine && kept.machine && machine !== kept.machine) return { ...readKept(null), machine }
        return { ...kept, machine: machine ?? kept.machine }
    }

    private now(): number {
        return this.deps.now?.() ?? Date.now()
    }

    private save(): void {
        this.deps.store.set(MAC_GROUP_KEY, this.kept)
        this.deps.onChange()
    }

    private setGroup(group: GroupData | null, me: string | null, heard?: Pick<GroupTold, 'entries' | 'seen'>): void {
        // a group that only ends here (it was never taken elsewhere) leaves the entries; a Mac taken out does not
        this.dropMacs(group ? goneFrom(this.kept.group, group) : [])
        // taken in again, on whichever Mac: the word that it is out is not told any more
        const members = new Set(liveRows(group).map((row) => row.id))
        for (const id of Object.keys(this.kept.leaving)) if (members.has(id) || members.has(idNow(group?.rows ?? [], id))) delete this.kept.leaving[id]
        this.kept.group = group
        this.kept.me = me
        this.save()
        this.deps.onRange()
        void this.applyLogins(heard)
    }

    private dropMacs(macIds: readonly string[]): void {
        const gone = macIds.filter((id) => id !== this.deps.me().id)
        if (!gone.length) return
        for (const id of gone) delete this.kept.seen[id]
        this.deps.drop?.(this.deps.macs().filter((mac) => mac.id && gone.includes(mac.id)).flatMap((mac) => mac.entries), gone)
    }

    private idsOf(group: Pick<GroupData, 'id'>): string[] {
        return [...new Set([...this.kept.aliases, group.id])]
    }

    private alsoKnownAs(...ids: string[]): void {
        this.kept.aliases = [...new Set([...this.kept.aliases, ...ids])].slice(-LEFT_MAX)
    }

    /** This Mac is in no group any more, as of this version of its row: an older word of a member does not bring it back. */
    private leave(groupId: string, version: number, gone: readonly string[]): void {
        const ids = this.idsOf({ id: groupId })
        const rest = Object.entries(this.kept.left).filter(([id]) => !ids.includes(id))
        this.kept.left = Object.fromEntries([...rest, ...ids.map((id): [string, number] => [id, Math.max(version, id === groupId ? 0 : this.kept.left[id] ?? 0)])].slice(-LEFT_MAX))
        const rows = this.kept.group?.rows ?? []
        const me = this.deps.me().id
        this.kept.had = [...new Set([...this.kept.had, ...rows.filter((row) => row.id !== me && idNow(rows, row.id) === me).map((row) => row.id)])].slice(-LEFT_MAX)
        this.kept.aliases = []
        this.dropMacs(gone)
        this.setGroup(null, null)
    }

    /** Entries the app made for a Mac that is in no group with this one: nothing knows how to reach it by that name. */
    private dropDead(): void {
        const rows = this.kept.group?.rows ?? []
        const alive = new Set([...liveRows(this.kept.group).map((row) => row.id), ...rows.filter((row) => row.now).map((row) => row.id)])
        const dead = this.deps.macs().flatMap((mac) => mac.entries).filter((entry) => { const id = aliasMac(entry.destination); return id !== null && !alive.has(id) })
        if (dead.length) this.deps.drop?.(dead, [])
    }

    private leavingCards(): Record<string, GroupCard> {
        return Object.fromEntries(Object.entries(this.kept.leaving).flatMap(([id, left]) => (left.card && !left.done ? [[id, left.card]] : [])))
    }

    /** Also run at the start of the app and now and then: a file another program changed, or Remote Login switched on since. */
    applyLogins(heard?: Pick<GroupTold, 'entries' | 'seen'>): Promise<void> {
        const { logins } = this.deps
        if (!logins) return Promise.resolve()
        // under an id the group does not know every login would look like one too many
        this.followOwnId()
        this.appliedAt = this.now()
        this.applying = this.applying.then(async () => {
            const at = this.kept.group
            const { card, problems } = await logins.apply(at, heard, this.leavingCards(), () => this.kept.group === at)
            this.dropDead()
            const changed = JSON.stringify(problems) !== JSON.stringify(this.problems)
            this.problems = problems
            const group = this.kept.group
            const me = this.deps.me().id
            if (card && group && liveRows(group).some((row) => row.id === me)) {
                this.kept.group = groupOf(group.id, group.rows, { ...group.cards, [me]: card })
                this.save()
                void this.look()
            } else if (changed) this.deps.onChange()
        }).catch((error) => console.warn('[group] could not set up the logins:', error))
        return this.applying
    }

    get group(): GroupData | null {
        return this.kept.group
    }

    /** Decision 0034's things go to this Mac: a member, or anyone listed while there is no group. */
    shares(macId: string): boolean {
        return !this.kept.group || liveRows(this.kept.group).some((row) => row.id === macId)
    }

    members(): string[] {
        return liveRows(this.kept.group).map((row) => row.id)
    }

    /** `target` is where the group knows this member to be: the name the app made for it, or the address it was heard at. */
    isAt(macId: string, target: string): boolean {
        if (!this.members().includes(macId)) return false
        const made = aliasMac(target)
        return made ? idNow(this.kept.group?.rows ?? [], made) === macId : this.kept.addresses[macId] === target
    }

    /** One address a member, until the person's list has it no more. */
    private noteAddress(macId: string, target: string): void {
        if (this.kept.addresses[macId] || aliasMac(target)) return
        const others = Object.entries(this.kept.addresses).filter(([, address]) => address !== target)
        this.kept.addresses = { ...Object.fromEntries(others), [macId]: target }
    }

    private dropAddresses(macs: readonly GroupDirectMac[]): void {
        const listed = new Set(macs.flatMap((mac) => mac.entries.map((entry) => entry.destination)))
        const members = new Set(this.members())
        const kept = Object.entries(this.kept.addresses).filter(([id, address]) => members.has(id) && listed.has(address))
        if (kept.length === Object.keys(this.kept.addresses).length) return
        this.kept.addresses = Object.fromEntries(kept)
        this.save()
    }

    private lacksAddress(mac: GroupDirectMac): boolean {
        return !!mac.id && this.members().includes(mac.id) && !this.kept.addresses[mac.id] && !aliasMac(mac.host.target)
    }

    private others(): string[] {
        const me = this.deps.me().id
        return this.members().filter((id) => id !== me)
    }

    /** What this Mac says when asked. */
    info(): GroupInfo {
        const me = this.deps.me()
        const was = this.kept.group && this.kept.me && this.kept.me !== me.id ? this.kept.me : undefined
        const reach = this.deps.reach?.()
        return {
            mac: { ...me, ...(this.deps.version ? { version: this.deps.version } : {}), ...(was ? { was } : {}), ...(this.problems.length ? { problems: this.problems } : {}), ...(reach ? { reach } : {}), features: [...GROUP_FEATURES] },
            group: this.kept.group, reaches: this.deps.reached(), own: this.deps.ownLogins(), ...(Object.keys(this.kept.left).length ? { left: this.kept.left } : {}), ...(this.kept.had.length ? { had: this.kept.had } : {})
        }
    }

    /** Written before the others hear of the change (`mark`), so what they read is never older than what they heard. */
    keepSaid(): void {
        const text = JSON.stringify(this.info())
        if (text === this.said) return
        this.deps.say?.(text)
        this.said = text
    }

    mark(): string {
        const { mac, group, reaches, own, left } = this.info()
        this.keepSaid()
        return createHash('sha256').update(JSON.stringify([mac.id, mac.was ?? '', mac.problems ?? [], group, reaches, own, left ?? {}])).digest('base64url').slice(0, 12)
    }

    /**
     * The person confirmed these Macs, at this one. Only Macs listed here that said their id when asked directly; each is
     * asked again now, so one that is in another group by now is refused.
     */
    async confirm(macIds: readonly string[], added?: NewMac, agreed?: Agreed): Promise<GroupAnswer> {
        const answer = await this.join(macIds, added, agreed ?? {})
        return answer.ok ? { ok: true } : { ok: false, message: answer.message }
    }

    /** `confirm` for a caller of the Control API: no login is made, and every Mac of the group has to know that. */
    joinByCall(macIds: readonly string[]): Promise<JoinAnswer> {
        return this.join(macIds, undefined, 'call')
    }

    /** One at a time: each sees the group as the one before left it. */
    private join(macIds: readonly string[], added: NewMac | undefined, agreed: Agreed | 'call'): Promise<JoinAnswer> {
        const run = (): Promise<JoinAnswer> => this.joinNow(macIds, added, agreed)
        const next = this.joining.then(run, run)
        this.joining = next.catch(() => undefined)
        return next
    }

    private directMacs(): Map<string, GroupDirectMac> {
        return new Map(this.deps.macs().flatMap((mac): Array<[string, GroupDirectMac]> => (mac.id ? [[mac.id, mac]] : [])))
    }

    /** Who would join as things stand, or why nobody can. */
    private joiners(macIds: readonly string[], added?: NewMac): { adding: string[]; already: string[]; direct: Map<string, GroupDirectMac> } | string {
        const me = this.deps.me()
        const direct = this.directMacs()
        const members = new Set(this.members())
        const asked = [...new Set(macIds)]
        const adding = asked.filter((id) => id !== me.id && !members.has(id))
        if (!added && (!asked.length || (!members.size && !adding.length))) return 'Pick at least one other Mac.'
        if (added && (members.has(added.id) || added.id === me.id)) return `${added.name} is one of your Macs already.`
        if (adding.some((id) => !direct.has(id))) return 'One of these Macs is not in Remote hosts here any more. Nothing was changed.'
        if (members.size + adding.length + (added ? 1 : 0) + (members.size ? 0 : 1) > GROUP_MACS_MAX) return `A group holds at most ${GROUP_MACS_MAX} Macs. Nothing was changed.`
        return { adding, already: asked.filter((id) => !adding.includes(id)), direct }
    }

    private async joinNow(macIds: readonly string[], added: NewMac | undefined, agreed: Agreed | 'call'): Promise<JoinAnswer> {
        const no = (message: string): JoinAnswer => ({ ok: false, message })
        const byCall = agreed === 'call'
        const isWanted = (): boolean => byCall || agreed.isWanted?.() !== false
        if (!isWanted()) return no('Cancelled. Nothing was changed.')
        this.followOwnId()
        const before = this.joiners(macIds, added)
        if (typeof before === 'string') return no(before)
        const members = this.others()
        const asked = byCall ? [...members, ...before.adding] : before.adding
        const answered = new Map<string, boolean>()
        const heardAt = new Map<string, string>()
        const askAll = (ids: readonly string[], direct: Map<string, GroupDirectMac>): Promise<unknown> => Promise.all(ids.map(async (id) => {
            const mac = direct.get(id)
            answered.set(id, await this.asks(mac))
            if (mac && answered.get(id)) heardAt.set(id, mac.host.target)
        }))
        await askAll(asked, before.direct)
        // one that has something new to say since it was asked may be in another group by now: asked once more, not until it rests
        const since = this.directMacs()
        await askAll(asked.filter((id) => since.get(id)?.mark && since.get(id)!.mark !== before.direct.get(id)?.mark), since)
        // all of it read again: Macs come and go, here and by the word of another member, while these were asked
        if (!isWanted()) return no('Cancelled. Nothing was changed.')
        this.followOwnId()
        const me = this.deps.me()
        const now = this.joiners(macIds, added)
        if (typeof now === 'string') return no(now)
        const { adding, already, direct } = now
        const isSame = (ids: readonly string[]): boolean => {
            // a list the person saw may name this Mac too
            const [was, is] = [ids.filter((id) => id !== me.id), this.others()]
            return was.length === is.length && was.every((id) => is.includes(id))
        }
        if (adding.some((id) => !before.adding.includes(id)) || (byCall && !isSame(members))) return no('Your Macs changed while they were asked. Try again — nothing was changed.')
        if (!byCall && agreed.shown && !isSame(agreed.shown.members)) return no(CHANGED_SINCE_SHOWN)
        if (!adding.length && !added) return { ok: true, joined: [], already, leftOut: [] }
        for (const id of adding) {
            const mac = direct.get(id)!
            // an app that is up and will not say who it is, is not taken for the one it was
            if (mac.reachable && mac.mark && !answered.get(id) && this.kept.seen[id]?.mark !== mac.mark) return no(`${mac.name} did not answer when it was asked. Try again — nothing was changed.`)
            const others = this.elsewhere(id)
            if (others) return no(`${mac.name} is in a group with ${macNames(others) || 'other Macs'}. Take it out there first — nothing was changed.`)
        }
        const nameOf = (id: string): string => (id === me.id ? me.name : direct.get(id)?.name ?? liveRows(this.kept.group).find((row) => row.id === id)?.name ?? id)
        const needs = this.needs(adding).map(({ from, to }): GroupLogin => ({ from: nameOf(from), to: nameOf(to), fromId: from, toId: to }))
        if (byCall) {
            // an app from before the groups is up and has nothing to say of them
            const isBefore = (id: string): boolean => direct.get(id)?.reachable === true && direct.get(id)!.mark === null
            const silent = asked.filter((id) => !answered.get(id) && !isBefore(id))
            const old = asked.filter((id) => isBefore(id) || (answered.get(id) && !this.kept.seen[id]?.info.mac.features?.includes(KEEPS_NO_LOGINS)))
            if (silent.length + old.length) {
                const said = [
                    ...(old.length ? [`${macNames(old.map(nameOf))} ${old.length > 1 ? 'have' : 'has'} a CLI Manager that is too old for this: update it there.`] : []),
                    ...(silent.length ? [`${macNames(silent.map(nameOf))} did not answer, and every Mac of the group has to say it can do this: turn it on, with CLI Manager open and its Control API on (Settings › Agents).`] : [])
                ]
                return { ok: false, update: old.map(nameOf), silent: silent.map(nameOf), message: `${said.join(' ')} The person can still add Macs in Settings › Remote hosts › My Macs. Nothing was changed.` }
            }
            if (needs.length) return { ok: false, needs, message: `${needs.map(({ from, to }) => `${from} cannot open ${to}`).join(', ')}. Nothing was changed.` }
        // where the app makes no logins, none were shown and none will be made
        } else if (this.deps.logins && agreed.shown && needs.some((login) => !agreed.shown!.logins.some(({ from, to }) => from === login.fromId && to === login.toId))) return no(CHANGED_SINCE_SHOWN)
        const at = this.now()
        const isFirst = !this.kept.group
        const group: GroupData = this.kept.group ?? { id: this.deps.newGroupId?.() ?? randomUUID(), rows: [] }
        const over = liveRows(group).filter((row) => row.noLogins).map((row) => row.id)
        const joining = [...adding, ...(added ? [added.id] : [])]
        const said = [...(added?.said ? [added.said] : []), ...joining.flatMap((id) => this.kept.seen[id]?.info ?? [])]
        const othersIds = said.flatMap((info) => (info.group && info.group.id !== group.id && joining.some((id) => liveRows(info.group).some((row) => row.id === id)) ? [info.group.id] : []))
        // the highest version any word about that Mac may still have: of a Mac that did not hear it was out, of what it was
        // to be told, and of the groups the Mac itself says it left
        const old = [...said.map((info) => info.group), ...Object.values(this.kept.leaving).map((left) => left.group)].flatMap((from) => (from?.rows ?? []).map((row) => ({ row, id: idNow(from!.rows, row.id) })))
        const heardOf = (id: string): number => Math.max(0, ...old.filter((word) => word.id === id || word.row.id === id).map(({ row }) => row.version),
            ...(id === me.id ? [this.kept.left] : [this.kept.seen[id]?.info.left, id === added?.id ? added.said?.left : undefined]).flatMap((left) => Object.values(left ?? {})))
        const put = (id: string, name: string, hasLogin?: GroupRow['hasLogin']): GroupRow => {
            // above every taking out known here: one of them may be of this Mac, under an id it had
            const out = [...group.rows, ...old.map(({ row }) => row)].filter((row) => row.removed).map((row) => row.version)
            const known = group.rows.find((row) => row.id === id)
            const had = Math.max(known?.version ?? 0, heardOf(id), ...out)
            return {
                id, name: groupMacName(name) || id.slice(0, 8), version: Math.min(had + 1, GROUP_VERSION_MAX), at, by: me.id,
                ...(hasLogin ? { hasLogin: { ...hasLogin, ...(!byCall && over.length ? { over } : {}) } } : {}), ...(byCall ? { noLogins: true as const } : {}), ...(known?.now || known?.again ? { again: true as const } : {})
            }
        }
        const all = [me.id, ...this.others(), ...adding]
        const rows = adding.map((id) => put(id, this.kept.seen[id]?.info.mac.name ?? direct.get(id)!.name, this.ownLogins(id, all)))
        if (added) rows.push(put(added.id, added.name, { to: [], from: [], ...(added.ownLogin ? { own: [me.id] } : {}) }))
        if (!liveRows(group).some((row) => row.id === me.id)) rows.push(put(me.id, me.name))
        // a group with another id counted its versions by itself, and is merged with this one: a member's row that is not
        // above what it says there would be taken for the older word, and that Mac thrown out
        if (othersIds.length) rows.push(...liveRows(group).filter((row) => !joining.includes(row.id) && heardOf(row.id) >= row.version).map((row) => ({ ...row, version: Math.min(heardOf(row.id) + 1, GROUP_VERSION_MAX), at, by: me.id })))
        const next = groupOf(group.id, mergeRows(group.rows, rows), group.cards, added ? { [added.id]: added.card } : undefined)
        const refused = this.userRefused(next, added)
        if (refused) return no(refused)
        for (const id of joining) delete this.kept.leaving[id]
        if (added) {
            this.kept.doors = { ...this.kept.doors, [added.id]: { ...added.door, own: added.ownLogin, at } }
        }
        this.kept.notNow = []
        this.alsoKnownAs(...othersIds)
        // this Mac is with them under that id again: one that has not heard yet and asks first would take it for gone
        this.kept.left = Object.fromEntries(Object.entries(this.kept.left).filter(([id]) => !othersIds.includes(id)))
        // one that has another address by now is heard there later
        for (const id of adding) if (heardAt.get(id) === direct.get(id)!.host.target) this.noteAddress(id, heardAt.get(id)!)
        this.setGroup(next, me.id)
        const leftOut = isFirst ? this.candidates().map((mac) => mac.name) : []
        void this.look()
        return { ok: true, joined: adding, already, leftOut }
    }

    /**
     * Why the logins `group` asks for cannot be made: the first Mac that would take part in one with an account name no
     * card can hold. Among Macs with logins of their own the name is not used, and does not count.
     */
    private userRefused(group: GroupData, added?: NewMac): string | null {
        const me = this.deps.me().id
        const isRefused = (id: string): boolean => {
            if (id === added?.id) return !isGroupUser(added.card.user)
            const own = id === me ? this.deps.reach?.() : null
            return own ? !isGroupUser(own.user) : this.kept.seen[id]?.info.mac.userRefused === true
        }
        const rows = liveRows(group)
        const row = rows.find(({ id }) => isRefused(id) && rows.some((other) => appLogin(group, id, other.id) || appLogin(group, other.id, id)))
        return row ? userRefusedText(row.id === me ? 'this Mac' : this.deps.macs().find((mac) => mac.id === row.id)?.name ?? row.name) : null
    }

    /** Known before anyone signs in: a new Mac gets logins with every member, so each of them needs a card. */
    cannotAdd(): string | null {
        const me = this.deps.me()
        const own = this.deps.reach?.()
        if (own && !isGroupUser(own.user)) return userRefusedText('this Mac')
        const row = liveRows(this.kept.group).find(({ id }) => id !== me.id && this.kept.seen[id]?.info.mac.userRefused)
        return row ? userRefusedText(this.deps.macs().find((mac) => mac.id === row.id)?.name ?? row.name) : null
    }

    /** `from` can open `to` with a login of the person's own; null: one of them has not said. */
    private opens(from: string, to: string): boolean | null {
        if (from === this.deps.me().id) return this.deps.reached().includes(to)
        const said = this.kept.seen[from]?.info
        if (!said) return null
        // a login of the app's goes with the group it was made for: a Mac that has not heard that it is out still counts it
        const isApps = (group: GroupData | null): boolean => !!group && appLogin(group, from, to)
        if (isApps(said.group) && !isApps(this.kept.group)) return false
        return said.reaches.includes(to)
    }

    /**
     * What is said of the person's own login from `from` to `to` before a Mac is taken out. Where the group's rows and a
     * Mac's own word differ, the one that names a login counts.
     */
    private ownLogin(group: GroupData, from: string, to: string, me: { id: string; own: GroupOwnLogins }, macs: readonly GroupDirectMac[]): 'stays' | 'none' | 'unknown' {
        const seen = this.kept.seen[from]
        const said = from === me.id ? me.own : seen?.info.own
        // it may know `to` by the id that one had before
        if (said?.to.some((id) => idNow(group.rows, id) === to) || namesOwnLogin(group, from, to)) return 'stays'
        // an app from before says where all its entries lead, the group's among them
        if (!said && !appLogin(group, from, to) && this.opens(from, to) === true) return 'stays'
        const isSaidNow = from === me.id || macs.some((mac) => mac.id === from && mac.isFresh && !!mac.mark && mac.mark === seen?.mark)
        return said && !said.unsure && isSaidNow ? 'none' : 'unknown'
    }

    /**
     * For a Mac that is registered already: undefined when every direction between it and `all` is there, or not known —
     * nothing is written anywhere on a guess. Else the ones that are, and the app makes the rest.
     */
    private ownLogins(id: string, all: readonly string[]): GroupRow['hasLogin'] {
        const others = all.filter((other) => other !== id)
        const to = others.filter((other) => this.opens(id, other) !== false)
        const from = others.filter((other) => this.opens(other, id) !== false)
        // beside a Mac whose logins the app makes, every direction this one has by itself is named
        const beside = this.kept.group?.rows.some((row) => row.hasLogin && !row.removed && others.includes(row.id))
        return to.length + from.length === 2 * others.length && !beside ? undefined : { to, from }
    }

    /** Directions between this member and the others that are missing by the word of the Mac they start from. */
    private missing(id: string): Array<{ from: string; to: string }> {
        const group = this.kept.group!
        return liveRows(group).filter((row) => row.id !== id).flatMap(({ id: other }) => [{ from: id, to: other }, { from: other, to: id }])
            .filter(({ from, to }) => !appLogin(group, from, to) && this.opens(from, to) === false)
    }

    /** The person asked for the logins that were found missing after the group was made: this member's become the app's. */
    makeLogins(macId: string): GroupAnswer {
        this.followOwnId()
        const group = this.kept.group
        const row = liveRows(group).find((entry) => entry.id === macId)
        const missing = group && row ? this.missing(macId) : []
        if (!group || !row || !missing.length) return { ok: false, message: 'Nothing is missing any more.' }
        const rest = (made: (other: string) => { from: string; to: string }): string[] => liveRows(group).map((entry) => entry.id)
            .filter((other) => other !== macId && !appLogin(group, made(other).from, made(other).to) && !missing.some((login) => login.from === made(other).from && login.to === made(other).to))
        const over = liveRows(group).filter((entry) => entry.noLogins && entry.id !== macId).map((entry) => entry.id)
        const hasLogin = { to: rest((to) => ({ from: macId, to })), from: rest((from) => ({ from, to: macId })), ...(row.hasLogin?.own ? { own: row.hasLogin.own } : {}), ...(over.length ? { over } : {}) }
        const changed = (entry: GroupRow, login: GroupRow['hasLogin']): GroupRow => ({ ...entry, version: Math.min(entry.version + 1, GROUP_VERSION_MAX), at: this.now(), by: this.deps.me().id, hasLogin: login })
        // the other one's row may still name the direction as one of its own
        const others = liveRows(group).flatMap((entry) => {
            const login = entry.id !== macId ? entry.hasLogin : undefined
            if (!login) return []
            const [to, from] = [login.to.filter((id) => !missing.some((gap) => gap.from === entry.id && gap.to === id)), login.from.filter((id) => !missing.some((gap) => gap.to === entry.id && gap.from === id))]
            return to.length + from.length < login.to.length + login.from.length ? [changed(entry, { ...login, to, from })] : []
        })
        const next = groupOf(group.id, mergeRows(group.rows, [changed({ ...row, noLogins: undefined }, hasLogin), ...others]), group.cards)
        const refused = this.userRefused(next)
        if (refused) return { ok: false, message: refused }
        this.setGroup(next, this.deps.me().id)
        void this.look()
        return { ok: true }
    }

    /** The person signed in again to a member that has not answered under its own login: it is told over that connection. */
    signedInAgain(macId: string, hostKey: string, door: Door, own: boolean): GroupAnswer {
        const group = this.kept.group
        if (!liveRows(group).some((row) => row.id === macId)) return { ok: false, message: 'It is not one of your Macs any more.' }
        if (group!.cards?.[macId]?.hostKey !== hostKey) return { ok: false, message: 'It has another ssh host key than when it was added. Take it out of the group first, then add it again.' }
        this.kept.doors = { ...this.kept.doors, [macId]: { ...door, own, at: this.now() } }
        this.told.delete(macId)
        this.save()
        void this.look()
        return { ok: true }
    }

    /** A member the app is still waiting for. */
    waitsForSignIn(macId: string): boolean {
        return !!this.kept.doors[macId] && this.members().includes(macId)
    }

    /** Macs that things are shared with only because there is no group yet. */
    leftOut(): string[] {
        return this.kept.group ? [] : this.candidates().map((mac) => mac.name)
    }

    /** Which directions the app would have to make if these Macs were confirmed now. */
    needs(ids: readonly string[]): Array<{ from: string; to: string }> {
        const all = [this.deps.me().id, ...this.members().filter((id) => id !== this.deps.me().id), ...ids]
        return ids.flatMap((id) => {
            const own = this.ownLogins(id, all)
            // a pair of two new ones is counted once, with the first of them
            const others = all.filter((other) => other !== id && !(ids.includes(other) && ids.indexOf(other) < ids.indexOf(id)))
            return own ? others.flatMap((other) => [...(own.to.includes(other) ? [] : [{ from: id, to: other }]), ...(own.from.includes(other) ? [] : [{ from: other, to: id }])]) : []
        })
    }

    /** What taking this Mac out would do; null: it is no member, or this Mac itself. */
    removePlan(macId: string): GroupRemovePlan | null {
        const group = this.kept.group
        const me = this.deps.me()
        const row = liveRows(group).find((entry) => entry.id === macId)
        if (!group || !row || macId === me.id) return null
        const macs = this.deps.macs()
        const mac = macs.find((entry) => entry.id === macId)
        const mine = { id: me.id, own: this.deps.ownLogins() }
        const others = liveRows(group).filter((entry) => entry.id !== macId).sort((a, b) => Number(b.id === me.id) - Number(a.id === me.id))
        const nameOf = (entry: GroupRow): string => (entry.id === me.id ? me.name : macs.find((other) => other.id === entry.id)?.name ?? entry.name)
        const into = (word: string): string[] => others.filter((other) => this.ownLogin(group, macId, other.id, mine, macs) === word).map(nameOf)
        const out = (word: string): string[] => others.filter((other) => this.ownLogin(group, other.id, macId, mine, macs) === word).map(nameOf)
        return {
            id: macId, name: mac?.name ?? row.name, from: others.map(nameOf), names: mac?.hostIds.length ?? 0,
            madeLogins: others.some((other) => appLogin(group, macId, other.id) || appLogin(group, other.id, macId)),
            ownInto: into('stays'), ownFrom: out('stays'), unknownInto: into('unknown'), unknownFrom: out('unknown'), off: mac?.reachable !== true,
            offMembers: others.filter((other) => other.id !== me.id && macs.find((entry) => entry.id === other.id)?.reachable !== true).map(nameOf)
        }
    }

    /**
     * The person took this Mac out, at this one. It goes here at once; the others and it itself hear as they answer.
     * `shown`: the plan they had before them, when it was a window's.
     */
    remove(macId: string, shown?: Parameters<typeof saysMoreOfLogins>[1]): GroupAnswer {
        this.followOwnId()
        const plan = shown && this.removePlan(macId)
        if (plan && saysMoreOfLogins(plan, shown)) return { ok: false, message: 'What is known of its keys has changed. Read it again, then press Remove — nothing was changed.' }
        const group = this.kept.group
        const me = this.deps.me().id
        const row = liveRows(group).find((entry) => entry.id === macId)
        if (!group || !row || macId === me) return { ok: false, message: 'It is not one of your Macs any more.' }
        const mac = this.deps.macs().find((entry) => entry.id === macId)
        const rows = mergeRows(group.rows, [{ id: row.id, name: row.name, version: Math.min(row.version + 1, GROUP_VERSION_MAX), removed: true, at: this.now(), by: me, ...(row.again ? { again: true as const } : {}) }])
        const next = groupOf(group.id, rows, group.cards)
        this.kept.leaving = {
            ...this.kept.leaving,
            [macId]: {
                name: mac?.name ?? row.name, destination: mac?.host.target ?? this.kept.addresses[macId] ?? this.kept.doors[macId]?.destination ?? null,
                card: appLogin(group, me, macId) ? group.cards?.[macId] ?? null : null, door: this.kept.doors[macId] ?? null, group: next, ids: this.idsOf(group), told: false, done: false
            }
        }
        // nobody is left to share with: this Mac is in no group again
        if (liveRows(next).length < 2) this.leave(next.id, next.rows.find((entry) => entry.id === me)!.version, [macId])
        else this.setGroup(next, me)
        void this.look()
        return { ok: true }
    }

    /** The person does not wait for a Mac that will not come back. */
    stopWaiting(macId: string): void {
        this.closeLeavingDoor(this.kept.leaving[macId])
        delete this.kept.leaving[macId]
        this.save()
        void this.applyLogins()
    }

    /**
     * Tells the Macs that were taken out, each until it has it, then asks until its app has read it and cleaned its side;
     * what everyone has heard is done with.
     */
    private async tellLeaving(): Promise<void> {
        await Promise.all(Object.entries(this.kept.leaving).map(async ([id, left]) => {
            if (left.done || !left.destination) return
            const before = this.leavingTried.get(left)
            const wait = before ? Math.min(TELL_LEAVING_MAX_MS, (left.told ? ASK_LEAVING_MS : TELL_AGAIN_MS) * 2 ** (before.times - 1)) : 0
            if (before && this.now() - before.at < wait) return
            this.leavingTried.set(left, { at: this.now(), times: (before?.times ?? 0) + 1 })
            // the app's own way there is in the config that `applyLogins` writes
            await this.applying
            const stillOut = (): boolean => this.kept.leaving[id] === left
            if (!stillOut()) return
            if (left.door && !left.door.own && this.now() - left.door.at >= DOOR_MS) this.closeLeavingDoor(left)
            const host: HostSessionsHost = left.door ? { target: left.door.destination, hostId: `door-${id}`, name: left.name } : { target: left.destination, hostId: `left-${id}`, name: left.name }
            try {
                if (left.told) {
                    left.done = await this.saysItIsOut(host, id, left)
                    if (!left.told) this.leavingTried.delete(left)
                } else {
                    // as the id this Mac had then: a group of two ended here with it
                    await this.deps.tell(host, { ...left.group, from: left.group.rows.find((row) => row.id === id)?.by ?? this.deps.me().id, to: id })
                    left.told = true
                    this.leavingTried.set(left, { at: this.now(), times: 1 })
                }
                if (stillOut()) this.save()
            } catch (error) {
                console.warn(`[group] could not tell ${left.name} that it was taken out:`, error instanceof Error ? error.message : error)
                // in again meanwhile: the connection may be the one it was added over
                if (!stillOut()) return
                // the connection is gone: the app's own login is what is left to try
                if (left.door) {
                    this.closeLeavingDoor(left)
                    this.leavingTried.delete(left)
                // it may be on another network by now: its other names
                } else if (left.card && (await this.deps.logins?.find(this.kept.group, id, this.leavingCards()))) {
                    this.leavingTried.delete(left)
                    void this.applyLogins()
                }
            }
        }))
        for (const view of this.leavingViews()) if (view.itself === 'done' && !view.waiting.length) this.stopWaiting(view.id)
    }

    private closeLeavingDoor(left: Leaving | undefined): void {
        if (!left?.door) return
        if (!left.door.own) this.deps.closeDoor?.(left.door.destination)
        left.door = null
    }

    private async saysItIsOut(host: HostSessionsHost, id: string, left: Leaving): Promise<boolean> {
        try {
            const said = readGroupInfo(await this.deps.ask(host))
            if (!said || (said.mac.id !== id && !said.had?.includes(id) && idNow(said.group?.rows ?? [], id) !== said.mac.id)) return false
            const { group } = said
            const row = liveRows(group).find((entry) => entry.id === said.mac.id)
            const me = this.deps.me().id
            if (!group || !row) return true
            if (group.id === left.group.id) return false
            const isKnown = [...left.ids, ...(this.kept.group ? this.idsOf(this.kept.group) : [])].includes(group.id)
            const out = left.group.rows.find((entry) => entry.id === id)
            // it says itself that it left the one it was taken out of: the group it is in now is one it joined since
            if (!isKnown && out && [...left.ids, left.group.id].some((known) => (said.left?.[known] ?? -1) >= out.version)) return true
            // a group of others that it joined since is not the one it was taken out of
            const was = new Set(liveRows(left.group).map((entry) => entry.id))
            if (!isKnown && !liveRows(group).some((entry) => was.has(entry.id))) return true
            // it has the group under another id, so the word was about a group it does not know: told again under that one.
            // One that somebody confirmed there since is a newer word, and this Mac hears of it
            if (out && row.version < out.version && (isKnown || row.by === me)) {
                left.group = { ...left.group, id: group.id }
                left.told = false
            }
            return false
        } catch (error) {
            // the login the app made there is gone: that was its part
            return !left.door && !!left.card && /Permission denied|not in the group/.test(error instanceof Error ? error.message : '')
        }
    }

    private leavingViews(): LeavingMacView[] {
        const me = this.deps.me()
        const members = liveRows(this.kept.group).filter((row) => row.id !== me.id)
        const direct = this.deps.macs()
        return Object.entries(this.kept.leaving).map(([id, left]) => {
            const has = (macId: string): boolean => {
                const said = this.kept.seen[macId]?.info.group
                return !!said && said.id === this.kept.group?.id && !!said.rows.find((row) => row.id === id)?.removed && !liveRows(said).some((row) => row.id === idNow(said.rows, id))
            }
            const nameOf = (row: GroupRow): string => direct.find((mac) => mac.id === row.id)?.name ?? row.name
            return {
                id, name: left.name, itself: left.done ? 'done' : left.told ? 'told' : left.destination ? 'waiting' : 'no_way', doneOn: [me.name, ...members.filter((row) => has(row.id)).map(nameOf)],
                waiting: members.filter((row) => !has(row.id)).map(nameOf)
            }
        })
    }

    notNow(): void {
        this.kept.notNow = this.candidates().map((mac) => mac.id).sort()
        this.save()
    }

    /** Another Mac told this one of the group. Only a group this Mac is meant to be in, and never over one of its own. */
    take(told: GroupTold): void {
        this.followOwnId()
        const me = this.deps.me().id
        // the one that tells may know this Mac by an id it had
        const isMe = (id: string): boolean => id === me || idNow(this.kept.group?.rows ?? [], id) === me
        if (!isMe(told.to) || isMe(told.from)) return
        const theirs: GroupData = groupOf(told.id, told.rows, told.cards)
        const heard = { entries: told.entries, seen: told.seen }
        const myRow = theirs.rows.find((row) => row.id === me) ?? theirs.rows.find((row) => isMe(row.id))
        if (!myRow || !liveRows(theirs).some((row) => row.id === told.from)) return
        if (this.kept.group) {
            // the group may have been heard of already from a member that was asked: what else was said still counts
            if (!this.mergeWith(theirs, told.from, heard)) {
                if (told.entries || told.seen) void this.applyLogins(heard)
                return
            }
        } else {
            if (myRow.removed || myRow.version <= (this.kept.left[theirs.id] ?? 0)) return
            this.setGroup(groupOf(theirs.id, mergeRows([], theirs.rows), theirs.cards), me, heard)
        }
        void this.look()
    }

    /** What a member knows of the same group, or of one confirmed on both sides at once. True when it was news. */
    private mergeWith(theirs: GroupData, from: string, heard?: Pick<GroupTold, 'entries' | 'seen'>): boolean {
        const mine = this.kept.group!
        const me = this.deps.me().id
        if (mine.id !== theirs.id && !eachHasTheOther(mine, me, theirs, from)) return false
        // whoever has not heard of this yet goes on under either id
        if (mine.id !== theirs.id && [mine.id, theirs.id].some((id) => !this.kept.aliases.includes(id))) {
            this.alsoKnownAs(mine.id, theirs.id)
            this.save()
        }
        const merged = groupOf(mine.id < theirs.id ? mine.id : theirs.id, mergeRows(mine.rows, theirs.rows), heardCards(mine.cards, theirs.cards, from, me))
        if (JSON.stringify(merged) === JSON.stringify(groupOf(mine.id, mergeRows(mine.rows, []), mine.cards))) return false
        const own = merged.rows.find((row) => row.id === me)
        if (own?.removed) {
            this.leave(merged.id, own.version, liveRows(mine).map((row) => row.id))
        } else if (own && liveRows(merged).length < 2) this.leave(merged.id, own.version, liveRows(mine).map((row) => row.id))
        else this.setGroup(merged, me, heard)
        return true
    }

    /** One round: hear what changed at the Macs that answer, then tell the ones that miss something confirmed here. */
    look(): Promise<void> {
        if (this.looking) {
            this.again = true
            return this.looking
        }
        this.looking = (async () => {
            do {
                this.again = false
                await this.round()
            } while (this.again)
        })().catch((error) => console.warn('[group] look failed:', error)).finally(() => { this.looking = null })
        return this.looking
    }

    private async round(): Promise<void> {
        this.followOwnId()
        if (this.now() - this.appliedAt >= TELL_AGAIN_MS) await this.applyLogins()
        this.keepSaid()
        const macs = this.deps.macs()
        this.dropAddresses(macs)
        await Promise.all(macs.map((mac) => this.hear(mac)))
        this.endUntaken(macs)
        await Promise.all([...macs.map((mac) => this.tellOne(mac)), ...this.behindDoors(macs), this.tellLeaving()])
        // not waited for: each try may take its whole time limit, and the others have things to be told
        this.finding ??= this.findLost(macs).catch((error) => console.warn('[group] could not look for a Mac:', error)).finally(() => { this.finding = null })
    }

    /** Asked now; whether it answered, so that what `seen` has of it is what it says today. */
    private async asks(mac: GroupDirectMac | undefined): Promise<boolean> {
        if (!mac?.id) return false
        const before = this.kept.seen[mac.id]
        await this.hear(mac, true)
        const after = this.kept.seen[mac.id]
        return !!after && after !== before
    }

    /** A steady group costs nothing here: a Mac is asked only when its mark in the exchange is not the one last seen. */
    private async hear(mac: GroupDirectMac, now = false): Promise<void> {
        if (!mac.id || !mac.reachable || !mac.mark || (!now && this.kept.seen[mac.id]?.mark === mac.mark && !this.lacksAddress(mac))) return
        let info: GroupInfo | null
        try {
            info = readGroupInfo(await this.deps.ask(mac.host))
        } catch (error) {
            console.warn(`[group] ${mac.name} did not say what it knows of the group:`, error instanceof Error ? error.message : error)
            return
        }
        if (!info || info.mac.id !== mac.id) return
        this.kept.seen[mac.id] = { mark: mac.mark, info }
        if (this.saysItLeft(mac.id, info)) return
        const members = new Set(this.members())
        // the member heard at this address before: an address may lead to another Mac by now, so only when that one's rows say so
        const before = members.has(mac.id) ? undefined : [...members].find((id) => this.kept.addresses[id] === mac.host.target)
        // a member asked directly is heard too: the Mac a change was confirmed on may have no way to this one
        const member = members.has(mac.id) || (mac.was !== null && members.has(mac.was)) || (!!before && idNow(info.group?.rows ?? [], before) === mac.id)
        if (member && info.group && liveRows(info.group).some((row) => row.id === mac.id)) this.mergeWith(info.group, mac.id)
        // not before it is one under this id: taken out under the one before, it is told there
        if (this.members().includes(mac.id)) this.noteAddress(mac.id, mac.host.target)
        this.save()
    }

    /** A member that is out by its own word: the Mac that took it out may be gone before this one heard of it. */
    private saysItLeft(macId: string, info: GroupInfo): boolean {
        const group = this.kept.group
        const row = liveRows(group).find((entry) => entry.id === macId)
        if (!group || !row || info.group?.id === group.id) return false
        const ids = this.idsOf(group)
        // it may have left it under an id it went by there. One that is in a group with this Mac now, or in this one under
        // such an id, left before that: leaving a group ends it there. A row of this Mac's that is not above every version it
        // left at itself is an old word of a group it is out of: whoever adds a Mac writes it above them all
        const theirs = liveRows(info.group)
        const mine = theirs.find((entry) => entry.id === this.deps.me().id)
        const isWithMe = !!mine && mine.version > Math.max(0, ...Object.values(this.kept.left))
        if (info.group && theirs.some((entry) => entry.id === macId) && (isWithMe || ids.includes(info.group.id))) return false
        const version = Math.max(-1, ...ids.map((id) => info.left?.[id] ?? -1))
        if (version < row.version) return false
        return this.mergeWith({ ...group, rows: group.rows.map((entry) => (entry.id === macId ? { ...entry, version, removed: true as const, at: this.now(), by: macId } : entry)) }, macId)
    }

    /** A new Mac is told over the login the person made; when it answers under its own name here, that door is done with. */
    private behindDoors(macs: GroupDirectMac[]): Array<Promise<void>> {
        const members = new Set(this.members())
        const { doors } = this.kept
        for (const id of Object.keys(doors)) {
            const heard = macs.some((mac) => mac.id === id && mac.reachable) && this.kept.seen[id]?.info.group?.id === this.kept.group?.id
            if (members.has(id) && !heard) continue
            const { [id]: door, ...rest } = this.kept.doors
            // a Mac that was taken out is told over it first
            if (!door.own && !this.kept.leaving[id]?.door) this.deps.closeDoor?.(door.destination)
            this.kept.doors = rest
            this.save()
        }
        // using it again and again would keep a connection made with a password open for good
        for (const door of Object.values(this.kept.doors)) if (!door.own && door.at && this.now() - door.at >= DOOR_MS) {
            this.deps.closeDoor?.(door.destination)
            door.at = 0
            this.save()
        }
        return Object.entries(this.kept.doors).filter(([id, door]) => (door.own || door.at > 0) && !macs.some((mac) => mac.id === id && mac.reachable))
            .map(([id, door]) => this.tell(id, { target: door.destination, hostId: `door-${id}`, name: door.address }, 'door', door.seen))
    }

    /** A member with the app's login that does not answer may have moved to another network: its other names are tried. */
    private async findLost(macs: GroupDirectMac[]): Promise<void> {
        const group = this.kept.group
        const me = this.deps.me().id
        if (!group || !this.deps.logins) return
        const lost = liveRows(group).filter((row) => appLogin(group, me, row.id) && !macs.some((mac) => mac.id === row.id && mac.reachable))
        const { logins } = this.deps
        for (let i = 0; i < lost.length; i += FIND_AT_ONCE) {
            const found = await Promise.all(lost.slice(i, i + FIND_AT_ONCE).map((row) => logins.find(group, row.id, this.leavingCards())))
            if (found.includes(true)) await this.applyLogins()
        }
    }

    /**
     * This Mac's own id changed (its store was restored or lost): it stays the member the person confirmed, and says so
     * itself — its old row points to the new one.
     */
    private followOwnId(): void {
        const { group, me: was } = this.kept
        const me = this.deps.me()
        if (!group || !was || was === me.id) return
        const old = group.rows.find((row) => row.id === was)
        if (!old || old.removed) return
        // no word of the person's: whoever takes this Mac out meanwhile is above it. An id it had before is above its old row
        const before = group.rows.find((row) => row.id === me.id)
        const version = Math.min(Math.max(old.version, before ? before.version + 1 : 0), GROUP_VERSION_MAX)
        const card = group.cards?.[was]
        this.setGroup(groupOf(group.id, mergeRows(group.rows, [
            { ...old, version, removed: true, now: me.id, at: this.now(), by: me.id },
            { id: me.id, name: groupMacName(me.name) || old.name, version, at: this.now(), by: me.id, ...(old.hasLogin ? { hasLogin: old.hasLogin } : {}), ...(old.noLogins ? { noLogins: true as const } : {}), ...(before ? { again: true as const } : {}) }
        ]), group.cards, card ? { [me.id]: card } : undefined), me.id)
    }

    /**
     * Two Macs each confirmed a group with a third that was off: it took the one it heard of first. The other holds nobody
     * but this Mac then, and would keep it from being added there — so it ends.
     */
    private endUntaken(macs: GroupDirectMac[]): void {
        const group = this.kept.group
        const others = this.members().filter((id) => id !== this.deps.me().id)
        if (!group || !others.length) return
        const elsewhere = others.every((id) => macs.some((mac) => mac.id === id && mac.reachable && mac.mark === this.kept.seen[id]?.mark) && this.elsewhere(id) !== null)
        if (elsewhere) {
            this.kept.aliases = []
            this.setGroup(null, null)
        }
    }

    /** The other Macs of a group this Mac's is not, or null: it has none, or one that can become this one. */
    private elsewhere(macId: string): string[] | null {
        const theirs = this.kept.seen[macId]?.info.group
        if (!theirs || !this.isInAnotherGroup(macId, theirs)) return null
        return liveRows(theirs).filter((row) => row.id !== macId).map((row) => row.name)
    }

    /** `theirs`, as that Mac says it, is a group this Mac's is not and cannot become. */
    isInAnotherGroup(macId: string, theirs: GroupData): boolean {
        const rows = liveRows(theirs)
        if (!rows.some((row) => row.id === macId)) return false
        const mine = this.kept.group
        const me = this.deps.me().id
        if (mine && (mine.id === theirs.id || eachHasTheOther(mine, me, theirs, macId))) return false
        // it was in one with this Mac and has not heard that it is out: nobody is in it that is not in this one
        const members = new Set(this.members())
        return !rows.some((row) => row.id === me) || rows.some((row) => row.id !== macId && row.id !== me && !members.has(row.id))
    }

    private lacks(macId: string): GroupRow[] {
        const group = this.kept.group
        const said = this.kept.seen[macId]?.info
        if (!group) return []
        return rowsMissing(group.rows, said?.group?.id === group.id ? said.group.rows : [])
    }

    /** Members whose newest card that Mac does not have, for the ones confirmed here and for a Mac added here. */
    private lacksCards(macId: string): boolean {
        const group = this.kept.group
        const said = this.kept.seen[macId]?.info.group
        if (!group?.cards) return false
        const me = this.deps.me().id
        const byMe = (id: string): boolean => group.rows.some((row) => row.id === id && row.by === me)
        const theirs = said?.id === group.id ? said.cards ?? {} : {}
        return Object.entries(group.cards).some(([id, card]) => {
            // this Mac's own it tells itself: the others may have no way here to ask
            if (id === macId || !(id === me || byMe(id) || byMe(macId))) return false
            // what it would not take is not told again and again (`heardCards`)
            return !theirs[id] || (id === me ? !sameCard(card, theirs[id]) : theirs[id].rev === 0 && card.rev > 0)
        })
    }

    private async tellOne(mac: GroupDirectMac): Promise<void> {
        const group = this.kept.group
        const me = this.deps.me().id
        if (!group || !mac.id || !mac.reachable || !mac.mark || !liveRows(group).some((row) => row.id === mac.id) || this.elsewhere(mac.id)) return
        // each change is told by the Mac it was confirmed on, not passed on by the others
        if (!this.lacks(mac.id).some((row) => row.by === me) && !this.lacksCards(mac.id)) return
        await this.tell(mac.id, mac.host, mac.mark)
    }

    private async tell(macId: string, host: HostSessionsHost, mark: string, seen?: Door['seen']): Promise<void> {
        // the first word already says how this Mac is reached and with which key it comes
        await this.applying
        const group = this.kept.group
        if (!group) return
        const version = JSON.stringify(group)
        const before = this.told.get(macId)
        if (before && before.mark === mark && before.group === version && this.now() - before.at < TELL_AGAIN_MS) return
        this.told.set(macId, { mark, group: version, at: this.now() })
        const { [macId]: _own, ...entries } = this.deps.entries?.() ?? {}
        try {
            await this.deps.tell(host, { ...group, from: this.deps.me().id, to: macId, ...(Object.keys(entries).length ? { entries } : {}), ...(seen ? { seen } : {}) })
        } catch (error) {
            console.warn(`[group] could not tell ${host.name}:`, error instanceof Error ? error.message : error)
        }
    }

    /** The app is closing: no connection made with a password outlives it. */
    closeDoors(): void {
        for (const door of [...Object.values(this.kept.doors), ...Object.values(this.kept.leaving).flatMap((left) => (left.door ? [left.door] : []))]) if (!door.own && door.at) this.deps.closeDoor?.(door.destination)
    }

    private candidates(): GroupCandidate[] {
        const members = new Set(liveRows(this.kept.group).map((row) => row.id))
        const me = this.deps.me().id
        const listed = this.deps.macs().filter((mac) => mac.id && mac.id !== me && !members.has(mac.id))
        const names = new Map([[me, this.deps.me().name], ...liveRows(this.kept.group).filter((row) => row.id !== me).map((row): [string, string] => [row.id, this.deps.macs().find((mac) => mac.id === row.id)?.name ?? row.name]), ...listed.map((mac): [string, string] => [mac.id!, mac.name])])
        const needs = this.deps.logins ? this.needs(listed.filter((mac) => !this.elsewhere(mac.id!)).map((mac) => mac.id!)) : []
        return listed.map((mac) => {
            const said = this.kept.seen[mac.id!]?.info
            return {
                id: mac.id!, name: mac.name, hostIds: mac.hostIds, otherNames: mac.otherNames, off: !mac.reachable, update: mac.reachable && mac.mark === null,
                reachesBack: said ? said.reaches.includes(me) : null, reaches: said?.reaches ?? null, otherGroup: this.elsewhere(mac.id!),
                needs: needs.filter((login) => login.from === mac.id || login.to === mac.id).filter((login) => [login.from, login.to].find((id) => listed.some((other) => other.id === id)) === mac.id)
                    .map((login) => ({ from: names.get(login.from)!, to: names.get(login.to)!, fromId: login.from, toId: login.to }))
            }
        })
    }

    view(): MacGroupView {
        const me = this.deps.me()
        const candidates = this.candidates()
        const dismissed = candidates.length > 0 && JSON.stringify(candidates.map((mac) => mac.id).sort()) === JSON.stringify(this.kept.notNow)
        const reach = this.deps.reach?.() ?? null
        const own = {
            address: reach && !reach.problem && reach.hosts.length ? `${reach.user}@${reach.hosts[0]}` : null, fingerprint: reach?.hostKey ? keyFingerprint(reach.hostKey) : null,
            problem: this.problems[0] ?? null, off: reach?.problem === 'remote_login_off' || reach?.problem === 'user_not_allowed'
        }
        return { me: { ...me, ...own }, macs: this.kept.group ? this.memberViews(this.kept.group, me) : null, leaving: this.leavingViews(), candidates, dismissed, apiOff: this.deps.apiOn?.() === false }
    }

    private memberViews(group: GroupData, me: { id: string; name: string }): GroupMacView[] {
        const direct = new Map(this.deps.macs().flatMap((mac): Array<[string, GroupDirectMac]> => (mac.id ? [[mac.id, mac]] : [])))
        const members = liveRows(group)
        const nameOf = (row: GroupRow): string => (row.id === me.id ? me.name : direct.get(row.id)?.name ?? row.name)
        const isOff = (id: string): boolean => direct.get(id)?.reachable === false && !direct.get(id)!.appClosed
        // an app too old for groups does not say whom it reaches: that is not a «no»
        const known = (id: string): boolean => id === me.id || !!this.kept.seen[id]
        // an entry here is known here; what another Mac lists is what it last said
        const reaches = (from: string, to: string): boolean => (from === me.id ? direct.has(to) : this.kept.seen[from]?.info.reaches.includes(to) ?? false)
        return members.filter((row) => row.id !== me.id).map((row) => {
            const mac = direct.get(row.id)
            const others = members.filter((other) => other.id !== row.id)
            const both = others.filter((other) => reaches(row.id, other.id) && reaches(other.id, row.id))
            const missing = this.lacks(row.id).filter((other) => !other.removed && other.id !== row.id)
            return {
                id: row.id, name: nameOf(row), hostIds: mac?.hostIds ?? [],
                off: isOff(row.id) ? { asOf: mac?.asOf ?? null } : null,
                appClosed: mac?.appClosed === true,
                update: mac?.reachable === true && mac.mark === null,
                bothWith: both.map(nameOf),
                without: others.filter((other) => !both.includes(other) && ((known(row.id) && known(other.id)) || isOff(other.id))).map((other) => ({ name: nameOf(other), off: isOff(other.id) })),
                notTold: missing.filter((other) => other.id !== me.id || !this.kept.seen[row.id]?.info.group).map(nameOf),
                otherGroup: this.elsewhere(row.id),
                missing: this.missing(row.id).map(({ from, to }) => ({ from: nameOf(members.find((entry) => entry.id === from)!), to: nameOf(members.find((entry) => entry.id === to)!) })),
                setting: others.some((other) => (appLogin(group, row.id, other.id) && !reaches(row.id, other.id)) || (appLogin(group, other.id, row.id) && !reaches(other.id, row.id))),
                signIn: this.kept.doors[row.id]?.address ?? null,
                problems: this.kept.seen[row.id]?.info.mac.problems ?? [],
                sameNetwork: appLogin(group, me.id, row.id) && !!group.cards?.[row.id]?.hostKey && !group.cards[row.id].hosts.some((host) => host.endsWith('.ts.net'))
            }
        })
    }
}
