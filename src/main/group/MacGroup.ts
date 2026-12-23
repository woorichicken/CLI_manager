import { createHash, randomUUID } from 'crypto'
import {
    eachHasTheOther, GROUP_MAC_ID, GROUP_MACS_MAX, GROUP_VERSION_MAX, groupMacName, liveRows, macNames, mergeRows, readGroupData, readGroupInfo, rowsMissing,
    type GroupCandidate, type GroupData, type GroupInfo, type GroupMacView, type GroupRow, type GroupTold, type MacGroupView
} from '../../shared/macGroup'
import type { HostSessionsHost } from '../HostSessions'

export const MAC_GROUP_KEY = 'macGroup'
/** A Mac that was told and has not taken it is told again this often: its app may be closed, and reads it at its start. */
export const TELL_AGAIN_MS = 60_000

/** A Mac this one lists, as it stands: from its own answers over the entries that lead to it. */
export interface GroupDirectMac {
    /** Null until it answered once. */
    id: string | null
    name: string
    host: HostSessionsHost
    /** Its Remote hosts entries here, by id. */
    hostIds: string[]
    otherNames: string[]
    reachable: boolean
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
    /** This Mac's Control API is on: off, no other Mac is reached. */
    apiOn?(): boolean
    /** Something of this machine that a copied disk does not take along. */
    machine?(): string
    /** Asks a Mac what it says of itself and the group, over its own ssh. */
    ask(host: HostSessionsHost): Promise<unknown>
    /** Keeps what this Mac says, where the others read it over ssh. */
    say?(text: string): void
    tell(host: HostSessionsHost, told: GroupTold): Promise<void>
    /** Who is in the group changed: what is shared with whom does too. */
    onRange(): void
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
    /** The candidates «Not now» was pressed for. */
    notNow: string[]
}

const LEFT_MAX = 16

function readKept(value: unknown): Kept {
    const raw = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>
    const seen: Record<string, Seen> = {}
    for (const [id, entry] of Object.entries((raw.seen && typeof raw.seen === 'object' ? raw.seen : {}) as Record<string, { mark?: unknown; info?: unknown }>)) {
        const info = readGroupInfo(entry?.info)
        if (GROUP_MAC_ID.test(id) && info && typeof entry.mark === 'string') seen[id] = { mark: entry.mark, info }
    }
    const left = Object.entries((raw.left && typeof raw.left === 'object' ? raw.left : {}) as Record<string, unknown>).filter((entry): entry is [string, number] => typeof entry[1] === 'number')
    return {
        group: readGroupData(raw.group),
        me: typeof raw.me === 'string' && GROUP_MAC_ID.test(raw.me) ? raw.me : null,
        machine: typeof raw.machine === 'string' ? raw.machine : null,
        seen,
        left: Object.fromEntries(left.slice(-LEFT_MAX)),
        notNow: Array.isArray(raw.notNow) ? raw.notNow.filter((id): id is string => typeof id === 'string') : []
    }
}

export type GroupAnswer = { ok: true } | { ok: false; message: string }

/**
 * The person's Macs as one group (decision 0035). The person confirms it on one Mac; that Mac tells the others, each
 * over its own ssh — never through the exchange and never by a Control API call, so holding a token adds nobody. Every
 * step can be done twice without harm: what is left goes on when a Mac answers, also after this app was closed.
 */
export class MacGroup {
    private kept: Kept
    private looking: Promise<void> | null = null
    private again = false
    private said = ''
    private readonly told = new Map<string, { mark: string; group: string; at: number }>()

    constructor(private readonly deps: MacGroupDeps) {
        this.kept = readKept(deps.store.get(MAC_GROUP_KEY))
        const machine = deps.machine?.() || null
        // a disk copied to another Mac (Migration Assistant) brings the group along: that one is new, and nobody confirmed it
        if (this.kept.group && machine && this.kept.machine && machine !== this.kept.machine) this.kept = { ...readKept(null), machine }
        else this.kept.machine = machine ?? this.kept.machine
    }

    private now(): number {
        return this.deps.now?.() ?? Date.now()
    }

    private save(): void {
        this.deps.store.set(MAC_GROUP_KEY, this.kept)
        this.deps.onChange()
    }

