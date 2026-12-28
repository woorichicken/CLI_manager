import { randomUUID } from 'crypto'
import { digest, HISTORY_LIMIT, TextHookOriginals } from './TextHookOriginals'
import { isDeepStrictEqual } from 'util'
import { hookScope, readTextHooks, textHookFiles, TEXT_HOOKS_MAX, type TextHook, type TextHookChange, type TextHookContent, type TextHookMacs, type TextHookView } from '../shared/textHooks'
import { MAC_GROUP_KEY } from './group/MacGroup'
import type { RelationStore } from './SessionRelations'

export interface HookGroup {
    id: string
    members: string[]
    moves?: Record<string, string>
}

export interface HookPeers {
    me(): string
    group(savedGroup?: unknown): HookGroup | null
    name?(id: string): string
    status?(id: string): NonNullable<TextHookView['delivery']>[number]['status']
    checkedAt?(id: string): number | undefined
    offline?(id: string): boolean
    problem?(): string | undefined
    receipts?(): Record<string, HookReceipt>
}

interface RemovedHook {
    id: string
    rev: string
    name: string
    createdBy?: TextHookChange
    change: TextHookChange
    macs: TextHookMacs
}

export interface HookSnapshot extends HookReceipt {
    groupId: string
    ownerId: string
    recipientId: string
    hooks: TextHook[]
    replace?: HookReceipt
    previous?: readonly string[]
    removed?: RemovedHook[]
    noUndo?: string[]
    digest?: string
}

export interface HookReceipt {
    revision?: string
    version: number
    generation: string
}

export function sameReceipt(a: HookReceipt, b: HookReceipt): boolean {
    return a.generation === b.generation && a.version === b.version && a.revision === b.revision
}

export function conflict(current: HookReceipt, next: HookReceipt & { replace?: HookReceipt; previous?: readonly string[] }): boolean {
    if (current.generation !== next.generation) return !next.replace || !sameReceipt(current, next.replace)
    if (current.version >= next.version) return !sameReceipt(current, next)
    const prior = next.previous?.[next.version - current.version - 1]
    return prior !== undefined && prior !== current.revision
}

interface SavedCopies {
    receiving: boolean
    muted: string[]
    lists: (HookSnapshot & { receivedAt?: number })[]
}

export const COPIES_KEY = 'textHookCopies'
const hookKey = (owner: string, id: string): string => digest([owner, id])
const validVersion = (row: HookReceipt): boolean => !!row && typeof row.generation === 'string' && !!row.generation && Number.isSafeInteger(row.version) && row.version >= 0

export function shared(hook: TextHookContent): boolean {
    return !!hook.macs && hook.macs !== 'local'
}

export function included(hook: TextHookContent, id: string, groupId?: string): boolean {
    return !!groupId && hook.groupId === groupId && (hook.macs === 'group' || (Array.isArray(hook.macs) && hook.macs.includes(id)))
}

export function shareProblem(content: TextHookContent): string | null {
    if (content.target.sessionIds) return 'Sessions belong to one Mac. Remove them to share this hook.'
    if (textHookFiles(content.text).some(path => !path.startsWith('~/') || path.split('/').includes('..') || /[\x00-\x1f\x7f]/.test(path))) return 'Use @~/ paths inside the home folder for shared hooks.'
    return null
}

function validList(list: HookSnapshot): boolean {
    if (!validVersion(list) || (list.version > 0 && !/^[a-f0-9]{64}$/.test(list.revision ?? '')) || !Array.isArray(list.hooks) || list.hooks.length > TEXT_HOOKS_MAX) return false
    const { hooks, removed = [], noUndo = [], recipientId, groupId } = list
    if (!Array.isArray(removed) || removed.length > 20 || !Array.isArray(noUndo) || noUndo.length > hooks.length) return false
    if (list.digest !== digest([hooks, removed, noUndo])) return false
    if (!isDeepStrictEqual(hooks, readTextHooks(hooks))) return false
    if (!hooks.every(hook => hook.rev && !hook.before && hook.change.what !== 'removed' && included(hook, recipientId, groupId) && !shareProblem(hook))) return false
    if (!removed.every(one => one && typeof one.id === 'string' && /^[a-z0-9-]{1,64}$/.test(one.id) && typeof one.rev === 'string' &&
        typeof one.name === 'string' && one.change?.what === 'removed' && Number.isFinite(one.change.at) &&
        hookScope(one.macs) && (one.macs === 'group' || Array.isArray(one.macs) && one.macs.includes(recipientId)))) return false
    return new Set([...hooks, ...removed].map(one => one.id)).size === hooks.length + removed.length
}

