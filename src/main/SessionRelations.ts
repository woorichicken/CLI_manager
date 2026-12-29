import { parseAssignee } from '../shared/bots'
import { SessionRelation, SessionRelationAnchor, SessionRelationKind, Workspace } from '../shared/types'
import { splitTreeRelations, wouldMakeLoop, wouldMakeLoopAmong } from '../renderer/src/utils/relatedSessions'

export const SESSION_RELATIONS_KEY = 'sessionRelations'
export const SESSION_RELATIONS_CHANNEL = 'session-relations'
/** Which sessions are a bot's, and the pairs kept for a bot while it has no session (decision 0027, 2026-12-20). */
export const BOT_SESSION_RELATIONS_KEY = 'botSessionRelations'
/** Pairs kept for one bot at most — the oldest go first. */
const MAX_PARKED_PER_BOT = 200

/** A bot of this Mac, as its pairs are kept: `bot:<name>` (a bot on another Mac is `remoteBotKey` — `<hostId>/<name>`). */
export function localBotKey(name: string): string {
    return `bot:${name}`
}

/** A pair kept for a bot while it has no session: the session that hung under its last one, and how the pair was made. */
export type ParkedRelation = Omit<SessionRelation, 'from' | 'anchor' | 'dismissed'>

/** The bot each session is, and the pairs kept per bot. */
interface BotRelations {
    sessions: Record<string, { key: string; at: number }>
    parked: Record<string, ParkedRelation[]>
}

function readBotRelations(value: unknown): BotRelations {
    const raw = value && typeof value === 'object' ? (value as Record<string, unknown>) : {}
    const sessions: BotRelations['sessions'] = {}
    if (raw.sessions && typeof raw.sessions === 'object') {
        for (const [id, entry] of Object.entries(raw.sessions as Record<string, unknown>)) {
            const e = entry as { key?: unknown; at?: unknown } | null
            if (e && typeof e.key === 'string' && typeof e.at === 'number') sessions[id] = { key: e.key, at: e.at }
        }
    }
    const parked: BotRelations['parked'] = {}
    if (raw.parked && typeof raw.parked === 'object') {
        for (const [key, list] of Object.entries(raw.parked as Record<string, unknown>)) {
            if (!Array.isArray(list)) continue
            const kept = list.filter((p): p is ParkedRelation => Boolean(p) && typeof (p as ParkedRelation).to === 'string' && typeof (p as ParkedRelation).kind === 'string' && typeof (p as ParkedRelation).at === 'number')
            if (kept.length) parked[key] = kept
        }
    }
    return { sessions, parked }
}

function isEmpty(state: BotRelations): boolean {
    return Object.keys(state.sessions).length === 0 && Object.keys(state.parked).length === 0
}

/** Sessions another Mac stopped listing, and their pairs, kept until they are listed again (fb-1222). */
export const AWAY_SESSION_RELATIONS_KEY = 'awaySessionRelations'
/** A Mac that is off for a holiday comes back to its tree; after that its sessions are not expected. */
const AWAY_KEPT_MS = 14 * 24 * 60 * 60 * 1000
const MAX_AWAY_PAIRS = 500

type AwaySessions = Record<string, { since: number; bot?: true; key?: string }>

/** Every pair as it was made — of sessions that are here and of those that are away — without the stand-ins. */
interface Everything {
    relations: SessionRelation[]
    away: AwaySessions
}

function readAway(value: unknown): { sessions: AwaySessions; pairs: SessionRelation[] } {
    const raw = value && typeof value === 'object' ? (value as { sessions?: unknown; pairs?: unknown }) : {}
    const sessions: AwaySessions = {}
    for (const [id, entry] of Object.entries(raw.sessions && typeof raw.sessions === 'object' ? raw.sessions : {})) {
        const e = entry as { since?: unknown; bot?: unknown } | null
        if (e && typeof e.since === 'number') sessions[id] = { since: e.since, ...(e.bot === true ? { bot: true as const } : {}), ...(typeof (e as { key?: unknown }).key === 'string' ? { key: (e as { key: string }).key } : {}) }
    }
    const pairs = (Array.isArray(raw.pairs) ? raw.pairs : []).filter((r): r is SessionRelation => typeof r?.from === 'string' && typeof r.to === 'string' && typeof r.at === 'number')
    return { sessions, pairs }
}

