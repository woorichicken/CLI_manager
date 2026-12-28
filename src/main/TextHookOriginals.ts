import { createHash, randomUUID } from 'crypto'
import { readTextHooks, type TextHook } from '../shared/textHooks'
import type { RelationStore } from './SessionRelations'
import type { HookGroup, HookReceipt } from './TextHookGroup'

export const TEXT_HOOKS_KEY = 'textHooks'
const GROUP_KEY = 'textGroupHooks'
const UNDO_KEY = 'textHookGroupUndo'
export const HISTORY_LIMIT = 128
const OWNER_KEY = 'textHookOwner'
export const ORIGINAL_KEYS = [TEXT_HOOKS_KEY, GROUP_KEY, UNDO_KEY, OWNER_KEY] as const

export const digest = (value: unknown): string => createHash('sha256').update(JSON.stringify(value) ?? 'absent').digest('hex')

interface Original extends HookReceipt {
    revision: string
    previous: string[]
    reset?: { groupId: string; pending: Record<string, HookReceipt | null> }
}

function validReceipt(value: HookReceipt): boolean {
    return typeof value?.generation === 'string' && !!value.generation && Number.isSafeInteger(value.version) &&
        value.version >= 0 && typeof value.revision === 'string' && /^[a-f0-9]{64}$/.test(value.revision)
}

function validOriginal(value: Original): boolean {
    if (!validReceipt(value) || !Array.isArray(value.previous) || value.previous.length > HISTORY_LIMIT ||
        value.previous.some(rev => typeof rev !== 'string' || !/^[a-f0-9]{64}$/.test(rev))) return false
    const { reset } = value
    return !reset || (typeof reset.groupId === 'string' && !!reset.pending && typeof reset.pending === 'object' &&
        !Array.isArray(reset.pending) && Object.values(reset.pending).every(one => one === null || validReceipt(one)))
}

export class TextHookOriginals {
    private original?: Original
    private loaded: string
    private local: string
    private initial: TextHook[]
    private damaged = false
    private hasUndo: boolean

    constructor(private store: RelationStore, private commit?: (entries: Record<string, unknown>) => void, from: Pick<RelationStore, 'get'> = store, openedWith?: string) {
        const local = from.get(TEXT_HOOKS_KEY)
        const rows = from.get(GROUP_KEY)
        const saved = from.get(OWNER_KEY) as Original | undefined
        this.local = openedWith ?? digest(local)
        this.loaded = digest(rows)
        const undo = from.get(UNDO_KEY)
        this.hasUndo = Array.isArray(undo) && undo.length > 0
        this.initial = readTextHooks(local).filter(row => !row.groupId).map(row => {
            if (!row.rev || !Array.isArray(undo)) return row
            const previous = undo.find(entry => entry?.id === row.id && entry.rev === row.rev)
            return previous?.before?.groupId ? readTextHooks([{ ...row, before: previous.before }])[0] : row
        })
        if (rows === undefined && saved === undefined) return
        const ids = new Set(this.initial.map(row => row.id))
        const shared = readTextHooks(rows).filter(row => {
            if (!row.groupId || !row.rev || ids.has(row.id)) return false
            ids.add(row.id)
            return true
        })
        this.initial.push(...shared)
        if (!Array.isArray(rows) || shared.length !== rows.length || !saved || !validOriginal(saved) ||
            saved.revision !== this.loaded) this.damaged = true
        else this.original = saved
    }

    takeInitial(): TextHook[] {
        return this.initial.splice(0)
    }

    get lost(): boolean { return this.damaged }

    get openedWith(): string { return this.local }

    get receipt(): HookReceipt | null {
        if (!this.original) return null
        const { generation, version, revision } = this.original
        return { generation, version, revision }
    }

    get previous(): readonly string[] {
        return this.original?.previous ?? []
    }

    token(me: string, group: HookGroup | null, receipts: Record<string, HookReceipt>): string {
        return digest([this.loaded, this.local, this.receipt, me, group?.id, group?.members.slice().sort(), Object.entries(receipts).sort()])
    }

    unchanged(shared = true): boolean {
        return this.local === digest(this.store.get(TEXT_HOOKS_KEY)) && (!shared || this.loaded === digest(this.store.get(GROUP_KEY)))
    }

    save(hooks: TextHook[], changed: boolean, recovery?: Original['reset'] | true): void {
        const undo: Pick<TextHook, 'id' | 'rev' | 'before'>[] = []
        const local = hooks.filter(hook => !hook.groupId).map(hook => {
            if (!hook.before?.groupId) return hook
            const { before, ...current } = hook
            undo.push({ id: hook.id, rev: hook.rev, before })
            return current
        })
        const entries: Record<string, unknown> = { [TEXT_HOOKS_KEY]: local }
        if (this.hasUndo || undo.length) entries[UNDO_KEY] = undo
        let next: Original | undefined
        if (changed || recovery) {
            const rows = hooks.filter(hook => hook.groupId)
            const reset = recovery === true ? undefined : recovery ?? this.original?.reset
            next = {
                generation: recovery ? randomUUID() : this.original?.generation ?? randomUUID(),
                version: recovery ? 1 : (this.original?.version ?? 0) + 1,
                revision: digest(rows),
                previous: !recovery && this.original ? [this.original.revision, ...this.original.previous].slice(0, HISTORY_LIMIT) : [],
                ...(reset ? { reset } : {})
            }
            entries[GROUP_KEY] = rows
            entries[OWNER_KEY] = next
        }
        if (this.commit) this.commit(entries)
        else for (const [key, value] of Object.entries(entries)) this.store.set(key, value)
        this.local = digest(local)
        this.hasUndo = undo.length > 0
        if (next) {
            this.loaded = next.revision
            this.original = next
            this.damaged = false
        }
    }

    replacement(groupId: string, id: string): HookReceipt | undefined {
        const reset = this.original?.reset
        return reset?.groupId === groupId ? reset.pending[id] ?? undefined : undefined
    }

    movePending(groupId: string, moved: (id: string) => string): void {
        const reset = this.original?.reset
        if (!reset || reset.groupId !== groupId) return
        const pending = { ...reset.pending }
        let changed = false
        for (const [id, receipt] of Object.entries(reset.pending)) {
            const target = moved(id)
            if (target === id) continue
            if (!Object.hasOwn(pending, target)) pending[target] = receipt
            delete pending[id]
            changed = true
        }
        if (changed) this.savePending(groupId, pending)
    }

    note(groupId: string, id: string, receipt: HookReceipt | null): void {
        const current = this.original
        const reset = current?.reset
        if (!current || !reset || reset.groupId !== groupId || !Object.hasOwn(reset.pending, id)) return
        const pending = { ...reset.pending }
        if (!receipt || receipt.generation === current.generation) delete pending[id]
        else if (pending[id] === null) pending[id] = receipt
        else return
        this.savePending(groupId, pending)
    }

    private savePending(groupId: string, pending: Record<string, HookReceipt | null>): void {
        if (!this.original || digest(this.store.get(OWNER_KEY)) !== digest(this.original)) return
        const next = { ...this.original, reset: { groupId, pending } }
        this.store.set(OWNER_KEY, next)
        this.original = next
    }
}