export class TextHookGroup {
    readonly originals: TextHookOriginals
    private copies: SavedCopies

    constructor(private store: RelationStore, private peers?: HookPeers, commit?: (entries: Record<string, unknown>) => void, private from: Pick<RelationStore, 'get'> = store, openedWith?: string) {
        this.originals = new TextHookOriginals(store, commit, from, openedWith)
        const saved = from.get(COPIES_KEY) as Partial<SavedCopies> | undefined
        this.copies = {
            receiving: saved?.receiving !== false,
            muted: Array.isArray(saved?.muted) ? saved.muted.filter(key => typeof key === 'string') : [],
            lists: Array.isArray(saved?.lists) ? saved.lists.filter(validList) : []
        }
    }

    get me(): string { return this.peers?.me() ?? '' }
    get group(): HookGroup | null {
        const group = this.peers?.group(this.from.get(MAC_GROUP_KEY) ?? null)
        return group?.id && group.members.includes(this.me) ? group : null
    }

    get receiving(): boolean { return this.copies.receiving }

    get lost(): boolean {
        return !!this.peers && this.originals.lost
    }

    get recoveryToken(): string | undefined {
        if (!this.lost && !this.peers?.problem?.()) return undefined
        return this.originals.token(this.me, this.group, this.peers?.receipts?.() ?? {})
    }

    recover(token: unknown, hooks: TextHook[]): boolean {
        if (typeof token !== 'string' || token !== this.recoveryToken || !this.originals.unchanged()) return false
        const group = this.group
        const receipts = this.peers?.receipts?.() ?? {}
        const pending = Object.fromEntries((group?.members ?? []).filter(id => id !== this.me).map(id => [id, receipts[id] ?? null]))
        this.originals.save(hooks, true, group ? { groupId: group.id, pending } : true)
        return true
    }

    outgoing(id: string, hooks: TextHook[]) {
        const receipt = this.originals.receipt
        const group = this.group
        if (!receipt || !group || !this.member(id)) return null
        const replace = this.originals.replacement(group.id, id)
        return { ...receipt, previous: this.originals.previous, hasHooks: hooks.some(hook => included(hook, id, group.id)), ...(replace ? { replace } : {}) }
    }

    note(id: string, receipt: HookReceipt | null): void {
        const group = this.group
        if (group && this.member(id)) this.originals.note(group.id, id, receipt)
    }

    private member(id: string): boolean {
        return !!id && id !== this.me && !!this.group?.members.includes(id)
    }

    snapshot(recipientId: string, originals: TextHook[]): HookSnapshot | null {
        const group = this.group
        if (!group || !this.member(recipientId) || this.lost) return null
        const receipt = this.originals.receipt ?? { generation: randomUUID(), version: 0 }
        const replace = this.originals.replacement(group.id, recipientId)
        const hooks: TextHook[] = []
        const removed: RemovedHook[] = []
        const noUndo: string[] = []
        for (const { before, ...hook } of originals) {
            if (!included(hook, recipientId, group.id)) continue
            if (!hook.rev || !hook.macs || shareProblem(hook)) return null
            if (hook.change.what === 'removed') removed.push({ id: hook.id, rev: hook.rev, name: hook.name, ...(hook.createdBy ? { createdBy: hook.createdBy } : {}), change: hook.change, macs: hook.macs })
            else {
                hooks.push(hook)
                if (!before && hook.change.what !== 'added') noUndo.push(hook.id)
            }
        }
        const previous = this.originals.previous
        return { ...receipt, ...(previous.length ? { previous } : {}), ...(replace ? { replace } : {}), groupId: group.id, ownerId: this.me, recipientId, hooks, removed, ...(noUndo.length ? { noUndo } : {}), digest: digest([hooks, removed, noUndo]) }
    }

    private put(copies: SavedCopies): void {
        this.store.set(COPIES_KEY, copies)
        this.copies = copies
    }

    get lists(): SavedCopies['lists'] {
        if (!this.receiving) return []
        const group = this.group
        return this.copies.lists.filter(row => group && row.groupId === group.id && row.recipientId === this.me && this.member(row.ownerId))
    }

