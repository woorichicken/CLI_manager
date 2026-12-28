import { TEXT_HOOKS_MAX } from '../shared/textHooks'
import { conflict, sameReceipt, included, shareProblem, type HookGroup, type HookReceipt, type HookSnapshot } from './TextHookGroup'

export type { HookReceipt }
export type HookDelivery = 'Added' | 'Waiting' | 'Update needed'

export interface HookHello {
    id: string
    groupId: string | null
    supported: boolean
    applying?: boolean
    receiving: boolean
    receipt: HookReceipt | null
}

export interface HookLink extends HookHello {
    send(snapshot: HookSnapshot): Promise<boolean>
}

export interface TextHookShareDeps {
    me(): string
    group(): HookGroup | null
    applying?(): boolean
    receiving(): boolean
    snapshot(recipientId: string): HookSnapshot | null
    receipt(ownerId: string): HookReceipt | null
    accept(ownerId: string, snapshot: unknown): boolean
    connect(macId: string): Promise<HookLink | null>
    onChange?(): void
    onMismatch?(id: string, mismatch: boolean): void
    settled?(id: string): HookDelivery | undefined
}

export function validReceipt(value: unknown): value is HookReceipt {
    const receipt = value as HookReceipt
    if (receipt?.revision !== undefined && (typeof receipt.revision !== 'string' || !receipt.revision || receipt.revision.length > 64)) return false
    return typeof receipt?.generation === 'string' && !!receipt.generation && receipt.generation.length <= 64 && Number.isSafeInteger(receipt.version) && receipt.version >= 0
}

function forPair(value: unknown, groupId: string, ownerId: string, recipientId: string): value is HookSnapshot {
    if (!value || typeof value !== 'object') return false
    const packet = value as HookSnapshot
    if (packet.ownerId !== ownerId || packet.recipientId !== recipientId || packet.groupId !== groupId || !validReceipt(packet)) return false
    return Array.isArray(packet.hooks) && packet.hooks.length <= TEXT_HOOKS_MAX
}

function canSend({ hooks, groupId, recipientId }: HookSnapshot): boolean {
    return hooks.every((hook) => included(hook, recipientId, groupId) && hook.before === undefined && !shareProblem(hook))
}

export class TextHookShare {
    private readonly results = new Map<string, { groupId: string; status: HookDelivery }>()
    private readonly busy = new Set<string>()
    private epoch = 0

    constructor(private readonly deps: TextHookShareDeps) {}

    private groupWith(peerId: string): string | null {
        const group = this.deps.group()
        const me = this.deps.me()
        return peerId && peerId !== me && group?.id && group.members.includes(me) && group.members.includes(peerId) ? group.id : null
    }

    hello(ownerId: string): HookHello {
        const groupId = this.groupWith(ownerId)
        const receiving = !!groupId && this.deps.receiving()
        return { id: this.deps.me(), groupId, supported: true, receiving, applying: this.deps.applying?.(), receipt: receiving ? this.deps.receipt(ownerId) : null }
    }

    receive(ownerId: string, value: unknown): boolean {
        const { id, groupId, receiving, receipt } = this.hello(ownerId)
        if (!groupId || !receiving || !forPair(value, groupId, ownerId, id)) return false
        if (receipt && (sameReceipt(receipt, value) || conflict(receipt, value))) return false
        return this.deps.accept(ownerId, value)
    }

    invalidate(): void {
        this.epoch++
        this.results.clear()
    }

    status(macId: string): HookDelivery {
        const result = this.results.get(macId)
        return result && result.groupId === this.groupWith(macId) ? result.status : 'Waiting'
    }

    async tick(only?: string): Promise<void> {
        const others = new Set(this.deps.group()?.members.filter((id) => this.groupWith(id)))
        for (const id of this.results.keys()) if (!others.has(id)) this.results.delete(id)
        await Promise.all([...others].filter((id) => !only || id === only).map((id) => this.queue(id)))
    }

    private async queue(id: string): Promise<void> {
        if (this.busy.has(id)) return
        this.busy.add(id)
        const epoch = this.epoch
        const groupId = this.groupWith(id)
        try {
            if (!groupId) return
            const status = await this.deliver(groupId, id).catch(() => 'Waiting' as const)
            if (epoch !== this.epoch || groupId !== this.groupWith(id)) return
            const previous = this.status(id)
            this.results.set(id, { groupId, status })
            if (previous !== status) this.deps.onChange?.()
        } finally {
            this.busy.delete(id)
            if (epoch !== this.epoch && this.groupWith(id)) void this.queue(id)
        }
    }

    private async deliver(groupId: string, id: string): Promise<HookDelivery> {
        const settled = this.deps.settled?.(id)
        if (settled) return settled
        const ownerId = this.deps.me()
        const link = await this.deps.connect(id)
        if (!link || link.id !== id || ownerId !== this.deps.me() || this.groupWith(id) !== groupId) return 'Waiting'
        if (link.supported !== true) return 'Update needed'
        if (link.groupId !== groupId || link.receiving !== true) return 'Waiting'

        const packet = this.deps.snapshot(id)
        if (!forPair(packet, groupId, ownerId, id)) return 'Waiting'
        const receipt = link.receipt
        if (receipt !== null && !validReceipt(receipt)) return 'Waiting'
        const mismatch = receipt !== null && conflict(receipt, packet)
        this.deps.onMismatch?.(id, mismatch)
        if (mismatch) return 'Waiting'
        if (receipt && sameReceipt(receipt, packet) || (!receipt && !packet.hooks.length && !packet.removed?.length)) return link.applying === false ? 'Waiting' : 'Added'
        if (!canSend(packet)) return 'Waiting'
        const accepted = await link.send(packet)
        return accepted === true && this.groupWith(id) === groupId && ownerId === this.deps.me() ? 'Added' : 'Waiting'
    }
}
