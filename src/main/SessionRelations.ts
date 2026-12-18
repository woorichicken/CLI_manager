import { SessionRelation, SessionRelationAnchor, SessionRelationKind } from '../shared/types'
import { splitTreeRelations } from '../renderer/src/utils/relatedSessions'

export const SESSION_RELATIONS_KEY = 'sessionRelations'
export const SESSION_RELATIONS_CHANNEL = 'session-relations'

/** The slice of electron-store this needs; a plain object stands in for it in unit tests. */
export interface RelationStore {
    get(key: string): unknown
    set(key: string, value: unknown): void
}

function samePair(relation: SessionRelation, a: string, b: string): boolean {
    return (relation.from === a && relation.to === b) || (relation.from === b && relation.to === a)
}

/**
 * Which sessions belong together, for the Map tab's Related list (Around <session> · List, decision 0017)
 * dialog. Kept in electron-store so it survives a restart — the agents that
 * opened the sessions are often still running in them afterwards.
 *
 * One record per pair of sessions. Every change is written through and then
 * announced with `onChange`, which main broadcasts to every window.
 */
export class SessionRelations {
    constructor(
        private readonly store: RelationStore,
        private readonly onChange: (visible: SessionRelation[]) => void = () => {}
    ) {}

    /** Relations to show — everything but the ones the user removed. */
    list(): SessionRelation[] {
        return this.all().filter((r) => !r.dismissed)
    }

    /** `from` opened `to` through the API. `to` is brand new, so nothing can already be recorded for the pair. */
    recordOpened(from: string, to: string, now = Date.now(), anchor?: SessionRelationAnchor): void {
        this.put(from, to, 'opened', now, anchor)
    }

    /**
     * `from` opened `to` on another Mac, read from the pty's `meta.openedBy` (decision 0024): shown here as an
     * `opened` pair. Only when nothing is recorded for the pair — a pair the person removed stays removed, and a
     * pair already shown, in either direction, is left as it is.
     */
    recordOpenedElsewhere(from: string, to: string, now = Date.now()): 'added' | 'exists' | 'removed_by_user' | 'self' {
        if (from === to) return 'self'
        const existing = this.all().find((r) => samePair(r, from, to))
        if (existing?.dismissed) return 'removed_by_user'
        if (existing) return 'exists'
        this.save([...this.all(), { from, to, kind: 'opened', at: now }])
        return 'added'
    }

    /**
     * `parent` takes `child` under it through the relation API (decision 0020) — an agent saying so on
     * purpose, where typing into a session used to say it by accident. Stored like a hand-added pair
     * (`manual`, parent first) so the tree treats both alike. A pair already shown, in either direction,
     * is left as it is; a pair the person removed stays removed — the API cannot overrule their hand.
     */
    addFromApi(parent: string, child: string, now = Date.now()): 'added' | 'exists' | 'removed_by_user' {
        const existing = this.all().find((r) => samePair(r, parent, child))
        if (existing?.dismissed) return 'removed_by_user'
        if (existing) return 'exists'
        this.save([...this.all(), { from: parent, to: child, kind: 'manual', at: now, source: 'api' }])
        return 'added'
    }

    /**
     * Taken apart through the relation API — only a pair the API made (decision 0020, the rule of 0007): an
     * `opened` pair from an API open, an old `connected` pair, a pair the API added. A pair the person dragged
     * in and a reply thread (a fork's anchored pair) are theirs: refused. The record goes with no marker, so
     * the API can add it again; a pair the person removed is not shown, so there is nothing to take apart.
     */
    deleteFromApi(a: string, b: string): 'removed' | 'none' | 'added_by_user' | 'reply_thread' {
        const all = this.all()
        const shown = all.find((r) => !r.dismissed && samePair(r, a, b))
        if (!shown) return 'none'
        if (shown.anchor || shown.fromReplyThread) return 'reply_thread'
        if (shown.kind === 'manual' && shown.source !== 'api') return 'added_by_user'
        this.save(all.filter((r) => r !== shown))
        return 'removed'
    }

    /** Added by hand in the dialog of `from`. Restores a pair the user had removed; a pair already shown stays as it is. */
    add(from: string, to: string, now = Date.now()): boolean {
        if (from === to) return false
        const existing = this.all().find((r) => samePair(r, from, to))
        if (existing && !existing.dismissed) return false
        this.put(from, to, 'manual', now)
        return true
    }