    moveIds(hooks: TextHook[]): TextHook[] {
        const group = this.group
        if (!group?.moves || !Object.keys(group.moves).length) return hooks
        const moved = (id: string) => {
            const next = group.moves?.[id]
            return next && group.members.includes(next) ? next : id
        }
        this.originals.movePending(group.id, moved)
        const retarget = <T extends { macs?: TextHookMacs }>(hook: T): T => {
            if (!Array.isArray(hook.macs)) return hook
            const macs = [...new Set(hook.macs.map(moved))].sort()
            return isDeepStrictEqual(hook.macs, macs) ? hook : { ...hook, macs }
        }
        const selected = (hook: TextHook) => {
            const current = hook.groupId === group.id ? retarget(hook) : hook
            const before = hook.before?.groupId === group.id ? retarget(hook.before) : hook.before
            return before !== hook.before ? { ...current, before } : current
        }
        const next = hooks.map(hook => {
            const current = selected(hook)
            return current === hook ? hook : { ...current, rev: randomUUID() }
        })
        const lists = this.copies.lists.map(list => {
            if (list.groupId !== group.id) return list
            const ownerId = moved(list.ownerId)
            const recipientId = moved(list.recipientId)
            const hooks = list.hooks.map(selected)
            const removed = (list.removed ?? []).map(retarget)
            return { ...list, ownerId, recipientId, hooks, removed, digest: digest([hooks, removed, list.noUndo ?? []]) }
        })
        const muted = new Set(this.copies.muted)
        const moveMute = (owner: string, id: string) => {
            if (!muted.size) return
            const [key, ...old] = this.muteKeys(owner, id)
            for (const was of old) if (muted.delete(was)) muted.add(key)
        }
        for (const hook of hooks) moveMute(this.me, hook.id)
        for (const list of lists) {
            if (list.groupId !== group.id) continue
            for (const hook of [...list.hooks, ...(list.removed ?? [])]) moveMute(list.ownerId, hook.id)
        }
        const updated = { ...this.copies, lists, muted: [...muted] }
        if (!isDeepStrictEqual(updated, this.copies)) this.put(updated)
        if (next.some((hook, i) => hook !== hooks[i]) && !this.lost && this.originals.unchanged()) {
            this.originals.save(next, true)
            return next
        }
        return hooks
    }

    reconcile(receiving = this.receiving): void {
        const lists = receiving ? this.lists : []
        if (lists.length !== this.copies.lists.length || receiving !== this.receiving) this.put({ ...this.copies, receiving, lists })
    }

    receipt(ownerId: string): HookReceipt | null {
        const copy = this.lists.find(list => list.ownerId === ownerId)
        return copy ? { generation: copy.generation, version: copy.version, revision: copy.revision } : null
    }

    accept(ownerId: string, value: unknown): boolean {
        const list = value as HookSnapshot
        if (!this.receiving || !this.member(ownerId) || list?.ownerId !== ownerId || list.groupId !== this.group?.id || list.recipientId !== this.me) return false
        const last = this.receipt(ownerId)
        if (!validList(list)) return false
        const { previous = [], ...copy } = list
        if (!Array.isArray(previous) || previous.length !== Math.min(HISTORY_LIMIT, Math.max(0, list.version - 1)) ||
            previous.some(rev => typeof rev !== 'string' || !/^[a-f0-9]{64}$/.test(rev))) return false
        if (last && (sameReceipt(last, list) || conflict(last, list))) return false
        if (!last && !list.hooks.length && !list.removed?.length && list.version === 0) return true
        this.put({ ...this.copies, lists: [...this.lists.filter(one => one.ownerId !== ownerId), { ...structuredClone(copy), receivedAt: Date.now() }] })
        return true
    }

    private muteKeys(owner: string, id: string): string[] {
        const previous = Object.entries(this.group?.moves ?? {}).filter(([, now]) => now === owner).map(([was]) => was)
        return [owner, ...previous].map(mac => hookKey(mac, id))
    }

    muted(owner: string, id: string): boolean {
        return this.copies.muted.length > 0 && this.muteKeys(owner, id).some(key => this.copies.muted.includes(key))
    }

    mute(owner: string, id: string, on: boolean): void {
        const keys = this.muteKeys(owner, id)
        const muted = this.copies.muted.filter(other => !keys.includes(other))
        if (on) muted.push(keys[0])
        this.put({ ...this.copies, muted })
    }

    executionId(owner: string, id: string): string {
        return owner === this.me ? id : hookKey(owner, id)
    }
}
