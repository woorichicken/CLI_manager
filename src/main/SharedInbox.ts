import type { OwnerMac } from '../shared/sharedCrons'
import type { InboxRow, ReadRequest } from '../shared/sharedInbox'
import type { SharedInbox as SharedInboxItem } from '../shared/sharedWork'
import { INBOX_KINDS, type InboxKind } from '../shared/types'
import type { OwnerCallResult, OwnerRequest } from './OwnerCalls'

export const INBOX_READS_KEY = 'inboxReadsElsewhere'
/** Read here and not yet known where they were sent: more than the bell ever lists. */
const READS_MAX = 1_000
const RETRY_MS = 30_000
/** A Mac that keeps failing is asked ever more rarely, up to this. */
const RETRY_MAX_MS = 15 * 60_000

const keyOf = (macId: string, id: string): string => `${macId}/${id}`

interface PendingRead extends ReadRequest {
    macId: string
}

export interface SharedInboxDeps {
    store: { get(key: string): unknown; set(key: string, value: unknown): void }
    copies(): Array<{ owner: string; item: SharedInboxItem }>
    macs(): OwnerMac[]
    ask(macId: string, request: OwnerRequest): Promise<OwnerCallResult>
    now?: () => number
}

/**
 * The other Macs' inbox requests in this Mac's bell (decision 0034 slice 6). Read here counts here at once and is told
 * to the Mac that has the request — again until its copy says so: marking twice changes nothing, so this one edit may
 * be repeated, and it waits for a Mac that is off, also over a restart of this app. Cleared goes the same way.
 */
export class SharedInbox {
    private reads: PendingRead[]
    private readonly telling = new Set<string>()
    private readonly tried = new Map<string, { at: number; times: number }>()
    private retry: ReturnType<typeof setTimeout> | null = null

    constructor(private readonly deps: SharedInboxDeps) {
        const stored = deps.store.get(INBOX_READS_KEY)
        this.reads = (Array.isArray(stored) ? stored : []).filter((entry): entry is PendingRead =>
            !!entry && typeof entry.id === 'string' && typeof entry.macId === 'string' && Number.isFinite(entry.seenAt)).slice(-READS_MAX)
    }

    /** Nothing of another Mac's to show, and nothing to tell one. */
    get idle(): boolean {
        return this.reads.length === 0 && this.deps.copies().length === 0
    }

    rows(others = this.deps.macs()): InboxRow[] {
        const macs = new Map(others.map((mac) => [mac.id, mac]))
        const reads = new Map(this.reads.map((entry) => [keyOf(entry.macId, entry.id), entry]))
        return this.deps.copies().flatMap(({ owner, item }) => {
            const mac = macs.get(owner)
            if (!mac) return []
            const here = reads.get(keyOf(owner, item.id))
            const seen = here && here.seenAt >= item.at ? here : null
            if (seen?.clear) return []
            const read = item.readAt ?? seen?.seenAt
            return [{
                id: item.id, sessionId: item.sessionId, kind: (INBOX_KINDS as readonly string[]).includes(item.wants) ? (item.wants as InboxKind) : 'other', text: item.text,
                ...(item.url ? { url: item.url } : {}), at: item.at, createdAt: item.at, client: '', ...(read ? { readAt: read } : {}),
                owner: mac, sessionName: item.sessionName, ...(item.linkCut ? { linkHidden: true as const } : {})
            }]
        })
    }

    /** Marks requests of other Macs read; ids that are none of theirs are left out. */
    markRead(match: (row: InboxRow) => boolean): boolean {
        return this.note(this.rows().filter((row) => !row.readAt && match(row)).map((row) => ({ macId: row.owner!.id, id: row.id, seenAt: row.at }))) > 0
    }

    /** Drops what is read, here at once; how many went. */
    clearRead(match: (row: InboxRow) => boolean = () => true): number {
        return this.note(this.rows().filter((row) => row.readAt && match(row)).map((row) => ({ macId: row.owner!.id, id: row.id, seenAt: row.at, clear: true as const })))
    }

    /** Read, or dropped, on a phone, as it showed them: one asked again since stays unread. False: nothing changed. */
    markSeen(requests: ReadRequest[]): boolean {
        const seen = new Map(requests.map((request) => [request.id, request]))
        const shown = (clear: boolean) => (row: InboxRow): boolean => {
            const there = seen.get(row.id)
            return !!there && !!there.clear === clear && row.at <= there.seenAt
        }
        const marked = this.markRead(shown(false))
        return this.clearRead(shown(true)) > 0 || marked
    }

    private note(fresh: PendingRead[]): number {
        if (!fresh.length) return 0
        const replaced = new Set(fresh.map((entry) => keyOf(entry.macId, entry.id)))
        this.save([...this.reads.filter((entry) => !replaced.has(keyOf(entry.macId, entry.id))), ...fresh].slice(-READS_MAX))
        for (const { macId } of fresh) this.tried.delete(macId)
        void this.tell()
        return fresh.length
    }

    /** What was done here and its Mac does not say yet, told to the Macs that answer; looked at again while any is left. */
    async tell(others = this.deps.macs()): Promise<void> {
        if (this.reads.length === 0) return
        const copies = new Map(this.deps.copies().map(({ owner, item }) => [keyOf(owner, item.id), item]))
        const macs = new Map(others.map((mac) => [mac.id, mac]))
        const left = this.reads.filter((entry) => {
            if (!macs.has(entry.macId)) return false
            const item = copies.get(keyOf(entry.macId, entry.id))
            // gone, read, or asked again since: nothing left to say
            return !!item && item.at <= entry.seenAt && (entry.clear === true || item.readAt === null)
        })
        if (left.length !== this.reads.length) this.save(left)
        const now = this.deps.now?.() ?? Date.now()
        const toTell = [...new Set(left.map((entry) => entry.macId))].map((macId) => macs.get(macId)!).filter((mac) => mac.direct && !mac.older)
        if (toTell.length) this.lookAgain()
        await Promise.all(toTell.map(async (mac) => {
            // one that is back is asked at once, whatever failed before it went
            if (!mac.reachable) return void this.tried.delete(mac.id)
            const tried = this.tried.get(mac.id)
            if (this.telling.has(mac.id) || (tried && now - tried.at < Math.min(RETRY_MS * 2 ** (tried.times - 1), RETRY_MAX_MS))) return
            this.telling.add(mac.id)
            this.tried.set(mac.id, { at: now, times: (tried?.times ?? 0) + 1 })
            const requests = left.filter((entry) => entry.macId === mac.id).map(({ macId: _mac, ...request }): ReadRequest => request)
            const answer = await this.deps.ask(mac.id, { method: 'POST', path: '/v1/inbox/read', body: { requests } }).catch(() => null).finally(() => this.telling.delete(mac.id))
            if (!answer?.ok) console.warn(`[shared-inbox] ${mac.name} was not told what is read:`, answer?.message ?? 'no answer')
        }))
    }

    private lookAgain(): void {
        this.retry ??= setTimeout(() => {
            this.retry = null
            void this.tell()
        }, RETRY_MS)
        this.retry.unref?.()
    }

    private save(next: PendingRead[]): void {
        this.reads = next
        this.deps.store.set(INBOX_READS_KEY, next)
    }
}
