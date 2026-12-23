import type { OwnerMac } from '../shared/sharedCrons'
import type { InboxRow, ReadRequest } from '../shared/sharedInbox'
import type { SharedInbox as SharedInboxItem } from '../shared/sharedWork'
import { INBOX_KINDS, type InboxKind } from '../shared/types'
import type { OwnerCallResult, OwnerRequest } from './OwnerCalls'

export const INBOX_READS_KEY = 'inboxReadsElsewhere'
/** Read here and not yet known where they were sent: more than the bell ever lists. */
const READS_MAX = 1_000
const RETRY_MS = 30_000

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
 * to the Mac that has the request — again until its copy says read: marking twice changes nothing, so this one edit may
 * be repeated, and it waits for a Mac that is off.
 */
export class SharedInbox {
    private reads: PendingRead[]
    private readonly telling = new Set<string>()
    private readonly triedAt = new Map<string, number>()
    private retry: ReturnType<typeof setTimeout> | null = null

    constructor(private readonly deps: SharedInboxDeps) {
        const stored = deps.store.get(INBOX_READS_KEY)
        this.reads = (Array.isArray(stored) ? stored : []).filter((entry): entry is PendingRead =>
            !!entry && typeof entry.id === 'string' && typeof entry.macId === 'string' && Number.isFinite(entry.seenAt)).slice(-READS_MAX)
    }

    rows(): InboxRow[] {
        const macs = new Map(this.deps.macs().map((mac) => [mac.id, mac]))
        return this.deps.copies().flatMap(({ owner, item }) => {
            const mac = macs.get(owner)
            if (!mac) return []
            const read = item.readAt ?? this.reads.find((entry) => entry.macId === owner && entry.id === item.id && entry.seenAt >= item.at)?.seenAt
            return [{
                id: item.id, sessionId: item.sessionId, kind: (INBOX_KINDS as readonly string[]).includes(item.wants) ? (item.wants as InboxKind) : 'other', text: item.text,
                ...(item.url ? { url: item.url } : {}), at: item.at, createdAt: item.at, client: '', ...(read ? { readAt: read } : {}),
                owner: mac, sessionName: item.sessionName, ...(item.cut && !item.url ? { linkHidden: true as const } : {})
            }]
        })
    }

    /** Marks requests of other Macs read; ids that are none of theirs are left out. */
    markRead(match: (row: InboxRow) => boolean): boolean {
        const fresh = this.rows().filter((row) => !row.readAt && match(row)).map((row): PendingRead => ({ macId: row.owner!.id, id: row.id, seenAt: row.at }))
        if (!fresh.length) return false
        const replaced = new Set(fresh.map((entry) => `${entry.macId}/${entry.id}`))
        this.save([...this.reads.filter((entry) => !replaced.has(`${entry.macId}/${entry.id}`)), ...fresh].slice(-READS_MAX))
        for (const macId of new Set(fresh.map((entry) => entry.macId))) this.triedAt.delete(macId)
        void this.tell()
        return true
    }

    /** What was read here and its Mac does not say yet, told to the Macs that answer. Called when something of theirs changed. */
    async tell(): Promise<void> {
        const copies = new Map(this.deps.copies().map(({ owner, item }) => [`${owner}/${item.id}`, item]))
        const macs = new Map(this.deps.macs().map((mac) => [mac.id, mac]))
        const left = this.reads.filter((entry) => {
            if (!macs.has(entry.macId)) return false
            const item = copies.get(`${entry.macId}/${entry.id}`)
            // gone, read, or asked again since: nothing left to say
            return !!item && item.readAt === null && item.at <= entry.seenAt
        })
        if (left.length !== this.reads.length) this.save(left)
        const now = this.deps.now?.() ?? Date.now()
        await Promise.all([...new Set(left.map((entry) => entry.macId))].map(async (macId) => {
            const mac = macs.get(macId)!
            if (!mac.direct || !mac.reachable || mac.older || this.telling.has(macId) || now - (this.triedAt.get(macId) ?? -RETRY_MS) < RETRY_MS) return
            this.telling.add(macId)
            this.triedAt.set(macId, now)
            const requests = left.filter((entry) => entry.macId === macId).map(({ id, seenAt }): ReadRequest => ({ id, seenAt }))
            const answer = await this.deps.ask(macId, { method: 'POST', path: '/v1/inbox/read', body: { requests } }).catch(() => null).finally(() => this.telling.delete(macId))
            if (answer?.ok) return
            console.warn(`[shared-inbox] ${mac.name} was not told what is read:`, answer?.message ?? 'no answer')
            this.retry ??= setTimeout(() => {
                this.retry = null
                void this.tell()
            }, RETRY_MS)
            this.retry.unref?.()
        }))
    }

    /** Drops what is read on every Mac that answers; the rest go when they can be asked. */
    async clearRead(): Promise<void> {
        const macs = new Map(this.deps.macs().map((mac) => [mac.id, mac]))
        const withRead = new Set(this.rows().filter((row) => row.readAt).map((row) => row.owner!.id))
        await Promise.all([...withRead].filter((id) => macs.get(id)!.direct && macs.get(id)!.reachable && !macs.get(id)!.older)
            .map((id) => this.deps.ask(id, { method: 'POST', path: '/v1/inbox/clear-read' }).catch(() => null)))
    }

    private save(next: PendingRead[]): void {
        this.reads = next
        this.deps.store.set(INBOX_READS_KEY, next)
    }
}