    private setGroup(group: GroupData | null, me: string | null): void {
        this.kept.group = group
        this.kept.me = me
        this.save()
        this.deps.onRange()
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

    /** What this Mac says when asked. */
    info(): GroupInfo {
        const me = this.deps.me()
        const was = this.kept.group && this.kept.me && this.kept.me !== me.id ? this.kept.me : undefined
        return { mac: { ...me, ...(was ? { was } : {}) }, group: this.kept.group, reaches: this.deps.reached() }
    }

    /** Written before the others hear of the change (`mark`), so what they read is never older than what they heard. */
    private keepSaid(): void {
        const text = JSON.stringify(this.info())
        if (text === this.said) return
        this.deps.say?.(text)
        this.said = text
    }

    mark(): string {
        const { mac, group, reaches } = this.info()
        this.keepSaid()
        return createHash('sha256').update(JSON.stringify([mac.id, mac.was ?? '', group, reaches])).digest('base64url').slice(0, 12)
    }

    /**
     * The person confirmed these Macs, at this one. Only Macs listed here that said their id when asked directly; each is
     * asked again now, so one that is in another group by now is refused.
     */
    async confirm(macIds: readonly string[]): Promise<GroupAnswer> {
        this.followOwnId()
        const me = this.deps.me()
        const no = (message: string): GroupAnswer => ({ ok: false, message })
        const direct = new Map(this.deps.macs().flatMap((mac): Array<[string, GroupDirectMac]> => (mac.id ? [[mac.id, mac]] : [])))
        const members = new Set(liveRows(this.kept.group).map((row) => row.id))
        const adding = [...new Set(macIds)].filter((id) => id !== me.id && !members.has(id))
        if (!adding.length) return no('Pick at least one other Mac.')
        if (adding.some((id) => !direct.has(id))) return no('One of these Macs is not in Remote hosts here any more. Nothing was changed.')
        if (members.size + adding.length + (members.size ? 0 : 1) > GROUP_MACS_MAX) return no(`A group holds at most ${GROUP_MACS_MAX} Macs. Nothing was changed.`)
        await Promise.all(adding.map((id) => this.hear(direct.get(id)!, true)))
        for (const id of adding) {
            const mac = direct.get(id)!
            // an app that is up and will not say who it is, is not taken for the one it was
            if (mac.reachable && mac.mark && this.kept.seen[id]?.mark !== mac.mark) return no(`${mac.name} did not answer when it was asked. Try again — nothing was changed.`)
            const others = this.elsewhere(id)
            if (others) return no(`${direct.get(id)!.name} is in a group with ${macNames(others) || 'other Macs'}. Take it out there first — nothing was changed.`)
        }
        const now = this.now()
        // read again: a Mac may have told this one of a group while the others were asked
        const group = this.kept.group ?? { id: this.deps.newGroupId?.() ?? randomUUID(), rows: [] }
        const put = (id: string, name: string): GroupRow => {
            const had = group.rows.find((row) => row.id === id)?.version ?? 0
            return { id, name: groupMacName(name) || id.slice(0, 8), version: Math.min(had + 1, GROUP_VERSION_MAX), at: now, by: me.id }
        }
        const rows = adding.map((id) => put(id, this.kept.seen[id]?.info.mac.name ?? direct.get(id)!.name))
        if (!liveRows(group).some((row) => row.id === me.id)) rows.push(put(me.id, me.name))
        this.kept.notNow = []
        this.setGroup({ id: group.id, rows: mergeRows(group.rows, rows) }, me.id)
        void this.look()
        return { ok: true }
    }

    notNow(): void {
        this.kept.notNow = this.candidates().map((mac) => mac.id).sort()
        this.save()
    }

    /** Another Mac told this one of the group. Only a group this Mac is meant to be in, and never over one of its own. */
    take(told: GroupTold): void {
        const me = this.deps.me().id
        if (told.to !== me || told.from === me) return
        const theirs: GroupData = { id: told.id, rows: told.rows }
        const myRow = theirs.rows.find((row) => row.id === me)
        if (!myRow || !liveRows(theirs).some((row) => row.id === told.from)) return
        if (this.kept.group) {
            if (!this.mergeWith(theirs, told.from)) return
        } else {
            if (myRow.removed || myRow.version <= (this.kept.left[theirs.id] ?? 0)) return
            this.setGroup({ id: theirs.id, rows: mergeRows([], theirs.rows) }, me)
        }
        void this.look()
    }

    /** What a member knows of the same group, or of one confirmed on both sides at once. True when it was news. */
    private mergeWith(theirs: GroupData, from: string): boolean {
        const mine = this.kept.group!
        const me = this.deps.me().id
        if (mine.id !== theirs.id && !eachHasTheOther(mine, me, theirs, from)) return false
        const rows = mergeRows(mine.rows, theirs.rows)
        const id = mine.id < theirs.id ? mine.id : theirs.id
        if (id === mine.id && JSON.stringify(rows) === JSON.stringify(mergeRows(mine.rows, []))) return false
        const own = rows.find((row) => row.id === me)
        if (own?.removed) {
            this.kept.left = { ...this.kept.left, [id]: own.version }
            this.setGroup(null, null)
        } else this.setGroup({ id, rows }, me)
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
        this.keepSaid()
        const macs = this.deps.macs()
        await Promise.all(macs.map((mac) => this.hear(mac)))
        this.endUntaken(macs)
        await Promise.all(macs.map((mac) => this.tellOne(mac)))
    }

    /** A steady group costs nothing here: a Mac is asked only when its mark in the exchange is not the one last seen. */
    private async hear(mac: GroupDirectMac, now = false): Promise<void> {
        if (!mac.id || !mac.reachable || !mac.mark || (!now && this.kept.seen[mac.id]?.mark === mac.mark)) return
        let info: GroupInfo | null
        try {
            info = readGroupInfo(await this.deps.ask(mac.host))
        } catch (error) {
            console.warn(`[group] ${mac.name} did not say what it knows of the group:`, error instanceof Error ? error.message : error)
            return
        }
        if (!info || info.mac.id !== mac.id) return
        this.kept.seen[mac.id] = { mark: mac.mark, info }
        // a member asked directly is heard too: the Mac a change was confirmed on may have no way to this one
        const members = new Set(this.members())
        const member = members.has(mac.id) || (mac.was !== null && members.has(mac.was))
        if (!(member && info.group && liveRows(info.group).some((row) => row.id === mac.id) && this.mergeWith(info.group, mac.id))) this.save()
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
        const version = Math.min(old.version + 1, GROUP_VERSION_MAX)
        this.setGroup({
            id: group.id,
            rows: mergeRows(group.rows, [{ ...old, version, removed: true, now: me.id, at: this.now(), by: me.id }, { id: me.id, name: groupMacName(me.name) || old.name, version, at: this.now(), by: me.id }])
        }, me.id)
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
        if (elsewhere) this.setGroup(null, null)
    }

    /** The other Macs of a group this Mac's is not, or null: it has none, or one that can become this one. */
    private elsewhere(macId: string): string[] | null {
        const theirs = this.kept.seen[macId]?.info.group
        if (!theirs || !liveRows(theirs).some((row) => row.id === macId)) return null
        const mine = this.kept.group
        const me = this.deps.me().id
        if (mine && (mine.id === theirs.id || eachHasTheOther(mine, me, theirs, macId))) return null
        return liveRows(theirs).filter((row) => row.id !== macId).map((row) => row.name)
    }

    private lacks(macId: string): GroupRow[] {
        const group = this.kept.group
        const said = this.kept.seen[macId]?.info
        if (!group) return []
        return rowsMissing(group.rows, said?.group?.id === group.id ? said.group.rows : [])
    }

    private async tellOne(mac: GroupDirectMac): Promise<void> {
        const group = this.kept.group
        const me = this.deps.me().id
        if (!group || !mac.id || !mac.reachable || !mac.mark || !liveRows(group).some((row) => row.id === mac.id) || this.elsewhere(mac.id)) return
        // each change is told by the Mac it was confirmed on, not passed on by the others
        if (!this.lacks(mac.id).some((row) => row.by === me)) return
        const version = JSON.stringify(group)
        const before = this.told.get(mac.id)
        if (before && before.mark === mac.mark && before.group === version && this.now() - before.at < TELL_AGAIN_MS) return
        this.told.set(mac.id, { mark: mac.mark, group: version, at: this.now() })
        try {
            await this.deps.tell(mac.host, { ...group, from: me, to: mac.id })
        } catch (error) {
            console.warn(`[group] could not tell ${mac.name}:`, error instanceof Error ? error.message : error)
        }
    }

    private candidates(): GroupCandidate[] {
        const members = new Set(liveRows(this.kept.group).map((row) => row.id))
        const me = this.deps.me().id
        return this.deps.macs().filter((mac) => mac.id && mac.id !== me && !members.has(mac.id)).map((mac) => {
            const said = this.kept.seen[mac.id!]?.info
            return {
                id: mac.id!, name: mac.name, hostIds: mac.hostIds, otherNames: mac.otherNames, off: !mac.reachable, update: mac.reachable && mac.mark === null,
                reachesBack: said ? said.reaches.includes(me) : null, reaches: said?.reaches ?? null, otherGroup: this.elsewhere(mac.id!)
            }
        })
    }

    view(): MacGroupView {
        const me = this.deps.me()
        const candidates = this.candidates()
        const dismissed = candidates.length > 0 && JSON.stringify(candidates.map((mac) => mac.id).sort()) === JSON.stringify(this.kept.notNow)
        return { me, macs: this.kept.group ? this.memberViews(this.kept.group, me) : null, candidates, dismissed, apiOff: this.deps.apiOn?.() === false }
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
                otherGroup: this.elsewhere(row.id)
            }
        })
    }
}