    /** Removed by hand. Leaves a marker so the relation API does not put the pair back. */
    remove(a: string, b: string): boolean {
        let changed = false
        const next = this.all().map((r) => {
            if (!samePair(r, a, b) || r.dismissed) return r
            changed = true
            const { anchor: _anchor, ...relation } = r
            return { ...relation, dismissed: true }
        })
        if (changed) this.save(next)
        return changed
    }

    /**
     * `from` is closing and `to` takes its place: every shown pair `from` is in is copied to `to`
     * with the same kind, direction and time. Skipped: the pair with `to` itself, and any partner
     * `to` already has a record with (a pair the user removed stays removed). Returns how many were added.
     */
    inherit(from: string, to: string): number {
        if (from === to) return 0
        const all = this.all()
        const added: SessionRelation[] = []
        for (const r of all) {
            if (r.dismissed || (r.from !== from && r.to !== from)) continue
            const other = r.from === from ? r.to : r.from
            if (other === to) continue
            if (all.some((x) => samePair(x, to, other)) || added.some((x) => samePair(x, to, other))) continue
            added.push(r.from === from ? { ...r, from: to } : { ...r, to })
        }
        if (added.length > 0) this.save([...all, ...added])
        return added.length
    }

    /**
     * A session closed or was deleted: every relation it was part of goes with it, and what hung under it in the tree
     * hangs under what it hung under — 1 → 2 → 3 without 2 is 1 → 3. The tree is the sidebar's (`splitTreeRelations`);
     * every parent takes every child, as the Map's `bridgedRelations` does. A new pair is the child pair moved up: same
     * kind, time and source, no anchor — a reply thread's stays the API's to refuse (`fromReplyThread`). A pair the two
     * already have, a removed one too, is left alone. `present` is every session that exists, read once by the caller.
     * `bridge: false` is for a hand-over, where the heir takes the place.
     */
    forget(sessionId: string, options: { present?: ReadonlySet<string>; bridge?: boolean } = {}): void {
        const all = this.all()
        const kept = all.filter((r) => r.from !== sessionId && r.to !== sessionId)
        if (kept.length === all.length) return
        const bridged: SessionRelation[] = []
        if (options.bridge !== false) {
            const present = options.present
            const tree = splitTreeRelations(all, (id) => id === sessionId || !present || present.has(id)).tree
            const parents = tree.filter((r) => r.to === sessionId).map((r) => r.from)
            const children = tree.filter((r) => r.from === sessionId)
            for (const parent of parents) {
                for (const child of children) {
                    if (parent === child.to) continue
                    if (kept.some((r) => samePair(r, parent, child.to)) || bridged.some((r) => samePair(r, parent, child.to))) continue
                    const { anchor, ...moved } = child
                    bridged.push({ ...moved, from: parent, ...(anchor ? { fromReplyThread: true as const } : {}) })
                }
            }
        }
        this.save([...kept, ...bridged])
    }

    /**
     * Startup: drops relations to sessions that no longer exist. A session can
     * vanish without passing through `forget` (the app quit mid-close, a config
     * edited by hand), and a relation to nothing would only clutter the store.
     */
    prune(existingSessionIds: Set<string>): void {
        const all = this.all()
        const next = all.filter((r) => existingSessionIds.has(r.from) && existingSessionIds.has(r.to))
        if (next.length !== all.length) this.save(next)
    }

    private put(from: string, to: string, kind: SessionRelationKind, at: number, anchor?: SessionRelationAnchor): void {
        if (from === to) return
        this.save([...this.all().filter((r) => !samePair(r, from, to)), { from, to, kind, at, ...(anchor ? { anchor: { ...anchor } } : {}) }])
    }

    private all(): SessionRelation[] {
        const stored = this.store.get(SESSION_RELATIONS_KEY)
        return Array.isArray(stored) ? (stored as SessionRelation[]) : []
    }

    private save(next: SessionRelation[]): void {
        this.store.set(SESSION_RELATIONS_KEY, next)
        this.onChange(next.filter((r) => !r.dismissed))
    }
}