function withoutStandIn({ standIn: _standIn, ...relation }: SessionRelation): SessionRelation {
    return relation
}

/**
 * What the sessions that are here hang under while one between them is away: each child of an away session goes under
 * the nearest session above it that is here. Nothing goes above a bot (decision 0027).
 */
function standInsFor({ relations, away }: Everything, isHere: (id: string) => boolean): SessionRelation[] {
    const tree = splitTreeRelations(relations, (id) => isHere(id) || id in away).tree
    const above = new Map<string, string[]>()
    for (const r of tree) above.set(r.to, [...(above.get(r.to) ?? []), r.from])
    const made: SessionRelation[] = []
    for (const child of tree) {
        if (!(child.from in away) || !isHere(child.to)) continue
        const seen = new Set([child.from])
        const queue = away[child.from].bot ? [] : [child.from]
        while (queue.length > 0) {
            for (const id of above.get(queue.shift()!) ?? []) {
                if (seen.has(id)) continue
                seen.add(id)
                if (id in away) {
                    if (!away[id].bot) queue.push(id)
                    continue
                }
                if ([...relations, ...made].some((r) => samePair(r, id, child.to))) continue
                if (wouldMakeLoopAmong([...relations.filter((r) => !r.dismissed), ...made], id, child.to, isHere)) continue
                const { anchor, ...moved } = child
                made.push({ ...moved, from: id, standIn: true, ...(anchor ? { fromReplyThread: true as const } : {}) })
            }
        }
    }
    return made
}

/** The slice of electron-store this needs; a plain object stands in for it in unit tests. */
export interface RelationStore {
    get(key: string): unknown
    set(key: string, value: unknown): void
}

function samePair(relation: SessionRelation, a: string, b: string): boolean {
    return (relation.from === a && relation.to === b) || (relation.from === b && relation.to === a)
}

/** A pty another Mac shows: its id, whether it ended, and the session that opened it (decision 0024). */
export interface OpenedElsewhere {
    id: string
    exited?: unknown
    meta?: { openedBy?: { id: string } }
}

/**
 * The ptys whose opener (`meta.openedBy`) is another session here, both shown here, and not related yet this run
 * (`done`) — so the session is drawn under the one that opened it (decision 0024, 2026-12-18).
 */
export function openersToRelate(live: OpenedElsewhere[], here: ReadonlySet<string>, done: ReadonlySet<string>): { openerId: string; sessionId: string }[] {
    const pairs: { openerId: string; sessionId: string }[] = []
    for (const info of live) {
        const openerId = info.meta?.openedBy?.id
        if (!openerId || openerId === info.id || info.exited || done.has(info.id) || !here.has(info.id) || !here.has(openerId)) continue
        pairs.push({ openerId, sessionId: info.id })
    }
    return pairs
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
    /** Set aside in this look: the closing that follows has nothing left to do. */
    private readonly settingAside = new Set<string>()

    constructor(
        private readonly store: RelationStore,
        private readonly onChange: (visible: SessionRelation[], all: SessionRelation[]) => void = () => {},
        private readonly onBotClosed?: (sessionId: string, name: string) => void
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
     * `opened` pair marked `other-mac`. Only when nothing is recorded for the pair — a pair the person removed, or the
     * API took apart, stays so, and a pair already shown, in either direction, is left as it is — and when it would not
     * close a loop in the tree (as the relation API refuses one).
     */
    recordOpenedElsewhere(from: string, to: string, workspaces: Workspace[], now = Date.now()): 'added' | 'exists' | 'removed' | 'self' | 'would_loop' {
        if (from === to) return 'self'
        const all = this.all()
        const existing = all.find((r) => samePair(r, from, to))
        if (existing?.dismissed) return 'removed'
        if (existing) return 'exists'
        if (wouldMakeLoop(all.filter((r) => !r.dismissed), from, to, workspaces)) return 'would_loop'
        this.save([...all, { from, to, kind: 'opened', at: now, source: 'other-mac' }])
        return 'added'
    }

    /**
     * `parent` takes `child` under it through the relation API (decision 0020) — an agent saying so on
     * purpose, where typing into a session used to say it by accident. Stored like a hand-added pair
     * (`manual`, parent first) so the tree treats both alike. A pair already shown, in either direction,
     * is left as it is; a pair the person removed stays removed — the API cannot overrule their hand.
     */
    addFromApi(parent: string, child: string, now = Date.now()): 'added' | 'exists' | 'removed_by_user' {
        const all = this.all()
        const existing = all.find((r) => samePair(r, parent, child))
        if (existing?.dismissed && existing.source !== 'other-mac') return 'removed_by_user'
        if (existing && !existing.dismissed) return 'exists'
        this.save([...all.filter((r) => r !== existing), { from: parent, to: child, kind: 'manual', at: now, source: 'api' }])
        return 'added'
    }

    /**
     * Taken apart through the relation API — only a pair the API made (decision 0020, the rule of 0007): an
     * `opened` pair from an API open, an old `connected` pair, a pair the API added. A pair the person dragged
     * in and a reply thread (a fork's anchored pair) are theirs: refused. The record goes with no marker, so
     * the API can add it again; a pair the person removed is not shown, so there is nothing to take apart.
     * A pair read from another Mac (`other-mac`) stays, `dismissed`: the next look at that Mac does not bring it back.
     */
    deleteFromApi(a: string, b: string): 'removed' | 'none' | 'added_by_user' | 'reply_thread' {
        const all = this.all()
        const shown = all.find((r) => !r.dismissed && samePair(r, a, b))
        if (!shown) return 'none'
        if (shown.anchor || shown.fromReplyThread) return 'reply_thread'
        if (shown.kind === 'manual' && shown.source !== 'api') return 'added_by_user'
        if (shown.source === 'other-mac' || shown.standIn) this.save(all.map((r) => (r === shown ? { ...withoutStandIn(r), dismissed: true } : r)))
        else this.save(all.filter((r) => r !== shown))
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
    remove(a: string, b: string, drawn?: (stored: SessionRelation[]) => SessionRelation[]): boolean {
        const all = this.all()
        if (drawn && !all.some(r => samePair(r, a, b))) {
            const pair = drawn(all).find(r => samePair(r, a, b))
            if (!pair) return false
            this.save([...all, { from: pair.from, to: pair.to, kind: 'opened', at: Date.now(), dismissed: true }])
            return true
        }
        let changed = false
        const next = all.map((r) => {
            if (!samePair(r, a, b) || r.dismissed) return r
            changed = true
            const { anchor: _anchor, standIn: _standIn, ...relation } = r
            if (relation.source === 'other-mac') delete relation.source
            return { ...relation, dismissed: true }
        })
        if (changed) this.save(next)
        return changed
    }

    /**
     * `from` is closing and `to` takes its place: every shown pair `from` is in is copied to `to`
     * with the same kind, direction and time. Being a reply thread is not handed on: `to` has a conversation of its
     * own, so a pair above it goes without its anchor, as a bridge's does. Skipped: the pair with `to` itself, and any partner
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
            const own = withoutStandIn(r)
            if (r.from === from) {
                added.push({ ...own, from: to })
                continue
            }
            const { anchor, ...moved } = own
            added.push({ ...moved, to, ...(anchor ? { fromReplyThread: true as const } : {}) })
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
     *
     * A bot's session (`noteBotSession`) is not bridged: what hung under it is the bot's (decision 0027, 2026-12-20) —
     * kept for the bot and put back under its next session; under another session of the same bot that is already here,
     * at once.
     */
    forget(sessionId: string, options: { present?: ReadonlySet<string>; bridge?: boolean } = {}): void {
        if (this.settingAside.has(sessionId)) return
        const { relations: all, away } = this.everything()
        const isPresent = (id: string): boolean => id !== sessionId && !(id in away) && (options.present?.has(id) ?? true)
        const key = this.botKeyOf(sessionId)
        if (key) this.botClosed(sessionId, key)
        const park = options.bridge !== false && key !== undefined
        const { kept, children, bridged } = without(all, sessionId, (id) => id in away || isPresent(id))
        let next = options.bridge === false || park ? kept : [...kept, ...bridged]
        this.dropParked((id) => id === sessionId)
        next = [...next, ...this.releaseBot(sessionId, park ? children : [], next, isPresent, away)]
        const { [sessionId]: _closed, ...left } = away
        if (sessionId in away || next.length !== all.length || next.some((r, i) => r !== all[i])) this.settle({ relations: next, away: left }, isPresent)
    }

    /**
     * The bot half of a session leaving: it is no bot's any more, and `children` are kept for its bot — or returned,
     * under another session of that bot that is truly here. A child that is away gets its pair with the heir too:
     * it goes into `relations` and `settle` files it as waiting. Parked entries pointing at `sessionId` are not
     * touched — `forget` drops them itself for a session that is closed, and `setAside` keeps them for one that is away.
     */
    private releaseBot(sessionId: string, children: SessionRelation[], relations: SessionRelation[], isPresent: (id: string) => boolean, away: AwaySessions): SessionRelation[] {
        const bots = this.botRelations()
        const key = bots.sessions[sessionId]?.key
        if (key === undefined) return []
        const { [sessionId]: _left, ...sessions } = bots.sessions
        let parked = bots.parked
        let added: SessionRelation[] = []
        if (children.length) {
            const owed = children.map(parkedFrom)
            const heir = Object.entries(sessions)
                .filter(([id, entry]) => entry.key === key && isPresent(id))
                .sort((a, b) => b[1].at - a[1].at)[0]?.[0]
            if (heir) added = reattached(relations, heir, owed, isPresent, away)
            else {
                const tos = new Set(owed.map((p) => p.to))
                parked = { ...parked, [key]: [...(parked[key] ?? []).filter((p) => !tos.has(p.to)), ...owed].slice(-MAX_PARKED_PER_BOT) }
            }
        }
        this.saveBotRelations({ sessions, parked })
        return added
    }

    /** Every session a parked pair waits for, of every bot. */
    private parkedIds(): Set<string> {
        return new Set(Object.values(this.botRelations().parked).flatMap((list) => list.map((p) => p.to)))
    }

    /** Drops the parked pairs whose session `isGone`, writing only when something changed. */
    private dropParked(isGone: (id: string) => boolean): void {
        const bots = this.botRelations()
        const parked = parkedWhere(bots.parked, (id) => !isGone(id))
        if (parked !== bots.parked) this.saveBotRelations({ sessions: bots.sessions, parked })
    }

    /**
     * `expired`, and the parked pairs of the sessions it drops go too: one that was waited for long enough counts
     * as closed, so nothing is kept for it forever.
     */
    private dropExpired(state: Everything, isHere: (id: string) => boolean, now: number): Everything {
        const next = expired(state, isHere, now)
        const gone = new Set(Object.keys(state.away).filter((id) => !(id in next.away)))
        if (gone.size) this.dropParked((id) => gone.has(id))
        return next
    }

    /**
     * Another Mac stopped listing `sessionId` (its terminal host restarted, or the session ended there — not told
     * apart from here). It leaves the tree as a closed one does, but every pair it is in waits for it, and what its
     * children hang under meanwhile is a stand-in. The `forget` that closing it calls is then already done.
     */
    setAside(sessionId: string, present: ReadonlySet<string>, now = Date.now()): void {
        const { relations, away } = this.everything()
        if (!relations.some((r) => r.from === sessionId || r.to === sessionId) && !this.parkedIds().has(sessionId)) return
        const key = this.botKeyOf(sessionId)
        const isHere = (id: string): boolean => id !== sessionId && !(id in away) && present.has(id)
        const children = key !== undefined
            ? splitTreeRelations(relations, (id) => id === sessionId || isHere(id) || id in away).tree.filter((r) => r.from === sessionId)
            : []
        const heirs = key !== undefined ? this.releaseBot(sessionId, children, relations, isHere, away) : []
        const left = relations.filter((r) => !heirs.some((h) => r.from === sessionId && r.to === h.to))
        this.settingAside.add(sessionId)
        this.settle(this.dropExpired({ relations: [...left, ...heirs], away: { ...away, [sessionId]: { since: now, ...(key !== undefined ? { bot: true as const, key } : {}) } } }, isHere, now), isHere)
    }

    /**
     * The sessions here were looked at: those that were away and are back take their pairs again, each as it was (kind,
     * time, removed or not), and the stand-ins for them go. A pair the two have by now is left alone, one that would
     * close a loop stays out, and a session away for longer than AWAY_KEPT_MS is not waited for any more.
     */
    bringBack(present: ReadonlySet<string>, now = Date.now()): void {
        this.settingAside.clear()
        const before = this.everything()
        const isDue = ([id, entry]: [string, AwaySessions[string]]): boolean => present.has(id) || now - entry.since >= AWAY_KEPT_MS
        if (!Object.entries(before.away).some(isDue)) return
        const { relations, away } = this.dropExpired(before, (id) => !(id in before.away) && present.has(id), now)
        const still = Object.fromEntries(Object.entries(away).filter(([id]) => !present.has(id)))
        const isHere = (id: string): boolean => !(id in still) && present.has(id)
        const next: SessionRelation[] = []
        for (const relation of relations) {
            if (relation.from in away || relation.to in away) {
                if (![relation.from, relation.to].every((id) => id in still || present.has(id))) continue
                if (next.some((r) => samePair(r, relation.from, relation.to))) continue
                if (!relation.dismissed && wouldMakeLoopAmong(next.filter((r) => !r.dismissed), relation.from, relation.to, isHere)) continue
            }
            next.push(relation)
        }
        this.settle({ relations: next, away: still }, isHere)
    }

    /**
     * `sessionId` is the session of bot `key` (`localBotKey`, `remoteBotKey`): kept so its pairs follow the bot when it
     * closes (`forget`), and the pairs kept for that bot put back under it now — a pair the two already have (a removed
     * one too) is left alone, one that would close a loop or whose session is gone is dropped. One whose child is away
     * waits for it in `awaySessionRelations` and comes back with it. `present`: every session
     * that exists. Writes only when something changes. Returns how many pairs were put back now.
     */
    noteBotSession(sessionId: string, key: string, present: ReadonlySet<string>, now = Date.now()): number {
        const bots = this.botRelations()
        const known = bots.sessions[sessionId]?.key === key
        const owed = bots.parked[key]
        if (known && !owed) return 0
        const sessions = known ? bots.sessions : { ...bots.sessions, [sessionId]: { key, at: now } }
        const parked = { ...bots.parked }
        let back: SessionRelation[] = []
        const away = readAway(this.store.get(AWAY_SESSION_RELATIONS_KEY))
        if (owed) {
            delete parked[key]
            const all = this.all()
            const isHere = (id: string): boolean => id !== sessionId && present.has(id)
            const added = reattached(all, sessionId, owed, isHere, away.sessions, away.pairs)
            back = added.filter((r) => isHere(r.to))
            const late = added.filter((r) => !isHere(r.to))
            if (back.length) this.save([...all.filter((r) => !r.standIn || !back.some((a) => a.to === r.to)), ...back])
            // a waiting pair of this bot's away session is superseded by the new one; another bot's is not (key
            // undefined: stored by a version that did not keep it)
            const superseded = (r: SessionRelation): boolean => added.some((a) => a.to === r.to)
                && away.sessions[r.from]?.bot === true
                && (away.sessions[r.from]?.key === undefined || away.sessions[r.from]?.key === key)
            const pairs = [...away.pairs.filter((r) => !superseded(r)), ...late]
            if (back.length || late.length || pairs.length !== away.pairs.length) this.saveAway({ sessions: away.sessions, pairs })
        }
        this.saveBotRelations({ sessions, parked })
        return back.length
    }

    /** `sessionId` is no bot's any more (its mark was cleared): its pairs stay with it when it closes. */
    unnoteBotSession(sessionId: string): void {
        const bots = this.botRelations()
        if (!bots.sessions[sessionId]) return
        const sessions = { ...bots.sessions }
        delete sessions[sessionId]
        this.saveBotRelations({ sessions, parked: bots.parked })
    }

    private botClosed(id: string, key: string): void {
        const target = parseAssignee(key)
        if (target?.kind === 'bot') this.onBotClosed?.(id, target.name)
    }

    /** The bot `sessionId` was noted as, if any. */
    botKeyOf(sessionId: string): string | undefined {
        return this.botRelations().sessions[sessionId]?.key
    }

    /** The pairs kept for bot `key` while it has no session. */
    parkedFor(key: string): ParkedRelation[] {
        return this.botRelations().parked[key] ?? []
    }

    /**
     * Startup: drops relations to sessions that no longer exist. A session can
     * vanish without passing through `forget` (the app quit mid-close, a config
     * edited by hand), and a relation to nothing would only clutter the store.
     */
    prune(existingSessionIds: Set<string>, now = Date.now()): void {
        const all = this.all()
        const next = all.filter((r) => existingSessionIds.has(r.from) && existingSessionIds.has(r.to))
        if (next.length !== all.length) this.save(next)
        const bots = this.botRelations()
        if (isEmpty(bots)) return
        for (const [id, bot] of Object.entries(bots.sessions)) {
            if (!existingSessionIds.has(id)) this.botClosed(id, bot.key)
        }
        const sessions = Object.fromEntries(Object.entries(bots.sessions).filter(([id]) => existingSessionIds.has(id)))
        const away = readAway(this.store.get(AWAY_SESSION_RELATIONS_KEY)).sessions
        // a parked child that is away is still waited for; one past the wait is gone
        const parked = parkedWhere(bots.parked, (id) => existingSessionIds.has(id) || (away[id] !== undefined && now - away[id].since < AWAY_KEPT_MS))
        const changed = Object.keys(sessions).length !== Object.keys(bots.sessions).length || parked !== bots.parked
        if (changed) this.saveBotRelations({ sessions, parked })
    }

    private put(from: string, to: string, kind: SessionRelationKind, at: number, anchor?: SessionRelationAnchor): void {
        if (from === to) return
        this.save([...this.all().filter((r) => !samePair(r, from, to)), { from, to, kind, at, ...(anchor ? { anchor: { ...anchor } } : {}) }])
    }

    /** The live pairs first, then those that wait. */
    private everything(): Everything {
        const { sessions, pairs } = readAway(this.store.get(AWAY_SESSION_RELATIONS_KEY))
        const live = this.all()
        return Object.keys(sessions).length === 0 ? { relations: live, away: {} } : { relations: [...live.filter((r) => !r.standIn), ...pairs], away: sessions }
    }

    /** Stores what `everything` read back: the pairs of sessions that are here, with the stand-ins, and those that wait. */
    private settle(state: Everything, isHere: (id: string) => boolean): void {
        // a session that is gone from the list but not closed yet (its workspace went) keeps its pairs until it is
        const live = state.relations.filter((r) => !(r.from in state.away) && !(r.to in state.away))
        const next = [...live, ...standInsFor(state, isHere)]
        if (JSON.stringify(next) !== JSON.stringify(this.all())) this.save(next)
        const pairs = state.relations.filter((r) => (r.from in state.away || r.to in state.away) && [r.from, r.to].every((id) => id in state.away || isHere(id)))
        const waited = new Set(pairs.flatMap((r) => [r.from, r.to]))
        // one that is only a bot's parked child is waited for too
        for (const id of this.parkedIds()) waited.add(id)
        this.saveAway({ sessions: Object.fromEntries(Object.entries(state.away).filter(([id]) => waited.has(id))), pairs })
    }

    private saveAway(next: { sessions: AwaySessions; pairs: SessionRelation[] }): void {
        const before = readAway(this.store.get(AWAY_SESSION_RELATIONS_KEY))
        if (JSON.stringify(next) !== JSON.stringify(before)) this.store.set(AWAY_SESSION_RELATIONS_KEY, next)
    }

    all(): SessionRelation[] {
        const stored = this.store.get(SESSION_RELATIONS_KEY)
        return Array.isArray(stored) ? (stored as SessionRelation[]) : []
    }

    private botRelations(): BotRelations {
        return readBotRelations(this.store.get(BOT_SESSION_RELATIONS_KEY))
    }

    private saveBotRelations(next: BotRelations): void {
        this.store.set(BOT_SESSION_RELATIONS_KEY, next)
    }

    private save(next: SessionRelation[]): void {
        this.store.set(SESSION_RELATIONS_KEY, next)
        this.onChange(next.filter((r) => !r.dismissed), next)
    }
}

/**
 * `state` without the sessions that were waited for long enough (or, past MAX_AWAY_PAIRS, the longest): each is closed for
 * good now, what hung under it going to what it hung under.
 */
function expired(state: Everything, isHere: (id: string) => boolean, now: number): Everything {
    const away = { ...state.away }
    const waiting = (): number => state.relations.filter((r) => r.from in away || r.to in away).length
    // the cap is about pairs: a session in none (only a bot's parked child) frees nothing by going, and does
    // not count for the guard that keeps the last one with pairs
    const inPairs = new Set(state.relations.flatMap((r) => [r.from, r.to]).filter((id) => id in state.away))
    const pairedLeft = (): number => [...inPairs].filter((id) => id in away).length
    for (const [id, entry] of Object.entries(state.away).sort((a, b) => a[1].since - b[1].since)) {
        if (now - entry.since >= AWAY_KEPT_MS) delete away[id]
        else if (inPairs.has(id) && pairedLeft() > 1 && waiting() > MAX_AWAY_PAIRS) delete away[id]
    }
    if (Object.keys(away).length === Object.keys(state.away).length) return state
    let relations = state.relations
    for (const [id, entry] of Object.entries(state.away)) {
        if (id in away) continue
        const exists = (other: string): boolean => other in state.away || isHere(other)
        const { kept, bridged } = without(relations, id, exists)
        relations = kept
        if (entry.bot) continue
        for (const pair of bridged) {
            if (!wouldMakeLoopAmong(relations, pair.from, pair.to, exists)) relations = [...relations, pair]
        }
    }
    return { relations, away }
}

/** `relations` without `sessionId`: what is left, its children in the tree, and those children under each of its parents. */
function without(relations: SessionRelation[], sessionId: string, exists: (id: string) => boolean): { kept: SessionRelation[]; children: SessionRelation[]; bridged: SessionRelation[] } {
    const kept = relations.filter((r) => r.from !== sessionId && r.to !== sessionId)
    if (kept.length === relations.length) return { kept, children: [], bridged: [] }
    const tree = splitTreeRelations(relations, (id) => id === sessionId || exists(id)).tree
    const children = tree.filter((r) => r.from === sessionId)
    const bridged: SessionRelation[] = []
    for (const { from: parent } of tree.filter((r) => r.to === sessionId)) {
        for (const child of children) {
            if (parent === child.to) continue
            if (kept.some((r) => samePair(r, parent, child.to)) || bridged.some((r) => samePair(r, parent, child.to))) continue
            const { anchor, ...moved } = child
            bridged.push({ ...moved, from: parent, ...(anchor ? { fromReplyThread: true as const } : {}) })
        }
    }
    return { kept, children, bridged }
}

/** A bot session's tree child, kept for the bot: the anchor goes as a bridge's does (`fromReplyThread`). */
function parkedFrom(child: SessionRelation): ParkedRelation {
    const { from: _from, anchor, dismissed: _dismissed, ...rest } = child
    return { ...rest, ...(anchor ? { fromReplyThread: true as const } : {}) }
}

/** `parked` without the pairs `keeps` drops, keys left empty gone — the same object back when nothing changed. */
function parkedWhere(parked: BotRelations['parked'], keeps: (id: string) => boolean): BotRelations['parked'] {
    let changed = false
    const next: BotRelations['parked'] = {}
    for (const [key, list] of Object.entries(parked)) {
        const left = list.filter((p) => keeps(p.to))
        if (left.length !== list.length) changed = true
        if (left.length) next[key] = left
    }
    if (Object.keys(next).length !== Object.keys(parked).length) changed = true
    return changed ? next : parked
}

/**
 * The kept pairs `owed` put under `sessionId`, against `relations`: a pair the two already have (a removed one too),
 * one whose session is gone, and one that would close a loop are left out. One whose child is away is made too —
 * it waits in `awaySessionRelations` (`waiting` are the pairs already there, and away sessions count as existing
 * for the loop check); the caller files it.
 */
function reattached(relations: SessionRelation[], sessionId: string, owed: ParkedRelation[], isHere: (id: string) => boolean, away: AwaySessions, waiting: SessionRelation[] = []): SessionRelation[] {
    const added: SessionRelation[] = []
    for (const pair of owed) {
        if (pair.to === sessionId) continue
        const waits = !isHere(pair.to) && pair.to in away
        if (!isHere(pair.to) && !waits) continue
        const known = waits ? [...relations, ...waiting, ...added] : [...relations, ...added]
        if (known.some((r) => samePair(r, sessionId, pair.to))) continue
        const shown = known.filter((r) => !r.dismissed)
        const exists = (id: string): boolean => id === sessionId || isHere(id) || (waits && id in away)
        if (wouldMakeLoopAmong(shown, sessionId, pair.to, exists)) continue
        added.push({ ...pair, from: sessionId })
    }
    return added
}
